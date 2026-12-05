/**
 * Face ID / fingerprint (a passkey) as a second way in, on a device the
 * owner already uses.
 *
 * What it stores: the password key (the Argon2id output of the owner's
 * password, which opens the sealed owner key and sign-in pass) sealed
 * under a key only this passkey can produce (the WebAuthn PRF extension).
 * That sealed copy stays in this browser's storage, one per owner, so two
 * accounts on one phone each keep their own. Face ID or a
 * fingerprint produces the PRF secret, which opens the copy, so the
 * owner skips typing the password and the slow password step.
 *
 * What it does not change: the Bitcoin key is still never stored on the
 * device (it is fetched sealed from the server and opened in memory, as
 * with the password); nothing new goes to the server; the password keeps
 * working everywhere and is still the only way in on a new device.
 *
 * The PRF secret never leaves the authenticator unwrapped except into
 * this page, and only after user verification (Face ID, fingerprint or
 * the device PIN). Without the authenticator the sealed copy is 256-bit
 * XChaCha20-Poly1305 ciphertext: there is no password to guess.
 */
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { b64decode, b64encode, openWithKey, sealWithKey, type SealedBlob } from "./sealing";

const STORE_KEY = "gk:passkeyUnlock";
const OFFER_KEY = "gk:passkeyOfferHiddenAt";
/** "Not now" hides the offer for this long. */
const OFFER_HIDE_MS = 30 * 86_400_000;
const INFO = new TextEncoder().encode("ghostkey/passkey-unlock/v1");
const TIMEOUT_MS = 60_000;

export interface PasskeyRecord {
  v: 1;
  /** Whose password keys these are (hashEmailForLookup of the owner email). */
  emailHash: string;
  credentialId: string;
  /** Set on ghostkeyapp.com so www and the bare domain share the passkey. */
  rpId?: string;
  /** The PRF input. Random per passkey; not secret. */
  prfSalt: string;
  /** JSON {v:1, keks:{"salt:memKiB:iters": base64 key}} under the PRF key. */
  blob: SealedBlob;
  createdAt: string;
  /** Where the passkey was saved, when the authenticator said so:
   *  "google" is Google Password Manager (on an iPhone that's Chrome,
   *  reached through "More from Chrome"), "apple" the iPhone's own
   *  Passwords. Unset for older copies and unnamed authenticators. */
  provider?: PasskeyProvider;
}

export type PasskeyProvider = "google" | "apple";

/** Authenticator ids (AAGUIDs) from passkeydeveloper/passkey-authenticator-aaguids. */
const PROVIDER_BY_AAGUID: Record<string, PasskeyProvider> = {
  "ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4": "google", // Google Password Manager
  "fbfc3007-154e-4ecc-8c0b-6e020557d7bd": "apple", // Apple Passwords
  "dd4ec289-e01d-41c9-bb89-70fa845d4bf2": "apple", // iCloud Keychain (Managed)
};

/** The AAGUID in a registration's authenticator data: bytes 37 to 53,
 *  after the RP id hash (32), flags (1) and sign count (4). */
export function aaguidFromAuthData(authData: Uint8Array): string | null {
  if (authData.length < 53) return null;
  const hex = Array.from(authData.slice(37, 53), (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function providerFromAaguid(aaguid: string | null): PasskeyProvider | undefined {
  return aaguid ? PROVIDER_BY_AAGUID[aaguid.toLowerCase()] : undefined;
}

function providerOf(cred: PublicKeyCredential): PasskeyProvider | undefined {
  try {
    const response = cred.response as AuthenticatorAttestationResponse;
    if (typeof response.getAuthenticatorData !== "function") return undefined;
    return providerFromAaguid(aaguidFromAuthData(new Uint8Array(response.getAuthenticatorData())));
  } catch {
    return undefined;
  }
}

/** This device or browser can't do it (no passkey, or no PRF). */
export class PasskeyUnavailable extends Error {}
/** The owner cancelled, or Face ID / fingerprint didn't match.
 *  `provider` is where this passkey was saved, when known. */
export class PasskeyCancelled extends Error {
  provider?: PasskeyProvider;
}
/** The passkey opened, but it holds no key for this vault's password
 *  settings (a vault sealed after Face ID was turned on). */
export class PasskeyMissingKey extends Error {}

/** One entry per password derivation (salt and Argon2 settings). Vaults
 *  sealed in one run share it, so one key opens all of them. */
export function kekCacheKey(salt: string, memKiB: number, iters: number): string {
  return `${salt}:${memKiB}:${iters}`;
}

function randomBytes(n: number): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(n));
}

/** WebAuthn wants bytes backed by a plain ArrayBuffer. */
function plainBytes(b: Uint8Array): Uint8Array<ArrayBuffer> {
  return new Uint8Array(b);
}

function validRecord(r: unknown): r is PasskeyRecord {
  const x = r as PasskeyRecord | null;
  return Boolean(x && x.v === 1 && x.emailHash && x.credentialId && x.prfSalt && x.blob?.ct);
}

/** Every owner's copy on this device, one per owner. Older builds kept a
 *  single record (one owner per device); it reads as a list of one. */
function readRecords(): PasskeyRecord[] {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    const list = Array.isArray(parsed) ? parsed : [parsed];
    return list.filter(validRecord);
  } catch {
    return [];
  }
}

function writeRecords(records: PasskeyRecord[]): void {
  if (records.length === 0) localStorage.removeItem(STORE_KEY);
  else localStorage.setItem(STORE_KEY, JSON.stringify(records));
}

/** The passkey set up on this device for this owner, if any. */
export function passkeyFor(emailHash: string | null | undefined): PasskeyRecord | null {
  if (!emailHash) return null;
  return readRecords().find((r) => r.emailHash === emailHash) ?? null;
}

/** Whether this browser could make a passkey at all. PRF support is only
 *  known for sure by trying, which `enablePasskey` does. */
export function passkeySupported(): boolean {
  // Passkeys belong to a site name; a bare IP address can't hold one.
  const host = typeof location !== "undefined" ? location.hostname : "";
  if (/^[\d.]+$/.test(host) || host.includes(":") || host.startsWith("[")) return false;
  return (
    typeof window !== "undefined" &&
    window.isSecureContext === true &&
    typeof window.PublicKeyCredential === "function" &&
    typeof navigator.credentials?.create === "function"
  );
}

/** Offer Face ID after a password sign-in: supported, not on yet, and
 *  not hidden with "Not now" in the last 30 days. */
export function shouldOfferPasskey(emailHash: string | null | undefined): boolean {
  if (!emailHash || !passkeySupported() || passkeyFor(emailHash)) return false;
  try {
    const hiddenAt = Number(localStorage.getItem(OFFER_KEY));
    return !(hiddenAt && Date.now() - hiddenAt < OFFER_HIDE_MS);
  } catch {
    return false;
  }
}

export function hidePasskeyOffer(): void {
  try {
    localStorage.setItem(OFFER_KEY, String(Date.now()));
  } catch {
    /* storage unavailable: the offer just comes back */
  }
}

function rpIdForHere(): string | undefined {
  const h = location.hostname;
  return h === "ghostkeyapp.com" || h.endsWith(".ghostkeyapp.com") ? "ghostkeyapp.com" : undefined;
}

/** The key that seals the copy: HKDF of the PRF secret, bound to the owner. */
export function wrapKeyFromPrf(prf: Uint8Array, emailHash: string): Uint8Array {
  return hkdf(sha256, prf, new TextEncoder().encode(emailHash), INFO, 32);
}

function prfFirst(cred: PublicKeyCredential): Uint8Array | null {
  const first = cred.getClientExtensionResults().prf?.results?.first;
  if (!first) return null;
  const view =
    first instanceof ArrayBuffer
      ? new Uint8Array(first)
      : new Uint8Array(first.buffer, first.byteOffset, first.byteLength);
  return new Uint8Array(view); // a copy we can wipe
}

function asPasskeyError(e: unknown): Error {
  const name = e instanceof DOMException || e instanceof Error ? e.name : "";
  if (name === "NotAllowedError" || name === "AbortError") return new PasskeyCancelled("cancelled");
  if (name === "NotSupportedError" || name === "SecurityError") return new PasskeyUnavailable(name);
  return e instanceof Error ? e : new Error(String(e));
}

function toBase64Url(b64: string): string {
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Ask the passkey provider to drop a passkey we no longer use, where the
 *  browser supports it. Best effort: it only tidies the passkey list. */
function forgetCredential(credentialId: string, rpId: string | undefined): void {
  const signal = (
    PublicKeyCredential as unknown as {
      signalUnknownCredential?: (o: { rpId: string; credentialId: string }) => Promise<void>;
    }
  ).signalUnknownCredential;
  if (!signal) return;
  void signal({ rpId: rpId ?? location.hostname, credentialId: toBase64Url(credentialId) }).catch(() => undefined);
}

async function prfFromGet(
  credentialId: Uint8Array<ArrayBuffer>,
  rpId: string | undefined,
  salt: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array> {
  let cred: PublicKeyCredential | null;
  try {
    cred = (await navigator.credentials.get({
      publicKey: {
        challenge: randomBytes(32),
        rpId,
        timeout: TIMEOUT_MS,
        userVerification: "required",
        allowCredentials: [{ type: "public-key", id: credentialId }],
        extensions: { prf: { eval: { first: salt } } },
        // Ask for this phone's own Face ID first, not a QR code for
        // another device. Browsers that don't know hints ignore it.
        hints: ["client-device"],
      } as PublicKeyCredentialRequestOptions,
    })) as PublicKeyCredential | null;
  } catch (e) {
    throw asPasskeyError(e);
  }
  if (!cred) throw new PasskeyCancelled("cancelled");
  const out = prfFirst(cred);
  if (!out) throw new PasskeyUnavailable("no PRF result");
  return out;
}

/**
 * Turn on Face ID for this owner on this device. `keks` are the password
 * keys just derived from the typed password, keyed by `kekCacheKey`. One
 * or two Face ID prompts: some platforms (Safari) only give the PRF secret
 * on sign-in, and only straight after a tap, so `confirm` is awaited
 * first. It should resolve from the owner's next tap. The caller still
 * owns and wipes `keks`.
 */
export async function enablePasskey(
  keks: Map<string, Uint8Array>,
  emailHash: string,
  opts: { confirm?: () => Promise<void> } = {},
): Promise<void> {
  if (!passkeySupported()) throw new PasskeyUnavailable("unsupported");
  if (keks.size === 0) throw new PasskeyMissingKey("nothing to seal");
  const rpId = rpIdForHere();
  const prfSalt = randomBytes(32);
  let cred: PublicKeyCredential | null;
  try {
    cred = (await navigator.credentials.create({
      publicKey: {
        rp: rpId ? { id: rpId, name: "GhostKey" } : { name: "GhostKey" },
        user: { id: randomBytes(16), name: "GhostKey", displayName: "GhostKey savings" },
        challenge: randomBytes(32),
        pubKeyCredParams: [
          { type: "public-key", alg: -7 },
          { type: "public-key", alg: -8 },
          { type: "public-key", alg: -257 },
        ],
        authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
        timeout: TIMEOUT_MS,
        extensions: { prf: { eval: { first: prfSalt } } },
        hints: ["client-device"],
      } as PublicKeyCredentialCreationOptions,
    })) as PublicKeyCredential | null;
  } catch (e) {
    throw asPasskeyError(e);
  }
  if (!cred) throw new PasskeyCancelled("cancelled");
  const credentialId = b64encode(new Uint8Array(cred.rawId));

  let prf: Uint8Array;
  try {
    if (cred.getClientExtensionResults().prf?.enabled === false) {
      throw new PasskeyUnavailable("no PRF");
    }
    const atCreate = prfFirst(cred);
    if (atCreate) {
      prf = atCreate;
    } else {
      if (opts.confirm) await opts.confirm();
      prf = await prfFromGet(new Uint8Array(cred.rawId), rpId, prfSalt);
    }
  } catch (e) {
    if (e instanceof PasskeyUnavailable) forgetCredential(credentialId, rpId);
    if (e instanceof PasskeyCancelled) e.provider = providerOf(cred);
    throw e;
  }

  const wrap = wrapKeyFromPrf(prf, emailHash);
  prf.fill(0);
  const entries: Record<string, string> = {};
  for (const [k, v] of keks) entries[k] = b64encode(v);
  const plain = new TextEncoder().encode(JSON.stringify({ v: 1, keks: entries }));
  const blob = sealWithKey(wrap, plain);
  wrap.fill(0);
  plain.fill(0);

  const previous = passkeyFor(emailHash);
  const record: PasskeyRecord = {
    v: 1,
    emailHash,
    credentialId,
    rpId,
    prfSalt: b64encode(prfSalt),
    blob,
    createdAt: new Date().toISOString(),
    provider: providerOf(cred),
  };
  // Replace only this owner's copy: another account on this phone keeps its own.
  writeRecords([...readRecords().filter((r) => r.emailHash !== emailHash), record]);
  if (previous && previous.credentialId !== credentialId) forgetCredential(previous.credentialId, previous.rpId);
}

/**
 * Face ID, then the password keys it unlocks, keyed by `kekCacheKey`.
 * The caller wipes every key when done.
 */
export async function openPasskey(emailHash: string): Promise<Map<string, Uint8Array>> {
  const r = passkeyFor(emailHash);
  if (!r) throw new PasskeyUnavailable("not set up");
  let prf: Uint8Array;
  try {
    prf = await prfFromGet(plainBytes(b64decode(r.credentialId)), r.rpId, plainBytes(b64decode(r.prfSalt)));
  } catch (e) {
    if (e instanceof PasskeyCancelled) e.provider = r.provider;
    throw e;
  }
  const wrap = wrapKeyFromPrf(prf, emailHash);
  prf.fill(0);
  let plain: Uint8Array;
  try {
    plain = openWithKey(wrap, r.blob);
  } catch {
    // Not this passkey's copy (replaced in another tab, or tampered with).
    throw new PasskeyUnavailable("copy does not open");
  } finally {
    wrap.fill(0);
  }
  try {
    const parsed = JSON.parse(new TextDecoder().decode(plain)) as { v: number; keks: Record<string, string> };
    return new Map(Object.entries(parsed.keks).map(([k, v]) => [k, b64decode(v)]));
  } finally {
    plain.fill(0);
  }
}

/** Turn Face ID off on this device for one owner. Other accounts on this
 *  phone keep theirs. The password is unaffected. */
export function disablePasskey(emailHash: string): void {
  const records = readRecords();
  const r = records.find((x) => x.emailHash === emailHash);
  if (!r) return;
  try {
    writeRecords(records.filter((x) => x !== r));
  } catch {
    /* ignore */
  }
  forgetCredential(r.credentialId, r.rpId);
}
