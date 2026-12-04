/**
 * When "Close this vault" may go ahead.
 *
 * Closing deletes every share of the vault from GhostKey, and with them
 * the server's copy of the owner's locked key. With money still in the
 * vault, only a recovery kit could reach it, so the vault must be empty.
 * The server checks this on the chain too (`ensure_vault_empty`); this
 * is the same rule up front, so the page can say why before anyone taps.
 *
 * An empty vault can always close, whatever its claim state: there is
 * nothing left for an heir to claim.
 *
 * - `claim`: a share mid-claim still holds money. The heir's link stays.
 * - `money`: a share still holds sats, confirmed or on the way.
 * - `unknown`: a balance couldn't be read, so we don't guess "empty".
 */
export type CloseBlock = "claim" | "money" | "unknown" | null;

export interface ShareState {
  status: string | undefined;
  /** Confirmed plus unconfirmed sats, or null if it couldn't be read. */
  totalSat: number | null;
}

export function claimInFlight(status: string | undefined): boolean {
  return status === "claiming" || status === "timelock_started";
}

export function closeBlock(shares: ShareState[]): CloseBlock {
  const funded = shares.filter((s) => (s.totalSat ?? 0) > 0);
  if (funded.some((s) => claimInFlight(s.status))) return "claim";
  if (funded.length > 0) return "money";
  if (shares.some((s) => s.totalSat === null)) return "unknown";
  return null;
}

/** Every sat still in the vault, across its shares. */
export function sharesTotal(shares: ShareState[]): number {
  return shares.reduce((n, s) => n + (s.totalSat ?? 0), 0);
}

/* Home's "Close vault" button opens Settings straight on this step. */
const OPEN_CLOSE_KEY = "gk:openCloseVault";

export function openCloseNext(): void {
  try {
    sessionStorage.setItem(OPEN_CLOSE_KEY, "1");
  } catch {
    /* Settings just opens on its list */
  }
}

export function takeOpenClose(): boolean {
  try {
    const on = sessionStorage.getItem(OPEN_CLOSE_KEY) === "1";
    sessionStorage.removeItem(OPEN_CLOSE_KEY);
    return on;
  } catch {
    return false;
  }
}
