import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  canLocalUnlock,
  getActiveVaultId,
  getAllVaultMetas,
  getKnownAccounts,
  getTrustedVaultId,
  getVaultMeta,
  getVaultsByGroup,
  removeVaultMeta,
  setActiveVaultId,
  getVaultOwnerToken,
  hasLockedVaultCredential,
  knownAccountFor,
  lockAllCredentials,
  lockVaultCredential,
  saveVaultCredentialLock,
  saveVaultMeta,
  sessionExpired,
  SESSION_TIMEOUT_MS,
  touchSession,
  unlockVaultCredentials,
} from "./vaultStore";

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => void values.delete(key),
    setItem: (key, value) => values.set(key, value),
  };
}

describe("trusted-device inactivity lock", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-21T00:00:00Z"));
    const storage = memoryStorage();
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: globalThis,
    });
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: storage,
    });
    Object.defineProperty(globalThis, "sessionStorage", {
      configurable: true,
      value: memoryStorage(),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("replaces the usable token with ciphertext after ten minutes", () => {
    saveVaultMeta({
      id: "vault-1",
      label: "Family vault",
      owner: { address: "owner@example.com" },
      heir: { name: "Ada", email: "", address: "" },
      createdAt: "2026-07-21T00:00:00Z",
      ownerToken: "owner-token",
    });
    touchSession();

    vi.advanceTimersByTime(SESSION_TIMEOUT_MS - 1);
    expect(sessionExpired()).toBe(false);

    vi.advanceTimersByTime(1);
    expect(sessionExpired()).toBe(true);
    expect(
      lockVaultCredential("vault-1", {
        passwordSalt: "salt",
        memKiB: 64,
        iters: 3,
        ownerTokenBlob: { v: 1, ct: "ciphertext", nonce: "nonce" },
        ownerEmailHash: "hash",
        validated: true,
      }),
    ).toBe(true);
    expect(getActiveVaultId()).toBe("vault-1");
    expect(getVaultOwnerToken("vault-1")).toBeNull();
    expect(hasLockedVaultCredential("vault-1")).toBe(true);
    expect(getVaultMeta("vault-1")?.ownerTokenLock?.ownerTokenBlob.ct).toBe(
      "ciphertext",
    );
    expect(unlockVaultCredentials({ "vault-1": "owner-token" })).toBe(true);
    expect(getVaultOwnerToken("vault-1")).toBe("owner-token");
    // The live token must survive a same-tab reload (the heir switcher
    // reloads the page), so it lives in sessionStorage — never in the
    // at-rest localStorage store.
    expect(localStorage.getItem("gk:vaults")).not.toContain("owner-token");
    expect(sessionStorage.getItem("gk:liveOwnerTokens")).toContain(
      "owner-token",
    );
  });

  it("offers a local unlock for a pre-lock vault holding only a live token", () => {
    expect(canLocalUnlock("vault-none")).toBe(false);
    saveVaultMeta({
      id: "vault-token-only",
      label: "Existing vault",
      owner: { address: "owner@example.com" },
      heir: { name: "Ada", email: "", address: "" },
      createdAt: "2026-07-21T00:00:00Z",
      ownerToken: "live-token",
    });
    // No encrypted blob yet, only the live token: still unlockable locally
    // because sign-in seeds the blob from the server bundle.
    expect(canLocalUnlock("vault-token-only")).toBe(true);

    saveVaultMeta({
      id: "vault-wallet",
      label: "Wallet vault",
      owner: { address: "xpub661MyMwAqRbcFexample" },
      heir: { name: "Ada", email: "", address: "" },
      createdAt: "2026-07-21T00:00:00Z",
      ownerToken: "wallet-owner-token",
    });
    expect(canLocalUnlock("vault-wallet")).toBe(false);

    // Once locked (token replaced by its ciphertext) it stays unlockable.
    lockVaultCredential("vault-token-only", {
      passwordSalt: "salt",
      memKiB: 64,
      iters: 3,
      ownerTokenBlob: { v: 1, ct: "ciphertext", nonce: "nonce" },
      ownerEmailHash: "hash",
      validated: true,
    });
    expect(getVaultOwnerToken("vault-token-only")).toBeNull();
    expect(canLocalUnlock("vault-token-only")).toBe(true);
    expect(canLocalUnlock(null)).toBe(false);
  });

  it("starts a fresh ten-minute window after password unlock", () => {
    saveVaultMeta({
      id: "vault-2",
      label: "Family vault",
      owner: { address: "owner@example.com" },
      heir: { name: "Ada", email: "", address: "" },
      createdAt: "2026-07-21T00:00:00Z",
      ownerToken: "owner-token-2",
    });
    touchSession();
    vi.advanceTimersByTime(SESSION_TIMEOUT_MS);
    expect(sessionExpired()).toBe(true);

    touchSession();
    expect(sessionExpired()).toBe(false);
  });

  it("never deletes a live token until its encrypted replacement is validated", () => {
    saveVaultMeta({
      id: "vault-migrate",
      label: "Existing vault",
      owner: { address: "owner@example.com" },
      heir: { name: "Ada", email: "", address: "" },
      createdAt: "2026-07-21T00:00:00Z",
      ownerToken: "live-token",
    });
    const candidate = {
      passwordSalt: "salt",
      memKiB: 64,
      iters: 3,
      ownerTokenBlob: { v: 1 as const, ct: "ciphertext", nonce: "nonce" },
      ownerEmailHash: "hash",
    };

    expect(saveVaultCredentialLock("vault-migrate", candidate)).toBe(true);
    expect(lockVaultCredential("vault-migrate", candidate)).toBe(false);
    expect(getVaultOwnerToken("vault-migrate")).toBe("live-token");

    expect(unlockVaultCredentials({ "vault-migrate": "live-token" })).toBe(
      true,
    );
    const validated = getVaultMeta("vault-migrate")!.ownerTokenLock!;
    expect(validated.validated).toBe(true);
    expect(lockVaultCredential("vault-migrate", validated)).toBe(true);
    expect(getVaultOwnerToken("vault-migrate")).toBeNull();
  });
});

describe("a validated lock moves the owner token out of the meta", () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: globalThis,
    });
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: memoryStorage(),
    });
    Object.defineProperty(globalThis, "sessionStorage", {
      configurable: true,
      value: memoryStorage(),
    });
  });

  /** The trap that broke Add Heir for three weeks: after sign-in the token
   *  lives in sessionStorage, so reading meta.ownerToken yields undefined
   *  while the credential is perfectly usable. Callers must go through
   *  getVaultOwnerToken. */
  it("is invisible via getVaultMeta but present via getVaultOwnerToken", () => {
    saveVaultMeta({
      id: "signed-in",
      label: "Queen",
      owner: { address: "owner@example.com" },
      heir: { name: "Queen", email: "", address: "" },
      createdAt: "2026-08-10T00:00:00Z",
      ownerToken: "live-owner-token",
      ownerTokenLock: {
        passwordSalt: "salt",
        memKiB: 64,
        iters: 3,
        ownerTokenBlob: { v: 1, ct: "ct", nonce: "nonce" },
        ownerEmailHash: "hash",
        validated: true,
      },
    });

    expect(getVaultMeta("signed-in")?.ownerToken).toBeUndefined();
    expect(getVaultOwnerToken("signed-in")).toBe("live-owner-token");
  });

  /** A vault created in setup has no validated lock yet, so the token
   *  stays in the meta. This is why the bug never showed during setup. */
  it("keeps the token in the meta when there is no validated lock", () => {
    saveVaultMeta({
      id: "fresh",
      label: "Fresh",
      owner: { address: "owner@example.com" },
      heir: { name: "Fay", email: "", address: "" },
      createdAt: "2026-08-10T00:00:00Z",
      ownerToken: "setup-owner-token",
    });

    expect(getVaultMeta("fresh")?.ownerToken).toBe("setup-owner-token");
    expect(getVaultOwnerToken("fresh")).toBe("setup-owner-token");
  });
});

describe("device keeps knowing you after the active vault goes away", () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: globalThis,
    });
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: memoryStorage(),
    });
    Object.defineProperty(globalThis, "sessionStorage", {
      configurable: true,
      value: memoryStorage(),
    });
  });

  function twoHeirs() {
    saveVaultMeta({
      id: "ara",
      label: "Ara",
      owner: { address: "owner@example.com" },
      heir: { name: "Ara", email: "", address: "" },
      createdAt: "2026-08-01T00:00:00Z",
      ownerToken: "ara-token",
    });
    saveVaultMeta({
      id: "fola",
      label: "Fola",
      owner: { address: "owner@example.com" },
      heir: { name: "Fola", email: "", address: "" },
      createdAt: "2026-08-02T00:00:00Z",
      ownerToken: "fola-token",
    });
    setActiveVaultId("ara");
  }

  /** The reported bug: removing Ara made the sign-in portal email a link
   *  as though this were a new device, while Fola's credentials sat in
   *  storage untouched. */
  it("hands the pointer to a remaining vault instead of nulling it", () => {
    twoHeirs();

    removeVaultMeta("ara");

    expect(getAllVaultMetas().map((v) => v.id)).toEqual(["fola"]);
    expect(canLocalUnlock("fola")).toBe(true);
    expect(getActiveVaultId()).toBe("fola");
    expect(getTrustedVaultId()).toBe("fola");
  });

  it("still finds a usable vault when the pointer is cleared outright", () => {
    twoHeirs();
    // Whatever clears it — an older build, a half-finished flow — the
    // device still holds credentials and must not be treated as new.
    setActiveVaultId(null);

    expect(getActiveVaultId()).toBeNull();
    expect(getTrustedVaultId()).toBe("ara");
  });

  it("reports no trusted vault once the last one is gone", () => {
    twoHeirs();

    removeVaultMeta("ara");
    removeVaultMeta("fola");

    expect(getAllVaultMetas()).toEqual([]);
    expect(getActiveVaultId()).toBeNull();
    // Genuinely a fresh device now: the email link is the right path.
    expect(getTrustedVaultId()).toBeNull();
  });
});

describe("shares come back oldest first", () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: globalThis,
    });
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: memoryStorage(),
    });
    Object.defineProperty(globalThis, "sessionStorage", {
      configurable: true,
      value: memoryStorage(),
    });
  });

  function saveShare(id: string, createdAt: string) {
    saveVaultMeta({
      id,
      label: id,
      owner: { address: "owner@example.com" },
      heir: { name: id, email: "", address: "" },
      createdAt,
      ownerToken: `${id}-token`,
    });
  }

  /** "The first heir I set up" has to survive the trip through storage.
   *  Object key order is the order things were written, which is not the
   *  order the owner created them in. */
  it("orders by creation date, not by the order they were stored", () => {
    saveShare("fola", "2026-08-02T00:00:00Z");
    saveShare("ara", "2026-08-01T00:00:00Z");
    saveShare("tunde", "2026-08-03T00:00:00Z");

    expect(getAllVaultMetas().map((v) => v.id)).toEqual([
      "ara",
      "fola",
      "tunde",
    ]);
  });

  it("agrees with getVaultsByGroup on what comes first", () => {
    saveVaultMeta({
      id: "second",
      label: "second",
      owner: { address: "owner@example.com" },
      heir: { name: "second", email: "", address: "" },
      createdAt: "2026-08-05T00:00:00Z",
      ownerToken: "second-token",
      groupId: "g1",
    });
    saveVaultMeta({
      id: "first",
      label: "first",
      owner: { address: "owner@example.com" },
      heir: { name: "first", email: "", address: "" },
      createdAt: "2026-08-04T00:00:00Z",
      ownerToken: "first-token",
      groupId: "g1",
    });

    expect(getAllVaultMetas()[0].id).toBe("first");
    expect(getVaultsByGroup("g1")[0].id).toBe("first");
  });

  /** Same timestamp is possible when several shares are created in one
   *  setup run. Ties break on id so the landing share never flips. */
  it("breaks ties on id so the order is stable", () => {
    saveShare("bbb", "2026-08-01T00:00:00Z");
    saveShare("aaa", "2026-08-01T00:00:00Z");

    expect(getAllVaultMetas().map((v) => v.id)).toEqual(["aaa", "bbb"]);
  });
});

describe("two accounts on one phone", () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, "window", { configurable: true, value: globalThis });
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: memoryStorage() });
    Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: memoryStorage() });
  });

  const lock = (hash: string) => ({
    passwordSalt: "c2FsdA==",
    memKiB: 1024,
    iters: 1,
    ownerTokenBlob: { v: 1 as const, ct: "Y3Q=", nonce: "bm9uY2U=" },
    ownerEmailHash: hash,
    validated: true,
  });

  function twoAccounts() {
    for (const [id, address, at] of [
      ["first-main", "first@example.com", "2026-08-01T00:00:00Z"],
      ["first-goal", "first@example.com", "2026-08-02T00:00:00Z"],
      ["second-main", "Second@Example.com", "2026-08-03T00:00:00Z"],
    ] as const) {
      saveVaultMeta({
        id,
        label: "Savings",
        owner: { address },
        heir: { name: "", email: "", address: "" },
        createdAt: at,
        ownerToken: `${id}-token`,
        ...(id === "first-goal"
          ? { locked: { parentId: "first-main", title: "Goal", until: 1, heirAt: 2 } }
          : {}),
      });
      saveVaultCredentialLock(id, lock(address));
    }
  }

  it("lists each account once, the active one first", () => {
    twoAccounts();
    setActiveVaultId("second-main");
    expect(getKnownAccounts()).toEqual([
      { email: "Second@Example.com", vaultId: "second-main" },
      { email: "first@example.com", vaultId: "first-main" },
    ]);
    expect(knownAccountFor("  second@example.com ")?.vaultId).toBe("second-main");
    expect(knownAccountFor("stranger@example.com")).toBeNull();
  });

  it("an account's main savings opens, not its locked goal", () => {
    twoAccounts();
    setActiveVaultId("second-main");
    expect(getKnownAccounts()[1].vaultId).toBe("first-main");
  });

  it("each account opens the share it was last on, not its oldest", () => {
    twoAccounts();
    saveVaultMeta({
      id: "first-later",
      label: "Savings",
      owner: { address: "first@example.com" },
      heir: { name: "", email: "", address: "" },
      createdAt: "2026-08-04T00:00:00Z",
      ownerToken: "first-later-token",
    });
    saveVaultCredentialLock("first-later", lock("first@example.com"));
    setActiveVaultId("first-later");
    setActiveVaultId("second-main");
    expect(knownAccountFor("first@example.com")?.vaultId).toBe("first-later");
  });

  it("switching signs every account out on this phone", () => {
    twoAccounts();
    expect(lockAllCredentials()).toBe(true);
    for (const id of ["first-main", "first-goal", "second-main"]) {
      expect(getVaultOwnerToken(id)).toBeNull();
      expect(hasLockedVaultCredential(id)).toBe(true);
    }
    // Still known: both accounts open from the sign-in screen.
    expect(getKnownAccounts()).toHaveLength(2);
  });
});
