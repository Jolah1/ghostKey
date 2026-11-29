# GhostKey

**Save your bitcoin. If you ever stop showing up, it isn't lost.**

GhostKey is a free, open-source bitcoin savings app. You hold the key. Save toward a goal, lock savings until a date if you want, and, if you choose, name someone who receives it if you stop signing in.

[**Try it → www.ghostkeyapp.com**](https://www.ghostkeyapp.com)

---

## How it works

1. **Set up in a few minutes.** An email and a password. Your browser makes your key and locks it with your password. No seed phrase to write down, and GhostKey never sees the password.
2. **Add money** from any wallet or exchange, on-chain or by Lightning.
3. **Signing in is your check-in.** Nothing to tap, nothing to pay. We email you 7, 3 and 1 day before the wait you chose (3 to 12 months) runs out.
4. **Pass it on, if you want.** Name someone and give them a five-word heir code. If you stop signing in, they get a message with a claim code. They go to the site themselves, tap **Claim an inheritance**, and the money goes to their wallet. No account, no app.

You can send your savings anywhere at any time, with your own key.

## What you can do

- **Goals and streaks.** Name what you're saving for, see your progress, take on optional challenges.
- **Locked goals.** Lock savings for 3, 6 or 12 months. Bitcoin enforces the date: nobody can open it early, not even GhostKey.
- **Keep it protected.** Bitcoin's own lock on a deposit counts from when it arrived. Before it ends, GhostKey reminds you, and one tap refreshes that deposit, signed on your device.
- **Recovery files.** Your spare key file opens with your password and reaches your money without GhostKey. Your heir's file opens with their heir code.
- **Use another wallet.** New vaults use a standard format that Liana and Bitcoin Core open. Older vaults can move to it in one step.

## What GhostKey can and can't do

- **Your key** is locked by your password, on your device. GhostKey can't use it.
- **Your heir's key** is locked by the heir code, which only you and your heir know. GhostKey keeps the locked copy and hands it over only after you go quiet, so neither GhostKey alone nor your heir alone can open it early.
- **The wait** is written into Bitcoin itself. Your heir can claim only once your bitcoin has sat for the whole wait, whatever any server says.
- **Older vaults** set up before heir codes rely on GhostKey to protect the heir's key until you switch to an heir code. The app asks you to.

The full picture, including the trade-offs we accepted on purpose, is in the [threat model](./docs/threat-model.md).

---

## Status

**Live on Bitcoin mainnet, early real users.** It has **not yet had an external security review**, so keep amounts modest, keep your recovery files, and read the [threat model](./docs/threat-model.md) first. Self-hosters default to `testnet` and opt into mainnet explicitly (`GHOSTKEY_DEFAULT_NETWORK=bitcoin`).

Still to come:
- An external security review
- Hardware-wallet signing (PSBT export and import)
- More languages: Pidgin is in, Yoruba, Igbo and Hausa next

---

## Stack

Built with Rust (ghostkey-core, ghostkey-cli, ghostkey-server) and React (ghostkey-web).

### Run locally

```bash
# Prerequisites: Rust 1.94+, Node 20+

cargo build --workspace
cd ghostkey-web && npm install && npm run build && cd ..

# Server (one terminal)
GHOSTKEY_MASTER_KEY=$(openssl rand -base64 32) cargo run -p ghostkey-server
# → http://127.0.0.1:8787

# Web app (another terminal)
cd ghostkey-web && npm run dev
# → http://127.0.0.1:5173
```

### Demo mode

For live demonstrations and screen recordings, the server can be
started in demo mode so the entire setup → missed-check-in → alarm →
claim flow finishes in well under a minute:

```bash
GHOSTKEY_DEMO_MODE=1 \
GHOSTKEY_MASTER_KEY=$(openssl rand -base64 32) \
cargo run -p ghostkey-server
```

In demo mode:

- The setup wizard exposes seconds-scale cadence (10 s / 30 s / 2 min)
  and grace-period (5 s / 15 s / 1 min) presets.
- The scheduler tick drops to 1 s so transitions are observable in
  real time.
- The web UI shows a sticky amber "Demo mode" banner on every page.
- Mainnet vault creation is refused. signet / testnet / regtest only.

Do **not** set `GHOSTKEY_DEMO_MODE` on a production server. A real
owner who picked a 10-second cadence would lose access to recovery
the moment they put their phone down.

### Tests

```bash
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace --locked

# End-to-end on real regtest bitcoind (~5s; also runs in CI on every PR)
cargo test -p ghostkey-core --test regtest_e2e -- --ignored

cd ghostkey-web && npm run typecheck && npm run build
```

### Repo layout

```
crates/
  ghostkey-core/    Bitcoin logic. I/O-free. Descriptors, PSBTs, BIP68 timelocks.
  ghostkey-cli/     Owner and heir CLI. Talks to Esplora or local bitcoind.
  ghostkey-server/  Axum server. Vault registry, scheduler, notifier, claim broker.
ghostkey-web/       React + Vite dashboard.
```

The on-chain script, threat model, and design decisions are in [ARCHITECTURE.md](./ARCHITECTURE.md).

---

## Contributing

PRs welcome, especially on anything in the "still being built" list above, plus bug fixes, accessibility improvements, and translations. See [CONTRIBUTING.md](./CONTRIBUTING.md).

Security issues: [SECURITY.md](./SECURITY.md). Please report privately first.


**License:** Apache-2.0 ([LICENSE-APACHE](./LICENSE-APACHE)) or MIT ([LICENSE-MIT](./LICENSE-MIT)), at your option.
