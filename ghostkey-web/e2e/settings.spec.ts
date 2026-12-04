/**
 * Settings: Face ID on and off for this phone, and closing the vault,
 * which only an empty vault may do. Real Chrome, real encryption, a
 * virtual Face ID; the server is mocked. Served on "localhost" because
 * WebAuthn refuses IP addresses. Prereq: `npm run build`.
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
const PASSWORD = "Okra-lantern-harbour-quietly-92";
const OWNER_TOKEN = "e2e-owner-token";
const EMAIL = "owner@example.com";
const FUTURE = new Date(Date.now() + 30 * 86400_000).toISOString();
const PAST = new Date(Date.now() - 30 * 86400_000).toISOString();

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

/** An owner signed in on this phone, with `sats` in the vault. */
async function signedIn(page: Page, sats: number) {
  const seen = { deletes: 0, fromName: null as string | null, nameSaves: 0 };
  const salt = new Uint8Array(16).fill(6);
  const saltB64 = Buffer.from(salt).toString("base64");
  const kek = await deriveOwnerKek(PASSWORD, salt, { memKiB: 1024, iters: 1 });
  const tok = sealWithKey(kek, new TextEncoder().encode(OWNER_TOKEN));
  const xprv = sealWithKey(kek, new TextEncoder().encode("not-used-here"));

  await page.route("**/api/**", (route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname.replace(/^\/api/, "");
    if (p === "/price") return route.fulfill(json({ usd_per_btc: 100_000, ngn_per_btc: null }));
    if (p === "/health")
      return route.fulfill(json({ ok: true, version: "e2e", demo_mode: false, default_network: "regtest", email_enabled: true }));
    if (p === "/vaults/v-set" && req.method() === "DELETE") {
      seen.deletes += 1;
      return route.fulfill({ status: 204, body: "" });
    }
    if (p === "/vaults/v-set")
      return route.fulfill(
        json({
          id: "v-set", label: "Savings", network: "regtest", timelock_blocks: 4320,
          checkin_period_secs: 7_776_000, grace_period_secs: 604_800, status: "ok", created_at: PAST,
          last_checkin_at: PAST, next_deadline_at: FUTURE, claim_eligible_at: FUTURE,
        }),
      );
    if (p === "/vaults/v-set/balance" || p === "/vaults/v-set/balance/last")
      return route.fulfill(
        json({ vault_id: "v-set", network: "regtest", confirmed_sat: sats, unconfirmed_sat: 0, total_sat: sats, checked_at: PAST }),
      );
    if (p === "/vaults/v-set/sealed-blobs")
      return route.fulfill(
        json({
          vault_id: "v-set", password_salt_b64: saltB64, password_kdf_mem_kib: 1024, password_kdf_iters: 1,
          owner_xprv_ct_b64: xprv.ct, owner_xprv_nonce_b64: xprv.nonce,
          owner_token_ct_b64: tok.ct, owner_token_nonce_b64: tok.nonce,
          network: "regtest", timelock_blocks: 4320,
        }),
      );
    const heirView = () =>
      json({ name: "Ada", contact: "ada@example.com", channel: "email", note: null, from_name: seen.fromName, contact_verified_at: null });
    if (p === "/vaults/v-set/heir") return route.fulfill(heirView());
    if (p === "/vaults/v-set/owner-name" && req.method() === "PUT") {
      seen.nameSaves += 1;
      seen.fromName = (req.postDataJSON() as { from_name: string }).from_name || null;
      return route.fulfill(heirView());
    }
    if (p === "/vaults/v-set/checkin")
      return route.fulfill(json({ vault_id: "v-set", last_checkin_at: new Date().toISOString(), next_deadline_at: FUTURE, status: "ok" }));
    return route.fulfill(json({}, 404));
  });

  const meta = {
    id: "v-set", label: "Savings", owner: { address: EMAIL },
    heir: { name: "Ada", email: "ada@example.com", address: "" }, createdAt: new Date().toISOString(),
    groupId: null,
    ownerTokenLock: {
      passwordSalt: saltB64, memKiB: 1024, iters: 1, ownerTokenBlob: tok,
      ownerEmailHash: hashEmailForLookup(EMAIL), validated: true,
    },
  };
  await page.goto(`${base}/#/terms`);
  await page.evaluate((m) => {
    localStorage.setItem("gk:vaults", JSON.stringify({ "v-set": m }));
    localStorage.setItem("gk:activeVaultId", "v-set");
    localStorage.setItem("gk:lastActivityAt", String(Date.now()));
    // Don't stop at the "Use Face ID next time?" offer.
    localStorage.setItem("gk:passkeyOfferHiddenAt", String(Date.now()));
  }, meta);
  await page.goto(`${base}/`);
  await page.reload();
  await page.locator('input[type="password"]').first().fill(PASSWORD);
  await page.getByRole("button", { name: "Unlock vault" }).click();
  await expect(page.getByTestId("savings-hero")).toBeVisible({ timeout: 60_000 });
  await page.evaluate(() => {
    location.hash = "#/settings";
  });
  await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();
  return seen;
}

test("closing is refused while money is in the vault", async ({ page }) => {
  test.setTimeout(120_000);
  const seen = await signedIn(page, 2_629);
  await page.getByTestId("settings-close").click();
  await expect(page.getByTestId("close-blocked")).toContainText("still holds");
  await expect(page.getByTestId("close-confirm")).toHaveCount(0);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page).toHaveURL(/#\/send/);
  expect(seen.deletes).toBe(0);
});

test("an empty vault closes, and a new one can start", async ({ page }) => {
  test.setTimeout(120_000);
  const seen = await signedIn(page, 0);
  await page.getByTestId("settings-close").click();
  await page.getByTestId("close-confirm").click();
  await expect(page.getByRole("heading", { name: "Vault closed" })).toBeVisible();
  expect(seen.deletes).toBe(1);
  expect(await page.evaluate(() => localStorage.getItem("gk:vaults"))).not.toContain("v-set");
  await page.getByRole("button", { name: "Start a new vault" }).click();
  await expect(page).toHaveURL(/#\/setup/);
});

test("Face ID turns on and off in Settings", async ({ page }) => {
  test.setTimeout(150_000);
  await addFaceId(page);
  await signedIn(page, 0);
  await expect(page.getByTestId("settings-faceid")).toContainText("Off");
  await page.getByTestId("settings-faceid").click();
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByTestId("faceid-on").click();
  await expect(page.getByTestId("faceid-off")).toBeVisible({ timeout: 60_000 });
  const stored = await page.evaluate(() => localStorage.getItem("gk:passkeyUnlock") ?? "");
  expect(stored).toContain("credentialId");
  expect(stored).not.toContain(PASSWORD);

  await page.getByTestId("faceid-off").click();
  await expect(page.getByLabel("Password")).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("gk:passkeyUnlock"))).toBeNull();
});

test("your name is set in Settings, and a practice asks for it first", async ({ page }) => {
  test.setTimeout(120_000);
  const seen = await signedIn(page, 2_629);
  await expect(page.getByTestId("settings-name")).toContainText("Not set");

  // A practice with no name asks for it, and Skip still goes on.
  await page.evaluate(() => {
    location.hash = "#/practice";
  });
  await expect(page.getByTestId("practice-name")).toContainText("The message to Ada will say it's from you.");
  await page.getByLabel("Your name, as your heirs know you").fill("  Mum ");
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByTestId("practice-name")).toHaveCount(0);
  expect(seen.fromName).toBe("Mum");

  // Settings shows it and can change it.
  await page.evaluate(() => {
    location.hash = "#/settings";
  });
  await expect(page.getByTestId("settings-name")).toContainText("Mum");
  await page.getByTestId("settings-name").click();
  await page.getByLabel("Your name, as your heirs know you").fill("Mama Ada");
  await page.getByTestId("owner-name-save").click();
  await expect(page.getByTestId("settings-name")).toContainText("Mama Ada");
  expect(seen.nameSaves).toBe(2);
});
