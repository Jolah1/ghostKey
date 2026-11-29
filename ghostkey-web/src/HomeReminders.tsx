/**
 * Home's reminders: one short row each, only while it applies. "×" hides
 * a reminder for a week; if it still applies after that, it comes back.
 * Urgent states (a missed check-in, a freeze) are not reminders: they
 * have their own banners and can't be dismissed.
 */
import { useState } from "react";
import type { Route } from "./App";
import { api, type VaultView } from "./api";
import { heirReachNotice } from "./heirReach";

const WEEK_MS = 7 * 86_400_000;
const key = (vaultId: string, kind: string) => `gk:reminderHidden:${vaultId}:${kind}`;

/** Hidden by "×" less than a week ago. */
export function reminderHidden(vaultId: string, kind: string, now: number = Date.now()): boolean {
  try {
    const at = Number(localStorage.getItem(key(vaultId, kind)) ?? 0);
    return at > 0 && now - at < WEEK_MS;
  } catch {
    return false;
  }
}

interface Reminder {
  kind: string;
  title: string;
  line: string;
  tone: "warn" | "calm";
  action: () => void;
}

export function HomeReminders({
  vault,
  ownerToken,
  heirName,
  onNavigate,
}: {
  vault: VaultView;
  ownerToken: string | null;
  heirName: string | null;
  onNavigate: (r: Route) => void;
}) {
  const [, rerender] = useState(0);
  const [resent, setResent] = useState(false);
  const who = heirName?.trim() || "your heir";

  const all: Reminder[] = [];
  if (vault.owner_contact_verified === false) {
    all.push({
      kind: "confirm-email",
      title: resent ? "Link sent. Check your email" : "Confirm your email",
      line: "So your reminders reach you. Tap to send the link again.",
      tone: "warn",
      action: () => {
        if (!ownerToken) return;
        api
          .resendVerification(vault.id, ownerToken)
          .then(() => setResent(true))
          .catch(() => {});
      },
    });
  }
  const reach = heirReachNotice(vault);
  if (reach === "unreachable") {
    all.push({
      kind: "heir-unreachable",
      title: `We can't reach ${who}`,
      line: "Check the email you saved for them.",
      tone: "warn",
      action: () => onNavigate("heir-contact"),
    });
  } else if (reach === "unconfirmed") {
    all.push({
      kind: "heir-unconfirmed",
      title: `Check ${who} can be reached`,
      line: "Send a practice claim.",
      tone: "calm",
      action: () => onNavigate("practice"),
    });
  }
  if (vault.heir_code_state === "upgrade") {
    all.push({
      kind: "heir-code-upgrade",
      title: `Make ${who}'s access private`,
      line: "Switch to a five-word heir code.",
      tone: "warn",
      action: () => onNavigate("tools"),
    });
  } else if (vault.heir_code_state === "unshared") {
    all.push({
      kind: "heir-code-unshared",
      title: `Give ${who} their heir code`,
      line: "They need it to claim.",
      tone: "warn",
      action: () => onNavigate("tools"),
    });
  }
  if (vault.refresh_due) {
    all.push({
      kind: "refresh",
      title: "Keep your savings protected",
      line: "A deposit's lock ends soon. Refresh it.",
      tone: "warn",
      action: () => onNavigate("protect"),
    });
  }
  if (vault.upgrade_available) {
    all.push({
      kind: "upgrade",
      title: "Move to the new vault format",
      line: "Other wallets can open it.",
      tone: "calm",
      action: () => onNavigate("upgrade"),
    });
  }
  const shown = all.filter((r) => !reminderHidden(vault.id, r.kind));
  if (shown.length === 0) return null;

  return (
    <ul className="m-0 mt-5 flex list-none flex-col gap-2 p-0" aria-label="Reminders" data-testid="reminders">
      {shown.map((r) => (
        <li
          key={r.kind}
          data-testid={`reminder-${r.kind}`}
          className={`flex items-center gap-1 rounded-[18px] border ${
            r.tone === "warn"
              ? "border-[color-mix(in_srgb,var(--warning)_45%,transparent)] bg-[color-mix(in_srgb,var(--warning)_10%,transparent)]"
              : "border-app bg-surface"
          }`}
        >
          <button type="button" onClick={r.action} className="flex min-h-14 min-w-0 flex-1 flex-col px-4 py-3 text-left">
            <span className="text-[15px] font-semibold text-[var(--text)]">{r.title}</span>
            <span className="text-sm text-[var(--text-body)]">{r.line}</span>
          </button>
          <button
            type="button"
            aria-label={`Hide "${r.title}" for a week`}
            onClick={() => {
              try {
                localStorage.setItem(key(vault.id, r.kind), String(Date.now()));
              } catch {
                /* storage blocked: it just stays */
              }
              rerender((n) => n + 1);
            }}
            className="mr-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-lg text-muted hover:bg-[var(--surface-2)]"
          >
            ×
          </button>
        </li>
      ))}
    </ul>
  );
}
