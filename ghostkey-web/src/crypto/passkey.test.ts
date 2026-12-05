import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import {
  aaguidFromAuthData,
  providerFromAaguid,
  disablePasskey,
  enablePasskey,
  hidePasskeyOffer,
  kekCacheKey,
  openPasskey,
  passkeyFor,
  PasskeyCancelled,
  PasskeyMissingKey,
  PasskeyUnavailable,
  shouldOfferPasskey,
} from "./passkey";
import { b64encode, deriveOwnerKek, sealWithKey } from "./sealing";
import { openOwner } from "../ownerUnlock";

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => void values.delete(key),
    setItem: (key, value) => void values.set(key, String(value)),
  };
}

/** A fake platform authenticator: PRF = HMAC(per-passkey secret, input),
 *  like the real hmac-secret. `prfAtCreate` and `prf` switch support. */
function fakeAuthenticator(opts: { prf?: boolean; prfAtCreate?: boolean; failGet?: string } = {}) {
  const secrets = new Map<string, Uint8Array>();
  const calls: { create: CredentialCreationOptions[]; get: CredentialRequestOptions[] } = { create: [], get: [] };
  const prfOn = opts.prf ?? true;
  const result = (rawId: Uint8Array, salt?: BufferSource) => {
    const secret = secrets.get(b64encode(rawId))!;
    const input = salt instanceof ArrayBuffer ? new Uint8Array(salt) : new Uint8Array((salt as Uint8Array).buffer);
    return hmac(sha256, secret, input).buffer;
  };
  const credentials = {
    create: vi.fn(async (o: CredentialCreationOptions) => {
      calls.create.push(o);
      const rawId = crypto.getRandomValues(new Uint8Array(16));
      secrets.set(b64encode(rawId), crypto.getRandomValues(new Uint8Array(32)));
      const salt = o.publicKey!.extensions?.prf?.eval?.first;
      return {
        rawId: rawId.buffer,
        getClientExtensionResults: () =>
          prfOn
            ? { prf: opts.prfAtCreate ? { enabled: true, results: { first: result(rawId, salt) } } : { enabled: true } }
            : { prf: { enabled: false } },
      };
    }),
    get: vi.fn(async (o: CredentialRequestOptions) => {
      calls.get.push(o);
      if (opts.failGet) throw new DOMException("no", opts.failGet);
      const id = o.publicKey!.allowCredentials![0].id as Uint8Array;
      const rawId = new Uint8Array(id);
      const salt = o.publicKey!.extensions?.prf?.eval?.first;
      return {
        rawId: rawId.buffer,
        getClientExtensionResults: () => (prfOn ? { prf: { results: { first: result(rawId, salt) } } } : {}),
      };
    }),
  };
  return { credentials, calls };
}

const EMAIL = "hash-of-owner@example.com";

function install(auth: ReturnType<typeof fakeAuthenticator>) {
  vi.stubGlobal("localStorage", memoryStorage());
  vi.stubGlobal("location", { hostname: "www.ghostkeyapp.com" });
  vi.stubGlobal("PublicKeyCredential", function PublicKeyCredential() {});
  vi.stubGlobal("window", { isSecureContext: true, PublicKeyCredential: globalThis.PublicKeyCredential });
  vi.stubGlobal("navigator", { credentials: auth.credentials });
}

describe("passkey unlock", () => {
  let auth: ReturnType<typeof fakeAuthenticator>;
  beforeEach(() => {
    auth = fakeAuthenticator();
    install(auth);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("turns on, then Face ID gives back exactly the password keys", async () => {
    const k1 = crypto.getRandomValues(new Uint8Array(32));
    const k2 = crypto.getRandomValues(new Uint8Array(32));
    await enablePasskey(new Map([["a:1024:1", k1], ["b:1024:1", k2]]), EMAIL);
    const out = await openPasskey(EMAIL);
    expect(out.get("a:1024:1")).toEqual(k1);
    expect(out.get("b:1024:1")).toEqual(k2);
    // Shared by www and the bare domain, and Face ID is always required.
    expect(auth.calls.create[0].publicKey!.rp.id).toBe("ghostkeyapp.com");
    expect(auth.calls.create[0].publicKey!.authenticatorSelection!.userVerification).toBe("required");
    for (const g of auth.calls.get) expect(g.publicKey!.userVerification).toBe("required");
  });

  it("works when the platform only answers PRF at creation", async () => {
    auth = fakeAuthenticator({ prfAtCreate: true });
    install(auth);
    const k = crypto.getRandomValues(new Uint8Array(32));
    await enablePasskey(new Map([["a:1:1", k]]), EMAIL);
    expect(auth.calls.get).toHaveLength(0); // one Face ID prompt, not two
    expect((await openPasskey(EMAIL)).get("a:1:1")).toEqual(k);
  });

  it("asks for a second tap only when the phone needs a second Face ID", async () => {
    const confirm = vi.fn(async () => {});
    await enablePasskey(new Map([["a:1:1", new Uint8Array(32).fill(1)]]), EMAIL, { confirm });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(auth.calls.get).toHaveLength(1);

    auth = fakeAuthenticator({ prfAtCreate: true });
    install(auth);
    const never = vi.fn(async () => {});
    await enablePasskey(new Map([["a:1:1", new Uint8Array(32).fill(1)]]), EMAIL, { confirm: never });
    expect(never).not.toHaveBeenCalled();
  });

  it("stores only ciphertext: the keys never sit in storage", async () => {
    const k = crypto.getRandomValues(new Uint8Array(32));
    await enablePasskey(new Map([["a:1:1", k]]), EMAIL);
    const raw = localStorage.getItem("gk:passkeyUnlock")!;
    expect(raw).not.toContain(b64encode(k));
    expect(raw).not.toContain("a:1:1");
  });

  it("belongs to one owner: another email gets nothing", async () => {
    await enablePasskey(new Map([["a:1:1", new Uint8Array(32).fill(7)]]), EMAIL);
    expect(passkeyFor(EMAIL)).not.toBeNull();
    expect(passkeyFor("someone-else")).toBeNull();
    await expect(openPasskey("someone-else")).rejects.toBeInstanceOf(PasskeyUnavailable);
  });

  it("a different passkey can't open the copy", async () => {
    await enablePasskey(new Map([["a:1:1", new Uint8Array(32).fill(7)]]), EMAIL);
    // Swap in a stranger's authenticator with the same credential id.
    const stranger = fakeAuthenticator();
    const record = JSON.parse(localStorage.getItem("gk:passkeyUnlock")!);
    install(stranger);
    localStorage.setItem("gk:passkeyUnlock", JSON.stringify(record));
    stranger.credentials.get.mockImplementationOnce(async () => ({
      rawId: new ArrayBuffer(16),
      getClientExtensionResults: () => ({ prf: { results: { first: crypto.getRandomValues(new Uint8Array(32)).buffer } } }),
    }));
    await expect(openPasskey(EMAIL)).rejects.toBeInstanceOf(PasskeyUnavailable);
  });

  it("a device without PRF is told so, and nothing is saved", async () => {
    auth = fakeAuthenticator({ prf: false });
    install(auth);
    await expect(enablePasskey(new Map([["a:1:1", new Uint8Array(32)]]), EMAIL)).rejects.toBeInstanceOf(
      PasskeyUnavailable,
    );
    expect(passkeyFor(EMAIL)).toBeNull();
  });

  it("a cancelled or failed Face ID is reported as such", async () => {
    await enablePasskey(new Map([["a:1:1", new Uint8Array(32)]]), EMAIL);
    auth.credentials.get.mockImplementationOnce(async () => {
      throw new DOMException("cancelled", "NotAllowedError");
    });
    await expect(openPasskey(EMAIL)).rejects.toBeInstanceOf(PasskeyCancelled);
  });

  it("offer: shown once supported, hidden by Not now, gone once on", async () => {
    expect(shouldOfferPasskey(EMAIL)).toBe(true);
    hidePasskeyOffer();
    expect(shouldOfferPasskey(EMAIL)).toBe(false);
    localStorage.clear();
    await enablePasskey(new Map([["a:1:1", new Uint8Array(32)]]), EMAIL);
    expect(shouldOfferPasskey(EMAIL)).toBe(false);
    disablePasskey(EMAIL);
    expect(passkeyFor(EMAIL)).toBeNull();
  });

  it("two accounts on one phone each keep their own Face ID", async () => {
    const OTHER = "other-owner-hash";
    const a = new Uint8Array(32).fill(1);
    const b = new Uint8Array(32).fill(2);
    await enablePasskey(new Map([["a:1:1", a]]), EMAIL);
    await enablePasskey(new Map([["b:1:1", b]]), OTHER);
    expect((await openPasskey(EMAIL)).get("a:1:1")).toEqual(a);
    expect((await openPasskey(OTHER)).get("b:1:1")).toEqual(b);

    // Turning it on again replaces only that account's copy.
    const a2 = new Uint8Array(32).fill(3);
    await enablePasskey(new Map([["a:1:1", a2]]), EMAIL);
    expect((await openPasskey(EMAIL)).get("a:1:1")).toEqual(a2);
    expect((await openPasskey(OTHER)).get("b:1:1")).toEqual(b);

    // Turning it off for one leaves the other on.
    disablePasskey(EMAIL);
    expect(passkeyFor(EMAIL)).toBeNull();
    expect(passkeyFor(OTHER)).not.toBeNull();
    disablePasskey(OTHER);
    expect(localStorage.getItem("gk:passkeyUnlock")).toBeNull();
  });

  it("a phone set up before this keeps its Face ID", async () => {
    const k = new Uint8Array(32).fill(9);
    await enablePasskey(new Map([["a:1:1", k]]), EMAIL);
    // Older builds stored one record, not a list.
    const [record] = JSON.parse(localStorage.getItem("gk:passkeyUnlock")!);
    localStorage.setItem("gk:passkeyUnlock", JSON.stringify(record));
    expect(passkeyFor(EMAIL)).not.toBeNull();
    expect((await openPasskey(EMAIL)).get("a:1:1")).toEqual(k);
    // Adding a second account keeps the first.
    await enablePasskey(new Map([["b:1:1", k]]), "other-owner-hash");
    expect(passkeyFor(EMAIL)).not.toBeNull();
  });

  it("opens the owner key with Face ID, the same as with the password", async () => {
    const salt = new Uint8Array(16).fill(4);
    const saltB64 = b64encode(salt);
    const kek = await deriveOwnerKek("Okra-lantern-harbour-quietly-92", salt, { memKiB: 1024, iters: 1 });
    const xprv = sealWithKey(kek, new TextEncoder().encode("tprv-test"));
    const tok = sealWithKey(kek, new TextEncoder().encode("owner-token"));
    const blobs = {
      password_salt_b64: saltB64,
      password_kdf_mem_kib: 1024,
      password_kdf_iters: 1,
      owner_xprv_ct_b64: xprv.ct,
      owner_xprv_nonce_b64: xprv.nonce,
      owner_token_ct_b64: tok.ct,
      owner_token_nonce_b64: tok.nonce,
    };
    await enablePasskey(new Map([[kekCacheKey(saltB64, 1024, 1), kek]]), EMAIL);
    const viaFace = await openOwner({ kind: "passkey", keks: openPasskey(EMAIL) }, blobs);
    const viaPassword = await openOwner({ kind: "password", password: "Okra-lantern-harbour-quietly-92" }, blobs);
    expect(viaFace).toEqual(viaPassword);
    expect(viaFace.ownerXprv).toBe("tprv-test");
    // A vault sealed under other password settings: Face ID says use the password.
    await expect(
      openOwner({ kind: "passkey", keks: openPasskey(EMAIL) }, { ...blobs, password_kdf_iters: 2 }),
    ).rejects.toBeInstanceOf(PasskeyMissingKey);
  });
});

describe("where a passkey was saved", () => {
  /** Registration authenticator data: RP id hash, flags, sign count, AAGUID. */
  const authData = (aaguid: string) => {
    const hex = aaguid.replace(/-/g, "");
    const id = Uint8Array.from(hex.match(/../g)!.map((h) => parseInt(h, 16)));
    const out = new Uint8Array(32 + 1 + 4 + 16 + 2);
    out.set(id, 37);
    return out;
  };

  it("reads the authenticator id", () => {
    expect(aaguidFromAuthData(authData("ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4"))).toBe(
      "ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4",
    );
    expect(aaguidFromAuthData(new Uint8Array(40))).toBeNull();
  });

  it("knows Chrome's (Google Password Manager) and the iPhone's own", () => {
    expect(providerFromAaguid("ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4")).toBe("google");
    expect(providerFromAaguid("FBFC3007-154E-4ECC-8C0B-6E020557D7BD")).toBe("apple");
    expect(providerFromAaguid("00000000-0000-0000-0000-000000000000")).toBeUndefined();
    expect(providerFromAaguid(null)).toBeUndefined();
  });
});
