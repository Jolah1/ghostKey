import { describe, expect, it } from "vitest";
import { closeBlock, sharesTotal } from "./closeVault";

describe("closeBlock", () => {
  it("lets an empty vault close", () => {
    expect(closeBlock([{ status: "ok", totalSat: 0 }])).toBeNull();
    expect(closeBlock([{ status: "claimed", totalSat: 0 }, { status: "unfunded", totalSat: 0 }])).toBeNull();
  });

  it("refuses while any share holds money, even on the way", () => {
    expect(closeBlock([{ status: "ok", totalSat: 2_629 }])).toBe("money");
    expect(closeBlock([{ status: "ok", totalSat: 0 }, { status: "ok", totalSat: 2_073 }])).toBe("money");
  });

  it("an empty vault closes even with a claim started or done", () => {
    expect(closeBlock([{ status: "claiming", totalSat: 0 }])).toBeNull();
    expect(closeBlock([{ status: "timelock_started", totalSat: 0 }, { status: "claimed", totalSat: 0 }])).toBeNull();
  });

  it("a claim underway with money still in it keeps the vault", () => {
    expect(closeBlock([{ status: "timelock_started", totalSat: 5 }])).toBe("claim");
    expect(closeBlock([{ status: "claimed", totalSat: 0 }, { status: "claiming", totalSat: 9 }])).toBe("claim");
  });

  it("doesn't guess empty when a balance couldn't be read", () => {
    expect(closeBlock([{ status: "ok", totalSat: null }])).toBe("unknown");
  });

  it("adds up every share", () => {
    expect(sharesTotal([{ status: "ok", totalSat: 2_073 }, { status: "ok", totalSat: null }, { status: "ok", totalSat: 7 }])).toBe(2_080);
  });
});
