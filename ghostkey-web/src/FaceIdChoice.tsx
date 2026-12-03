/**
 * The "confirm it's you" step, where Face ID is on: one big Face ID
 * button, with the password one tap away. Where Face ID isn't set up on
 * this device it renders the page's own password form unchanged.
 */
import { useState, type ReactNode } from "react";
import { openPasskey, passkeyFor } from "./crypto/passkey";
import { hashEmailForLookup } from "./crypto/sealing";
import { getVaultMeta } from "./vaultStore";
import { Button } from "./ui";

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
  onFaceId,
  children,
}: {
  vaultId: string | null | undefined;
  busy: boolean;
  /** Button text while working (the page's own progress words). */
  busyLabel?: string;
  error: string | null;
  /** Gets the Face ID result, already started inside the tap. */
  onFaceId: (keks: Promise<Map<string, Uint8Array>>) => void;
  /** The page's password form. */
  children: ReactNode;
}) {
  const emailHash = ownerEmailHash(vaultId);
  const ready = Boolean(passkeyFor(emailHash));
  const [usePassword, setUsePassword] = useState(false);
  if (!ready || !emailHash) return <>{children}</>;
  if (usePassword) {
    return (
      <>
        {children}
        {!busy ? (
          <button
            type="button"
            onClick={() => setUsePassword(false)}
            className="mt-5 block w-full text-center text-sm font-medium text-accent underline-offset-2 hover:underline"
          >
            Use Face ID or fingerprint instead
          </button>
        ) : null}
      </>
    );
  }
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
        onClick={() => {
          // Ask now, inside the tap (Safari refuses a prompt that comes
          // after a network wait). The page awaits the result.
          const keks = openPasskey(emailHash);
          keks.catch(() => undefined); // the page reports the failure
          onFaceId(keks);
        }}
        className="h-14 w-full text-[17px]"
      >
        {busy && busyLabel ? busyLabel : "Use Face ID or fingerprint"}
      </Button>
      {!busy ? (
        <button
          type="button"
          onClick={() => setUsePassword(true)}
          className="mt-5 block w-full text-center text-sm font-medium text-accent underline-offset-2 hover:underline"
        >
          Use password instead
        </button>
      ) : null}
    </div>
  );
}
