/**
 * Two accounts on one phone: the sign-in screen lists both, either opens
 * here with no email link, each keeps its own Face ID, and Settings
 * switches between them. Real Chrome with a virtual platform
 * authenticator; the server is mocked. Prereq: `npm run build`.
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

/** Two owners who share one phone, each with their own password. */
const A = { id: "v-first", email: "first@example.com", password: "Okra-lantern-harbour-quietly-92", token: "tok-first" };
const B = { id: "v-second", email: "second@example.com", password: "Mango-ferry-quiet-lantern-47", token: "tok-second" };
const LABEL = { [A.id]: "fi•••@example.com", [B.id]: "se•••@example.com" };

async function addFaceId(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
      hasPrf: true,
    },
  });
}

/** A phone that knows both accounts, both signed out. `seen.emailLinks`
 *  counts sign-in emails asked for: it should stay 0. */
async function twoAccountPhone(page: Page) {
  const seen = { emailLinks: 0 };
  const sealed: Record<string, Record<string, unknown>> = {};
  const metas: Record<string, unknown> = {};
  for (const [i, o] of [A, B].entries()) {
    const salt = new Uint8Array(16).fill(10 + i);
    const saltB64 = Buffer.from(salt).toString("base64");
    const kek = await deriveOwnerKek(o.password, salt, { memKiB: 1024, iters: 1 });
    const xprv = sealWithKey(kek, new TextEncoder().encode(fixture.account_xprv));
    const tok = sealWithKey(kek, new TextEncoder().encode(o.token));
    sealed[o.id] = {
      vault_id: o.id, password_salt_b64: saltB64, password_kdf_mem_kib: 1024, password_kdf_iters: 1,
      owner_xprv_ct_b64: xprv.ct, owner_xprv_nonce_b64: xprv.nonce,
      owner_token_ct_b64: tok.ct, owner_token_nonce_b64: tok.nonce,
      network: "regtest", timelock_blocks: fixture.timelock_blocks,
    };
    metas[o.id] = {
      id: o.id, label: "Savings", owner: { address: o.email },
      heir: { name: "Heir", email: "", address: "" }, createdAt: new Date(Date.now() - (2 - i) * 1000).toISOString(),
      groupId: null,
      ownerTokenLock: {
        passwordSalt: saltB64, memKiB: 1024, iters: 1, ownerTokenBlob: tok,
        ownerEmailHash: hashEmailForLookup(o.email), validated: true,
      },
    };
  }

  await page.route("**/api/**", (route) => {
    const p = new URL(route.request().url()).pathname.replace(/^\/api/, "");
    if (p === "/price") return route.fulfill(json({ usd_per_btc: 100_000, ngn_per_btc: null }));
    if (p === "/health")
      return route.fulfill(json({ ok: true, version: "e2e", demo_mode: false, default_network: "regtest", email_enabled: true }));
    if (p.startsWith("/recovery/")) {
      seen.emailLinks += 1;
      return route.fulfill(json({ ok: true }));
    }
    const m = p.match(/^\/vaults\/(v-first|v-second)(\/.*)?$/);
    if (!m) return route.fulfill(json({}, 404));
    const [, id, rest = ""] = m;
    if (rest === "")
      return route.fulfill(
        json({
          id, label: "Savings", network: "regtest", timelock_blocks: fixture.timelock_blocks,
          checkin_period_secs: 7_776_000, grace_period_secs: 604_800, status: "ok", created_at: PAST,
          last_checkin_at: PAST, next_deadline_at: FUTURE, claim_eligible_at: FUTURE,
          descriptor_external: fixture.descriptor_external, descriptor_internal: fixture.descriptor_internal,
        }),
      );
    if (rest === "/balance")
      return route.fulfill(json({ vault_id: id, network: "regtest", confirmed_sat: 50_000, unconfirmed_sat: 0, total_sat: 50_000 }));
    if (rest === "/sealed-blobs") return route.fulfill(json(sealed[id]));
    if (rest === "/checkin")
      return route.fulfill(json({ vault_id: id, last_checkin_at: new Date().toISOString(), next_deadline_at: FUTURE, status: "ok" }));
    return route.fulfill(json({}, 404));
  });

  await page.goto(`${base}/#/terms`);
  await page.evaluate((m) => {
    localStorage.setItem("gk:vaults", JSON.stringify(m));
    localStorage.setItem("gk:activeVaultId", "v-first");
    localStorage.setItem("gk:lastActivityAt", String(Date.now()));
  }, metas);
  await page.goto(`${base}/`);
  await page.reload();
  return seen;
}

const activeId = (page: Page) => page.evaluate(() => localStorage.getItem("gk:activeVaultId"));
const account = (page: Page, id: string) => page.getByTestId("accounts").getByRole("radio", { name: LABEL[id] });

async function passwordSignIn(page: Page, password: string) {
  await page.locator('input[type="password"]').first().fill(password);
  await page.getByRole("button", { name: "Unlock vault" }).click();
  await expect(page.getByRole("heading", { name: "Use Face ID next time?" })).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByTestId("savings-hero")).toBeVisible({ timeout: 60_000 });
}

async function switchAccount(page: Page) {
  await page.evaluate(() => {
    location.hash = "#/settings";
  });
  await page.getByTestId("settings-switch").click();
}

test("two accounts on one phone: both listed, each with its own Face ID, no email", async ({ page }) => {
  test.setTimeout(180_000);
  await addFaceId(page);
  const seen = await twoAccountPhone(page);

  // Both accounts show; the last one used is picked.
  await expect(page.getByRole("heading", { level: 1, name: "Welcome back" })).toBeVisible();
  await expect(account(page, A.id)).toHaveAttribute("aria-checked", "true");
  await expect(account(page, B.id)).toHaveAttribute("aria-checked", "false");

  // Pick the other account and sign in to it here.
  await account(page, B.id).click();
  await expect(account(page, B.id)).toHaveAttribute("aria-checked", "true");
  await passwordSignIn(page, B.password);
  expect(await activeId(page)).toBe(B.id);

  // Switch to the first account from Settings; it comes up picked.
  await switchAccount(page);
  await expect(account(page, A.id)).toHaveAttribute("aria-checked", "true", { timeout: 30_000 });
  await passwordSignIn(page, A.password);
  expect(await activeId(page)).toBe(A.id);

  // Both keep their own Face ID.
  const records = await page.evaluate(() => JSON.parse(localStorage.getItem("gk:passkeyUnlock") ?? "[]"));
  expect(records).toHaveLength(2);

  // Switch back: the second account's Face ID starts by itself.
  await switchAccount(page);
  await expect(page.getByTestId("savings-hero")).toBeVisible({ timeout: 60_000 });
  expect(await activeId(page)).toBe(B.id);
  await expect(page.locator('input[type="password"]')).toHaveCount(0);

  // And again the other way.
  await switchAccount(page);
  await expect(page.getByTestId("savings-hero")).toBeVisible({ timeout: 60_000 });
  expect(await activeId(page)).toBe(A.id);

  expect(seen.emailLinks).toBe(0);
});

test("typing the email of an account this phone knows opens it here, no email", async ({ page }) => {
  test.setTimeout(120_000);
  const seen = await twoAccountPhone(page);
  await expect(page.getByRole("heading", { level: 1, name: "Welcome back" })).toBeVisible();
  await page.getByRole("button", { name: "Use a different email" }).click();
  await page.getByPlaceholder("you@example.com").fill("  Second@Example.com ");
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(account(page, B.id)).toHaveAttribute("aria-checked", "true");
  await page.locator('input[type="password"]').first().fill(B.password);
  await page.getByRole("button", { name: "Unlock vault" }).click();
  await expect(page.getByRole("heading", { name: "Use Face ID next time?" }).or(page.getByTestId("savings-hero"))).toBeVisible({
    timeout: 60_000,
  });
  expect(await activeId(page)).toBe(B.id);
  expect(seen.emailLinks).toBe(0);
});
