import { ApiError } from "./api";
import { PasskeyCancelled, PasskeyMissingKey, PasskeyUnavailable } from "./crypto/passkey";

/** Chrome on an iPhone keeps passkeys in Google Password Manager. The
 *  iPhone's sheet leads with a QR code, and the passkey is behind
 *  "More from Chrome". */
export function isIphoneChrome(ua: string = typeof navigator === "undefined" ? "" : navigator.userAgent): boolean {
  return /CriOS\//.test(ua);
}

/** An iPhone or iPad, in any browser or as the installed app. iPadOS
 *  reports itself as a Mac, so a Mac with a touch screen counts too. */
export function isAppleMobile(
  ua: string = typeof navigator === "undefined" ? "" : navigator.userAgent,
  touchPoints: number = typeof navigator === "undefined" ? 0 : navigator.maxTouchPoints ?? 0,
): boolean {
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1);
}

/** Whether a failed Face ID should point at "More from Chrome". On an
 *  iPhone a passkey saved in Chrome (Google Password Manager) sits behind
 *  that button under a QR code, in Chrome and in the installed app alike.
 *  Shown unless the passkey is known to be in the iPhone's own Passwords;
 *  older copies don't say where they were saved. */
export function chromeTipFor(e: PasskeyCancelled, ua?: string, touchPoints?: number): boolean {
  if (!isIphoneChrome(ua) && !isAppleMobile(ua, touchPoints)) return false;
  return e.provider !== "apple";
}

/** Plain words for a Face ID / fingerprint failure, or null if it wasn't one. */
export function passkeyErrorMessage(e: unknown, ua?: string, touchPoints?: number): string | null {
  if (e instanceof PasskeyCancelled) {
    return chromeTipFor(e, ua, touchPoints)
      ? "Face ID didn't go through. If you see a QR code, tap More from Chrome."
      : "Face ID didn't go through. Try again.";
  }
  if (e instanceof PasskeyMissingKey) return "Face ID can't open this. Use your password.";
  if (e instanceof PasskeyUnavailable) return "Face ID isn't working here. Use your password.";
  return null;
}

/** Face ID can't work for this on this phone, so the password must show. */
export function passkeyNeedsPassword(e: unknown): boolean {
  return e instanceof PasskeyMissingKey || e instanceof PasskeyUnavailable;
}

/**
 * Whether a thrown error is AEAD decryption failing, which is the only
 * thing that actually means "wrong password".
 *
 * unsealOwner surfaces the auth-tag check as an opaque error whose text
 * varies by browser, so we match the vocabulary rather than a type. Same
 * heuristic the sign-in portal uses.
 */
export function isUnsealFailure(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return /poly1305|tag|invalid|decryp/i.test(msg);
}

/**
 * What to tell the owner when unlocking with their password failed.
 *
 * Only a failed unseal means the password is wrong. A dropped connection,
 * or a phone running out of memory while deriving the key, used to be
 * reported the same way, which told owners they had lost a password they
 * still had. For those we say so plainly and let them try again.
 */
export function unlockErrorMessage(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  const passkey = passkeyErrorMessage(e);
  if (passkey) return passkey;
  if (isUnsealFailure(e)) {
    return "That password didn't unlock the vault. Check it and try again.";
  }
  return "Something went wrong unlocking your vault. Your password may be fine. Try again in a moment.";
}
