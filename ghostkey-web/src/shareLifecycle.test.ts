import { describe, expect, it } from "vitest";
import { shareRemovable } from "./Dashboard";

describe("shareRemovable", () => {
  it("allows removing a share the heir hasn't touched", () => {
    for (const status of ["unfunded", "ok", "warning", "alarmed", "frozen"]) {
      expect(shareRemovable(status)).toBe(true);
    }
  });

  it("refuses once a claim is live or done", () => {
    for (const status of ["timelock_started", "claiming", "claimed"]) {
      expect(shareRemovable(status)).toBe(false);
    }
  });

  it("leaves an unknown status removable, since the server decides", () => {
    expect(shareRemovable(undefined)).toBe(true);
  });
});
