/**
 * Independence-proof kit page — runs from the downloaded file, offline.
 *
 * The page receives the vault's data via the JSON placeholder in
 * independence-proof.html (spliced in by the dashboard at download
 * time) and offers two layers:
 *
 *   1. No password needed: the watch-only descriptor pair, which
 *      Bitcoin Core can use to SEE the funds. The vault is a Taproot
 *      timelock miniscript: Sparrow, Electrum and phone wallets can't
 *      read it. Liana can watch a new-format vault (#386, tested with
 *      lianad 14) but signs only with its own recovery words or a
 *      device, so it can't spend with the key in this file. Bitcoin
 *      Core can watch and spend (tested on regtest with Core 29, see
 *      docs/wallet-compatibility.md). To just see the balance with no
 *      wallet, look up the funded deposit address on a block explorer.
 *   2. Password unlock: Argon2id + XChaCha20-Poly1305 — the exact
 *      primitives the dashboard uses (src/crypto/sealing.ts) — decrypt
 *      the owner's account xprv locally. We then splice the xprv into
 *      the descriptors so the result imports into Bitcoin Core as a
 *      SPENDING wallet.
 *
 * Constraints this file lives under:
 *   - No network calls, ever. It must work from file:// with WiFi off.
 *     (No external fonts, no CDN, no telemetry.)
 *   - No framework. Vanilla DOM keeps the inlined bundle small and
 *     auditable.
 *   - Plain words. The reader may be opening this years from now,
 *     possibly with a helper who has never heard of GhostKey. See
 *     the farmer-friendly principle in the repo docs.
 */
import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { HDKey } from "@scure/bip32";
import { deriveOwnerKek, b64decode } from "../crypto/sealing";
import { bip32Versions, type Network } from "../crypto/keygen";
import { el, esc, copyBlock } from "./dom";
import { buildSpendSection } from "./spend";

/** Shape of the JSON the dashboard splices into the placeholder.
 *  Mirrors buildKitData() in src/independenceProof.ts — keep in sync. */
interface KitData {
  v: 1;
  /** "owner" (default) or "heir". Heir envelopes are sealed under a
   *  one-off passphrase the owner kept with the file, carry the heir's
   *  xprv in the `*_xprv_*` fields, and spend the timelocked heir
   *  branch. Older owner-kit files predate this field; treat a missing
   *  value as "owner". */
  role?: "owner" | "heir";
  generated_at: string;
  label: string | null;
  vault_id: string;
  network: Network;
  timelock_blocks: number;
  descriptor_external: string;
  descriptor_internal: string;
  password_salt_b64: string;
  password_kdf_mem_kib: number;
  password_kdf_iters: number;
  owner_xprv_ct_b64: string;
  owner_xprv_nonce_b64: string;
}

const app = document.getElementById("app")!;

const css = `
  :root { color-scheme: dark light; }
  body { margin: 0; background: #14110e; color: #ece5da;
         font: 16px/1.6 system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { max-width: 720px; margin: 0 auto; padding: 32px 20px 80px; }
  h1 { font-size: 28px; margin: 0 0 4px; }
  h2 { font-size: 19px; margin: 36px 0 8px; }
  p  { margin: 8px 0; }
  .muted { color: #a89d8c; font-size: 14px; }
  .box { background: #1e1a15; border: 1px solid #3a332a; border-radius: 10px;
         padding: 14px 16px; margin: 12px 0; }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          font-size: 12px; word-break: break-all; }
  .danger { border-color: #8a4b3b; }
  .ok { color: #9fc97f; }
  .warn { color: #e0b664; }
  .err { color: #e08a74; }
  button { background: #e0b664; color: #14110e; border: 0; border-radius: 8px;
           padding: 10px 18px; font-size: 15px; font-weight: 600; cursor: pointer; }
  button:disabled { opacity: 0.5; cursor: default; }
  button.copy { background: #3a332a; color: #ece5da; padding: 4px 10px;
                font-size: 12px; font-weight: 400; margin-top: 6px; }
  input[type=password] { width: 100%; box-sizing: border-box; padding: 10px 12px;
           border-radius: 8px; border: 1px solid #3a332a; background: #14110e;
           color: #ece5da; font-size: 16px; }
  ol li { margin: 6px 0; }
  details.expert { border: 1px solid #3a332a; border-radius: 10px;
           padding: 10px 14px; margin: 18px 0; background: #1a1712; }
  details.expert > summary { cursor: pointer; color: #c9bfb0;
           font-size: 14px; font-weight: 600; }
  details.expert[open] > summary { margin-bottom: 8px; }
  progress { width: 100%; height: 8px; }
  a { color: #e0b664; }
`;

function readKitData(): KitData | null {
  const raw = document.getElementById("ghostkey-kit-data")?.textContent ?? "";
  // The placeholder literal is assembled at runtime so it appears
  // exactly ONCE in the built file (inside the script tag). If it were
  // written out here verbatim, the dashboard's single-occurrence
  // replace could hit this code instead of the data slot.
  const placeholder = ["__GHOSTKEY", "_KIT_DATA__"].join("");
  if (!raw.trim() || raw.includes(placeholder)) return null;
  try {
    return JSON.parse(raw) as KitData;
  } catch {
    return null;
  }
}

function render() {
  document.head.appendChild(el(`<style>${css}</style>`));
  const data = readKitData();

  const main = el(`<main></main>`);
  app.appendChild(main);

  if (!data) {
    main.appendChild(
      el(`
      <div>
        <h1>Recovery file (template)</h1>
        <p>This is the unfilled template. Download your personal copy from
        your GhostKey dashboard. It will contain your vault's details.</p>
      </div>
    `),
    );
    return;
  }

  const isHeir = data.role === "heir";
  const created = new Date(data.generated_at);
  main.appendChild(
    el(
      isHeir
        ? `
    <div>
      <h1>Your Bitcoin: a file someone left for you</h1>
      <p class="muted">${data.label ? `“${esc(data.label)}” · ` : ""}${esc(data.network)} · saved ${created.toLocaleDateString()}</p>

      <div class="box">
        <p style="margin-top:0"><strong>What this is.</strong>
        Someone set up a Bitcoin inheritance for you with a service
        called GhostKey, and kept this file for you in case they were no
        longer around. If they are gone, this file plus the secret code
        they kept with it is everything you need to reach the money. You
        do not need GhostKey, an account, or the internet to open it.</p>
        <p style="margin-bottom:0"><strong>Before you go further.</strong>
        It's worth looking up “GhostKey Bitcoin inheritance” on your own
        first, so you understand what this is, before trusting any link.
        This file works on its own and asks you for nothing but the code.</p>
        <p style="margin-bottom:0"><strong>What GhostKey will never ask you for.</strong>
        Your 12 or 24 words, a password for your wallet, money or a fee,
        or to let anyone see or control your phone or computer. If anyone
        asks you for these, it is not us. The code kept with this file
        only ever goes into this file: never type it into a website or
        give it to anyone.</p>
      </div>
    </div>
  `
        : `
    <div>
      <h1>Your Bitcoin: Emergency Recovery File</h1>
      <p class="muted">Vault${data.label ? ` “${esc(data.label)}”` : ""} ·
        ${esc(data.network)} · saved ${created.toLocaleDateString()}</p>

      <div class="box">
        <p style="margin-top:0"><strong>What this file is.</strong>
        The emergency spare key for your GhostKey vault. Everything
        needed to reach your money is locked inside it with the same
        password you sign in with. Day to day you won't need it.
        Your GhostKey dashboard is the place to check in and manage
        your vault. Use this file only in a true emergency, like
        losing access to your account.</p>
        <p style="margin-bottom:0"><strong>Where to keep it.</strong>
        Best on something offline you control: a USB stick, a printout,
        or a second device, in a few places. You can email it to yourself
        too, but email is the least private option. Without your password
        it reveals nothing, and it works with no internet.</p>
      </div>
    </div>
  `,
    ),
  );

  /* ---- unlock section ---- */
  const unlock = el(`
    <div>
      <h2>${isHeir ? "Unlock with the code" : "Unlock with your password"}</h2>
      <p class="muted">${
        isHeir
          ? `Type the secret code that was kept with this file and press
      Unlock. That's all you need to do. Unlocking happens entirely inside
      this page. Nothing is sent anywhere. It takes a few seconds on
      purpose; that slowness is what keeps the code hard to crack.`
          : `Type the password you chose when you set up the
      vault. Unlocking happens entirely inside this page. Nothing is
      sent anywhere. It takes a few seconds on purpose; that slowness
      is what makes your password hard to crack.`
      }</p>
      <div class="box">
        <input type="password" autocomplete="current-password"
               placeholder="${isHeir ? "The code kept with this file" : "Your vault password"}"
               aria-label="${isHeir ? "Unlock code" : "Vault password"}" />
        <div style="margin-top:10px">
          <button type="button">Unlock</button>
        </div>
        <progress hidden max="100" value="0" style="margin-top:10px"></progress>
        <p class="err" hidden></p>
      </div>
      <div data-result></div>
    </div>
  `);
  main.appendChild(unlock);

  const input = unlock.querySelector("input")!;
  const button = unlock.querySelector("button")!;
  const bar = unlock.querySelector("progress")!;
  const errLine = unlock.querySelector("p.err") as HTMLElement;
  const result = unlock.querySelector("[data-result]") as HTMLElement;

  async function onUnlock() {
    // An heir file opens with the heir code: five words, shown with
    // spaces on the heir card but locked in one form (lower case,
    // hyphen-joined). Older heir files used that same form, so this is
    // safe for them too. An owner kit takes the password as typed.
    const password = isHeir
      ? input.value.toLowerCase().split(/[^a-z]+/).filter(Boolean).join("-")
      : input.value;
    if (!password) return;
    button.disabled = true;
    errLine.hidden = true;
    bar.hidden = false;
    bar.value = 0;
    try {
      const kek = await deriveOwnerKek(password, b64decode(data!.password_salt_b64), {
        memKiB: data!.password_kdf_mem_kib,
        iters: data!.password_kdf_iters,
        onProgress: (pct) => {
          bar.value = Math.round(pct * 100);
        },
      });
      let xprv: string;
      try {
        const pt = xchacha20poly1305(
          kek,
          b64decode(data!.owner_xprv_nonce_b64),
        ).decrypt(b64decode(data!.owner_xprv_ct_b64));
        xprv = new TextDecoder().decode(pt);
      } finally {
        kek.fill(0);
      }
      showUnlocked(xprv);
    } catch {
      errLine.textContent = isHeir
        ? "That code didn't work. Check for typos and try again. It's the " +
          "secret code that was kept together with this file."
        : "That password didn't work. Check for typos and try again. " +
          "It's the same password you use to sign in.";
      errLine.hidden = false;
    } finally {
      bar.hidden = true;
      button.disabled = false;
    }
  }
  button.addEventListener("click", () => void onUnlock());
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") void onUnlock();
  });

  function showUnlocked(xprv: string) {
    result.textContent = "";
    result.appendChild(
      el(`
      <div class="box danger">
        <p class="warn" style="margin-top:0"><strong>⚠ Your secret key is now
        on screen.</strong> Anyone who sees the text below can take this
        vault's Bitcoin. Close this page when you're done, and never
        send these lines to anyone you don't fully trust.</p>
      </div>
    `),
    );

    // H3 (#118): lead the heir with the one thing they need — the in-page
    // spend panel, which moves the money with no descriptors, no Bitcoin
    // Core, no jargon. Everything technical goes below it in a clearly
    // separated, collapsed "expert" layer.
    if (isHeir) {
      result.appendChild(
        el(`<p class="muted">You've unlocked it. To receive your Bitcoin,
        use the box just below. That's all you need to do. Everything
        under "For a Bitcoin expert helping you" is optional, only if
        you'd rather someone technical move it for you.</p>`),
      );
    }

    // Local-signing spend panel: move funds straight from here, no
    // Bitcoin Core, no GhostKey. Signing is offline (in wasm); only the
    // explicit "find coins" / "broadcast" steps touch the network.
    result.appendChild(
      buildSpendSection({
        role: isHeir ? "heir" : "owner",
        network: data!.network,
        descriptorExternal: data!.descriptor_external,
        descriptorInternal: data!.descriptor_internal,
        timelockBlocks: data!.timelock_blocks,
        accountXprv: xprv,
      }),
    );

    // ---- Collapsed expert layer: the raw descriptors and bare key ----
    const expert = el(`
      <details class="expert" style="margin-top:18px">
        <summary>For a Bitcoin expert helping you</summary>
        <p class="muted">Any Bitcoin expert can move your money using just
        this file. They don't need anything else from you. The lines below
        let them import this vault into Bitcoin Core.</p>
      </details>
    `);

    // Splice the xprv into the descriptors so they import into Bitcoin
    // Core (or another miniscript-aware wallet) as spending wallets. The
    // descriptors embed the account XPUB; deriving it from the xprv tells
    // us the exact substring to replace. Falls back to bare-key display if
    // the splice doesn't match (it always should).
    let spliced = false;
    try {
      const versions = bip32Versions(data!.network);
      const xpub = HDKey.fromExtendedKey(xprv, versions).publicExtendedKey;
      if (data!.descriptor_external.includes(xpub)) {
        expert.appendChild(
          el(`<p class="muted">This vault uses a Taproot timelock script,
          so it needs <strong>Bitcoin Core</strong> (version 26 or newer):
          run <code>bitcoin-cli importdescriptors</code> with the lines
          below and it can both watch and spend. Everyday wallets like
          Sparrow, Electrum, and phone wallets cannot open this vault.
          Liana can watch a newer vault but can't spend with this key.</p>`),
        );
        if (isHeir) {
          // Tested: without the sequence Core signs but hands back an
          // unfinished transaction; with it, the network takes the spend
          // once the wait is over (docs/wallet-compatibility.md).
          const wait = Number(data!.timelock_blocks);
          expert.appendChild(
            el(`<p class="muted"><strong>One more step for the heir.</strong>
            Bitcoin Core won't add the waiting period to the payment by
            itself, and without it hands back an unfinished transaction.
            List each coin as an input with <code>"sequence": ${wait}</code>,
            for example:</p>`),
          );
          expert.appendChild(
            copyBlock(
              "Send with the wait (fill in the address and each coin)",
              `bitcoin-cli -rpcwallet=heir -named sendall recipients='["YOUR_ADDRESS"]' inputs='[{"txid":"COIN_TXID","vout":0,"sequence":${wait}}]'`,
            ),
          );
          expert.appendChild(
            el(`<p class="muted"><code>bitcoin-cli -rpcwallet=heir listunspent</code>
            lists the coins. Each one can move only after it has
            ${wait.toLocaleString()} confirmations; before that the network
            refuses it.</p>`),
          );
        }
        expert.appendChild(
          copyBlock(
            "Receive descriptor (with secret key)",
            data!.descriptor_external.split(xpub).join(xprv),
          ),
        );
        expert.appendChild(
          copyBlock(
            "Change descriptor (with secret key)",
            data!.descriptor_internal.split(xpub).join(xprv),
          ),
        );
        spliced = true;
      }
    } catch {
      // fall through to bare key
    }

    expert.appendChild(
      el(`<p class="muted"><strong>The secret key on its own.</strong> ${
        spliced
          ? "Only needed if a wallet asks for the key separately."
          : "Give this and the watch-only descriptors below to the wallet. Together they restore spending."
      } Derivation path: m/86'/${data!.network === "bitcoin" ? 0 : 1}'/0'.</p>`),
    );
    expert.appendChild(copyBlock("Account secret key (xprv)", xprv));

    result.appendChild(expert);
  }

  /* ---- watch-only + help sections ---- */
  main.appendChild(
    el(`
    <div>
      <h2>Just want to check the money is there?</h2>
      <p class="muted">No password needed. The easy way: open
      blockstream.info or mempool.space and search for the deposit address
      you funded. You'll see the balance and every payment, with GhostKey
      nowhere in the loop. If one of those sites won't load for you, try
      the other. One caveat: whichever you use can see which address you
      looked up. To check privately, watch the vault in your own Bitcoin
      Core (see the expert section just below).</p>
    </div>
  `),
  );
  // H3 (#118): the raw watch-only descriptors are expert material — keep
  // them out of the heir's default view, behind a labelled disclosure.
  const watchExpert = el(`
    <details class="expert">
      <summary>For a Bitcoin expert: watch the whole vault</summary>
      <p class="muted">Import a descriptor below into Bitcoin Core (version
      26 or newer), which understands the timelock. Ordinary wallets like
      Sparrow cannot read these.</p>
    </details>
  `);
  watchExpert.appendChild(copyBlock("Receive descriptor (watch-only)", data.descriptor_external));
  watchExpert.appendChild(copyBlock("Change descriptor (watch-only)", data.descriptor_internal));
  main.appendChild(watchExpert);

  main.appendChild(
    el(`
    <div>
      <h2>Good to know</h2>
      <ol class="muted">
        <li>This vault is on the <strong>${esc(data.network)}</strong> network.</li>
        <li>The inheritance timer is part of the Bitcoin script itself:
        if ${data.timelock_blocks.toLocaleString()} blocks
        (about ${Math.round((data.timelock_blocks * 10) / 60 / 24)} days)
        pass without the money moving, your heir's key can also spend it.
        Moving the funds with your key restarts that clock.</li>
        <li>If you're stuck, any Bitcoin-savvy person can help using just
        this file. Show them this page. They do not need your password
        to verify the funds exist.</li>
      </ol>
      <p class="muted">Vault reference: <span class="mono">${esc(data.vault_id)}</span></p>
    </div>
  `),
  );
}

render();
