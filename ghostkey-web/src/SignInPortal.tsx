/**
 * Sign-in portal — email + password unlock from any device.
 *
 * Replaces the legacy `CheckinPortal` (which required the user to know
 * the vault UUID and only worked on the device where the vault was
 * created). The lookup-by-id path lives on as `CheckinPortal` at
 * #/checkin-legacy for users with vaults created before the password
 * flow shipped.
 *
 * Flow:
 *
 *   1. User types their email.
 *   2. Browser computes `hashEmailForLookup(email)` — SHA-256 over the
 *      lowercased, NFKC-normalised value. We POST the *hash*, never
 *      the plaintext email, so the server's index never sees raw
 *      addresses (`/recovery/request`). The response is uniform.
 *   3. If a password vault exists, the server emails a 15-minute,
 *      single-use link to the encrypted owner contact.
 *   4. Redeeming the link atomically returns matching summaries and
 *      password-wrapped blobs; replay and expiry both fail closed.
 *   5. `unsealOwner()` runs Argon2id on the user's password with the
 *      stored salt + params; if the resulting KEK opens both the
 *      owner_xprv blob and the owner_token blob, we have full
 *      credentials.
 *   6. We persist a VaultMeta in localStorage with the recovered
 *      owner_token so the dashboard works on this device, mark the
 *      vault as active, and navigate to /dashboard.
 *
 * Failure modes called out by name in the UI:
 *
 *   - Wrong password → `unsealOwner` throws on the auth-tag check.
 *     We catch and show "Wrong password" (not "decryption failed" —
 *     that's noise to a non-cryptographer).
 *   - Expired/already-used recovery link → request a fresh email.
 *   - The post-create owner-token re-seal call failed silently during
 *     setup, so the owner-token ciphertext on the server is still the
 *     placeholder. Unsealing the placeholder gives us the literal
 *     string `ghostkey-placeholder-owner-token-v1`; we detect this
 *     and tell the user to do one check-in from the original device.
 */
import { checkInAfterSignIn } from "./checkin";
import { useEffect, useRef, useState } from "react";
import {
  Button,
  Field,
  InlineAlert,
} from "./ui";
import {
  ApiError,
  api,
  type FoundVault,
  type OwnerRecoveryBundle,
  type SealedBlobsView,
} from "./api";
import {
  b64decode,
  deriveOwnerKek,
  hashEmailForLookup,
  openWithKey,
  sealWithKey,
  unsealOwnerKeepKek,
} from "./crypto/sealing";
import { accountLabels, maskEmail } from "./accountLabel";
import {
  getAllVaultMetas,
  getKnownAccounts,
  getTrustedVaultId,
  getVaultMeta,
  knownAccountFor,
  markJustSignedIn,
  getVaultOwnerToken,
  saveVaultMeta,
  saveVaultCredentialLock,
  setActiveVaultId,
  unlockVaultCredentials,
  type LockedOwnerToken,
} from "./vaultStore";
import type { Route } from "./App";
import {
  enablePasskey,
  hidePasskeyOffer,
  kekCacheKey,
  openPasskey,
  passkeyFor,
  passkeySupported,
  PasskeyMissingKey,
  shouldOfferPasskey,
} from "./crypto/passkey";
import { isIphoneChrome, passkeyErrorMessage, passkeyNeedsPassword } from "./unlockErrors";

const PLACEHOLDER_OWNER_TOKEN = "ghostkey-placeholder-owner-token-v1";

/** The sealed blobs don't carry the heir's name, but the vault label
 *  does ("Ada's share" / "Ada's inheritance"). Pull the name back out
 *  so cross-device sign-in shows the real name, not a placeholder. */
function heirNameFromLabel(label: string | null): string {
  const m = label?.match(/^(.+?)'s (?:share|inheritance)$/i);
  return m ? m[1] : "Heir";
}

interface Props {
  onNavigate: (r: Route) => void;
  recoveryToken?: string;
  /** Unlock an existing trusted-device credential without sending email. */
  localUnlock?: boolean;
  /** True only when the app auto-locked after inactivity (changes the
   *  heading). The explicit "Sign in" route leaves this false. */
  timedOut?: boolean;
  onUnlock?: () => void;
}

type Phase =
  | { kind: "idle" }
  | { kind: "looking" }
  | { kind: "sent" }
  | { kind: "exchanging" }
  | { kind: "ready" }
  | { kind: "unsealing"; vaultId: string; progress: number }
  /** Signed in with the password: offer Face ID for next time. */
  | { kind: "offer-passkey"; enabling: boolean; confirm?: boolean }
  | { kind: "done" };

export function SignInPortal({
  onNavigate,
  recoveryToken,
  localUnlock = false,
  timedOut = false,
  onUnlock,
}: Props) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  // Mistyped passwords are the #1 sign-in failure, and the field hides
  // every character. A show toggle costs nothing and rescues most of
  // them (Bitcoin UX principle: password UX is money UX).
  const [showPassword, setShowPassword] = useState(false);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [error, setError] = useState<string | null>(null);
  const [bundles, setBundles] = useState<OwnerRecoveryBundle[]>([]);
  const [recoveredEmail, setRecoveredEmail] = useState("");
  // The 6-digit code from the sign-in email. An app added to the home
  // screen can't open the email's link (it opens in the browser), so the
  // code brings the same sign-in here. The password is still needed.
  const [code, setCode] = useState("");
  const [codeOpened, setCodeOpened] = useState(false);
  const viaEmail = Boolean(recoveryToken) || codeOpened;
  const codeDigits = code.replace(/\D/g, "");
  const exchangeStarted = useRef(false);
  // Escape hatch from the local password form to the email-link flow,
  // for a different email or a different vault. The link is another way
  // to sign in, never a password reset — the password does the actual
  // unlocking in both flows and cannot be recovered by anyone.
  const [useEmailLink, setUseEmailLink] = useState(false);
  // Not getActiveVaultId(): the pointer can be dropped while this device
  // still holds usable credentials, and reading it made a known device ask
  // for an email link as though it were new.
  // Every account this phone can open, the last one used first. Two
  // accounts on one phone both show, and either opens without an email.
  const accounts = localUnlock ? getKnownAccounts() : [];
  const [chosenEmail, setChosenEmail] = useState<string | null>(null);
  const chosen =
    (chosenEmail ? accounts.find((a) => a.email === chosenEmail) : null) ?? accounts[0] ?? null;
  const localVaultId = localUnlock ? (chosen?.vaultId ?? getTrustedVaultId()) : null;
  const localMeta = localVaultId ? getVaultMeta(localVaultId) : null;
  const localLock = localMeta?.ownerTokenLock ?? null;
  // A vault set up before the trusted-device lock shipped has no encrypted
  // blob yet, only a live owner token in local storage. We can still unlock it
  // locally by fetching its sealed bundle with that token (see the seeding
  // step in unlockTrustedDevice), so offer the password path for it too.
  const localOwnerToken = localVaultId ? getVaultOwnerToken(localVaultId) : null;
  const trustedUnlock = Boolean(
    localUnlock && localVaultId && (localLock || localOwnerToken) && !useEmailLink,
  );
  // The owner email is already stored in plain text with the vault meta
  // on this device, so asking the user to retype it adds no protection.
  // Show it and ask only for the password.
  const storedEmail = trustedUnlock ? (localMeta?.owner.address ?? "") : "";
  const storedEmailHash = storedEmail ? hashEmailForLookup(storedEmail) : null;
  // Face ID is on for this owner on this device: it's the way in, with
  // the password one tap away.
  const [usePasswordHere, setUsePasswordHere] = useState(false);
  // Face ID failed on this page: choosing the password then offers to
  // set Face ID up again.
  const [faceIdFailed, setFaceIdFailed] = useState(false);
  // The password was used because Face ID didn't work: once it opens,
  // offer to set Face ID up again, replacing this phone's old copy.
  const redoFaceId = useRef(false);
  const faceIdUnlock =
    trustedUnlock && !usePasswordHere && Boolean(passkeyFor(storedEmailHash));
  // The password keys from a password sign-in, held only while the
  // "Use Face ID next time?" offer is on screen. Wiped either way.
  const offerKeks = useRef<Map<string, Uint8Array> | null>(null);
  // Whose keys those are. Set after an email sign-in, where there's no
  // stored account yet; a password sign-in uses the stored one.
  const [offerEmailHash, setOfferEmailHash] = useState<string | null>(null);
  // Some phones (Safari) need a second Face ID to finish, and only
  // straight after a tap: this resolves from the "Confirm" tap.
  const confirmTap = useRef<(() => void) | null>(null);
  // Face ID has started by itself for this account (once per account).
  const autoFaceId = useRef(false);
  useEffect(
    () => () => {
      for (const k of offerKeks.current?.values() ?? []) k.fill(0);
      offerKeks.current = null;
    },
    [],
  );

  function finishTrustedUnlock() {
    for (const k of offerKeks.current?.values() ?? []) k.fill(0);
    offerKeks.current = null;
    setPhase({ kind: "done" });
    onUnlock?.();
    if (viaEmail) onNavigate("dashboard");
  }

  /**
   * The end of an email-link or code sign-in. This app or browser is new
   * to the owner, so offer Face ID with the password keys just derived,
   * as a password sign-in does. Without this the installed app never got
   * Face ID. `keks` are wiped here or by the offer.
   */
  function finishEmailSignIn(keks: Map<string, Uint8Array>, emailHash: string) {
    markJustSignedIn();
    // Signing in with your password counts as a check-in.
    void checkInAfterSignIn();
    if (keks.size > 0 && shouldOfferPasskey(emailHash)) {
      offerKeks.current = keks;
      setOfferEmailHash(emailHash);
      setPhase({ kind: "offer-passkey", enabling: false });
      return;
    }
    for (const k of keks.values()) k.fill(0);
    setPhase({ kind: "done" });
    onUnlock?.();
    onNavigate("dashboard");
  }

  /** Pick another account this phone knows. Its Face ID starts by itself. */
  function chooseAccount(address: string) {
    setChosenEmail(address);
    setUseEmailLink(false);
    setUsePasswordHere(false);
    setFaceIdFailed(false);
    redoFaceId.current = false;
    setPassword("");
    setError(null);
    setPhase({ kind: "idle" });
    autoFaceId.current = false;
  }

  async function turnOnFaceId() {
    const keks = offerKeks.current;
    const emailHash = offerEmailHash ?? storedEmailHash;
    if (!keks || !emailHash) {
      finishTrustedUnlock();
      return;
    }
    setError(null);
    setPhase({ kind: "offer-passkey", enabling: true });
    try {
      await enablePasskey(keks, emailHash, {
        confirm: () =>
          new Promise<void>((resolve) => {
            confirmTap.current = resolve;
            setPhase({ kind: "offer-passkey", enabling: false, confirm: true });
          }),
      });
      finishTrustedUnlock();
    } catch (e) {
      setError(passkeyErrorMessage(e) ?? "Face ID couldn't be turned on. Try again, or tap Not now.");
      setPhase({ kind: "offer-passkey", enabling: false });
    }
  }

  useEffect(() => {
    if (!recoveryToken || exchangeStarted.current) return;
    exchangeStarted.current = true;
    setPhase({ kind: "exchanging" });
    void api
      .exchangeOwnerRecovery(recoveryToken)
      .then((result) => {
        setRecoveredEmail(result.owner_email);
        setBundles(result.vaults);
        setPhase({ kind: "ready" });
      })
      .catch((e) => {
        setError(
          e instanceof ApiError && e.status === 404
            ? "This sign-in link has expired or was already used. Request a new one."
            : e instanceof ApiError
              ? e.message
              : String(e),
        );
        setPhase({ kind: "idle" });
      });
  }, [recoveryToken]);

  function reset() {
    setError(null);
  }

  async function lookUp() {
    reset();
    if (!email.trim()) {
      setError("Enter your email.");
      return;
    }
    if (!/^.+@.+\..+$/.test(email.trim())) {
      setError("That email looks off. Double-check it.");
      return;
    }
    // This phone already knows that account: open it here, no email.
    const known = localUnlock ? knownAccountFor(email) : null;
    if (known) {
      chooseAccount(known.email);
      return;
    }
    setPhase({ kind: "looking" });
    try {
      const hash = hashEmailForLookup(email);
      await api.requestOwnerRecovery(hash);
      setPhase({ kind: "sent" });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
      setPhase({ kind: "idle" });
    }
  }

  async function enterCode() {
    reset();
    if (codeDigits.length !== 6) {
      setError("The code is 6 digits.");
      return;
    }
    setPhase({ kind: "exchanging" });
    try {
      const result = await api.exchangeOwnerRecoveryCode(hashEmailForLookup(email), codeDigits);
      setRecoveredEmail(result.owner_email);
      setBundles(result.vaults);
      setCodeOpened(true);
      setPhase({ kind: "ready" });
    } catch (e) {
      setError(
        e instanceof ApiError && e.status === 404
          ? "That code didn't work. Check the email and try again."
          : e instanceof ApiError
            ? e.message
            : String(e),
      );
      setPhase({ kind: "sent" });
    }
  }

  async function recover() {
    if (!password) {
      setError("Enter your password.");
      return;
    }
    if (bundles.length === 1) {
      await openVault(bundles[0].vault, bundles[0].sealed_blobs);
    } else if (bundles.length > 1) {
      await openGroup(bundles);
    } else {
      setError("No password-enabled vaults were found for this recovery link.");
    }
  }

  async function unlockTrustedDevice(how: "password" | "passkey" = "password") {
    if (how === "password" && !password) {
      setError("Enter your password.");
      return;
    }
    if (!localVaultId || !storedEmail) {
      setError("This browser no longer has its trusted-device credential.");
      return;
    }

    setError(null);
    setPhase({ kind: "unsealing", vaultId: localVaultId, progress: 0 });
    // Face ID: the password keys come out of this device's passkey copy,
    // so there's no Argon2 run. Wiped in the finally below.
    let passkeyKeks: Map<string, Uint8Array> | null = null;
    try {
      const emailHash = hashEmailForLookup(storedEmail);
      if (how === "passkey") passkeyKeks = await openPasskey(emailHash);

      // Vaults created before the trusted-device lock shipped hold a usable
      // owner token but no encrypted blob. Seed one from the server bundle so
      // the same password opens them, and so the live token can move off disk
      // on the next lock. Only a vault whose stored owner email matches the
      // active vault's is seeded; the password itself is still proven below
      // by opening the blob.
      for (const meta of getAllVaultMetas()) {
        if (meta.ownerTokenLock) continue;
        const ownerToken = getVaultOwnerToken(meta.id);
        if (
          !ownerToken ||
          hashEmailForLookup(meta.owner.address) !== emailHash
        ) {
          continue;
        }
        try {
          const blobs = await api.getSealedBlobs(meta.id, ownerToken);
          saveVaultCredentialLock(meta.id, {
            passwordSalt: blobs.password_salt_b64,
            memKiB: blobs.password_kdf_mem_kib,
            iters: blobs.password_kdf_iters,
            ownerTokenBlob: {
              v: 1,
              ct: blobs.owner_token_ct_b64,
              nonce: blobs.owner_token_nonce_b64,
            },
            ownerEmailHash: emailHash,
          });
        } catch {
          // A legacy/non-password vault or an offline server. Leave it as-is;
          // the check below surfaces a clear error.
        }
      }

      const activeLock = getVaultMeta(localVaultId)?.ownerTokenLock;
      if (!activeLock || activeLock.ownerEmailHash !== emailHash) {
        throw new Error("wrong-email");
      }
      // Locking covers every password vault on this device (see App's
      // lockIfPasswordVault), so unlocking must match: one password
      // opens everything sealed under this owner email, not just the
      // active vault's group. Otherwise switching to another heir or
      // vault right after signing in asks for the password again.
      // The active vault goes first so a wrong password fails fast.
      const matching = getAllVaultMetas()
        .filter((meta) => meta.ownerTokenLock?.ownerEmailHash === emailHash)
        .sort((a, b) =>
          a.id === localVaultId ? -1 : b.id === localVaultId ? 1 : 0,
        );
      const tokens: Record<string, string> = {};
      // Sibling vaults sealed in one setup run share one salt and KDF
      // params, so one Argon2 derivation opens all of them. Cache the
      // derived key per (salt, params): a multi-heir group costs one
      // slow derivation instead of one per heir.
      const keks = new Map<string, Uint8Array>();
      const kekFor = async (lock: LockedOwnerToken, index: number) => {
        const cacheKey = kekCacheKey(lock.passwordSalt, lock.memKiB, lock.iters);
        const cached = keks.get(cacheKey);
        if (cached) return cached;
        if (passkeyKeks) {
          const fromPasskey = passkeyKeks.get(cacheKey);
          if (!fromPasskey) throw new PasskeyMissingKey("no key for this vault");
          const copy = new Uint8Array(fromPasskey);
          keks.set(cacheKey, copy);
          return copy;
        }
        const kek = await deriveOwnerKek(
          password,
          b64decode(lock.passwordSalt),
          {
            memKiB: lock.memKiB,
            iters: lock.iters,
            onProgress: (progress) =>
              setPhase({
                kind: "unsealing",
                vaultId: localVaultId,
                progress: Math.round(
                  ((index + progress) / matching.length) * 100,
                ),
              }),
          },
        );
        keks.set(cacheKey, kek);
        return kek;
      };
      try {
        for (let index = 0; index < matching.length; index++) {
          const meta = matching[index];
          const lock = meta.ownerTokenLock!;
          let decryptedToken: string;
          try {
            decryptedToken = new TextDecoder().decode(
              openWithKey(await kekFor(lock, index), lock.ownerTokenBlob),
            );
          } catch (e) {
            // Only the active vault's blob proves the typed password. A
            // sibling sealed under a different password stays locked and
            // can be opened later with its own password.
            if (meta.id === localVaultId) throw e;
            continue;
          }
          const liveToken = getVaultOwnerToken(meta.id);
          if (decryptedToken === PLACEHOLDER_OWNER_TOKEN && !liveToken) {
            // The setup-time re-seal never landed for this vault and its
            // live token is already gone, so this blob holds nothing
            // usable. Leave the vault locked rather than storing a
            // placeholder that guarantees 401s on every call.
            continue;
          }
          if (liveToken && decryptedToken !== liveToken) {
            // Some early setups left the server's valid password ciphertext
            // wrapping a placeholder token. The password has been proven by
            // opening it, so repair that ciphertext with the still-live token
            // before removing the only usable copy from local storage.
            const repaired = sealWithKey(
              await kekFor(lock, index),
              new TextEncoder().encode(liveToken),
            );
            await api.sealOwnerToken(meta.id, liveToken, {
              owner_token_ct_b64: repaired.ct,
              owner_token_nonce_b64: repaired.nonce,
            });
            saveVaultCredentialLock(meta.id, {
              ...lock,
              ownerTokenBlob: repaired,
              validated: true,
            });
            tokens[meta.id] = liveToken;
            continue;
          }
          tokens[meta.id] = decryptedToken;
        }
        // Keep copies for the Face ID offer, before the keys are wiped.
        const offer =
          shouldOfferPasskey(emailHash) || (redoFaceId.current && passkeySupported());
        if (how === "password" && offer && tokens[localVaultId]) {
          offerKeks.current = new Map([...keks].map(([k, v]) => [k, new Uint8Array(v)]));
        }
      } finally {
        for (const kek of keks.values()) kek.fill(0);
      }
      if (!tokens[localVaultId] || !unlockVaultCredentials(tokens)) {
        throw new Error("The saved credential could not be restored.");
      }
      // Open the account that was picked, not whichever was used last.
      setActiveVaultId(localVaultId);
      markJustSignedIn();
      // Signing in, with the password or Face ID, counts as a check-in.
      void checkInAfterSignIn();
      if (offerKeks.current) {
        setPhase({ kind: "offer-passkey", enabling: false });
        return;
      }
      setPhase({ kind: "done" });
      onUnlock?.();
    } catch (e) {
      for (const k of offerKeks.current?.values() ?? []) k.fill(0);
      offerKeks.current = null;
      const passkeyMessage = passkeyErrorMessage(e);
      if (passkeyMessage) {
        // Face ID can't work here at all: the password is the way in,
        // and Face ID is offered again once it opens.
        if (passkeyNeedsPassword(e)) {
          setUsePasswordHere(true);
          redoFaceId.current = true;
        } else {
          setFaceIdFailed(true);
        }
        setError(passkeyMessage);
        setPhase({ kind: "idle" });
        return;
      }
      const message = e instanceof Error ? e.message : String(e);
      // The email is the stored one, so a mismatch means the saved
      // credential itself is off, not a typo. Point at the email link.
      if (message === "wrong-email") {
        setError(
          "The saved sign-in on this device doesn't match this vault. " +
            "Use the email link below instead.",
        );
      } else {
        const wrongPassword = /poly1305|tag|invalid|decryp/i.test(message);
        setError(wrongPassword ? "Wrong password. Try again." : message);
      }
      setPhase({ kind: "idle" });
    } finally {
      for (const k of passkeyKeks?.values() ?? []) k.fill(0);
    }
  }

  // Face ID starts by itself when the page opens (Safari allows it
  // without a tap since iOS 17.4). Once: after a cancel, "Sign in" tries
  // again. A page opened in the background waits until it's on screen.
  // Chrome on an iPhone turns down a start without a tap, so there it
  // waits for "Sign in".
  useEffect(() => {
    if (!faceIdUnlock || autoFaceId.current || isIphoneChrome()) return;
    const go = () => {
      if (autoFaceId.current || document.visibilityState !== "visible") return;
      autoFaceId.current = true;
      void unlockTrustedDevice("passkey");
    };
    go();
    document.addEventListener("visibilitychange", go);
    return () => document.removeEventListener("visibilitychange", go);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [faceIdUnlock, storedEmailHash]);

  async function openVault(v: FoundVault, blobs: SealedBlobsView) {
    setPhase({ kind: "unsealing", vaultId: v.id, progress: 0 });
    setError(null);

    try {
      const { kek, ...out } = await unsealOwnerKeepKek({
        password,
        passwordSalt: blobs.password_salt_b64,
        memKiB: blobs.password_kdf_mem_kib,
        iters: blobs.password_kdf_iters,
        ownerXprvBlob: {
          v: 1,
          ct: blobs.owner_xprv_ct_b64,
          nonce: blobs.owner_xprv_nonce_b64,
        },
        ownerTokenBlob: {
          v: 1,
          ct: blobs.owner_token_ct_b64,
          nonce: blobs.owner_token_nonce_b64,
        },
        onProgress: (p) =>
          setPhase({
            kind: "unsealing",
            vaultId: v.id,
            progress: Math.round(p * 100),
          }),
      });

      if (out.ownerToken === PLACEHOLDER_OWNER_TOKEN) {
        kek.fill(0);
        // Setup completed but the post-create re-seal call failed.
        // The user can fix this by checking in once from the device
        // where they originally set up the vault — that browser still
        // has the real owner_token in localStorage and the next
        // check-in will keep that working.
        setError(
          "We can open your vault but the sign-in credentials aren't " +
            "ready yet for this device. Check in once from the device " +
            "you used to set up the vault, then try again here.",
        );
        setPhase({ kind: "idle" });
        return;
      }

      // Land everything we need in localStorage so the dashboard
      // works exactly like it does on the original device. We keep
      // the heir's local-only fields (name, etc.) empty here — the
      // sealed blobs don't carry them. The dashboard tolerates that
      // gracefully (it shows "—" for unknown values).
      saveVaultMeta({
        id: v.id,
        label: v.label ?? "Your vault",
        owner: { address: recoveredEmail || email.trim() },
        heir: { name: heirNameFromLabel(v.label), email: "", address: "" },
        createdAt: v.created_at,
        ownerToken: out.ownerToken,
        ownerTokenLock: {
          passwordSalt: blobs.password_salt_b64,
          memKiB: blobs.password_kdf_mem_kib,
          iters: blobs.password_kdf_iters,
          ownerTokenBlob: {
            v: 1,
            ct: blobs.owner_token_ct_b64,
            nonce: blobs.owner_token_nonce_b64,
          },
          ownerEmailHash: hashEmailForLookup(recoveredEmail || email),
          validated: true,
        },
      });
      setActiveVaultId(v.id);
      finishEmailSignIn(
        new Map([
          [kekCacheKey(blobs.password_salt_b64, blobs.password_kdf_mem_kib, blobs.password_kdf_iters), kek],
        ]),
        hashEmailForLookup(recoveredEmail || email),
      );
    } catch (e) {
      // @noble/ciphers throws a generic Error on a bad auth tag.
      // We don't differentiate further — wrong password is by far
      // the most common cause.
      const msg = e instanceof Error ? e.message : String(e);
      const isAuthTagFail = /poly1305|tag|invalid|decryp/i.test(msg);
      setError(
        isAuthTagFail
          ? "Wrong password. Try again."
          : msg,
      );
      setPhase({ kind: "idle" });
    }
  }

  /**
   * Recover every vault in an owner's heir group and persist them under
   * one shared group id so this device renders them as a single vault
   * (matching the setup device). All siblings share the owner password,
   * so we unseal each in turn; a failure on the first is almost
   * certainly a wrong password and aborts before anything is written.
   *
   * Cost: one Argon2id unwrap per heir. We show aggregate progress
   * across the group so a multi-heir owner sees steady movement rather
   * than a bar that restarts N times.
   */
  async function openGroup(recoveryBundles: OwnerRecoveryBundle[]) {
    setError(null);
    const groupId = crypto.randomUUID();
    let firstId: string | null = null;
    let firstLiveId: string | null = null;
    // Password keys by derivation, for the Face ID offer at the end.
    const keks = new Map<string, Uint8Array>();

    // Oldest share first. The owner asked to land on the heir they set up
    // first, and "first" has to mean creation order, not whatever order
    // the server happened to return the bundles in. This also fixes the
    // order the metas are written in, which is the order the rest of the
    // app reads them back.
    const ordered = [...recoveryBundles].sort((a, b) => {
      const byDate = a.vault.created_at.localeCompare(b.vault.created_at);
      return byDate !== 0 ? byDate : a.vault.id.localeCompare(b.vault.id);
    });

    // Locked goals hang off the owner's main savings, not the heir group.
    const mainId =
      ordered.find((b) => !b.vault.locked_until && b.vault.status !== "claimed")?.vault.id ??
      ordered.find((b) => !b.vault.locked_until)?.vault.id ??
      null;

    for (let i = 0; i < ordered.length; i++) {
      const { vault: v, sealed_blobs: blobs } = ordered[i];
      const lockedGoal =
        v.locked_until && v.heir_unlock_at && mainId
          ? { parentId: mainId, title: v.label ?? "Locked goal", until: v.locked_until, heirAt: v.heir_unlock_at }
          : undefined;
      setPhase({ kind: "unsealing", vaultId: v.id, progress: 0 });

      try {
        // Shares set up together share one password key: derive it once.
        const cacheKey = kekCacheKey(
          blobs.password_salt_b64,
          blobs.password_kdf_mem_kib,
          blobs.password_kdf_iters,
        );
        const cached = keks.get(cacheKey);
        const ownerTokenBlob = {
          v: 1 as const,
          ct: blobs.owner_token_ct_b64,
          nonce: blobs.owner_token_nonce_b64,
        };
        const out = cached
          ? { ownerToken: new TextDecoder().decode(openWithKey(cached, ownerTokenBlob)) }
          : await unsealOwnerKeepKek({
          password,
          passwordSalt: blobs.password_salt_b64,
          memKiB: blobs.password_kdf_mem_kib,
          iters: blobs.password_kdf_iters,
          ownerXprvBlob: {
            v: 1,
            ct: blobs.owner_xprv_ct_b64,
            nonce: blobs.owner_xprv_nonce_b64,
          },
          ownerTokenBlob: {
            v: 1,
            ct: blobs.owner_token_ct_b64,
            nonce: blobs.owner_token_nonce_b64,
          },
          onProgress: (p) =>
            setPhase({
              kind: "unsealing",
              vaultId: v.id,
              progress: Math.round(((i + p) / ordered.length) * 100),
            }),
        });
        if ("kek" in out) keks.set(cacheKey, out.kek);

        // A placeholder owner_token means setup's re-seal never landed
        // for this sibling. We still add it to the group so it's visible,
        // but without a token its mutations will need a check-in from the
        // original device first. `undefined` (not the placeholder string)
        // keeps the dashboard's "no credential" handling intact.
        const ownerToken =
          out.ownerToken === PLACEHOLDER_OWNER_TOKEN
            ? undefined
            : out.ownerToken;

        saveVaultMeta({
          id: v.id,
          label: v.label ?? "Your vault",
          owner: { address: recoveredEmail || email.trim() },
          heir: lockedGoal
            ? { name: "", email: "", address: "" }
            : { name: heirNameFromLabel(v.label), email: "", address: "" },
          createdAt: v.created_at,
          ownerToken,
          ownerTokenLock: ownerToken
            ? {
                passwordSalt: blobs.password_salt_b64,
                memKiB: blobs.password_kdf_mem_kib,
                iters: blobs.password_kdf_iters,
                ownerTokenBlob: {
                  v: 1,
                  ct: blobs.owner_token_ct_b64,
                  nonce: blobs.owner_token_nonce_b64,
                },
                ownerEmailHash: hashEmailForLookup(recoveredEmail || email),
                validated: true,
              }
            : undefined,
          ...(lockedGoal ? { locked: lockedGoal } : { groupId }),
        });
        if (lockedGoal) continue;
        if (!firstId) firstId = v.id;
        // Prefer a share the owner can still act on. Landing on a claimed
        // one just because it came first reads as "my heir claimed my
        // Bitcoin" to someone who came here to manage a different heir.
        // With the sort above this is now the oldest share still active.
        if (!firstLiveId && v.status !== "claimed") firstLiveId = v.id;
      } catch (e) {
        for (const k of keks.values()) k.fill(0);
        const msg = e instanceof Error ? e.message : String(e);
        const isAuthTagFail = /poly1305|tag|invalid|decryp/i.test(msg);
        setError(isAuthTagFail ? "Wrong password. Try again." : msg);
        setPhase({ kind: "idle" });
        return;
      }
    }

    if (!firstId) {
      for (const k of keks.values()) k.fill(0);
      setError(
        "This vault was set up before cross-device sign-in shipped. " +
          "Check in from the device you used originally.",
      );
      setPhase({ kind: "idle" });
      return;
    }
    setActiveVaultId(firstLiveId ?? firstId);
    finishEmailSignIn(keks, hashEmailForLookup(recoveredEmail || email));
  }

  if (phase.kind === "offer-passkey") {
    return (
      <main className="bg-app fade-in">
        <div className="mx-auto max-w-md px-5 py-12 md:py-16">
          <header>
            <h1 className="m-0 font-display text-[32px] font-extrabold leading-[1.1] tracking-[-0.02em] text-[var(--text)]">
              {phase.confirm
                ? "One more time"
                : passkeyFor(offerEmailHash ?? storedEmailHash)
                ? "Set up Face ID again?"
                : "Use Face ID next time?"}
            </h1>
            <p className="m-0 mt-2.5 text-[17px] leading-normal text-muted">
              {phase.confirm ? "Tap Confirm to finish." : "Sign in and send with Face ID."}
            </p>
          </header>
          <div className="mt-10">
            {error ? (
              <div className="mb-4">
                <InlineAlert tone="alarm">{error}</InlineAlert>
              </div>
            ) : null}
            <Button
              type="button"
              size="lg"
              className="w-full"
              loading={phase.enabling}
              onClick={() => {
                if (phase.confirm && confirmTap.current) {
                  // Resolving here keeps the second prompt inside this tap.
                  const go = confirmTap.current;
                  confirmTap.current = null;
                  setPhase({ kind: "offer-passkey", enabling: true, confirm: true });
                  go();
                  return;
                }
                void turnOnFaceId();
              }}
            >
              {phase.confirm ? "Confirm" : "Turn on"}
            </Button>
            {!phase.enabling ? (
              <button
                type="button"
                className="mt-5 block w-full text-center text-sm font-medium text-muted underline-offset-2 hover:text-[var(--text)] hover:underline"
                onClick={() => {
                  confirmTap.current = null;
                  hidePasskeyOffer();
                  finishTrustedUnlock();
                }}
              >
                Not now
              </button>
            ) : null}
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="bg-app fade-in">
      <div className="mx-auto max-w-md px-5 py-12 md:py-16">
        <header>
          <h1 className="m-0 font-display text-[32px] font-extrabold leading-[1.1] tracking-[-0.02em] text-[var(--text)]">
            {trustedUnlock
              ? timedOut
                ? "Session timed out"
                : "Welcome back"
              : "Open your savings on this device"}
          </h1>
          <p className="m-0 mt-2.5 text-[17px] leading-normal text-muted">
            {faceIdUnlock
              ? accounts.length > 1
                ? "Signing in is your check-in."
                : `Signing in is your check-in. Face ID for ${maskEmail(storedEmail)}.`
              : trustedUnlock
              ? accounts.length > 1
                ? "Signing in is your check-in."
                : `Signing in is your check-in. Enter the password for ${maskEmail(storedEmail)}.`
              : viaEmail
              ? "Enter the password you chose at setup."
              : "We'll email you a one-time sign-in link."}
          </p>
        </header>

        {trustedUnlock && accounts.length > 1 ? (
          <AccountList
            labels={accountLabels(accounts.map((a) => a.email))}
            selected={accounts.indexOf(chosen!)}
            disabled={phase.kind !== "idle"}
            onPick={(i) => {
              if (accounts[i] !== chosen) chooseAccount(accounts[i].email);
            }}
          />
        ) : null}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void (trustedUnlock
              ? unlockTrustedDevice()
              : viaEmail
                ? recover()
                : phase.kind === "sent"
                  ? enterCode()
                  : lookUp());
          }}
          className="mt-10"
        >
          {!viaEmail && !trustedUnlock ? (
            <Field label="Email">
              <input
                type="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  reset();
                }}
                placeholder="you@example.com"
                autoComplete="username"
                inputMode="email"
                className="input"
                disabled={phase.kind === "looking" || phase.kind === "sent"}
              />
            </Field>
          ) : null}

          {(viaEmail || trustedUnlock) && !faceIdUnlock ? <Field label="Password">
            <div className="relative">
              <input
                type={showPassword ? "text" : "password"}
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  reset();
                }}
                autoComplete="current-password"
                className="input pr-16"
                disabled={phase.kind !== "ready" && phase.kind !== "idle"}
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                className="absolute inset-y-0 right-3 text-xs font-medium text-muted hover:text-[var(--text)]"
                aria-pressed={showPassword}
              >
                {showPassword ? "Hide" : "Show"}
              </button>
            </div>
            <button
              type="button"
              onClick={() => onNavigate("help")}
              className="mt-2 text-sm font-semibold text-[var(--accent-text)] underline underline-offset-2"
            >
              Forgot your password?
            </button>
          </Field> : null}

          {phase.kind === "sent" ? (
            <div className="mt-4">
              <InlineAlert tone="ok">
                If that address belongs to a password-enabled vault, a
                15-minute sign-in link is on its way. Check spam too.
              </InlineAlert>
              <div className="mt-6">
                <Field label="Or enter the code from the email" htmlFor="signin-code">
                  <input
                    id="signin-code"
                    value={code}
                    onChange={(e) => {
                      setCode(e.target.value);
                      reset();
                    }}
                    placeholder="123 456"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={9}
                    className="input tracking-[0.2em]"
                    data-testid="signin-code"
                  />
                </Field>
              </div>
            </div>
          ) : null}

          {phase.kind === "exchanging" ? (
            <p className="mt-4 text-sm text-muted">
              {recoveryToken ? "Checking your one-time link…" : "Checking your code…"}
            </p>
          ) : null}

          {phase.kind === "unsealing" ? (
            <div className="mt-4">
              <p className="text-sm text-muted">
                Signing you in… {phase.progress}%
              </p>
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded bg-[var(--surface-2)]">
                <div
                  className="h-full bg-[var(--accent)] transition-[width] duration-200"
                  style={{ width: `${Math.max(5, phase.progress)}%` }}
                />
              </div>
            </div>
          ) : null}

          {phase.kind === "done" ? (
            <p className="mt-4 text-sm text-muted" role="status" aria-live="polite">
              Opening your vault…
            </p>
          ) : null}

          {error ? (
            <div className="mt-4">
              <InlineAlert tone="alarm">{error}</InlineAlert>
              {recoveryToken && bundles.length === 0 ? (
                <button
                  type="button"
                  className="mt-3 text-xs underline text-muted hover:text-[var(--text)]"
                  onClick={() => onNavigate("checkin")}
                >
                  Request a new sign-in link
                </button>
              ) : null}
            </div>
          ) : null}

          {faceIdUnlock ? (
            <div className="mt-6">
              <Button
                type="button"
                size="lg"
                className="w-full"
                loading={phase.kind === "unsealing" || phase.kind === "done"}
                onClick={() => void unlockTrustedDevice("passkey")}
              >
                Sign in
              </Button>
              {phase.kind === "idle" ? (
                <button
                  type="button"
                  data-testid="use-password"
                  className="mt-5 block w-full text-center text-sm font-medium text-muted underline-offset-2 hover:text-[var(--text)] hover:underline"
                  onClick={() => {
                    setUsePasswordHere(true);
                    // Offer to set Face ID up again only if it failed here.
                    redoFaceId.current = faceIdFailed;
                    setError(null);
                  }}
                >
                  Use password
                </button>
              ) : null}
            </div>
          ) : (
            <div className="mt-6">
              <Button
                type="submit"
                size="lg"
                loading={
                  phase.kind === "looking" ||
                  phase.kind === "exchanging" ||
                  phase.kind === "unsealing" ||
                  phase.kind === "done"
                }
                disabled={
                  phase.kind === "looking" ||
                  (phase.kind === "sent" && codeDigits.length !== 6) ||
                  phase.kind === "exchanging" ||
                  phase.kind === "unsealing" ||
                  phase.kind === "done" ||
                  (viaEmail && bundles.length === 0)
                }
              >
                {viaEmail || trustedUnlock
                  ? "Unlock vault"
                  : phase.kind === "sent"
                    ? "Continue"
                    : "Email me a sign-in link"}
              </Button>
            </div>
          )}
        </form>


        {trustedUnlock ? (
          <div className="mt-10 border-t border-app pt-6 text-center text-xs text-muted">
            Not you, or another vault?{" "}
            <button
              type="button"
              className="underline hover:text-[var(--text)]"
              onClick={() => {
                setUseEmailLink(true);
                setError(null);
                setPassword("");
              }}
            >
              Use a different email
            </button>
          </div>
        ) : (
          <div className="mt-10 border-t border-app pt-6 text-center text-xs text-muted">
            {useEmailLink ? (
              <>
                Have your password?{" "}
                <button
                  type="button"
                  className="underline hover:text-[var(--text)]"
                  onClick={() => {
                    setUseEmailLink(false);
                    setError(null);
                  }}
                >
                  Unlock with it here
                </button>
              </>
            ) : (
              <>
                New here?{" "}
                <button
                  type="button"
                  className="font-semibold text-[var(--accent-text)] underline underline-offset-2"
                  onClick={() => onNavigate("setup")}
                >
                  Start saving
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </main>
  );
}

/** The accounts this phone knows. Tapping one opens it here, no email. */
function AccountList({
  labels,
  selected,
  disabled,
  onPick,
}: {
  labels: string[];
  selected: number;
  disabled: boolean;
  onPick: (index: number) => void;
}) {
  return (
    <div role="radiogroup" aria-label="Account" className="mt-8 grid gap-2" data-testid="accounts">
      {labels.map((label, i) => {
        const on = i === selected;
        return (
          <button
            key={label}
            type="button"
            role="radio"
            aria-checked={on}
            disabled={disabled && !on}
            onClick={() => onPick(i)}
            className={`flex min-h-14 w-full items-center justify-between rounded-xl border px-4 text-left text-base font-semibold transition-colors ${
              on
                ? "border-[var(--accent)] bg-surface text-[var(--text)]"
                : "border-app text-muted hover:text-[var(--text)]"
            }`}
          >
            <span className="truncate">{label}</span>
            {on ? (
              <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-[var(--accent-text)]">
                <path d="M5 12l5 5 9-10" />
              </svg>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
