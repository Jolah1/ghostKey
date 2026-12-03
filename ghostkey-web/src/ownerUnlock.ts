/**
 * Open the owner's sealed key with whatever the owner just used: the
 * password (Argon2id, as always) or Face ID / fingerprint (the password
 * key out of this device's passkey copy, see crypto/passkey.ts). Either
 * way the result is the same, so Send, refresh, upgrade and lock a goal
 * don't care which.
 */
import type { SealedBlobsView } from "./api";
import { kekCacheKey, PasskeyMissingKey } from "./crypto/passkey";
import { openWithKey, unsealOwnerKeepKek, type UnsealedOwner } from "./crypto/sealing";

export type OwnerSecret =
  | { kind: "password"; password: string }
  /** Face ID, already asked for: started at the tap, because Safari only
   *  allows the prompt straight after one (see FaceIdChoice). */
  | { kind: "passkey"; keks: Promise<Map<string, Uint8Array>> };

type Blobs = Pick<
  SealedBlobsView,
  | "password_salt_b64"
  | "password_kdf_mem_kib"
  | "password_kdf_iters"
  | "owner_xprv_ct_b64"
  | "owner_xprv_nonce_b64"
  | "owner_token_ct_b64"
  | "owner_token_nonce_b64"
>;

/** Like `unsealOwnerKeepKek`: the caller wipes `kek`. */
export async function openOwnerKeepKek(
  secret: OwnerSecret,
  blobs: Blobs,
  onProgress?: (pct: number) => void,
): Promise<UnsealedOwner & { kek: Uint8Array }> {
  const ownerXprvBlob = { v: 1 as const, ct: blobs.owner_xprv_ct_b64, nonce: blobs.owner_xprv_nonce_b64 };
  const ownerTokenBlob = { v: 1 as const, ct: blobs.owner_token_ct_b64, nonce: blobs.owner_token_nonce_b64 };
  if (secret.kind === "password") {
    return unsealOwnerKeepKek({
      password: secret.password,
      passwordSalt: blobs.password_salt_b64,
      memKiB: blobs.password_kdf_mem_kib,
      iters: blobs.password_kdf_iters,
      ownerXprvBlob,
      ownerTokenBlob,
      onProgress,
    });
  }
  const keks = await secret.keks;
  const wanted = keks.get(
    kekCacheKey(blobs.password_salt_b64, blobs.password_kdf_mem_kib, blobs.password_kdf_iters),
  );
  const kek = wanted ? new Uint8Array(wanted) : null;
  for (const k of keks.values()) k.fill(0);
  if (!kek) throw new PasskeyMissingKey("no key for this vault");
  try {
    const dec = new TextDecoder();
    return {
      ownerXprv: dec.decode(openWithKey(kek, ownerXprvBlob)),
      ownerToken: dec.decode(openWithKey(kek, ownerTokenBlob)),
      kek,
    };
  } catch (e) {
    kek.fill(0);
    throw e;
  }
}

export async function openOwner(
  secret: OwnerSecret,
  blobs: Blobs,
  onProgress?: (pct: number) => void,
): Promise<UnsealedOwner> {
  const { kek, ...out } = await openOwnerKeepKek(secret, blobs, onProgress);
  kek.fill(0);
  return out;
}
