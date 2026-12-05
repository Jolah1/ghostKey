# Which wallets can open a GhostKey vault

Checked 2026-12-06 against the code on `main`. A "yes" only appears where a
real test transaction or a real wallet program backs it. Everything else
says what we know and what's untested.

A vault is a Taproot output with two ways to spend:
- the owner's key, at any time
- the heir's key, once the coin has waited `N` blocks without moving (`older(N)`)

New vaults use the "standard" format (#386). Older ones use the "legacy" format and can be moved to the standard one (#389).

## The short answer

| Wallet | Watch the vault | Owner spends | Heir recovers | Evidence |
|---|---|---|---|---|
| **GhostKey recovery file** (offline page) | Yes, via any block explorer | Yes | Yes, after the wait | [1] |
| **Bitcoin Core** 26 or newer | Yes (standard and legacy) | Yes | Yes, after the wait, with one extra step | [2], [3] |
| **Liana** | Yes (standard format only) | No, with GhostKey's key | No, with GhostKey's key | [4] |
| **Ledger, Coldcard, BitBox02, Jade** | Not tested | No | No | [5] |
| **Nunchuk** | Not tested | No, with GhostKey's key | No, with GhostKey's key | [5] |
| **Sparrow, Electrum, phone wallets** | No | No | No | [6] |

## Why the "no"s

GhostKey makes each key in the browser from a fresh recovery phrase. Right after setup it keeps only the account key (`xprv` at `m/86'/coin'/0'`) and throws the phrase away. The recovery file holds that account key, locked with the password or heir code.

- **Liana** signs with its own recovery words or with a hardware device. It can't take an account key, so it can watch a vault but not spend from it.
- **Hardware devices** sign only with keys they made or restored. GhostKey's keys were never on a device, so a device can't sign for a vault. Changing that means setting the vault up with the device's own key, which is #391.
- **Sparrow, Electrum and phone wallets** can't read a Taproot timelock script.

One exception is the advanced setup, where the heir brings their own public key from a wallet or device (Sparrow, BlueWallet, Coldcard and others). There, the heir's key is in that wallet, and the claim page hands the heir an unsigned transaction (a PSBT) to sign there and paste back. `manual_psbt_claim_is_self_contained_and_signable` in `regtest_e2e.rs` proves that PSBT carries everything a signer needs, and that it signs and is accepted on regtest. It's signed in the test by BDK, not by a real device. No device has been tested signing it.

## Bitcoin Core: the extra step for the heir

Core signs the heir's path but won't set the wait on the payment itself. Without it, `sendall` comes back with `"complete": false`. The heir lists each coin as an input with `"sequence": N`, where `N` is the vault's wait in blocks:

```sh
bitcoin-cli -rpcwallet=heir -named sendall \
  recipients='["YOUR_ADDRESS"]' \
  inputs='[{"txid":"COIN_TXID","vout":0,"sequence":N}]'
```

Before the coin has `N` confirmations, the network refuses this with `non-BIP68-final`. After that, it's accepted. The recovery file shows this command with the vault's own `N` filled in, in the heir's expert section.

The wallet itself comes from the export's descriptors, with the party's account `xpub` swapped for its `xprv` (the recovery file shows them already swapped). Import them with `importdescriptors`.

## Evidence

1. **Recovery file.**
   - `ghostkey-web/e2e/kit-spend.spec.ts` loads the built page in Chrome and goes through unlock, find coins, sign and broadcast, against a stand-in explorer.
   - The page signs with the same `ghostkey_core::sweep` code (through `ghostkey-wasm`) that `crates/ghostkey-core/tests/regtest_e2e.rs` uses for real owner and heir spends on a regtest `bitcoind`. CI runs that on every PR.
2. **Core watches.** `the_export_opens_in_bitcoin_core_with_the_same_addresses_and_balance` in `crates/ghostkey-core/tests/locked_spike.rs`: Core sees the same balance and first address, for both formats.
3. **Core spends.** `bitcoin_core_spends_a_vault_owner_now_heir_after_the_wait`, same file. On regtest, Core's own wallet holding only one party's key:
   - the owner spends at once, and it's mined
   - the heir's spend is refused before the wait (`non-BIP68-final`)
   - the heir's spend is accepted and mined after the wait

   Run locally with Core 29. CI runs it with Core 27.2.
4. **Liana watches.** `the_export_opens_in_liana_with_the_same_addresses_and_coins`, same file: a real `lianad` 14.0 takes the export's descriptor and sees the same coins and receive addresses. CI's `liana compatibility` job checks every standard vault's format with Liana's own parser. Liana's spending was not tested, for the reason above.
5. **Devices and Nunchuk.**
   - **Untested**, because we have none of these devices.
   - The "no" for spending follows from where the keys are, not from a device test.
   - Whether a device or Nunchuk can at least register and watch a vault's policy is open. Liana's own device list says Jade can't sign Taproot Miniscript.
   - When #391 lets a vault be set up with a device's key, each device needs a real signet test before it gets a "yes".
6. **Sparrow and other single-key wallets.** Sparrow and Liana refused legacy vaults in 2026-06. Sparrow, Electrum and phone wallets have no Taproot Miniscript support. Not re-tested on the standard format.

## How to re-run

```sh
# needs bitcoind on PATH; the Liana test also needs lianad and liana-cli
cargo test -p ghostkey-core --test locked_spike -- --ignored --nocapture
cargo test -p ghostkey-core --test regtest_e2e -- --ignored --nocapture
```
