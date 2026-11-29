# 10-minute GhostKey walkthrough

A guided tour of the codebase for a new contributor who has never read
a Bitcoin descriptor in their life. Goal: by the end, you can point at
any file in the repo and have a rough sense of what owns what.

If you are looking for the dense reference, that is
[`ARCHITECTURE.md`](../ARCHITECTURE.md). This file is the on-ramp.

Pre-reqs: skim [`README.md`](../README.md) for the product framing and
[`DESIGN.md`](../DESIGN.md) for the "why this shape" story. You do
**not** need to understand Bitcoin script to read this walkthrough.

---

## 60 seconds: what is GhostKey?

A bitcoin savings app on the owner's own key. Savings first: goals,
streaks, and optional locked goals that Bitcoin holds until a date.
Passing it on is optional: the owner names an heir and a wait (3 to
12 months). Signing in is the check-in. If the owner stops signing in
for the whole wait, the heir gets a message with a claim code and
claims the funds.

The product promise:

- **The owner key stays password-protected**, sealed in the browser.
- **The heir key is locked by a five-word heir code** that only the
  owner and the heir know. GhostKey keeps the locked copy and hands it
  over only after the owner goes quiet. (Older vaults made before heir
  codes are server-assisted until they switch; see the threat model.)
- **Your heir cannot claim early**: a Bitcoin script enforces the
  wait, not the server. If the server vanishes, the recovery files
  still reach the money.

That last point is the whole point. Everything else is operational
glue around a few Bitcoin transactions.

---

## 3 minutes: what happens when an owner checks in

Signing in is the check-in, and it is the most common interaction.
Trace it once and you know how the server is wired.

### Step 1: the sign-in

After the password unlocks the vault,
[`ghostkey-web/src/checkin.ts`](../ghostkey-web/src/checkin.ts)
(`checkInAfterSignIn`) issues `POST /vaults/:id/checkin` for every
vault this device holds, with each vault's owner bearer token.

### Step 2: the request hits the server

The router is wired in `crates/ghostkey-server/src/routes.rs`:
look for the `.route("/vaults/:id/checkin", post(checkin))` line.
The handler is `checkin` in the same file. It:

1. Looks up the vault by id.
2. Validates the bearer token against the stored hash (constant-time
   compare: see `auth.rs`).
3. Enforces the once-per-period rule (the server will refuse a second
   check-in inside the configured cadence; this is the "you can't
   spam the button to fake activity" guard).
4. Updates the vault's `last_checkin_at` and `deadline_at`.
5. Appends a `checkin` event to the `events` table.

The one-tap email variant lives in the `checkin_from_link` handler
right below it: same effect, but the token *is* the auth, no
password needed. That is how the "tap the link in the email"
reminder works.

### Step 3: the scheduler picks up the new deadline

The background scheduler ticks every 30 seconds
(`crates/ghostkey-server/src/scheduler.rs`). On each tick it:

- Finds vaults whose deadline is approaching → enqueues a reminder
  notification.
- Finds vaults whose deadline already passed → marks them `alarmed`,
  enqueues the heir-notification email (with a claim token).
- Finds vaults whose timelock has fully elapsed → marks them
  claimable.

The notifier (a sibling task) drains the `notifications` queue and
actually sends the SMTP / SMS messages.

**Where on-chain comes in:** the heartbeat above is the *off-chain*
check-in (cheap, instant, only resets the server's timer). The
*on-chain* check-in is the CLI's `check-in` command (in
`crates/ghostkey-cli/`). It spends the vault UTXO back into a fresh
vault address with the same script, which resets the BIP68
confirmation counter. The product nudges the owner to do an on-chain
check-in periodically, but the daily / weekly cadence is off-chain.

---

## 5 minutes: what happens during a claim

The hard path. Two flows exist; we'll walk through the
password-vault flow because it's the most surprising.

### Step 1: the owner has gone silent

The scheduler notices the deadline passed and the owner did not
check in. It:

1. Marks the vault `alarmed`.
2. Generates a random 32-byte claim token (stores only the
   SHA-256 hash; returns the raw token once, in the email).
3. Enqueues the "heir claim" email: the heir gets a link like
   `https://www.ghostkeyapp.com/claim/<token>`.

### Step 2: the heir opens the link

[`ghostkey-web/src/ClaimPage.tsx`](../ghostkey-web/src/ClaimPage.tsx)
hits `GET /claim/:token` on the server.

The server returns one of five states: loading, not found, already
used, not ready (timelock hasn't elapsed yet), or claimable. The UI
renders accordingly.

If the vault was created via the password wizard (most common for
non-Bitcoiners), the server also holds a locked copy of the heir's
private key. On current vaults it is locked under the heir code: five
words the owner gave the heir, which the server never sees.

### Step 3: the heir unlocks the key and picks an address

The heir types the heir code, and the browser fetches the locked key
from `GET /claim/:token/sealed-heir` and opens it locally. The heir
then pastes a Bitcoin address from any wallet they control: hardware
wallet, Sparrow, Cake, whatever.

### Step 4: the browser signs, the server broadcasts

The browser fetches the vault's confirmed history from
`GET /claim/:token/coins`, then builds and signs the claim itself with
`ghostkey-core` compiled to WebAssembly (script-path spend,
`nSequence = N` for BIP68). It posts only the finished transaction to
`POST /claim/:token/claim-signed`.

`heir_claim_signed` in
[`crates/ghostkey-server/src/psbt_routes.rs`](../crates/ghostkey-server/src/psbt_routes.rs):

1. Checks the transaction spends only this vault's coins and pays
   only the address the heir gave.
2. Atomically marks the claim token consumed (the
   `claim_token_used_at IS NULL` predicate is the CAS gate that
   prevents double-spend races).
3. Broadcasts via the configured Esplora endpoint, and releases the
   token if the broadcast fails.

The server never sees the heir's key. Owner sends work the same way
(`POST /vaults/:id/send/signed`).

A second claim flow (the legacy two-step `build-psbt` +
`broadcast`) exists for heirs who hold their own key and want to sign
with their own wallet. It uses the same PSBT machinery. CLI-created
vaults default to this flow.

---

## 1 minute: what we deliberately don't do

These come up a lot in contributor questions. The answer is "no,
on purpose":

- **No custody.** The server never holds plaintext owner or heir
  keys. Sends and claims are signed in the browser.
- **No KYC.** No emails or addresses are validated against an
  identity provider. We encrypt the contact at rest and use it
  only to deliver reminders.
- **No recovery if both the check-in and the password are lost.**
  If an owner forgets their password *and* stops checking in, the
  heir's claim flow is the only path to the funds. That is by
  design: a "support recovery" path would be a custody path.
- **No early access for the heir.** The script enforces the
  timelock on the Bitcoin mainnet. Even a fully malicious server
  cannot let the heir claim before `N` blocks elapse: the
  mempool will reject the transaction as non-BIP68-final.
- **No mainnet (yet).** The web UI ships pinned to testnet /
  signet. See [`SIGNET_E2E_RUNBOOK.md`](../SIGNET_E2E_RUNBOOK.md)
  for the live-network smoke test that gates mainnet.

---

## Where to go next

If you want to:

- **Touch the Bitcoin script logic**: start with
  [`crates/ghostkey-core/src/psbt.rs`](../crates/ghostkey-core/src/psbt.rs)
  and the regtest end-to-end test
  (`crates/ghostkey-core/tests/regtest_e2e.rs`). Run it with
  `cargo test --workspace --ignored regtest`.
- **Touch the server**: start with `routes.rs` (the route table at
  the top tells you what handlers exist), then `scheduler.rs` if
  you want to understand the background loops.
- **Touch the dashboard**: start with
  `ghostkey-web/src/Dashboard.tsx`. The wizard for creating a
  vault is `ghostkey-web/src/SetupWizard.tsx`.
- **Touch ops / CI**: `.github/workflows/`, `Dockerfile`,
  `fly.toml`, and the runbooks in this `docs/` directory.

If you find this walkthrough out of date (file moved, function
renamed, flow changed), please open a small PR fixing it. The on-ramp
only works if it stays accurate.
