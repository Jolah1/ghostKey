import { describe, expect, it } from "vitest";
import { cleanOwnerName } from "./ownerName";

describe("owner name", () => {
  it("is trimmed to one tidy line", () => {
    expect(cleanOwnerName("  Mum \n")).toBe("Mum");
    expect(cleanOwnerName("Aunty   Bisi")).toBe("Aunty Bisi");
  });
});
