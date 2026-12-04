import { describe, expect, it } from "vitest";
import { ApiError } from "./api";
import { PasskeyCancelled } from "./crypto/passkey";
import { isIphoneChrome, passkeyErrorMessage, unlockErrorMessage } from "./unlockErrors";

const WRONG = "That password didn't unlock the vault. Check it and try again.";

describe("unlockErrorMessage", () => {
  it("blames the password only when decryption failed", () => {
    expect(unlockErrorMessage(new Error("invalid tag"))).toBe(WRONG);
    expect(unlockErrorMessage(new Error("poly1305 mismatch"))).toBe(WRONG);
  });

  it("doesn't blame the password for a dropped connection", () => {
    const msg = unlockErrorMessage(new TypeError("Failed to fetch"));
    expect(msg).not.toBe(WRONG);
    expect(msg).toContain("Your password may be fine");
  });

  it("doesn't blame the password when the phone runs out of memory", () => {
    const msg = unlockErrorMessage(new RangeError("Array buffer allocation failed"));
    expect(msg).not.toBe(WRONG);
    expect(msg).toContain("Try again");
  });

  it("passes the server's own message through", () => {
    expect(
      unlockErrorMessage(new ApiError(400, null, "this vault has no password")),
    ).toBe("this vault has no password");
  });
});

describe("a Face ID that didn't go through", () => {
  const IPHONE_CHROME =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/138.0.7204.156 Mobile/15E148 Safari/604.1";
  const IPHONE_SAFARI =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";

  it("points Chrome on an iPhone at More from Chrome", () => {
    expect(isIphoneChrome(IPHONE_CHROME)).toBe(true);
    expect(passkeyErrorMessage(new PasskeyCancelled("x"), IPHONE_CHROME)).toContain("tap More from Chrome");
  });

  it("just says try again everywhere else", () => {
    expect(isIphoneChrome(IPHONE_SAFARI)).toBe(false);
    expect(passkeyErrorMessage(new PasskeyCancelled("x"), IPHONE_SAFARI)).toBe("Face ID didn't go through. Try again.");
  });
});
