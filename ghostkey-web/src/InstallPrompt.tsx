/**
 * "Add GhostKey to your home screen": a small card when a signed-in person
 * opens the app in a browser tab. Installed, GhostKey opens like an app,
 * and on iPhone Safari won't forget the sign-in after a week away.
 *
 * Android and desktop Chrome/Edge offer an install dialog
 * (`beforeinstallprompt`), so the card has an Install button. iPhone and
 * iPad have no such dialog, so the card says the two taps. Browsers that
 * can't install get no card. "Not now" hides it for two weeks; once
 * installed it never shows.
 */
import { useEffect, useState } from "react";

const HIDDEN_KEY = "gk:installPromptHidden";
const TWO_WEEKS_MS = 14 * 86_400_000;

interface InstallEvent extends Event {
  prompt: () => Promise<void>;
  userChoice?: Promise<{ outcome: "accepted" | "dismissed" }>;
}

// The browser fires this once, early, often before React has mounted, so
// it's caught when this module loads (App imports it up front).
let offer: InstallEvent | null = null;
const listeners = new Set<() => void>();
if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    offer = e as InstallEvent;
    listeners.forEach((f) => f());
  });
  window.addEventListener("appinstalled", () => {
    offer = null;
    listeners.forEach((f) => f());
  });
}

export interface InstallState {
  /** Already running from the home screen. */
  standalone: boolean;
  /** iPhone or iPad. */
  ios: boolean;
  /** The browser offered its install dialog. */
  canPrompt: boolean;
  /** When "Not now" was last tapped, or 0. */
  hiddenAt: number;
  now: number;
}

/** Pure, so it's tested on its own. */
export function shouldPromptInstall(s: InstallState): boolean {
  if (s.standalone) return false;
  if (s.hiddenAt > 0 && s.now - s.hiddenAt < TWO_WEEKS_MS) return false;
  return s.canPrompt || s.ios;
}

function readState(): InstallState {
  const nav = navigator as Navigator & { standalone?: boolean };
  let hiddenAt = 0;
  try {
    hiddenAt = Number(localStorage.getItem(HIDDEN_KEY) ?? 0);
  } catch {
    /* no storage: treat as not hidden */
  }
  return {
    standalone: nav.standalone === true || window.matchMedia?.("(display-mode: standalone)")?.matches === true,
    ios: /iPhone|iPad|iPod/.test(nav.userAgent) || (nav.platform === "MacIntel" && nav.maxTouchPoints > 1),
    canPrompt: offer != null,
    hiddenAt,
    now: Date.now(),
  };
}

export function InstallPrompt() {
  const [state, setState] = useState<InstallState>(() => readState());
  useEffect(() => {
    const update = () => setState(readState());
    listeners.add(update);
    return () => {
      listeners.delete(update);
    };
  }, []);
  if (!shouldPromptInstall(state)) return null;

  const hide = () => {
    try {
      localStorage.setItem(HIDDEN_KEY, String(Date.now()));
    } catch {
      /* ignore */
    }
    setState(readState());
  };

  return (
    <div
      role="dialog"
      aria-labelledby="install-h"
      data-testid="install-prompt"
      className="fixed inset-x-3 bottom-24 z-40 mx-auto max-w-md rounded-[20px] border border-[var(--card-outline)] bg-[var(--bg-elev)] p-4 shadow-2xl"
    >
      <p id="install-h" className="m-0 text-[15px] font-semibold text-[var(--text)]">
        Add GhostKey to your home screen
      </p>
      {!state.canPrompt ? (
        <p className="m-0 mt-1 text-sm text-[var(--text-body)]">Tap Share, then Add to Home Screen.</p>
      ) : null}
      <div className="mt-3 flex gap-2">
        {state.canPrompt ? (
          <button
            type="button"
            className="min-h-11 rounded-full bg-[var(--accent)] px-5 text-sm font-semibold text-[var(--text-on-accent)]"
            onClick={async () => {
              const e = offer;
              if (!e) return;
              await e.prompt();
              const choice = await e.userChoice?.catch(() => undefined);
              offer = null;
              if (choice?.outcome !== "accepted") hide();
              else setState(readState());
            }}
          >
            Install
          </button>
        ) : null}
        <button
          type="button"
          onClick={hide}
          className="min-h-11 rounded-full px-4 text-sm font-semibold text-muted hover:text-[var(--text)]"
        >
          Not now
        </button>
      </div>
    </div>
  );
}
