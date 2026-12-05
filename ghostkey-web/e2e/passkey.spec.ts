/**
 * Face ID / fingerprint (a passkey) on a device the owner already uses:
 * offered after a password sign-in, then it starts by itself to sign in
 * and to sign a send, with no password offered unless Face ID can't work. Real Chrome with a virtual platform authenticator (user
 * verification on, PRF on), real encryption and the real signer.
 * Serves the built dist/ and intercepts /api/*. Prereq: `npm run build`.
 *
 * The page is served on "localhost", not 127.0.0.1: WebAuthn refuses IP
 * addresses as a site.
 */
import { test, expect, type Page } from "@playwright/test";
import { createServer, type Server } from "node:http";
import { prodHeaders } from "./prodHeaders";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { deriveOwnerKek, hashEmailForLookup, sealWithKey } from "../src/crypto/sealing";
import { Transaction, OutScript, Address, TEST_NETWORK } from "@scure/btc-signer";
import { hexToBytes, bytesToHex } from "@noble/hashes/utils.js";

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
const PASSWORD = "Okra-lantern-harbour-quietly-92";
const OWNER_TOKEN = "e2e-owner-token";
const EMAIL = "owner@example.com";
const FUTURE = new Date(Date.now() + 30 * 86400_000).toISOString();
const PAST = new Date(Date.now() - 30 * 86400_000).toISOString();
const REGTEST = { ...TEST_NETWORK, bech32: "bcrt" };

/** A virtual Face ID: user verification passes, PRF supported. */
async function addFaceId(page: Page, opts: { prf?: boolean } = {}) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
      hasPrf: opts.prf ?? true,
    },
  });
  return authenticatorId;
}

/** A signed-in-before device, now locked: only the password-locked
 *  sign-in pass is stored. The server is mocked; `seen` records requests. */
async function lockedDevice(page: Page, opts: { fresh?: boolean } = {}) {
  const seen: { bodies: string[]; signedBody: { tx_hex: string; destination: string } | null; checkins: number } = {
    bodies: [],
    signedBody: null,
    checkins: 0,
  };
  const salt = new Uint8Array(16).fill(6);
  const saltB64 = Buffer.from(salt).toString("base64");
  const kek = await deriveOwnerKek(PASSWORD, salt, { memKiB: 1024, iters: 1 });
  const xprv = sealWithKey(kek, new TextEncoder().encode(fixture.account_xprv));
  const tok = sealWithKey(kek, new TextEncoder().encode(OWNER_TOKEN));
  const sealedBlobs = {
    vault_id: "v-face", password_salt_b64: saltB64, password_kdf_mem_kib: 1024, password_kdf_iters: 1,
    owner_xprv_ct_b64: xprv.ct, owner_xprv_nonce_b64: xprv.nonce,
    owner_token_ct_b64: tok.ct, owner_token_nonce_b64: tok.nonce,
    network: "regtest", timelock_blocks: fixture.timelock_blocks,
  };

  await page.route("**/api/**", (route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname.replace(/^\/api/, "");
    const body = req.postData();
    if (body) seen.bodies.push(body);
    if (p === "/price") return route.fulfill(json({ usd_per_btc: 100_000, ngn_per_btc: null }));
    if (p === "/health")
      return route.fulfill(json({ ok: true, version: "e2e", demo_mode: false, default_network: "regtest", email_enabled: true }));
    if (p === "/vaults/v-face")
      return route.fulfill(
        json({
          id: "v-face", label: "Savings", network: "regtest", timelock_blocks: fixture.timelock_blocks,
          checkin_period_secs: 7_776_000, grace_period_secs: 604_800, status: "ok", created_at: PAST,
          last_checkin_at: PAST, next_deadline_at: FUTURE, claim_eligible_at: FUTURE,
          descriptor_external: fixture.descriptor_external, descriptor_internal: fixture.descriptor_internal,
        }),
      );
    if (p === "/vaults/v-face/balance")
      return route.fulfill(json({ vault_id: "v-face", network: "regtest", confirmed_sat: 1_000_000, unconfirmed_sat: 0, total_sat: 1_000_000 }));
    if (p === "/vaults/v-face/sealed-blobs") return route.fulfill(json(sealedBlobs));
    if (p === "/recovery/request") return route.fulfill(json({ accepted: true }));
    if (p === "/recovery/exchange-code")
      return (req.postDataJSON() as { code: string }).code === "482913"
        ? route.fulfill(
            json({
              owner_email: EMAIL,
              vaults: [
                {
                  vault: { id: "v-face", label: "Savings", status: "ok", created_at: PAST, next_deadline_at: FUTURE },
                  sealed_blobs: sealedBlobs,
                },
              ],
            }),
          )
        : route.fulfill(json({ error: "not found" }, 404));
    if (p === "/vaults/v-face/checkin") {
      seen.checkins += 1;
      return route.fulfill(json({ vault_id: "v-face", last_checkin_at: new Date().toISOString(), next_deadline_at: FUTURE, status: "ok" }));
    }
    if (p === "/vaults/v-face/coins")
      return route.fulfill(
        json({
          network: "regtest", chain_tip_height: fixture.chain_tip_height, funding: fixture.funding,
          confirmed_sat: 1_000_000, unconfirmed_sat: 0, fee_rate_sat_per_vb: 2,
        }),
      );
    if (p === "/vaults/v-face/send/signed") {
      seen.signedBody = req.postDataJSON();
      return route.fulfill(json({ txid: "ab".repeat(32), explorer_url: "https://example.com/tx", sent_sat: 99_000, fee_sat: 300, remaining_sat: 0 }));
    }
    return route.fulfill(json({}, 404));
  });

  const meta = {
    id: "v-face", label: "Savings", owner: { address: EMAIL },
    heir: { name: "Ada", email: "ada@example.com", address: "" }, createdAt: new Date().toISOString(),
    groupId: null,
    ownerTokenLock: {
      passwordSalt: saltB64, memKiB: 1024, iters: 1, ownerTokenBlob: tok,
      ownerEmailHash: hashEmailForLookup(EMAIL), validated: true,
    },
  };
  await page.goto(`${base}/#/terms`);
  // A phone or app that has never signed in: nothing stored.
  if (opts.fresh) return seen;
  await page.evaluate((m) => {
    localStorage.setItem("gk:vaults", JSON.stringify({ "v-face": m }));
    localStorage.setItem("gk:activeVaultId", "v-face");
    localStorage.setItem("gk:lastActivityAt", String(Date.now()));
  }, meta);
  return seen;
}

/** Make Chrome behave like Safari: no PRF secret when the passkey is
 *  made, only on a later Face ID, so turning it on takes a second tap. */
async function likeSafari(page: Page) {
  await page.addInitScript(() => {
    const create = navigator.credentials.create.bind(navigator.credentials);
    navigator.credentials.create = async (o?: CredentialCreationOptions) => {
      const cred = (await create(o)) as PublicKeyCredential | null;
      if (!cred) return cred;
      const results = cred.getClientExtensionResults.bind(cred);
      Object.defineProperty(cred, "getClientExtensionResults", {
        value: () => ({ ...results(), prf: { enabled: true } }),
      });
      return cred;
    };
  });
}

/** "Turn on", plus the second tap if this browser asks for one. */
async function turnOn(page: Page): Promise<"one tap" | "two taps"> {
  await page.getByRole("button", { name: "Turn on" }).click();
  const confirm = page.getByRole("button", { name: "Confirm" });
  const hero = page.getByTestId("savings-hero");
  await expect(confirm.or(hero)).toBeVisible({ timeout: 60_000 });
  if (await confirm.isVisible()) {
    await expect(page.getByRole("heading", { name: "One more time" })).toBeVisible();
    await confirm.click();
    await expect(hero).toBeVisible({ timeout: 60_000 });
    return "two taps";
  }
  return "one tap";
}

/** Opening the app again later: the tab's session is gone, the device's
 *  data stays. With Face ID on, it may already be signed in again. */
async function reopen(page: Page) {
  await page.evaluate(() => sessionStorage.clear());
  await page.goto(`${base}/`);
  await page.reload();
  await expect(
    page.getByRole("heading", { level: 1, name: /Welcome back|Session timed out/ }).or(page.getByTestId("savings-hero")),
  ).toBeVisible();
}

test("Face ID: offered after the password, then it signs in and sends by itself", async ({ page }) => {
  test.setTimeout(150_000);
  await addFaceId(page);
  const seen = await lockedDevice(page);

  // 1. Password sign-in, then the offer.
  await reopen(page);
  await expect(page.locator("#main").getByRole("button", { name: "Sign in", exact: true })).toHaveCount(0);
  await page.locator('input[type="password"]').first().fill(PASSWORD);
  await page.getByRole("button", { name: "Unlock vault" }).click();
  await expect(page.getByRole("heading", { name: "Use Face ID next time?" })).toBeVisible({ timeout: 60_000 });
  await turnOn(page);
  const stored = await page.evaluate(() => localStorage.getItem("gk:passkeyUnlock") ?? "");
  expect(stored).toContain("credentialId");
  expect(stored).not.toContain(PASSWORD);

  // 2. Later: Face ID starts by itself. No tap, no password.
  const checkinsBefore = seen.checkins;
  await reopen(page);
  await expect(page.getByTestId("savings-hero")).toBeVisible({ timeout: 60_000 });
  // Signing in with Face ID is a check-in, like the password.
  await expect.poll(() => seen.checkins).toBeGreaterThan(checkinsBefore);

  // 3. Send with Face ID.
  await page.getByTestId("savings-hero").getByRole("button", { name: "Send", exact: true }).click();
  await page.getByRole("button", { name: "Send all" }).click();
  await page.getByLabel("Bitcoin address").fill(fixture.recipient);
  await page.getByRole("button", { name: "Next" }).click();
  // Face ID starts by itself on "Confirm it's you"; no password offered.
  await expect(page.getByRole("heading", { name: "Check it" })).toBeVisible({ timeout: 90_000 });
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText(/Sent ✓/)).toBeVisible({ timeout: 90_000 });

  // It paid the address typed, and no request ever carried a key or the password.
  const tx = Transaction.fromRaw(hexToBytes(seen.signedBody!.tx_hex));
  const want = bytesToHex(OutScript.encode(Address(REGTEST).decode(fixture.recipient)));
  expect(bytesToHex(tx.getOutput(0).script!)).toBe(want);
  for (const b of seen.bodies) {
    expect(b).not.toContain("prv");
    expect(b).not.toContain(PASSWORD);
    expect(b).not.toContain("credentialId");
  }
});

test("Face ID: 'Not now' is respected", async ({ page }) => {
  test.setTimeout(120_000);
  await addFaceId(page);
  await lockedDevice(page);

  await reopen(page);
  await page.locator('input[type="password"]').first().fill(PASSWORD);
  await page.getByRole("button", { name: "Unlock vault" }).click();
  await page.getByRole("button", { name: "Not now" }).click();
  await expect(page.getByTestId("savings-hero")).toBeVisible({ timeout: 60_000 });

  // Not offered again straight away.
  await reopen(page);
  await page.locator('input[type="password"]').first().fill(PASSWORD);
  await page.getByRole("button", { name: "Unlock vault" }).click();
  await expect(page.getByTestId("savings-hero")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("heading", { name: "Use Face ID next time?" })).toHaveCount(0);
});

test("Face ID: a device without support never sees it, and nothing breaks", async ({ page }) => {
  test.setTimeout(120_000);
  await addFaceId(page, { prf: false });
  await lockedDevice(page);

  await reopen(page);
  await page.locator('input[type="password"]').first().fill(PASSWORD);
  await page.getByRole("button", { name: "Unlock vault" }).click();
  await expect(page.getByRole("heading", { name: "Use Face ID next time?" })).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "Turn on" }).click();
  // Told plainly, and the password still gets you in.
  await expect(page.getByText(/Face ID isn't working here/)).toBeVisible();
  await page.getByRole("button", { name: "Not now" }).click();
  await expect(page.getByTestId("savings-hero")).toBeVisible({ timeout: 60_000 });
  expect(await page.evaluate(() => localStorage.getItem("gk:passkeyUnlock"))).toBeNull();
});

test("Face ID on a phone that needs a second tap to finish (like Safari)", async ({ page }) => {
  test.setTimeout(120_000);
  await addFaceId(page);
  await likeSafari(page);
  await lockedDevice(page);

  await reopen(page);
  await page.locator('input[type="password"]').first().fill(PASSWORD);
  await page.getByRole("button", { name: "Unlock vault" }).click();
  await expect(page.getByRole("heading", { name: "Use Face ID next time?" })).toBeVisible({ timeout: 60_000 });
  expect(await turnOn(page)).toBe("two taps");

  await reopen(page);
  await expect(page.getByTestId("savings-hero")).toBeVisible({ timeout: 60_000 });
});

/** Password sign-in, then Face ID turned on. */
async function faceIdOn(page: Page) {
  await reopen(page);
  await page.locator('input[type="password"]').first().fill(PASSWORD);
  await page.getByRole("button", { name: "Unlock vault" }).click();
  await expect(page.getByRole("heading", { name: "Use Face ID next time?" })).toBeVisible({ timeout: 60_000 });
  await turnOn(page);
}

/** The first Face ID prompt after the app reopens gets cancelled. */
async function cancelFirstFaceId(page: Page) {
  await page.addInitScript(() => {
    if (localStorage.getItem("e2e:cancelNextFaceId") !== "1") return;
    localStorage.removeItem("e2e:cancelNextFaceId");
    const get = navigator.credentials.get.bind(navigator.credentials);
    let cancelled = false;
    navigator.credentials.get = async (o?: CredentialRequestOptions) => {
      if (!cancelled) {
        cancelled = true;
        throw new DOMException("cancelled", "NotAllowedError");
      }
      return get(o);
    };
  });
}

/** Reopen in one load, so the cancel lands on the sign-in page. */
async function reopenAndCancel(page: Page) {
  await page.evaluate(() => {
    sessionStorage.clear();
    localStorage.setItem("e2e:cancelNextFaceId", "1");
  });
  await page.reload();
  await expect(page.getByText("Face ID didn't go through. Try again.")).toBeVisible({ timeout: 30_000 });
}

test("Face ID: a cancel shows Sign in to try again, with the password one tap away", async ({ page }) => {
  test.setTimeout(120_000);
  await addFaceId(page);
  await cancelFirstFaceId(page);
  await lockedDevice(page);
  await faceIdOn(page);

  await reopenAndCancel(page);
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
  await expect(page.getByTestId("use-password")).toBeVisible();

  await page.locator("#main").getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByTestId("savings-hero")).toBeVisible({ timeout: 60_000 });
});

test("Face ID: after it fails, the password works and Face ID is set up again", async ({ page }) => {
  test.setTimeout(150_000);
  await addFaceId(page);
  await cancelFirstFaceId(page);
  await lockedDevice(page);
  await faceIdOn(page);
  const before = await page.evaluate(() => localStorage.getItem("gk:passkeyUnlock") ?? "");

  await reopenAndCancel(page);
  await page.getByTestId("use-password").click();
  await expect(page.getByText("Face ID didn't go through")).toHaveCount(0);
  await page.locator('input[type="password"]').first().fill(PASSWORD);
  await page.getByRole("button", { name: "Unlock vault" }).click();
  await expect(page.getByRole("heading", { name: "Set up Face ID again?" })).toBeVisible({ timeout: 60_000 });
  await turnOn(page);

  // One copy for this account, and it's the new passkey.
  const after = await page.evaluate(() => localStorage.getItem("gk:passkeyUnlock") ?? "");
  const id = (raw: string) => {
    const v = JSON.parse(raw) as { credentialId: string } | { credentialId: string }[];
    const list = Array.isArray(v) ? v : [v];
    expect(list).toHaveLength(1);
    return list[0].credentialId;
  };
  expect(id(after)).not.toBe(id(before));

  // And it signs in by itself next time.
  await reopen(page);
  await expect(page.getByTestId("savings-hero")).toBeVisible({ timeout: 60_000 });
});

test("Face ID: a send can go on with the password after Face ID fails", async ({ page }) => {
  test.setTimeout(150_000);
  await addFaceId(page);
  const seen = await lockedDevice(page);
  await faceIdOn(page);

  // The next Face ID, on "Confirm it's you", is cancelled.
  await page.evaluate(() => {
    const get = navigator.credentials.get.bind(navigator.credentials);
    let cancelled = false;
    navigator.credentials.get = async (o?: CredentialRequestOptions) => {
      if (!cancelled) {
        cancelled = true;
        throw new DOMException("cancelled", "NotAllowedError");
      }
      return get(o);
    };
  });
  await page.getByTestId("savings-hero").getByRole("button", { name: "Send", exact: true }).click();
  await page.getByRole("button", { name: "Send all" }).click();
  await page.getByLabel("Bitcoin address").fill(fixture.recipient);
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByText("Face ID didn't go through. Try again.")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("faceid-use-password").click();
  await expect(page.getByText("Face ID didn't go through")).toHaveCount(0);
  await page.getByLabel("Enter your password").fill(PASSWORD);
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByRole("heading", { name: "Check it" })).toBeVisible({ timeout: 90_000 });
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText(/Sent ✓/)).toBeVisible({ timeout: 90_000 });
  expect(seen.signedBody).toBeTruthy();
});

test("Face ID: when it can't open this vault, the password shows", async ({ page }) => {
  test.setTimeout(120_000);
  await addFaceId(page);
  await lockedDevice(page);
  await faceIdOn(page);

  // This phone's Face ID copy no longer has the key this vault needs
  // (as after a password change elsewhere).
  await page.evaluate(() => {
    const all = JSON.parse(localStorage.getItem("gk:vaults")!);
    all["v-face"].ownerTokenLock.iters = 2;
    localStorage.setItem("gk:vaults", JSON.stringify(all));
  });
  await reopen(page);
  await expect(page.getByText("Face ID can't open this. Use your password.")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('input[type="password"]').first()).toBeVisible();
});

const IPHONE_CHROME_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/138.0.7204.156 Mobile/15E148 Safari/604.1";
const IPHONE_SAFARI_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";

/** Signs in with the code from the email, as the installed app does. */
async function signInWithCode(page: Page) {
  await page.goto(`${base}/#/checkin`);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Open your savings on this device" })).toBeVisible();
  await page.getByPlaceholder("you@example.com").fill(EMAIL);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await page.getByLabel("Or enter the code from the email").fill("482 913");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.locator('input[type="password"]').first().fill(PASSWORD);
  await page.getByRole("button", { name: "Unlock vault" }).click();
}

test("Face ID: offered after signing in with the code from the email, then it signs in by itself", async ({ page }) => {
  test.setTimeout(150_000);
  await addFaceId(page);
  const seen = await lockedDevice(page, { fresh: true });

  await signInWithCode(page);
  await expect(page.getByRole("heading", { name: "Use Face ID next time?" })).toBeVisible({ timeout: 60_000 });
  // The sign-in already counted as a check-in.
  await expect.poll(() => seen.checkins).toBeGreaterThan(0);
  await turnOn(page);
  await expect(page).toHaveURL(/#\/dashboard/);
  expect(await page.evaluate(() => localStorage.getItem("gk:passkeyUnlock") ?? "")).toContain("credentialId");

  // Next time: Face ID, no email and no password.
  await reopen(page);
  await expect(page.getByTestId("savings-hero")).toBeVisible({ timeout: 60_000 });
});

test("Face ID: 'Not now' after the code still opens the vault", async ({ page }) => {
  test.setTimeout(120_000);
  await addFaceId(page);
  await lockedDevice(page, { fresh: true });

  await signInWithCode(page);
  await page.getByRole("button", { name: "Not now" }).click();
  await expect(page.getByTestId("savings-hero")).toBeVisible({ timeout: 60_000 });
  expect(await page.evaluate(() => localStorage.getItem("gk:passkeyUnlock"))).toBeNull();
});

test("the installed app opens on sign-in when it doesn't know you yet; a browser tab opens the front page", async ({ page }) => {
  await lockedDevice(page, { fresh: true });
  await page.goto(`${base}/`);
  await expect(page).toHaveURL(/#\/landing/);

  await page.addInitScript(() => {
    Object.defineProperty(navigator, "standalone", { value: true, configurable: true });
  });
  await page.goto(`${base}/`);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Open your savings on this device" })).toBeVisible();
  await expect(page).toHaveURL(/#\/checkin/);
});

test("Face ID: the sign-in names the account and has the password one tap away", async ({ page }) => {
  test.setTimeout(120_000);
  await addFaceId(page);
  await cancelFirstFaceId(page);
  await lockedDevice(page);
  await faceIdOn(page);

  await reopenAndCancel(page);
  await expect(page.getByText("Signing in is your check-in. Face ID for ow•••@example.com.")).toBeVisible();
  await expect(page.getByTestId("use-password")).toBeVisible();
});

test.describe("Chrome on an iPhone", () => {
  test.use({ userAgent: IPHONE_CHROME_UA });

  test("Face ID waits for a tap to sign in and to send, with the password always there", async ({ page }) => {
    test.setTimeout(150_000);
    await addFaceId(page);
    await lockedDevice(page);
    await faceIdOn(page);

    await reopen(page);
    const signIn = page.locator("#main").getByRole("button", { name: "Sign in", exact: true });
    await expect(signIn).toBeVisible();
    await expect(page.getByTestId("use-password")).toBeVisible();
    await expect(page.getByText("Face ID for ow•••@example.com")).toBeVisible();
    // Nothing started by itself.
    await page.waitForTimeout(2_000);
    await expect(page.getByTestId("savings-hero")).toHaveCount(0);
    await expect(page.getByText("Face ID didn't go through")).toHaveCount(0);
    await signIn.click();
    await expect(page.getByTestId("savings-hero")).toBeVisible({ timeout: 60_000 });

    await page.getByTestId("savings-hero").getByRole("button", { name: "Send", exact: true }).click();
    await page.getByRole("button", { name: "Send all" }).click();
    await page.getByLabel("Bitcoin address").fill(fixture.recipient);
    await page.getByRole("button", { name: "Next" }).click();
    await expect(page.getByTestId("faceid-go")).toBeVisible();
    await expect(page.getByTestId("faceid-use-password")).toBeVisible();
    await page.waitForTimeout(2_000);
    await expect(page.getByRole("heading", { name: "Check it" })).toHaveCount(0);
    await page.getByTestId("faceid-go").click();
    await expect(page.getByRole("heading", { name: "Check it" })).toBeVisible({ timeout: 90_000 });
  });

  test("choosing the password without a failure doesn't ask to set Face ID up again", async ({ page }) => {
    test.setTimeout(120_000);
    await addFaceId(page);
    await lockedDevice(page);
    await faceIdOn(page);

    await reopen(page);
    await page.getByTestId("use-password").click();
    await page.locator('input[type="password"]').first().fill(PASSWORD);
    await page.getByRole("button", { name: "Unlock vault" }).click();
    await expect(page.getByTestId("savings-hero")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole("heading", { name: "Set up Face ID again?" })).toHaveCount(0);
  });
});

test.describe("the installed app on an iPhone", () => {
  test.use({ userAgent: IPHONE_SAFARI_UA });

  test("a failed Face ID points at More from Chrome", async ({ page }) => {
    test.setTimeout(120_000);
    await addFaceId(page);
    await cancelFirstFaceId(page);
    await lockedDevice(page);
    await faceIdOn(page);

    await page.evaluate(() => {
      sessionStorage.clear();
      localStorage.setItem("e2e:cancelNextFaceId", "1");
    });
    await page.reload();
    await expect(
      page.getByText("Face ID didn't go through. If you see a QR code, tap More from Chrome."),
    ).toBeVisible({ timeout: 30_000 });
  });
});
