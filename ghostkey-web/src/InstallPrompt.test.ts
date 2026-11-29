import { describe, expect, it } from "vitest";
import { shouldPromptInstall } from "./InstallPrompt";

const base = { standalone: false, ios: false, canPrompt: false, hiddenAt: 0, now: 1_800_000_000_000 };
const DAY = 86_400_000;

describe("shouldPromptInstall", () => {
  it("asks where installing is possible: the browser's dialog, or iPhone's two taps", () => {
    expect(shouldPromptInstall({ ...base, canPrompt: true })).toBe(true);
    expect(shouldPromptInstall({ ...base, ios: true })).toBe(true);
  });
  it("never asks once installed, or where installing isn't possible", () => {
    expect(shouldPromptInstall({ ...base, canPrompt: true, standalone: true })).toBe(false);
    expect(shouldPromptInstall(base)).toBe(false);
  });
  it("Not now hides it for two weeks, then it may ask again", () => {
    const hidden = { ...base, ios: true, hiddenAt: base.now - 13 * DAY };
    expect(shouldPromptInstall(hidden)).toBe(false);
    expect(shouldPromptInstall({ ...hidden, hiddenAt: base.now - 15 * DAY })).toBe(true);
  });
});
