/**
 * The "confirm it's you" step, where Face ID is on: Face ID starts by
 * itself, and one short button tries again. "Use password" under it
 * shows the page's password form instead; the form also shows when
 * Face ID can't work at all on this phone (`needPassword`), so nobody is
 * locked out mid-task.
 * Where Face ID isn't set up, the page's own password form shows as is.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { openPasskey, passkeyFor } from "./crypto/passkey";
import { hashEmailForLookup } from "./crypto/sealing";
import { getVaultMeta } from "./vaultStore";
import { Button } from "./ui";
import { isIphoneChrome } from "./unlockErrors";

/** The owner-email hash a vault's passkey copy is filed under. */
export function ownerEmailHash(vaultId: string | null | undefined): string | null {
  const address = vaultId ? getVaultMeta(vaultId)?.owner.address?.trim() : "";
  return address ? hashEmailForLookup(address) : null;
}

export function FaceIdChoice({
  vaultId,
  busy,
  busyLabel,
  error,
  label = "Unlock",
  needPassword = false,
  onFaceId,
  onUsePassword,
  children,
}: {
  vaultId: string | null | undefined;
  busy: boolean;
  /** Button text while working (the page's own progress words). */
  busyLabel?: string;
  error: string | null;
  /** The button's one word or two: what Face ID does here. */
  label?: string;
  /** Face ID can't open this on this phone: show the password form. */
  needPassword?: boolean;
  /** Gets the Face ID result, already started (on open, or in the tap). */
  onFaceId: (keks: Promise<Map<string, Uint8Array>>) => void;
  /** The owner chose the password after Face ID failed. */
  onUsePassword?: () => void;
  /** The page's password form. */
  children: ReactNode;
}) {
  const emailHash = ownerEmailHash(vaultId);
  const [usePassword, setUsePassword] = useState(false);
  const ready = Boolean(passkeyFor(emailHash)) && !needPassword && !usePassword;
  const started = useRef(false);

  const start = () => {
    if (!emailHash) return;
    const keks = openPasskey(emailHash);
    keks.catch(() => undefined); // the page reports the failure
    onFaceId(keks);
  };

  // Start Face ID as soon as this step opens. Safari allows it without a
  // tap since iOS 17.4, and Face ID here needs iOS 18.4 anyway. Once only:
  // after a cancel, the button tries again. Chrome on an iPhone turns down
  // a start without a tap, so there it waits for the button.
  useEffect(() => {
    if (!ready || started.current || isIphoneChrome()) return;
    started.current = true;
    start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  if (!ready || !emailHash) return <>{children}</>;
  return (
    <div>
      {error ? (
        <p className="mb-4 text-sm text-alarm" role="alert">
          {error}
        </p>
      ) : null}
      <Button
        type="button"
        loading={busy}
        data-testid="faceid-go"
        // A retry starts inside the tap, which Safari prefers.
        onClick={start}
        className="h-14 w-full text-[17px]"
      >
        {busy && busyLabel ? busyLabel : label}
      </Button>
      {!busy ? (
        <button
          type="button"
          data-testid="faceid-use-password"
          className="mt-5 block w-full text-center text-sm font-medium text-muted underline-offset-2 hover:text-[var(--text)] hover:underline"
          onClick={() => {
            setUsePassword(true);
            onUsePassword?.();
          }}
        >
          Use password
        </button>
      ) : null}
    </div>
  );
}
