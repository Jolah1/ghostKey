/**
 * An emptied vault: sign-in lands on the share in use rather than an
 * old claimed one, an empty vault says so on Home, and it closes even
 * with a claimed share in it. Server mocked. Prereq: `npm run build`.
 */
import { test, expect, type Page } from "@playwright/test";
import { createServer, type Server } from "node:http";
import { prodHeaders } from "./prodHeaders";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { deriveOwnerKek, hashEmailForLookup, sealWithKey } from "../src/crypto/sealing";

const __dirname = dirname(fileURLToPath(import.meta.url));
const dist = resolve(__dirname, "..", "dist");
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".wasm": "application/wasm",
};

let server: Server;
let base: string;

test.beforeAll(async () => {
  server = createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0].split("#")[0];
    if (path.startsWith("/api/")) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end("{}");
      return;
    }
    const rel = path === "/" ? "index.html" : path.slice(1);
    const file = normalize(join(dist, rel));
    const target = file.startsWith(dist) && existsSync(file) ? file : join(dist, "index.html");
    res.writeHead(200, { ...prodHeaders, "content-type": MIME[extname(target)] ?? "application/octet-stream" });
    res.end(readFileSync(target));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();
  if (addr === null || typeof addr === "string") throw new Error("no port");
  base = `http://localhost:${addr.port}`;
});

test.afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

const json = (body: unknown, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(body) });
const fixture = JSON.parse(
  readFileSync(resolve(__dirname, "../../crates/ghostkey-wasm/tests/fixture_owner.json"), "utf8"),
);
const FUTURE = new Date(Date.now() + 30 * 86400_000).toISOString();
const PAST = new Date(Date.now() - 30 * 86400_000).toISOString();
const EMAIL = "owner@example.com";
const PASSWORD = "Okra-lantern-harbour-quietly-92";

/**
 * One owner, two heirs: the older share was claimed long ago, the newer
 * one is the one in use. Both signed out. `status`/`total` per share.
 */
async function twoShares(
  page: Page,
  shares: { id: string; heir: string; status: string; total: number; deposits: number }[],
) {
  const seen = { deleted: [] as string[] };
  const salt = new Uint8Array(16).fill(21);
  const saltB64 = Buffer.from(salt).toString("base64");
  const kek = await deriveOwnerKek(PASSWORD, salt, { memKiB: 1024, iters: 1 });
  const metas: Record<string, unknown> = {};
  const sealed: Record<string, Record<string, unknown>> = {};
  for (const [i, s] of shares.entries()) {
    const tok = sealWithKey(kek, new TextEncoder().encode(`tok-${s.id}`));
    const xprv = sealWithKey(kek, new TextEncoder().encode(fixture.account_xprv));
    sealed[s.id] = {
      vault_id: s.id, password_salt_b64: saltB64, password_kdf_mem_kib: 1024, password_kdf_iters: 1,
      owner_xprv_ct_b64: xprv.ct, owner_xprv_nonce_b64: xprv.nonce,
      owner_token_ct_b64: tok.ct, owner_token_nonce_b64: tok.nonce,
      network: "regtest", timelock_blocks: fixture.timelock_blocks,
    };
    metas[s.id] = {
      id: s.id, label: `${s.heir}'s share`, owner: { address: EMAIL },
      heir: { name: s.heir, email: "", address: "" },
      createdAt: new Date(Date.now() - (10 - i) * 1000).toISOString(),
      groupId: "g-1",
      ownerTokenLock: {
        passwordSalt: saltB64, memKiB: 1024, iters: 1, ownerTokenBlob: tok,
        ownerEmailHash: hashEmailForLookup(EMAIL), validated: true,
      },
    };
  }
  const byId = Object.fromEntries(shares.map((s) => [s.id, s]));

  await page.route("**/api/**", (route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname.replace(/^\/api/, "");
    if (p === "/price") return route.fulfill(json({ usd_per_btc: 100_000, ngn_per_btc: null }));
    if (p === "/health")
      return route.fulfill(json({ ok: true, version: "e2e", demo_mode: false, default_network: "regtest", email_enabled: true }));
    const m = p.match(/^\/vaults\/([^/]+)(\/.*)?$/);
    if (!m || !byId[m[1]]) return route.fulfill(json({}, 404));
    const [, id, rest = ""] = m;
    const s = byId[id];
    if (rest === "" && req.method() === "DELETE") {
      seen.deleted.push(id);
      return route.fulfill({ status: 204, body: "" });
    }
    if (rest === "")
      return route.fulfill(
        json({
          id, label: `${s.heir}'s share`, network: "regtest", timelock_blocks: fixture.timelock_blocks,
          checkin_period_secs: 7_776_000, grace_period_secs: 604_800, status: s.status, created_at: PAST,
          last_checkin_at: PAST, next_deadline_at: FUTURE, claim_eligible_at: FUTURE,
          descriptor_external: fixture.descriptor_external, descriptor_internal: fixture.descriptor_internal,
        }),
      );
    if (rest === "/balance" || rest === "/balance/last")
      return route.fulfill(
        json({ vault_id: id, network: "regtest", confirmed_sat: s.total, unconfirmed_sat: 0, total_sat: s.total, checked_at: new Date().toISOString() }),
      );
    if (rest === "/savings")
      return route.fulfill(
        json({
          total_saved_sat: 2_629, deposit_count: s.deposits, deposits: [], goal: null, goals: [], unsorted: [],
          this_year: { year: 2026, total_sat: 0, deposit_count: 0 },
        }),
      );
    if (rest === "/sealed-blobs") return route.fulfill(json(sealed[id]));
    if (rest === "/checkin")
      return route.fulfill(json({ vault_id: id, last_checkin_at: new Date().toISOString(), next_deadline_at: FUTURE, status: s.status }));
    return route.fulfill(json({}, 404));
  });

  await page.goto(`${base}/#/terms`);
  await page.evaluate(
    ({ m, first }) => {
      localStorage.setItem("gk:vaults", JSON.stringify(m));
      // The oldest share: what sign-in used to open.
      localStorage.setItem("gk:activeVaultId", first);
      localStorage.setItem("gk:lastActivityAt", String(Date.now()));
    },
    { m: metas, first: shares[0].id },
  );
  await page.goto(`${base}/`);
  await page.reload();
  await page.locator('input[type="password"]').first().fill(PASSWORD);
  await page.getByRole("button", { name: "Unlock vault" }).click();
  // Skip the "Use Face ID next time?" offer if it shows.
  const notNow = page.getByRole("button", { name: "Not now" });
  const hero = page.getByTestId("savings-hero").or(page.getByRole("heading", { name: "Your vault is empty" }));
  await expect(notNow.or(hero).first()).toBeVisible({ timeout: 60_000 });
  if (await notNow.isVisible()) await notNow.click();
  return seen;
}

const activeId = (page: Page) => page.evaluate(() => localStorage.getItem("gk:activeVaultId"));

test("signing in opens the share in use, not one an heir claimed long ago", async ({ page }) => {
  test.setTimeout(120_000);
  await twoShares(page, [
    { id: "v-old", heir: "Ada", status: "claimed", total: 0, deposits: 1 },
    { id: "v-new", heir: "Bola", status: "ok", total: 50_000, deposits: 1 },
  ]);
  await expect.poll(() => activeId(page), { timeout: 60_000 }).toBe("v-new");
  await expect(page.getByTestId("savings-hero")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Ada's share is claimed")).toHaveCount(0);
});

test("a vault emptied by a send says so and closes, even with an old claim in it", async ({ page }) => {
  test.setTimeout(120_000);
  const seen = await twoShares(page, [
    { id: "v-old", heir: "Ada", status: "claimed", total: 0, deposits: 1 },
    { id: "v-new", heir: "Bola", status: "unfunded", total: 0, deposits: 2 },
  ]);
  await expect(page.getByRole("heading", { name: "Your vault is empty" })).toBeVisible({ timeout: 60_000 });
  await page.getByTestId("vault-empty").getByRole("button", { name: "Close vault" }).click();
  // Straight to the close step, which agrees it's empty.
  await expect(page.getByText("Your vault is empty.")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("close-confirm").click();
  await expect(page.getByRole("button", { name: "Start a new vault" })).toBeVisible({ timeout: 30_000 });
  expect(seen.deleted.sort()).toEqual(["v-new", "v-old"]);
});
