import type { VaultView } from "./api";

/**
 * Which heir warning, if any, the dashboard should show (#327).
 *
 * `unreachable` always shows: something we sent the heir bounced or was
 * marked as spam, and the owner is the only person who can fix it.
 * `unconfirmed` is a gentler nudge to send a practice claim, since that
 * is the one thing that proves the address works. It stays hidden once
 * a practice is out, so an owner who did the right thing isn't nagged
 * while the delivery report comes back.
 *
 * Neither shows once a claim is underway. The link has already gone
 * out, and fixing the address then would not send it again, so the card
 * would reassure the owner about something it can't fix.
 */
export function heirReachNotice(
  vault: Pick<VaultView, "status" | "heir_reachability" | "drill_started_at"> | null,
): "unreachable" | "unconfirmed" | null {
  if (!vault) return null;
  if (
    vault.status === "claimed" ||
    vault.status === "claiming" ||
    vault.status === "timelock_started"
  ) {
    return null;
  }
  if (vault.heir_reachability === "unreachable") return "unreachable";
  if (vault.heir_reachability === "unconfirmed" && !vault.drill_started_at) {
    return "unconfirmed";
  }
  return null;
}
