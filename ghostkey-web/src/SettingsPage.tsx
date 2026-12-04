/**
 * Settings: how you sign in on this phone, and closing the vault.
 *
 * One task per screen: the list, then Face ID, or closing. Switching
 * between Face ID and the password lives here, not on the sign-in page.
 */
import { useEffect, useRef, useState } from "react";
import type { Route } from "./App";
import { ApiError, api } from "./api";
import { closeBlock, sharesTotal, takeOpenClose, type CloseBlock, type ShareState } from "./closeVault";
import { kekCacheKey, disablePasskey, enablePasskey, passkeyFor, passkeySupported } from "./crypto/passkey";
import { b64decode, deriveOwnerKek, hashEmailForLookup, openWithKey } from "./crypto/sealing";
import { PageShell } from "./PageShell";
import { Button, Field, InlineAlert } from "./ui";
import { formatAmount, useUnit } from "./units";
import { passkeyErrorMessage } from "./unlockErrors";
import { useActiveVault } from "./useActiveVault";
import { OwnerNameForm } from "./OwnerNameForm";
import {
  getAllVaultMetas,
  getKnownAccounts,
  getVaultOwnerToken,
  getVaultsByGroup,
  hasLockedVaultCredential,
  lockAllCredentials,
  removeVaultMeta,
  setActiveVaultId,
  type VaultMeta,
} from "./vaultStore";

type Step = "list" | "name" | "faceid" | "close" | "closed";

const TITLES: Record<Step, string> = {
  list: "Settings",
  name: "Your name",
  faceid: "Face ID",
  close: "Close this vault",
  closed: "Vault closed",
};

function Row({ label, value, onClick, testId }: { label: string; value?: string; onClick: () => void; testId: string }) {
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      className="flex min-h-14 w-full items-center justify-between border-b border-app px-1 text-left text-base text-[var(--text)] hover:bg-surface"
    >
      <span className="font-semibold">{label}</span>
      <span className="flex items-center gap-2 text-sm text-muted">
        {value}
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M9 6l6 6-6 6" />
        </svg>
      </span>
    </button>
  );
}

export function SettingsPage({ onNavigate }: { onNavigate: (r: Route) => void }) {
  const { activeId, meta, loading } = useActiveVault();
  const [step, setStep] = useState<Step>(() => (takeOpenClose() ? "close" : "list"));
  const emailHash = meta ? hashEmailForLookup(meta.owner.address) : null;
  const [faceIdOn, setFaceIdOn] = useState(() => Boolean(passkeyFor(emailHash)));
  useEffect(() => setFaceIdOn(Boolean(passkeyFor(emailHash))), [emailHash]);
  // Your name as your heirs know you: undefined while loading.
  const [ownerName, setOwnerName] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    if (!activeId) return;
    const token = getVaultOwnerToken(activeId);
    if (!token) return;
    let alive = true;
    api
      .getVaultHeir(activeId, token)
      .then((h) => alive && setOwnerName(h.from_name ?? null))
      .catch(() => alive && setOwnerName(null));
    return () => {
      alive = false;
    };
  }, [activeId]);

  if (step === "closed") {
    return (
      <PageShell title={TITLES.closed} onNavigate={onNavigate} onBack={() => onNavigate("landing")}>
        <p className="m-0 text-base text-[var(--text-body)]">You can start a new vault with the same email.</p>
        <Button className="mt-8 w-full" size="lg" onClick={() => onNavigate("setup")}>
          Start a new vault
        </Button>
      </PageShell>
    );
  }

  if (loading && !meta) {
    return (
      <PageShell title={TITLES.list} onNavigate={onNavigate}>
        <p className="text-sm text-muted">Loading…</p>
      </PageShell>
    );
  }
  if (!activeId || !meta || !emailHash) {
    return (
      <PageShell title={TITLES.list} onNavigate={onNavigate}>
        <p className="text-sm text-muted">Sign in to see this.</p>
      </PageShell>
    );
  }

  const back = () => setStep("list");
  if (step === "name") {
    return (
      <PageShell title={TITLES.name} onNavigate={onNavigate} onBack={back} backLabel="Back to settings">
        <OwnerNameForm
          initial={ownerName ?? ""}
          ownerEmail={meta.owner.address}
          onSaved={(n) => {
            setOwnerName(n || null);
            back();
          }}
        />
      </PageShell>
    );
  }
  if (step === "faceid") {
    return (
      <PageShell title={TITLES.faceid} onNavigate={onNavigate} onBack={back} backLabel="Back to settings">
        <FaceIdSetting meta={meta} emailHash={emailHash} on={faceIdOn} onChange={setFaceIdOn} />
      </PageShell>
    );
  }
  if (step === "close") {
    return (
      <PageShell title={TITLES.close} onNavigate={onNavigate} onBack={back} backLabel="Back to settings">
        <CloseVault meta={meta} onNavigate={onNavigate} onClosed={() => setStep("closed")} />
      </PageShell>
    );
  }

  return (
    <PageShell title={TITLES.list} onNavigate={onNavigate}>
      <div className="border-t border-app">
        <Row
          label="Your name"
          value={ownerName === undefined ? "" : ownerName || "Not set"}
          onClick={() => setStep("name")}
          testId="settings-name"
        />
        {passkeySupported() ? (
          <Row label="Face ID" value={faceIdOn ? "On" : "Off"} onClick={() => setStep("faceid")} testId="settings-faceid" />
        ) : null}
        {getKnownAccounts().length > 1 ? (
          <Row label="Switch account" onClick={switchAccount} testId="settings-switch" />
        ) : null}
        <Row label="Close this vault" onClick={() => setStep("close")} testId="settings-close" />
      </div>
    </PageShell>
  );
}

/** Sign out every account on this phone and open the sign-in screen,
 *  which lists them all, with the next account picked (with two, the
 *  other one), so its Face ID starts and not this one's. A reload so the
 *  app reads the locked state. */
function switchAccount() {
  const [, next] = getKnownAccounts();
  lockAllCredentials();
  if (next) setActiveVaultId(next.vaultId);
  window.location.hash = "#/checkin";
  window.location.reload();
}

/* --------------------------------- Face ID -------------------------------- */

/**
 * Turning Face ID on needs the password once: it proves the password on
 * this phone's locked copy, then seals the password keys under the new
 * passkey. "Turn on" is its own tap after the slow password step, so the
 * Face ID prompt starts straight from a tap, which Safari prefers.
 */
function FaceIdSetting({
  meta,
  emailHash,
  on,
  onChange,
}: {
  meta: VaultMeta;
  emailHash: string;
  on: boolean;
  onChange: (on: boolean) => void;
}) {
  const [password, setPassword] = useState("");
  const [phase, setPhase] = useState<"idle" | "checking" | "ready" | "enabling" | "confirm">("idle");
  const [pct, setPct] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const keks = useRef<Map<string, Uint8Array> | null>(null);
  const confirmTap = useRef<(() => void) | null>(null);

  const wipe = () => {
    for (const k of keks.current?.values() ?? []) k.fill(0);
    keks.current = null;
  };
  useEffect(() => wipe, []);

  if (on) {
    return (
      <>
        <p className="m-0 text-base text-[var(--text-body)]">On for this phone. You sign in and send with Face ID.</p>
        <Button
          className="mt-8 w-full"
          size="lg"
          variant="ghost"
          data-testid="faceid-off"
          onClick={() => {
            disablePasskey(emailHash);
            setPhase("idle");
            setError(null);
            onChange(false);
          }}
        >
          Use my password instead
        </Button>
      </>
    );
  }

  async function check() {
    setError(null);
    if (!password) {
      setError("Enter your password.");
      return;
    }
    const lock = meta.ownerTokenLock;
    if (!lock) {
      setError("Sign in with your password first, then turn this on.");
      return;
    }
    setPhase("checking");
    wipe();
    const found = new Map<string, Uint8Array>();
    try {
      // Every vault this owner has on this phone, the open one first: its
      // copy proves the password. Siblings sealed under another password
      // are skipped; that password still opens them.
      const mine = getAllVaultMetas()
        .filter((m) => m.ownerTokenLock?.ownerEmailHash === emailHash)
        .sort((a, b) => (a.id === meta.id ? -1 : b.id === meta.id ? 1 : 0));
      for (const m of mine) {
        const l = m.ownerTokenLock!;
        const key = kekCacheKey(l.passwordSalt, l.memKiB, l.iters);
        if (found.has(key)) continue;
        const kek = await deriveOwnerKek(password, b64decode(l.passwordSalt), {
          memKiB: l.memKiB,
          iters: l.iters,
          onProgress: (p) => setPct(Math.round(p * 100)),
        });
        try {
          openWithKey(kek, l.ownerTokenBlob);
          found.set(key, kek);
        } catch (e) {
          kek.fill(0);
          if (m.id === meta.id) throw e;
        }
      }
      keks.current = found;
      setPassword("");
      setPhase("ready");
    } catch {
      for (const k of found.values()) k.fill(0);
      setPhase("idle");
      setError("That password didn't work. Check it and try again.");
    }
  }

  async function turnOn() {
    const k = keks.current;
    if (!k) return;
    setError(null);
    setPhase("enabling");
    try {
      await enablePasskey(k, emailHash, {
        confirm: () =>
          new Promise<void>((resolve) => {
            confirmTap.current = resolve;
            setPhase("confirm");
          }),
      });
      wipe();
      setPhase("idle");
      onChange(true);
    } catch (e) {
      setPhase("ready");
      setError(passkeyErrorMessage(e) ?? "Face ID couldn't be turned on. Try again.");
    }
  }

  if (phase === "ready" || phase === "enabling" || phase === "confirm") {
    return (
      <>
        {error ? (
          <div className="mb-4">
            <InlineAlert tone="alarm">{error}</InlineAlert>
          </div>
        ) : null}
        <Button
          className="w-full"
          size="lg"
          data-testid="faceid-on"
          loading={phase === "enabling"}
          onClick={() => {
            if (phase === "confirm" && confirmTap.current) {
              // Resolving inside this tap keeps the second prompt allowed.
              const go = confirmTap.current;
              confirmTap.current = null;
              setPhase("enabling");
              go();
              return;
            }
            void turnOn();
          }}
        >
          {phase === "confirm" ? "Confirm" : "Turn on Face ID"}
        </Button>
      </>
    );
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void check();
      }}
    >
      <p className="m-0 mb-6 text-base text-[var(--text-body)]">Off. Enter your password to turn it on.</p>
      <Field label="Password" htmlFor="settings-password" error={error}>
        <input
          id="settings-password"
          type="password"
          className="input w-full"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="current-password"
        />
      </Field>
      <Button type="submit" className="w-full" size="lg" disabled={phase === "checking"}>
        {phase === "checking" ? `Checking… ${pct}%` : "Continue"}
      </Button>
    </form>
  );
}

/* ---------------------------------- Close --------------------------------- */

function CloseVault({
  meta,
  onNavigate,
  onClosed,
}: {
  meta: VaultMeta;
  onNavigate: (r: Route) => void;
  onClosed: () => void;
}) {
  const unit = useUnit();
  const shares = meta.groupId ? getVaultsByGroup(meta.groupId) : [meta];
  const ids = (shares.length > 0 ? shares : [meta]).map((m) => m.id);
  const [states, setStates] = useState<ShareState[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void Promise.all(
      ids.map(async (id): Promise<ShareState> => {
        const token = getVaultOwnerToken(id);
        const [view, balance] = await Promise.all([
          token ? api.getVault(id, token).catch(() => null) : Promise.resolve(null),
          api.getVaultBalance(id).catch(() => null),
        ]);
        return { status: view?.status, totalSat: balance ? balance.total_sat : null };
      }),
    ).then((s) => {
      if (live) setStates(s);
    });
    return () => {
      live = false;
    };
    // The share list is fixed for this page's life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids.join(",")]);

  async function close() {
    setError(null);
    const missing = ids.filter((id) => !getVaultOwnerToken(id));
    if (missing.length > 0) {
      setError("Sign in again first, then close the vault.");
      return;
    }
    setBusy(true);
    for (const id of ids) {
      try {
        await api.deleteVault(id, getVaultOwnerToken(id)!);
      } catch (e) {
        // Already gone is fine. Anything else stops here, and the
        // server's reason (money still in it, a claim underway) shows.
        if (!(e instanceof ApiError && e.status === 404)) {
          setBusy(false);
          setError(e instanceof ApiError ? e.message : "Something went wrong. Try again.");
          return;
        }
      }
      removeVaultMeta(id);
    }
    setBusy(false);
    const elsewhere = getAllVaultMetas();
    // Nothing of this account is left on the phone: neither is its Face ID.
    const ownerHash = hashEmailForLookup(meta.owner.address);
    if (!elsewhere.some((m) => hashEmailForLookup(m.owner.address) === ownerHash)) {
      disablePasskey(ownerHash);
    }
    if (elsewhere.length > 0) {
      setActiveVaultId(elsewhere[0].id);
      if (hasLockedVaultCredential(elsewhere[0].id)) {
        // Another account's vault, still signed out: show its sign-in.
        window.location.hash = "#/checkin";
        window.location.reload();
        return;
      }
      onNavigate("dashboard");
      return;
    }
    onClosed();
  }

  if (!states) return <p className="text-sm text-muted">Checking your vault…</p>;

  const block: CloseBlock = closeBlock(states);
  if (block === "money") {
    return (
      <>
        <p className="m-0 text-base text-[var(--text-body)]" data-testid="close-blocked">
          Your vault still holds {formatAmount(sharesTotal(states), unit)}. Send it to another wallet first, then you can close it.
        </p>
        <Button className="mt-8 w-full" size="lg" onClick={() => onNavigate("send")}>
          Send
        </Button>
      </>
    );
  }
  if (block === "claim") {
    return (
      <p className="m-0 text-base text-[var(--text-body)]" data-testid="close-blocked">
        An heir's claim is underway and your vault still holds {formatAmount(sharesTotal(states), unit)}, so it can't be closed. Check in to stop the claim.
      </p>
    );
  }
  if (block === "unknown") {
    return (
      <p className="m-0 text-base text-[var(--text-body)]" data-testid="close-blocked">
        We couldn't check your vault is empty. Try again in a minute.
      </p>
    );
  }

  return (
    <>
      <ul className="m-0 list-disc space-y-2 pl-5 text-base text-[var(--text-body)]">
        <li>Your vault is empty.</li>
        <li>Closing deletes it from GhostKey, with your heir's access and your messages.</li>
        <li>Don't send money to its old addresses after this.</li>
        <li>This can't be undone.</li>
      </ul>
      {error ? (
        <div className="mt-4">
          <InlineAlert tone="alarm">{error}</InlineAlert>
        </div>
      ) : null}
      <Button className="mt-8 w-full" size="lg" loading={busy} data-testid="close-confirm" onClick={() => void close()}>
        Close vault
      </Button>
    </>
  );
}
