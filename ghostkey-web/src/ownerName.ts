/**
 * The owner's name as their heirs know them ("Mum"). Every message to an
 * heir uses it; without it they say "someone close to you". It's kept
 * per vault on the server, so saving it covers every vault of this
 * account on this device.
 */
import { api } from "./api";
import { getAllVaultMetas, getVaultOwnerToken } from "./vaultStore";

export const OWNER_NAME_MAX = 40;

/** Tidy a typed name: trimmed, one line. */
export function cleanOwnerName(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

/** Save the name on every vault of the account `ownerEmail`. Throws the
 *  first error if none of them took it. */
export async function saveOwnerName(name: string, ownerEmail: string): Promise<void> {
  const mine = getAllVaultMetas().filter(
    (m) =>
      m.owner.address.trim().toLowerCase() === ownerEmail.trim().toLowerCase() &&
      getVaultOwnerToken(m.id),
  );
  if (mine.length === 0) throw new Error("Sign in again first.");
  const results = await Promise.allSettled(
    mine.map((m) => api.setOwnerName(m.id, getVaultOwnerToken(m.id), cleanOwnerName(name))),
  );
  if (results.every((r) => r.status === "rejected")) {
    throw (results[0] as PromiseRejectedResult).reason;
  }
}
