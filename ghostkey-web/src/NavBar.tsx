/**
 * Top navigation bar. Minimal, always visible.
 *
 * Layout follows Tando: wordmark · center links · right-side CTA + theme.
 * Mobile collapses to wordmark + CTA + hamburger; the sheet slides
 * under the bar with the same links.
 */
import { useEffect, useRef, useState } from "react";
import { Brand } from "./Brand";
import type { Route } from "./App";
import { useTheme } from "./theme";
import { LanguageToggle } from "./vocab";
import { openAssist } from "./AssistChat";
import { useFamilyAttention } from "./familyAttention";

interface NavItem {
  key: Route;
  label: string;
}

/**
 * Signed out: the visitor's jobs are set up / sign in / inherit —
 * the dashboard would only bounce them to the password prompt.
 * Signed in: "Sign in" disappears (they already did). Dashboard is
 * the savings home; the logo goes to the front page; Family is the inheritance side (the tools page). The trusted-device credential persists
 * across visits; email recovery is reserved for browsers without it.
 */
const SIGNED_OUT_ITEMS: NavItem[] = [
  { key: "inherit",   label: "Claim an inheritance" },
  { key: "checkin",   label: "Sign in" },
];

// Inherit is for heirs, not savers: it stays in the website footer.
// On a computer the first four sit in the bar and the rest go under
// "More", so the bar never wraps. The phone menu lists them all.
const PRIMARY_COUNT = 4;
const SIGNED_IN_ITEMS: NavItem[] = [
  { key: "dashboard",  label: "Dashboard" },
  { key: "activity",   label: "Activity" },
  { key: "challenges", label: "Goals" },
  { key: "tools",      label: "Inheritance" },
  { key: "recovery",   label: "Recovery files" },
  { key: "settings",   label: "Settings" },
  { key: "help",       label: "Help" },
];

interface Props {
  route: Route;
  onNavigate: (r: Route) => void;
  signedIn: boolean;
  /** Signed in and unlocked: Add money is one tap from any page. */
  canAddMoney?: boolean;
}

export function NavBar({ route, onNavigate, signedIn, canAddMoney = false }: Props) {
  const [open, setOpen] = useState(false);
  const { theme, toggle } = useTheme();
  const familyDot = useFamilyAttention() && signedIn;
  const items = signedIn ? SIGNED_IN_ITEMS : SIGNED_OUT_ITEMS;
  const barItems = signedIn ? items.slice(0, PRIMARY_COUNT) : items;
  const moreItems = signedIn ? items.slice(PRIMARY_COUNT) : [];

  useEffect(() => { setOpen(false); }, [route]);

  return (
    <header
      className="sticky z-30 border-b border-app backdrop-blur-md"
      // Sticks just below a phone's status bar in the installed app
      // (0 in a normal tab); see .status-bar-fill.
      style={{
        top: "env(safe-area-inset-top, 0px)",
        backgroundColor: "color-mix(in srgb, var(--bg) 80%, transparent)",
      }}
    >
      <div className="mx-auto flex h-[60px] max-w-6xl items-center justify-between gap-4 px-5 md:px-8">
        <div className="shrink-0">
          <Brand size="md" onClick={() => onNavigate("landing")} />
        </div>

        <nav
          className="hidden h-full items-center gap-7 lg:flex"
          aria-label="Primary"
        >
          {barItems.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => onNavigate(item.key)}
              data-active={item.key === route || undefined}
              className="nav-link h-full"
              aria-current={item.key === route ? "page" : undefined}
            >
              {item.label}
              {item.key === "tools" && familyDot ? <AttentionDot /> : null}
            </button>
          ))}
          {signedIn ? (
            <MoreMenu items={moreItems} route={route} onNavigate={onNavigate} />
          ) : (
            <button type="button" onClick={openAssist} className="nav-link h-full">
              Ask GhostKey AI
            </button>
          )}
        </nav>

        <div className="flex items-center gap-2">
          <LanguageToggle />
          <ThemeToggle theme={theme} onToggle={toggle} />
          {!signedIn && route !== "setup" && (
            <button
              type="button"
              onClick={() => onNavigate("setup")}
              className="btn btn-primary hidden lg:inline-flex"
            >
              Start saving
            </button>
          )}
          {canAddMoney && (
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onNavigate("add-money");
              }}
              aria-label="Add money"
              className="btn btn-primary h-9 shrink-0 whitespace-nowrap px-3 text-sm lg:px-4"
            >
              <span aria-hidden="true" className="text-base leading-none">+</span>
              <span className="hidden lg:inline">Add money</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            aria-controls="mobile-menu"
            aria-label={open ? "Close menu" : "Open menu"}
            className="relative inline-flex h-9 w-9 items-center justify-center rounded-full text-[var(--text)] lg:hidden"
            style={{ border: "1px solid var(--border-hi)" }}
          >
            {open ? <CloseIcon /> : <MenuIcon />}
            {!open && familyDot ? (
              <span
                className="absolute right-0 top-0 h-2.5 w-2.5 rounded-full bg-[var(--alarm)]"
                aria-hidden="true"
              />
            ) : null}
          </button>
        </div>
      </div>

      {open && (
        <div id="mobile-menu" className="border-t border-app lg:hidden">
          <nav className="mx-auto flex max-w-6xl flex-col gap-1 px-5 py-3">
            {items.map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => onNavigate(item.key)}
                data-active={item.key === route || undefined}
                className="nav-link mobile"
              >
                {item.label}
                {item.key === "tools" && familyDot ? <AttentionDot /> : null}
              </button>
            ))}
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                openAssist();
              }}
              className="nav-link mobile"
            >
              Ask GhostKey AI
            </button>
            {/* Signed in, the savings are already one tap away (Home). */}
            {!signedIn ? (
              <button type="button" onClick={() => onNavigate("setup")} className="btn btn-primary mt-2">
                Start saving
              </button>
            ) : null}
          </nav>
        </div>
      )}

    </header>
  );
}

/** "More" in the computer menu: the pages that don't need a place in the bar. */
function MoreMenu({
  items,
  route,
  onNavigate,
}: {
  items: NavItem[];
  route: Route;
  onNavigate: (r: Route) => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => setOpen(false), [route]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const inside = items.some((i) => i.key === route);
  return (
    <div ref={box} className="relative flex h-full items-center">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="menu"
        data-active={inside || undefined}
        className="nav-link inline-flex h-full items-center gap-1"
      >
        More
        <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      {open ? (
        <div
          role="menu"
          className="absolute right-0 top-full z-40 mt-1 min-w-[200px] rounded-xl border border-app p-1.5 shadow-lg"
          style={{ backgroundColor: "var(--bg)" }}
        >
          {items.map((item) => (
            <button
              key={item.key}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onNavigate(item.key);
              }}
              data-active={item.key === route || undefined}
              className="nav-link mobile"
            >
              {item.label}
            </button>
          ))}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              openAssist();
            }}
            className="nav-link mobile"
          >
            Ask GhostKey AI
          </button>
        </div>
      ) : null}
    </div>
  );
}

function ThemeToggle({ theme, onToggle }: { theme: "dark" | "light"; onToggle: () => void }) {
  const isDark = theme === "dark";
  return (
    <button
      type="button"
      onClick={onToggle}
      className="inline-flex h-9 w-9 items-center justify-center rounded-full text-[var(--text)] transition-colors hover:bg-[var(--surface-2)]"
      style={{ border: "1px solid var(--border-hi)" }}
      aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
      title={isDark ? "Light mode" : "Dark mode"}
    >
      {isDark ? <SunIcon /> : <MoonIcon />}
    </button>
  );
}

/* Inline icons keep the nav bar zero-dependency. */
function SunIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4" aria-hidden="true">
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
    </svg>
  );
}
function MoonIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4" aria-hidden="true">
      <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
    </svg>
  );
}
function MenuIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" className="h-4 w-4" aria-hidden="true">
      <path d="M4 7h16M4 12h16M4 17h16" />
    </svg>
  );
}
function CloseIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" className="h-4 w-4" aria-hidden="true">
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}

/** A small dot beside a nav item that needs the owner. */
function AttentionDot() {
  return (
    <span
      className="ml-1.5 inline-block h-2 w-2 rounded-full bg-[var(--alarm)] align-middle"
      aria-label="Needs attention"
    />
  );
}
