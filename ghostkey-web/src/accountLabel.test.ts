import { describe, expect, it } from "vitest";
import { accountLabels, maskEmail } from "./accountLabel";

describe("account labels", () => {
  it("masks an address", () => {
    expect(maskEmail("john@gmail.com")).toBe("jo•••@gmail.com");
    expect(maskEmail("a@b.co")).toBe("a@b.co");
  });

  it("different addresses keep the short mask", () => {
    expect(accountLabels(["john@gmail.com", "ada@yahoo.com"])).toEqual(["jo•••@gmail.com", "ad•••@yahoo.com"]);
  });

  it("addresses that mask the same show more letters until they differ", () => {
    expect(accountLabels(["john@gmail.com", "joan@gmail.com"])).toEqual(["joh•••@gmail.com", "joa•••@gmail.com"]);
  });

  it("one address inside another still gets two different labels", () => {
    const [a, b] = accountLabels(["jo@gmail.com", "joe@gmail.com"]);
    expect(a).not.toBe(b);
  });
});
