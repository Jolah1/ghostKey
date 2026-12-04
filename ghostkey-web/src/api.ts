/**
 * Typed client for the ghostkey-server REST API.
 *
 * The shapes mirror `crates/ghostkey-server/src/routes.rs`. If those
 * structs change, regenerate or update this file by hand — there is no
 * code generation in this project on purpose (the surface is tiny and
 * a hand-written client keeps the dependency footprint minimal).
 */

export type VaultStatus =
  | "unfunded"
  | "ok"
  | "warning"
  | "alarmed"
  | "timelock_started"
  | "claiming"
  | "claimed"
  | "frozen";

export interface VaultListItem {
  id: string;
  label: string | null;
  status: VaultStatus;
  next_deadline_at: string; // RFC3339
}

/** The heir's decrypted details for the owner's dashboard. Backed by
 *  `crates/ghostkey-server/src/routes.rs::HeirProfileView`. */
export interface HeirProfileView {
  name: string | null;
  contact: string | null;
  channel: string | null;
  note: string | null;
  /** The owner's name as the heir knows them ("Mum"). Missing on older
   *  servers; null when not set, and messages say "someone close to you". */
  from_name?: string | null;
  /** When a provider last confirmed it delivered something to this
   *  address (#327). `null` means we have no proof, which is NOT the
   *  same as a bad address — it reads null until the owner runs a
   *  practice, because that is the first message the heir is sent. */
  contact_verified_at: string | null;
}

export interface VaultView {
  id: string;
  label: string | null;
  network: string;
  timelock_blocks: number;
  checkin_period_secs: number;
  grace_period_secs: number;
  status: VaultStatus;
  created_at: string;
  last_checkin_at: string | null;
  next_deadline_at: string;
  /** When the heir becomes eligible to claim if the owner doesn't check in.
   *  Surfaced by the dashboard as "X days until heir is notified". */
  claim_eligible_at?: string | null;
  /** Present only when `status === "frozen"`: when the panic freeze
   *  auto-releases (90 days after activation). */
  panic_frozen_until?: string | null;
  /** Whether the owner's reminder email has been confirmed via the
   *  verification link. Absent/null when the vault has no email on
   *  file; `false` drives the dashboard's "confirm your email" card. */
  owner_contact_verified?: boolean | null;
   /** The money has arrived but the check-in clock is not running,
    *  because the owner's email is still unconfirmed (#326). Present
    *  only on the owner `GET /vaults/:id`. Distinguishes the two
    *  things `status: "unfunded"` means: waiting for coins, and coins
    *  are here and waiting for you. */
  activation_held?: boolean | null;
  /** No heir chosen yet: inheritance was skipped at setup. The check-in
   *  clock stays off until the owner chooses one. Owner `GET` only. */
  heir_pending?: boolean | null;
  /** Can we reach the heir (#327)? `unreachable`: the last message to
   *  them bounced or was marked as spam. `unconfirmed`: nothing sent to
   *  them has ever been confirmed delivered. `confirmed`: something was.
   *  Absent when the heir isn't on email, because only email tells us
   *  a message arrived. Only on the owner `GET /vaults/:id`. */
  heir_reachability?: "unreachable" | "unconfirmed" | "confirmed" | null;
  /** Where the vault stands with the heir code. `upgrade`: an older
   *  vault whose heir key GhostKey could still open; it can move to a
   *  code. `unshared`: the owner hasn't confirmed giving the code.
   *  `shared`. Absent when there's no heir key here, or a claim is
   *  underway. Only on the owner `GET /vaults/:id`. */
  heir_code_state?: "upgrade" | "unshared" | "shared" | null;
  /** The last practice run's heir-code result: true = the code worked,
   *  false = the heir said they don't have it. Absent = not tested. */
  drill_code_ok?: boolean | null;
  /** Whether a trusted contact is on file. Gates the panic-stop
   *  copy's "your trusted contact will be alerted" promise — only
   *  rendered when true (issue #70). Absent on list/create
   *  responses. */
  has_trusted_contact?: boolean | null;
  /** Descriptor pair. Present only on the owner-authenticated
   *  `GET /vaults/:id`; embedded into the downloadable independence
   *  proof so the owner can reconstruct the wallet without GhostKey. */
  descriptor_external?: string | null;
  descriptor_internal?: string | null;
  /** Rough wall-clock time the on-chain timelock matures (RFC3339), from
   *  the server's cached maturity scan. Present only on the owner
   *  `GET /vaults/:id` when the vault has been scanned and hasn't matured.
   *  Drives the "waiting to claim — unlocks around <date>" copy. */
  unlock_eta?: string | null;
  /** A deposit's on-chain lock ends soon or has ended (#94). */
  refresh_due?: boolean;
  /** The vault is in the older format and can move to the new one (#389). */
  upgrade_available?: boolean;
  /** A locked goal: the owner can spend from this time (Unix seconds). */
  locked_until?: number | null;
  /** A locked goal: the heir can claim from this time (Unix seconds). */
  heir_unlock_at?: number | null;
  /** Claim fire-drill progress (#223): when the owner last sent a
   *  practice run, when the heir first opened it, and when the heir
   *  finished it. Present only on the owner `GET /vaults/:id`. */
  drill_started_at?: string | null;
  drill_opened_at?: string | null;
  drill_completed_at?: string | null;
}

export interface CreateVaultRequest {
  label: string | null;
  network: string;
  descriptor_external: string;
  descriptor_internal: string;
  timelock_blocks: number;
  checkin_period_secs: number;
  grace_period_secs: number;
  owner_contact?: string | null;
  owner_contact_channel?: "sms" | "email" | "whatsapp" | null;
  heir_contact?: string | null;
}

/**
 * One party's xpub material. Either supply `fingerprint` alongside a
 * bare xpub string, or paste an origin-tagged xpub
 * (`[fingerprint/86'/0'/0']xpub6C...`) and leave `fingerprint` undefined.
 *
 * Sparrow, BlueWallet desktop, Specter, and Coldcard all export the
 * origin-tagged form by default. Mobile BlueWallet exports the bare
 * form plus a separate fingerprint string.
 */
export interface PartyXpub {
  xpub: string;
  fingerprint?: string | null;
}

/**
 * The web-friendly setup request: the server builds the Taproot
 * descriptor itself from the two xpubs. See
 * `crates/ghostkey-server/src/routes.rs::create_vault_from_xpub`.
 */
export interface CreateVaultFromXpubRequest {
  label: string | null;
  network: string;
  owner: PartyXpub;
  heir: PartyXpub;
  timelock_blocks: number;
  checkin_period_secs: number;
  grace_period_secs: number;
  owner_contact?: string | null;
  /** Optional channel hint for the owner contact above. Defaults to
   *  `"email"` server-side when an `owner_contact` is supplied
   *  without an explicit channel. Mirrors `heir_contact_channel`. */
  owner_contact_channel?: "sms" | "email" | "whatsapp" | null;
  heir_contact?: string | null;
  heir_contact_channel?: "sms" | "email" | "whatsapp" | null;
  /**
   * Optional sealed material from the in-browser password-vault flow.
   * When present, the server stores the ciphertexts verbatim and the
   * vault is openable on any device with email + password. When omitted,
   * the legacy "bring-your-own-wallet" flow is used and the owner_token
   * returned in the response is the only credential.
   *
   * Mirrors `crates/ghostkey-server/src/routes.rs::SealedSetup`.
   */
  sealed?: SealedSetup | null;
  /** A locked goal's dates (Unix seconds). Only while the server has
   *  locked goals switched on. */
  locked?: { owner_after: number; heir_after: number } | null;
  /** F4: trusted contact who will be alerted if the owner triggers
   *  a panic-stop. Optional. */
  trusted_contact?: string | null;
  trusted_contact_channel?: "sms" | "email" | "whatsapp" | null;
  /** #98 Part 2 (item 3): named, personal first contact. The owner's
   *  display name and a short note, shown to the heir in the claim
   *  message. Both optional, sealed at rest server-side. */
  from_name?: string | null;
  heir_note?: string | null;
}

/** Snake-cased to match the Rust struct exactly; the server is the
 *  source of truth for this shape. See sealing.ts for how each blob
 *  is produced in the browser. */
export interface SealedSetup {
  password_salt_b64: string;
  password_kdf_mem_kib: number;
  password_kdf_iters: number;

  owner_xprv_ct_b64: string;
  owner_xprv_nonce_b64: string;
  owner_token_ct_b64: string;
  owner_token_nonce_b64: string;

  /** Absent for Door B vaults (heir holds their own key; the server
   *  stores nothing that can spend). When present, exactly one of
   *  `heir_code` (new vaults) or `claim_token_b64` (older apps) says
   *  how it was locked. */
  heir_xprv_ct_b64?: string;
  heir_xprv_nonce_b64?: string;

  owner_email_hash: string;
  /** Absent for Door B — the scheduler mints a fresh claim token at
   *  trigger time, since no heir secret is bound to it. */
  claim_token_b64?: string;
  /** Heir chosen later: the heir xprv sealed under the OWNER's password
   *  KEK. Sent alone: no claim token, no heir contact. */
  heir_xprv_owner_ct_b64?: string;
  heir_xprv_owner_nonce_b64?: string;
  /** The heir key is locked with an heir code. No claim token is sent. */
  heir_code?: HeirCodeSealBody;
}

/** What the server says about an heir code: how to turn it into a key,
 *  and the sealed check phrase. Mirrors `psbt_routes.rs::HeirCodeKdf`. */
export interface HeirCodeView {
  salt_b64: string;
  kdf_mem_kib: number;
  kdf_iters: number;
  check_ct_b64: string;
  check_nonce_b64: string;
}

/** A video message, locked. */
export interface SealedVideoBody {
  video_ct_b64: string;
  video_nonce_b64: string;
}

/** `GET /vaults/:id/heir-code/upgrade`. */
export interface HeirCodeUpgradeKit {
  claim_token_b64: string;
  heir_xprv_ct_b64: string;
  heir_xprv_nonce_b64: string;
  video: SealedVideoBody | null;
}

/** `POST /vaults/:id/heir-code/upgrade`. */
export interface HeirCodeUpgradeBody {
  heir_xprv_ct_b64: string;
  heir_xprv_nonce_b64: string;
  heir_code: HeirCodeSealBody;
  video?: SealedVideoBody;
}

/** How an heir key was locked with an heir code, plus the code sealed
 *  under the owner's password so the owner can show it again. Mirrors
 *  `routes.rs::HeirCodeSeal`. */
export interface HeirCodeSealBody {
  salt_b64: string;
  kdf_mem_kib: number;
  kdf_iters: number;
  owner_ct_b64: string;
  owner_nonce_b64: string;
  /** The check phrase sealed under the code's check key. */
  check_ct_b64: string;
  check_nonce_b64: string;
}

/** One vault entry returned after one-time recovery-link exchange. */
export interface FoundVault {
  id: string;
  label: string | null;
  status: VaultStatus;
  created_at: string;
  next_deadline_at: string;
  /** A locked goal's dates (Unix seconds); absent for other vaults. */
  locked_until?: number;
  heir_unlock_at?: number;
}

export interface OwnerRecoveryBundle {
  vault: FoundVault;
  sealed_blobs: SealedBlobsView;
}

export interface OwnerRecoveryExchange {
  owner_email: string;
  vaults: OwnerRecoveryBundle[];
}

/** Sealed blobs the server hands the owner's browser during cross-device
 *  recovery. The browser unwraps these locally with the password. */
export interface SealedBlobsView {
  vault_id: string;
  password_salt_b64: string;
  password_kdf_mem_kib: number;
  password_kdf_iters: number;
  owner_xprv_ct_b64: string;
  owner_xprv_nonce_b64: string;
  owner_token_ct_b64: string;
  owner_token_nonce_b64: string;
  network: string;
  timelock_blocks: number;
  /** Owner descriptor key fragment (`[fp/86'/0'/0']xpub.../0/*`). The
   *  "add a heir" flow strips the `/0/*` suffix and passes the rest as
   *  an origin-tagged `owner.xpub` so the new sibling vault is built
   *  under the identical owner key. `null` on legacy rows. */
  owner_xpub_fragment_external?: string | null;
  /** Heir chosen later: the heir key sealed under the owner's password,
   *  plus the heir descriptor fragment to check it against before
   *  re-sealing. Null once an heir is chosen. */
  heir_xprv_owner_ct_b64?: string | null;
  heir_xprv_owner_nonce_b64?: string | null;
  heir_xpub_fragment_external?: string | null;
  /** Heir-code vaults: the code sealed under the owner's password, and
   *  how the code turns into a key (to seal a new video message). */
  heir_code_owner_ct_b64?: string | null;
  heir_code_owner_nonce_b64?: string | null;
  heir_code?: HeirCodeView | null;
}

/** First external (receive) address derived from the vault descriptor.
 *  Public information; no auth required. */
export interface VaultAddressView {
  vault_id: string;
  network: string;
  address: string;
}

export interface VaultBalanceView {
  vault_id: string;
  network: string;
  confirmed_sat: number;
  unconfirmed_sat: number;
  total_sat: number;
  /** Of `unconfirmed_sat`, a deposit from someone else still confirming
   *  (the rest is change from a send). Missing on older servers. */
  incoming_sat?: number;
}

/** Response from `GET /vaults/:id/balance/last`: the balance the last
 *  successful chain scan saw, read from the server's database. */
export interface LastBalanceView extends VaultBalanceView {
  /** When that scan finished (RFC3339). */
  checked_at: string;
}

/** Response from `POST /vaults/:id/send/signed`: the owner's send. */
export interface OwnerSendResponse {
  txid: string;
  explorer_url: string;
  sent_sat: number;
  fee_sat: number;
  remaining_sat: number;
}

export interface AssistChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface CheckinResponse {
  vault_id: string;
  last_checkin_at: string;
  next_deadline_at: string;
  status: VaultStatus;
}

export interface VaultEvent {
  id: number;
  vault_id: string;
  kind: string;
  detail: unknown | null;
  created_at: string;
}

/**
 * What the heir sees after clicking their claim link.
 *
 * The server omits any field that would be useful to an attacker or
 * unhelpful to the heir (descriptor strings, owner xpub, raw contact
 * value). Channel is a hint about how the link arrived; display name
 * is the heir's own name as the owner typed it during setup.
 *
 * Backed by `crates/ghostkey-server/src/routes.rs::ClaimView`.
 */
export interface ClaimView {
  vault_id: string;
  label: string | null;
  network: string;
  status: VaultStatus;
  timelock_blocks: number;
  next_deadline_at: string;
  heir_channel: string | null;
  heir_display_name: string | null;
  /** The owner's name as the heir knows them, when given. */
  owner_name?: string | null;
  /** When the claim-challenge safety wait ends and the claim can be
   *  completed. Absent/null when there's no wait (window disabled or
   *  already elapsed). While set in the future, the claim page shows
   *  the wait screen and the claim endpoints answer 409. */
  claim_available_at?: string | null;
  /** True when this link is a practice run (#223): the page walks the
   *  heir through the claim without moving anything. Optional so an
   *  older server (which never sends it) reads as "not a drill". */
  drill?: boolean;
  /** Set only after the claim completed: the txid of the broadcast
   *  that moved the funds. The page shows the heir their receipt
   *  instead of a "link already used" dead end. */
  claimed_txid?: string | null;
  /** Explorer link for `claimed_txid`. */
  claimed_explorer_url?: string | null;
  /** Present when the heir's key is locked with an heir code: the page
   *  asks for the code, and opens the video with it. */
  heir_code?: HeirCodeView | null;
}

/** Response from `POST /vaults/:id/drill` (#223). */
export interface DrillStartView {
  vault_id: string;
  started_at: string;
  /** Whether a practice message was queued for the heir. False when
   *  the vault has no deliverable heir contact. */
  heir_notified: boolean;
  /** The practice link, so the owner can also share it directly. A
   *  drill link cannot reach key material or move coins. */
  claim_url: string;
  /** The practice code the heir can type at the site instead (#393). */
  code?: string;
}

/** Response from `POST /claim/:token/drill-complete` (#223). */
export interface DrillCompleteView {
  completed_at: string;
}

/** On-chain unlock estimate, from `GET /claim/:token/unlock-estimate`.
 *  The CSV timelock is separate from the server's safety wait: the funds
 *  can't move until the coins are `timelock_blocks` deep, regardless of
 *  what the server allows. */
export interface UnlockEstimateView {
  /** True once the timelock has elapsed — the claim can complete now. */
  matured: boolean;
  /** Chain tip height at the estimate. */
  tip_height: number;
  /** Block at/after which the heir can spend, or null when no confirmed
   *  coin yet anchors the timelock. */
  unlock_height: number | null;
  /** Blocks left until maturity (0 once reached). */
  blocks_remaining: number;
  /** Rough wall-clock unlock time (RFC3339), or null when matured or not
   *  yet anchored. "Around": block spacing drifts. */
  unlock_eta: string | null;
}

/** Owner-side video metadata from `GET /vaults/:id/video` (#222).
 *  Mirrors `video_routes.rs::VideoStatusView`. */
export interface VideoStatusView {
  has_video: boolean;
  mime: string | null;
  duration_ms: number | null;
  created_at: string | null;
}

/** The heir's claim token from `GET /vaults/:id/claim-token` (#222).
 *  Mirrors `video_routes.rs::ClaimTokenView`. */
export interface ClaimTokenView {
  claim_token_b64: string;
}

/** Encrypted owner video message returned by `GET /claim/:token/video`
 *  (#85). The clip is sealed under the claim-token KEK; the signature is
 *  verified client-side against `owner_xpub`. */
export interface ClaimVideoView {
  vault_id: string;
  video_ct_b64: string;
  video_nonce_b64: string;
  mime: string;
  duration_ms: number | null;
  owner_sig_b64: string;
  signed_sha256_hex: string;
  owner_xpub: string;
}

/**
 * Heir-claim PSBT build request. The heir supplies the destination
 * Bitcoin address (where the funds should land) and optionally a fee
 * rate in sat/vB. The server reconstructs the vault from its stored
 * descriptor pair, scans the chain for UTXOs at vault addresses, and
 * returns an unsigned PSBT that takes the timelocked recovery branch.
 *
 * Backed by `crates/ghostkey-server/src/psbt_routes.rs::BuildClaimPsbtRequest`.
 */
export interface BuildClaimPsbtRequest {
  destination: string;
  fee_rate_sat_per_vb?: number | null;
}

export interface BuildClaimPsbtResponse {
  psbt_b64: string;
  total_input_sats: number;
  output_sats: number;
  fee_sats: number;
  network: string;
  /**
   * Whether the server was able to finalise the PSBT without the
   * heir's signature. For a watch-only build this is always false —
   * the heir's wallet still has to sign before broadcast.
   */
  finalized: boolean;
}

export interface BroadcastClaimRequest {
  signed_psbt_b64: string;
}

export interface BroadcastClaimResponse {
  txid: string;
  explorer_url: string;
}

/**
 * Returned by `GET /claim/:token/sealed-heir` for password-vault
 * claims. The browser unwraps `heir_xprv_ct_b64` locally using a KEK
 * derived from the raw claim token (HKDF-SHA256, same path the setup
 * browser used to seal it). Door A stores that claim token reversibly
 * under the production master key for future delivery, so DB + master
 * key can also open it.
 *
 * Backed by
 * `crates/ghostkey-server/src/psbt_routes.rs::SealedHeirView`.
 */
export interface SealedHeirView {
  vault_id: string;
  network: string;
  timelock_blocks: number;
  heir_xprv_ct_b64: string;
  heir_xprv_nonce_b64: string;
  /** Public watch-only descriptor pair. Lets the heir's browser build a
   *  self-contained recovery file (block B) it can sign offline. */
  descriptor_external: string;
  descriptor_internal: string;
  /** Present when the key is locked with an heir code: the heir types
   *  the code and the browser re-derives the key with these. */
  heir_code?: HeirCodeView;
}

/** Cached BTC/USD spot price for fiat display. Backed by
 *  `crates/ghostkey-server/src/price.rs::PriceView`. */
export interface PriceView {
  usd_per_btc: number;
  /** Naira per BTC at the Nigerian market rate; null if unavailable
   *  (or from a server that predates naira). */
  ngn_per_btc?: number | null;
  fetched_at: string;
  /** True when the server is serving a stale cached value (a refresh
   *  failed). The UI can show the estimate more cautiously. */
  stale: boolean;
}

/** A savings goal (#367). Only the title is required. */
export interface SavingsGoal {
  title: string;
  amount_sat: number | null;
  /** YYYY-MM-DD */
  target_date: string | null;
}

/** One of several goals, with what has been put into it. */
export interface SavingsGoalView extends SavingsGoal {
  id: string;
  /** The goal's ledger total. Can exceed the vault balance after a send
   *  made outside GhostKey, so show min(saved, balance). */
  saved_sat: number;
  created_at: string;
}

/** A deposit waiting for "which goal is this for?". */
export interface UnsortedDeposit {
  outpoint: string;
  amount_sat: number;
  seen_at: string;
}

/** `GET /vaults/:id/savings` (owner). */
export interface SavingsView {
  /** Everything ever put aside. Only goes up. */
  total_saved_sat: number;
  deposit_count: number;
  /** Most recent first, up to 50. */
  deposits: { amount_sat: number; height: number; seen_at: string; spent: boolean }[];
  /** The first goal, for screens that only show one. */
  goal: SavingsGoal | null;
  /** Every goal, oldest first (up to 10). */
  goals: SavingsGoalView[];
  /** Deposits since the first goal that haven't been sorted yet. */
  unsorted: UnsortedDeposit[];
  /** "Your year in savings": this calendar year (UTC) so far. */
  this_year: {
    year: number;
    total_sat: number;
    deposit_count: number;
    /** 1 to 12, or null with no deposits this year. */
    best_month: number | null;
    best_month_sat: number;
  };
  /** Weeks (or months) in a row with something added. */
  streak?: SavingsStreak;
  reminder: SavingsReminder | null;
  /** Reminders only go to a confirmed email. */
  owner_email_confirmed: boolean;
}

export type ChallengeKind = "hold" | "goal_by_date" | "every_month" | "week52";

/** One savings challenge (`GET /vaults/:id/savings/challenges`). Fields
 *  that don't apply to a kind are null. */
export interface ChallengeView {
  id: string;
  kind: ChallengeKind;
  state: "going" | "done" | "over" | "stopped";
  started_at: string;
  ended_at: string | null;
  completed_at: string | null;
  /** 0 to 100. */
  pct: number;
  on_track: boolean | null;
  saved_sat: number | null;
  target_sat: number | null;
  hold_months: number | null;
  ends_at: string | null;
  goal_id: string | null;
  /** YYYY-MM-DD */
  target_date: string | null;
  per_week_sat: number | null;
  year: number | null;
  /** 1 to 12: the first month that counts. */
  from_month: number | null;
  /** January to December. */
  months: boolean[] | null;
  week1_sat: number | null;
  week: number | null;
  due_so_far_sat: number | null;
  this_week_sat: number | null;
}

export interface JoinChallenge {
  kind: ChallengeKind;
  hold_months?: number;
  goal_id?: string;
  week1_sat?: number;
}

/** A savings streak. The period follows the reminder (monthly without
 *  one). Any amount counts; missing a period only restarts the count. */
export interface SavingsStreak {
  cadence: "weekly" | "monthly";
  current: number;
  best: number;
  saved_this_period: boolean;
  /** When the current period ends (RFC 3339, UTC). */
  period_ends_at: string;
}

/** The optional savings reminder (#367). */
export interface SavingsReminder {
  cadence: "weekly" | "monthly";
  amount_sat: number | null;
  /** RFC 3339 */
  next_at: string;
}

/** Response from `POST /vaults/:id/panic`. */
export interface PanicResponse {
  vault_id: string;
  status: string;
  frozen_until: string;
}

/** The server labels its errors ("validation: …", "conflict: …") for
 *  its own logs. People see the message without the label. */
export function plainServerMessage(raw: string): string {
  const m = /^(validation|conflict):\s*/i.exec(raw);
  if (!m) return raw;
  const rest = raw.slice(m[0].length);
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public body: unknown,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/**
 * Base URL of the API.
 *
 * - In dev: Vite proxies `/api/*` to the local server, so `/api` works.
 * - In prod on a single host: keep `/api` and reverse-proxy at the edge.
 * - In prod with split hosts (e.g. Cloudflare Pages + VPS): set
 *   `VITE_API_BASE=https://api.example.com` in the build environment.
 */
const BASE: string =
  ((import.meta as unknown as { env?: { VITE_API_BASE?: string } }).env
    ?.VITE_API_BASE ?? "/api");

/**
 * Per-vault owner authentication.
 *
 * Most server routes require an `Authorization: Bearer <token>` header
 * that maps to a SHA-256 hash stored at vault creation time. The token
 * is returned exactly once in the `CreatedVault` response and is
 * persisted on the client (see `vaultStore.ts`). It never appears in
 * a URL or a query string.
 *
 * Pass `null` or omit the argument for routes that don't need auth
 * (`/health`, `/claim/:token/*`, the create-vault endpoints
 * themselves).
 */
function authHeaders(token?: string | null): Record<string, string> {
  return token ? { authorization: `Bearer ${token}` } : {};
}

async function request<T>(
  path: string,
  init: RequestInit = {},
  ownerToken?: string | null,
): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...authHeaders(ownerToken),
      ...(init.headers ?? {}),
    },
  });
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? (JSON.parse(text) as unknown) : null;
  } catch {
    // Non-JSON body — a proxy or CDN error page, not our server.
    // Leave body null so the status line below becomes the message
    // instead of a raw SyntaxError reaching the user.
  }
  if (!res.ok) {
    const raw =
      (body && typeof body === "object" && "error" in body
        ? String((body as { error: unknown }).error)
        : null) ?? `${res.status} ${res.statusText}`;
    throw new ApiError(res.status, body, plainServerMessage(raw));
  }
  return body as T;
}

/**
 * Response shape from `POST /vaults` and `POST /vaults/from-xpub`.
 * The `owner_token` field is the bearer credential the caller must
 * keep — it's never returned again by any other route.
 */
export interface CreatedVault extends VaultView {
  owner_token: string;
}

export const api = {
  health: () =>
    request<{
      ok: boolean;
      version: string;
      /** The git commit the server was built from, or "unknown". */
      commit?: string;
      demo_mode: boolean;
      /** Which Bitcoin network the server wants the UI to default
       *  new vaults to. Mirrors GHOSTKEY_DEFAULT_NETWORK on the
       *  server side. Falls back to `"testnet"` on older servers
       *  that don't yet emit this field. */
      default_network?: "bitcoin" | "testnet" | "signet" | "regtest";
      /** Whether the AI onboarding guide is reachable. False on older
       *  servers that don't yet emit the field; the UI treats it as off. */
      assist_enabled?: boolean;
      /** VAPID public key for web push, or null/absent when the
       *  server has no push keypair configured. Presence gates the
       *  reminder opt-in card on the dashboard. */
      push_public_key?: string | null;
      /** Which contact channels this server can actually deliver
       *  (#277). Absent on older servers — treated as deliverable so
       *  a stale pairing doesn't lock every channel away. The setup
       *  and edit-heir flows disable channels reported false. */
      email_enabled?: boolean;
      sms_enabled?: boolean;
      whatsapp_enabled?: boolean;
      /** Locked goals are live on this server. Absent on servers that
       *  don't have them yet: the app then never mentions locking. */
      locked_goals_enabled?: boolean;
    }>("/health"),
  getVault: (id: string, ownerToken: string | null) =>
    request<VaultView>(`/vaults/${id}`, {}, ownerToken),
  /** Owner-only: the heir's decrypted details (name, contact, channel,
   *  and the note left for them) for the dashboard heir panel. */
  getVaultHeir: (id: string, ownerToken: string | null) =>
    request<HeirProfileView>(`/vaults/${id}/heir`, {}, ownerToken),
  /** Owner-only: your name as your heirs know you. Empty clears it. */
  setOwnerName: (id: string, ownerToken: string | null, fromName: string) =>
    request<HeirProfileView>(
      `/vaults/${id}/owner-name`,
      { method: "PUT", body: JSON.stringify({ from_name: fromName }) },
      ownerToken,
    ),
  /** Owner-only: change how the heir is reached (contact address +
   *  channel). The heir's name is preserved server-side. Returns the
   *  updated profile. On `heir_derived` vaults the server refuses an
   *  address change (400) because the heir's key is tied to their email. */
  /** Advisory address check (#327). Stores nothing, needs no auth, and
   *  never blocks a save — it exists so a typo like `gmial.com` gets
   *  questioned in front of the owner, who is the only person who knows
   *  the right answer. The domain list lives on the server so there is
   *  only ever one of it. */
  /** #393: swap the code from the heir's message for the claim it opens.
   *  404 when no live claim or practice has that code. */
  claimByCode: (code: string) =>
    request<{ token: string }>("/claim-code", { method: "POST", body: JSON.stringify({ code }) }),
  checkContact: (address: string) =>
    request<{ ok: boolean; message: string; suggestion: string | null }>(
      "/contact/check",
      { method: "POST", body: JSON.stringify({ address }) },
    ),

  updateVaultHeir: (
    id: string,
    ownerToken: string | null,
    body: { contact: string; channel: "sms" | "email" | "whatsapp" },
  ) =>
    request<HeirProfileView>(
      `/vaults/${id}/heir`,
      { method: "PUT", body: JSON.stringify(body) },
      ownerToken,
    ),
  /** Owner-only: what's been put aside, recent deposits, and the goal. */
  getSavings: (id: string, ownerToken: string | null) =>
    request<SavingsView>(`/vaults/${id}/savings`, {}, ownerToken),
  /** Owner-only: set or replace the savings goal. */
  setSavingsGoal: (id: string, ownerToken: string | null, goal: SavingsGoal) =>
    request<SavingsView>(
      `/vaults/${id}/savings/goal`,
      { method: "PUT", body: JSON.stringify(goal) },
      ownerToken,
    ),
  /** Owner-only: remind me to save, weekly or monthly, by email. */
  setSavingsReminder: (
    id: string,
    ownerToken: string | null,
    body: { cadence: "weekly" | "monthly"; amount_sat: number | null },
  ) =>
    request<SavingsView>(
      `/vaults/${id}/savings/reminder`,
      { method: "PUT", body: JSON.stringify(body) },
      ownerToken,
    ),
  /** Owner-only: stop the savings reminders. */
  clearSavingsReminder: (id: string, ownerToken: string | null) =>
    request<null>(`/vaults/${id}/savings/reminder`, { method: "DELETE" }, ownerToken),
  /** Owner-only: every savings challenge, newest first. */
  getChallenges: (id: string, ownerToken: string | null) =>
    request<{ challenges: ChallengeView[] }>(`/vaults/${id}/savings/challenges`, undefined, ownerToken),
  /** Owner-only: start a challenge. 409 if one of that kind is going. */
  joinChallenge: (id: string, ownerToken: string | null, join: JoinChallenge) =>
    request<{ challenges: ChallengeView[] }>(
      `/vaults/${id}/savings/challenges`,
      { method: "POST", body: JSON.stringify(join) },
      ownerToken,
    ),
  /** Owner-only: stop one. Nothing happens to the money. */
  stopChallenge: (id: string, ownerToken: string | null, challengeId: string) =>
    request<{ challenges: ChallengeView[] }>(
      `/vaults/${id}/savings/challenges/stop`,
      { method: "POST", body: JSON.stringify({ id: challengeId }) },
      ownerToken,
    ),
  /** Owner-only: add a goal (up to 10). */
  addSavingsGoal: (id: string, ownerToken: string | null, goal: SavingsGoal) =>
    request<SavingsView>(
      `/vaults/${id}/savings/goals`,
      { method: "POST", body: JSON.stringify(goal) },
      ownerToken,
    ),
  /** Owner-only: change one goal; its money stays. */
  updateSavingsGoal: (
    id: string,
    ownerToken: string | null,
    goalId: string,
    goal: SavingsGoal,
  ) =>
    request<SavingsView>(
      `/vaults/${id}/savings/goals`,
      { method: "PUT", body: JSON.stringify({ id: goalId, ...goal }) },
      ownerToken,
    ),
  /** Owner-only: remove one goal. Its money becomes "not in a goal". */
  removeSavingsGoal: (id: string, ownerToken: string | null, goalId: string) =>
    request<SavingsView>(
      `/vaults/${id}/savings/goals/remove`,
      { method: "POST", body: JSON.stringify({ id: goalId }) },
      ownerToken,
    ),
  /** Owner-only: "which goal is this for?" (null: not for a goal). */
  sortDeposit: (
    id: string,
    ownerToken: string | null,
    outpoint: string,
    goalId: string | null,
  ) =>
    request<SavingsView>(
      `/vaults/${id}/savings/sort`,
      { method: "POST", body: JSON.stringify({ outpoint, goal_id: goalId }) },
      ownerToken,
    ),
  /** Owner-only: move money between goals (null: "not in a goal"). */
  moveSavings: (
    id: string,
    ownerToken: string | null,
    body: { from_goal_id: string | null; to_goal_id: string | null; amount_sat: number },
  ) =>
    request<SavingsView>(
      `/vaults/${id}/savings/move`,
      { method: "POST", body: JSON.stringify(body) },
      ownerToken,
    ),
  /** Owner-only: after a send, take it off the goal it was for. */
  spendFromGoal: (
    id: string,
    ownerToken: string | null,
    goalId: string,
    amountSat: number,
  ) =>
    request<SavingsView>(
      `/vaults/${id}/savings/spend`,
      { method: "POST", body: JSON.stringify({ goal_id: goalId, amount_sat: amountSat }) },
      ownerToken,
    ),
  /** Owner-only: remove the goal. Saving carries on exactly as before. */
  clearSavingsGoal: (id: string, ownerToken: string | null) =>
    request<null>(`/vaults/${id}/savings/goal`, { method: "DELETE" }, ownerToken),
  /** Owner-initiated vault deletion. The server clears its metadata
   *  (vault row + cascaded events and notifications).
   *  On-chain funds remain spendable by the owner — GhostKey never
   *  held the keys. Returns 204; we return null. */
  deleteVault: (id: string, ownerToken: string) =>
    request<null>(`/vaults/${id}`, { method: "DELETE" }, ownerToken),
  /** Register (or refresh — the server upserts on endpoint) this
   *  browser's push subscription so check-in reminders reach the
   *  device even when the tab is closed. Returns 204; we return null. */
  pushSubscribe: (
    id: string,
    sub: { endpoint: string; p256dh: string; auth: string },
    ownerToken: string,
  ) =>
    request<null>(
      `/vaults/${id}/push-subscriptions`,
      { method: "POST", body: JSON.stringify(sub) },
      ownerToken,
    ),
  /** Remove one device's subscription (keyed by endpoint). Other
   *  devices the owner subscribed stay registered. Idempotent. */
  pushUnsubscribe: (id: string, endpoint: string, ownerToken: string) =>
    request<null>(
      `/vaults/${id}/push-subscriptions`,
      { method: "DELETE", body: JSON.stringify({ endpoint }) },
      ownerToken,
    ),
  createVault: (req: CreateVaultRequest) =>
    request<CreatedVault>("/vaults", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  createVaultFromXpub: (req: CreateVaultFromXpubRequest) =>
    request<CreatedVault>("/vaults/from-xpub", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  /** Request a cross-device recovery email. The response is deliberately
   *  identical whether or not the hash belongs to a vault. */
  requestOwnerRecovery: (owner_email_hash: string) =>
    request<{ accepted: boolean }>("/recovery/request", {
      method: "POST",
      body: JSON.stringify({ owner_email_hash }),
    }),
  /** Atomically consume the one-time email challenge and receive the
   *  matching summaries + password-encrypted blobs. */
  exchangeOwnerRecovery: (token: string) =>
    request<OwnerRecoveryExchange>("/recovery/exchange", {
      method: "POST",
      body: JSON.stringify({ token }),
    }),
  /** The installed app's way in: the 6-digit code from the same sign-in
   *  email. 404 for any miss (wrong, used, expired, out of tries). */
  exchangeOwnerRecoveryCode: (owner_email_hash: string, code: string) =>
    request<OwnerRecoveryExchange>("/recovery/exchange-code", {
      method: "POST",
      body: JSON.stringify({ owner_email_hash, code }),
    }),
  /** Fetch sealed owner material for an already authenticated owner
   *  workflow. Public recovery uses the one-time exchange above. */
  getSealedBlobs: (id: string, ownerToken: string) =>
    request<SealedBlobsView>(
      `/vaults/${id}/sealed-blobs`,
      undefined,
      ownerToken,
    ),
  /** Next external (receive) address from the vault descriptor.
   *  Public; used to fund a freshly-created vault. */
  getVaultAddress: (id: string) =>
    request<VaultAddressView>(`/vaults/${id}/address`),
  /** Owner-only: the vault's confirmed history, block height and a
   *  suggested fee, so this browser can build and sign a send itself
   *  (#442). No keys involved. */
  getSpendCoins: (id: string, ownerToken: string) =>
    request<{
      network: string;
      chain_tip_height: number;
      funding: { tx_hex: string; confirmation_height: number }[];
      confirmed_sat: number;
      unconfirmed_sat: number;
      fee_rate_sat_per_vb: number;
      /** Each coin still in the vault (#94). */
      coins?: { outpoint: string; value_sat: number; confirmation_height: number | null }[];
      /** A fresh change address to refresh coins into, with its index. */
      refresh_address?: { address: string; index: number };
    }>(`/vaults/${id}/coins`, undefined, ownerToken),
  /** Owner-only (#387): the vault's public descriptors in the forms other
   *  wallets import. They let a wallet see the money, not spend it. */
  getExport: (id: string, ownerToken: string) =>
    request<{
      format: "standard" | "legacy" | "locked";
      network: string;
      descriptor_external: string;
      descriptor_internal: string;
      liana_descriptor?: string;
      core_import: string;
    }>(`/vaults/${id}/export`, undefined, ownerToken),
  /** Owner-only (#389): whether the vault can move to the new format, and
   *  the new descriptors, for this browser to check against its own. */
  getUpgrade: (id: string, ownerToken: string) =>
    request<{ available: boolean; descriptor_external?: string; descriptor_internal?: string }>(
      `/vaults/${id}/upgrade`,
      undefined,
      ownerToken,
    ),
  /** Owner-only (#389): one signed transaction per deposit, old format to
   *  new. `pending` ones are retried by the server until they're out. */
  ownerUpgradeSigned: (id: string, ownerToken: string, body: { txs: string[] }) =>
    request<{ moved: number; pending: number; fee_sat: number }>(
      `/vaults/${id}/upgrade/signed`,
      { method: "POST", body: JSON.stringify(body) },
      ownerToken,
    ),
  /** Owner-only: broadcast a refresh this browser signed. The server checks
   *  every output pays back into the vault (#94). */
  ownerRefreshSigned: (id: string, ownerToken: string, body: { tx_hex: string }) =>
    request<{ txid: string; fee_sat: number }>(
      `/vaults/${id}/refresh/signed`,
      { method: "POST", body: JSON.stringify(body) },
      ownerToken,
    ),
  /** Owner-only: broadcast a send this browser signed. The server checks
   *  it only spends this vault's coins and pays the address given. */
  ownerSendSigned: (id: string, ownerToken: string, body: { tx_hex: string; destination: string }) =>
    request<OwnerSendResponse>(
      `/vaults/${id}/send/signed`,
      { method: "POST", body: JSON.stringify(body) },
      ownerToken,
    ),
  /** Watch-only balance of the vault, synced from Esplora. Public:
   *  the descriptor's addresses are public, and the chain is public.
   *  Owners use this from the dashboard right after funding to confirm
   *  sats landed. */
  getVaultBalance: (id: string) =>
    request<VaultBalanceView>(`/vaults/${id}/balance`),
  /** Public: whether a transaction has a confirmation, by our server's
   *  own explorers. Lightning deposits ask this instead of taking the
   *  swap provider's word. */
  txConfirmed: (id: string, txid: string) =>
    request<{ confirmed: boolean }>(`/vaults/${id}/tx/${txid}/confirmed`),
  /** Public: broadcast a signed transaction that pays only this vault
   *  (a Lightning deposit's claim). The server refuses anything else. */
  relayDeposit: (id: string, hex: string) =>
    request<{ txid: string }>(`/vaults/${id}/lightning/broadcast`, {
      method: "POST",
      body: JSON.stringify({ hex }),
    }),
  /** The last known balance, at once and with no chain call; null before
   *  the vault's first scan. */
  getLastVaultBalance: async (id: string): Promise<LastBalanceView | null> => {
    try {
      return await request<LastBalanceView>(`/vaults/${id}/balance/last`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return null;
      throw e;
    }
  },
  /** AI onboarding guide. Server proxies to the Anthropic API with a
   *  pinned system prompt. The handler refuses to forward seed phrases,
   *  xprvs, or other secret-shaped strings. No vault auth — the chat
   *  is purely educational. Returns 503-style errors if the server has
   *  no ANTHROPIC_API_KEY configured. */
  assistChat: (messages: AssistChatMessage[]) =>
    request<{ reply: string }>("/assist/chat", {
      method: "POST",
      body: JSON.stringify({ messages }),
    }),

  /** Re-seal the owner token after vault creation. Solves the
   *  chicken-and-egg in the password-vault setup flow: the browser
   *  needs the server-issued owner_token before it can seal it, but
   *  vault creation is a single atomic call. We ship a placeholder
   *  during create and call this immediately after with the real one.
   *  Requires the freshly-issued owner_token as the Bearer credential. */
  sealOwnerToken: (
    id: string,
    ownerToken: string,
    body: { owner_token_ct_b64: string; owner_token_nonce_b64: string },
  ) =>
    request<null>(
      `/vaults/${id}/seal-owner-token`,
      { method: "POST", body: JSON.stringify(body) },
      ownerToken,
    ),
  /** Owner-only: choose who inherits on a vault set up without an heir.
   *  The heir key was opened with the password in this browser, checked
   *  against the descriptor, and re-sealed under a fresh claim token. */
  chooseHeir: (
    id: string,
    ownerToken: string | null,
    body: {
      name: string;
      contact: string;
      channel?: "email";
      heir_xprv_ct_b64: string;
      heir_xprv_nonce_b64: string;
      claim_token_b64?: string;
      heir_code?: HeirCodeSealBody;
      from_name?: string | null;
      heir_note?: string | null;
    },
  ) =>
    request<null>(
      `/vaults/${id}/heir/choose`,
      { method: "POST", body: JSON.stringify(body) },
      ownerToken,
    ),
  /** Owner-side video status (#222): whether this vault has a clip and
   *  its metadata. Never the ciphertext (the owner can't decrypt it —
   *  it's sealed under the claim-token KEK, not the password). */
  getVideoStatus: (id: string, ownerToken: string | null) =>
    request<VideoStatusView>(`/vaults/${id}/video`, {}, ownerToken),
  /** Remove the vault's video message (#222). */
  deleteVideo: (id: string, ownerToken: string | null) =>
    request<null>(`/vaults/${id}/video`, { method: "DELETE" }, ownerToken),
  /** The heir's claim token, released to the authenticated owner so the
   *  browser can seal a (re-)recorded video for an EXISTING vault under
   *  the claim-token KEK (#222) — the same sealing setup performs. 404
   *  for Door B / legacy vaults, which store no token at rest. */
  getVaultClaimToken: (id: string, ownerToken: string | null) =>
    request<ClaimTokenView>(`/vaults/${id}/claim-token`, {}, ownerToken),
  /** Owner-only: what the browser needs to move an older vault to an
   *  heir code (the kept link secret, the key and video locked under it). */
  getHeirCodeUpgradeKit: (id: string, ownerToken: string | null) =>
    request<HeirCodeUpgradeKit>(`/vaults/${id}/heir-code/upgrade`, {}, ownerToken),
  /** Owner-only: swap in the code-locked key (and video); the server
   *  forgets the link secret in the same step. */
  upgradeToHeirCode: (id: string, ownerToken: string | null, body: HeirCodeUpgradeBody) =>
    request<null>(
      `/vaults/${id}/heir-code/upgrade`,
      { method: "POST", body: JSON.stringify(body) },
      ownerToken,
    ),
  /** Owner-only: "I gave them the code." Stops the dashboard asking. */
  markHeirCodeShared: (id: string, ownerToken: string | null) =>
    request<null>(`/vaults/${id}/heir-code/shared`, { method: "POST" }, ownerToken),
  /** Store the owner's encrypted video message (#85). OwnerAuth via the
   *  freshly-issued owner_token. The clip is sealed under the claim-token
   *  KEK and signed with the owner key client-side; the server only ever
   *  sees ciphertext + signature. */
  uploadVideo: (
    id: string,
    ownerToken: string,
    body: {
      video_ct_b64: string;
      video_nonce_b64: string;
      mime: string;
      duration_ms: number | null;
      owner_sig_b64: string;
      signed_sha256_hex: string;
    },
  ) =>
    request<null>(
      `/vaults/${id}/video`,
      { method: "POST", body: JSON.stringify(body) },
      ownerToken,
    ),
  checkin: (id: string, ownerToken: string | null) =>
    request<CheckinResponse>(
      `/vaults/${id}/checkin`,
      { method: "POST" },
      ownerToken,
    ),
  /** Panic stop: freeze this vault for 90 days so no claim can
   *  proceed, and alert the trusted contact if one is on file. Free and
   *  signed-in. 409 when the vault is already frozen or claimed. */
  /** Add, change or (with null) remove the emergency contact: the person
   *  emailed if the owner ever freezes their savings. */
  setTrustedContact: (id: string, ownerToken: string | null, contact: string | null) =>
    request<{ has_trusted_contact: boolean }>(
      `/vaults/${id}/trusted-contact`,
      { method: "PUT", body: JSON.stringify({ contact }) },
      ownerToken,
    ),
  panicStop: (id: string, ownerToken: string | null) =>
    request<PanicResponse>(
      `/vaults/${id}/panic`,
      { method: "POST" },
      ownerToken,
    ),
  /** One-tap check-in from the link in a reminder or alarm email.
   *  No Authorization header — the per-cycle token in the URL IS
   *  the auth. Returns 404 if the token doesn't match, 409 if it
   *  was already tapped, 200 with the new deadline on success.
   *  Mirrors `crates/ghostkey-server/src/routes.rs::checkin_from_link`. */
  checkinFromLink: (id: string, token: string) =>
    request<CheckinResponse>(
      `/vaults/${id}/checkin-from-link/${encodeURIComponent(token)}`,
      { method: "POST" },
      null,
    ),
  /** Confirm the owner's reminder email from the link we sent. Same
   *  token-IS-the-auth model as `checkinFromLink`: works on a device
   *  that has never seen this vault. 204 on success (idempotent —
   *  tapping the link twice is still a success), 404 on a stale or
   *  wrong token. */
  verifyContact: (id: string, token: string) =>
    request<null>(
      `/vaults/${id}/verify-contact/${encodeURIComponent(token)}`,
      { method: "POST" },
      null,
    ),
  /** Re-send the confirmation email (OwnerAuth). 204 on success or
   *  when already verified; 409 if one was sent in the last minute. */
  resendVerification: (id: string, ownerToken: string | null) =>
    request<null>(
      `/vaults/${id}/resend-verification`,
      { method: "POST" },
      ownerToken,
    ),
  listEvents: (id: string, ownerToken: string | null) =>
    request<VaultEvent[]>(`/vaults/${id}/events`, {}, ownerToken),
  resolveClaim: (token: string) =>
    request<ClaimView>(`/claim/${encodeURIComponent(token)}`),
  /** Start a practice claim (#223): mints a drill token, emails the
   *  heir a clearly-labelled rehearsal link. Owner-authenticated. */
  startDrill: (id: string, ownerToken: string) =>
    request<DrillStartView>(
      `/vaults/${id}/drill`,
      { method: "POST" },
      ownerToken,
    ),
  /** The heir finished the practice walkthrough. Records the permanent
   *  fact on the vault and tells the owner. Idempotent. */
  /** `heirCode`: on a vault with an heir code, whether the heir's code
   *  worked ("ok", checked in their browser) or they don't have it. */
  completeDrill: (token: string, heirCode?: "ok" | "missing") =>
    request<DrillCompleteView>(
      `/claim/${encodeURIComponent(token)}/drill-complete`,
      heirCode
        ? { method: "POST", body: JSON.stringify({ heir_code: heirCode }) }
        : { method: "POST" },
    ),
  /** On-chain unlock estimate for this claim. Tells the heir when the
   *  funds actually become spendable (the CSV timelock), separate from
   *  the server's safety wait. Drives the "unlocks around <date>" screen. */
  claimUnlockEstimate: (token: string) =>
    request<UnlockEstimateView>(
      `/claim/${encodeURIComponent(token)}/unlock-estimate`,
    ),
  /** Fetch the owner's encrypted video message for this claim (#85).
   *  404 when the vault has no video. The browser decrypts it with the
   *  claim token and verifies `owner_sig_b64` against `owner_xpub`. */
  getClaimVideo: (token: string) =>
    request<ClaimVideoView>(`/claim/${encodeURIComponent(token)}/video`),
  buildClaimPsbt: (token: string, req: BuildClaimPsbtRequest) =>
    request<BuildClaimPsbtResponse>(
      `/claim/${encodeURIComponent(token)}/build-psbt`,
      { method: "POST", body: JSON.stringify(req) },
    ),
  broadcastClaim: (token: string, req: BroadcastClaimRequest) =>
    request<BroadcastClaimResponse>(
      `/claim/${encodeURIComponent(token)}/broadcast`,
      { method: "POST", body: JSON.stringify(req) },
    ),
  /** Password-vault flow: fetch the sealed heir xprv blob so the
   *  browser can unwrap it locally. Returns 404 for unknown tokens,
   *  409 if the token's already been used, 422 if this vault was
   *  not created with a password (legacy vault). */
  getSealedHeirXprv: (token: string) =>
    request<SealedHeirView>(`/claim/${encodeURIComponent(token)}/sealed-heir`),
  /** The vault's confirmed history, so the heir's browser can sign the
   *  claim itself (#390). Same claim-link checks as the claim. */
  getClaimCoins: (token: string) =>
    request<{
      network: string;
      chain_tip_height: number;
      funding: { tx_hex: string; confirmation_height: number }[];
      confirmed_sat: number;
      unconfirmed_sat: number;
      fee_rate_sat_per_vb: number;
    }>(`/claim/${encodeURIComponent(token)}/coins`),
  /** Broadcast a claim the heir's browser signed. The server never sees
   *  the heir's key. */
  heirClaimSigned: (token: string, body: { tx_hex: string; destination: string }) =>
    request<BroadcastClaimResponse>(`/claim/${encodeURIComponent(token)}/claim-signed`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  /**
   * Privacy-preserving landing-page analytics. Fire-and-forget — never
   * await this in a render path. The server returns 204 and tolerates
   * brief DB contention without surfacing an error, so a swallow on the
   * client side won't mask a real issue. See `analytics.rs` and
   * `DESIGN.md` § "What we measure and why".
   */
  trackEvent: (event: string, label?: string) =>
    fetch(`${BASE}/events`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(label ? { event, label } : { event }),
      // Use keepalive so a navigation away from the page doesn't
      // cancel the beacon. Falls back to a regular fetch on browsers
      // without keepalive support; the request is still cheap.
      keepalive: true,
    }).catch(() => {
      /* analytics failures are silent on purpose */
    }),
  /** Cached BTC/USD spot price for fiat display. Resolves to the rate or
   *  throws (503) when unavailable; callers hide the fiat line on error. */
  getPrice: () => request<PriceView>("/price"),
  /**
   * Subscribe an email to product updates. Backed by the server's
   * sealed-at-rest email list (`/newsletter` in `newsletter.rs`). The
   * server always answers 200 on a well-formed address whether or not
   * it was already on the list, so we never leak membership; a
   * malformed address throws a 400 the form can surface.
   */
  subscribeNewsletter: (email: string, source?: string) =>
    request<void>("/newsletter", {
      method: "POST",
      body: JSON.stringify(source ? { email, source } : { email }),
    }),
};
