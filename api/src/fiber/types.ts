import type {
  CkbHashType,
  CkbScript,
  FiberCurrency,
  FiberHashAlgorithm,
  FiberInvoiceStatus,
  FiberPaymentStatus,
} from '@bibdrop/shared';

export type {
  CkbHashType,
  CkbScript,
  FiberCurrency,
  FiberHashAlgorithm,
  FiberInvoiceStatus,
  FiberPaymentStatus,
};

/** Canonical lowercase `0x`-prefixed minimal hex quantity (no redundant leading zeros). */
export type HexQuantity = `0x${string}`;
export type HexU8 = HexQuantity;
export type HexU32 = HexQuantity;
export type HexU64 = HexQuantity;
export type HexU128 = HexQuantity;

/** 32-byte digest/hash serialized as `0x` + 64 lowercase hex chars. */
export type Hash256 = `0x${string}`;

/** Arbitrary byte slice serialized as `0x` + even-length lowercase hex chars (may be `0x`). */
export type SliceHex = `0x${string}`;

/** Molecule-serialized CKB entity bytes as `0x`-prefixed lowercase hex. */
export type EntityHex = `0x${string}`;

/** 33-byte compressed secp256k1 public key serialized as 66 lowercase hex chars WITHOUT `0x`. */
export type FiberPubkey = string;

export type FiberTransportType = 'tcp' | 'ws' | 'wss';

export interface UdtCellDep {
  type_id?: CkbScript | null;
  cell_dep?: {
    out_point: {
      tx_hash: Hash256;
      index: HexU32;
    };
    dep_type: 'code' | 'dep_group';
  } | null;
}

export interface UdtArgInfo {
  name: string;
  script: CkbScript;
  auto_accept_amount: HexU128 | null;
  cell_deps: UdtCellDep[];
}

export interface NodeInfoResult {
  version: string;
  commit_hash: string;
  pubkey: FiberPubkey;
  features: string[];
  node_name: string | null;
  addresses: string[];
  chain_hash: Hash256;
  open_channel_auto_accept_min_ckb_funding_amount: HexU64;
  auto_accept_channel_ckb_funding_amount: HexU64;
  default_funding_lock_script: CkbScript;
  tlc_expiry_delta: HexU64;
  tlc_min_value: HexU128;
  tlc_fee_proportional_millionths: HexU128;
  channel_count: HexU32;
  pending_channel_count: HexU32;
  peers_count: HexU32;
  udt_cfg_infos: UdtArgInfo[];
}

export interface ConnectPeerParams {
  /** Multiaddr, e.g. `/ip4/127.0.0.1/tcp/8226`. Precedence over `pubkey`/`addr_type` if set. */
  address?: string | null;
  /** Counterparty pubkey (66 lowercase hex, no `0x`). Resolved from local graph. */
  pubkey?: FiberPubkey | null;
  /** Save peer to peer store when connecting via `address`. Server defaults to `true`. */
  save?: boolean | null;
  /** Transport filter when connecting via `pubkey`. */
  addr_type?: FiberTransportType | null;
}

export interface PeerInfo {
  pubkey: FiberPubkey;
  address: string;
}

export interface ListPeersResult {
  peers: PeerInfo[];
}

export interface OpenChannelParams {
  pubkey: FiberPubkey;
  /** Gross shannons (CKB) or base units (UDT). For CKB V2 channels, 100 CKB is reserved. */
  funding_amount: HexU128;
  /** Cannot be `true` when `one_way` is `true`. Server defaults to `true`. */
  public?: boolean | null;
  /** Unidirectional private channel (requires `public: false`). */
  one_way?: boolean | null;
  funding_udt_type_script?: CkbScript | null;
  shutdown_script?: CkbScript | null;
  commitment_delay_epoch?: HexU64 | null;
  commitment_fee_rate?: HexU64 | null;
  funding_fee_rate?: HexU64 | null;
  tlc_expiry_delta?: HexU64 | null;
  tlc_min_value?: HexU128 | null;
  tlc_fee_proportional_millionths?: HexU128 | null;
  max_tlc_value_in_flight?: HexU128 | null;
  max_tlc_number_in_flight?: HexU64 | null;
}

export interface OpenChannelResult {
  temporary_channel_id: Hash256;
}

export interface ListChannelsParams {
  pubkey?: FiberPubkey | null;
  /** Mutually exclusive with `only_pending`. */
  include_closed?: boolean | null;
  /** Mutually exclusive with `include_closed`. */
  only_pending?: boolean | null;
}

/**
 * Exact `ChannelState` wire representation in Fiber v0.10.1 (`#[serde(tag = "state_name", content = "state_flags")]`).
 * Note PascalCase `state_name` (`ChannelReady`, NOT `CHANNEL_READY`).
 */
export type ChannelState =
  | { state_name: 'NegotiatingFunding'; state_flags: string }
  | { state_name: 'CollaboratingFundingTx'; state_flags: string }
  | { state_name: 'SigningCommitment'; state_flags: string }
  | { state_name: 'AwaitingTxSignatures'; state_flags: string }
  | { state_name: 'AwaitingChannelReady'; state_flags: string }
  | { state_name: 'ChannelReady' }
  | { state_name: 'ShuttingDown'; state_flags: string }
  | { state_name: 'Closed'; state_flags: string }
  | { state_name: 'Stale' };

export type ChannelStateName = ChannelState['state_name'];

export interface FiberHtlc {
  id: HexU64;
  amount: HexU128;
  payment_hash: Hash256;
  /** Milliseconds since UNIX epoch. */
  expiry: HexU64;
  forwarding_channel_id?: Hash256 | null;
  forwarding_tlc_id?: HexU64 | null;
  status: unknown;
}

export interface FiberChannel {
  channel_id: Hash256;
  is_public: boolean;
  is_acceptor: boolean;
  is_one_way: boolean;
  channel_outpoint: EntityHex | null;
  pubkey: FiberPubkey;
  funding_udt_type_script: CkbScript | null;
  state: ChannelState;
  /** Spendable local balance in shannons (excludes 100 CKB reserve). */
  local_balance: HexU128;
  offered_tlc_balance: HexU128;
  remote_balance: HexU128;
  received_tlc_balance: HexU128;
  pending_tlcs: FiberHtlc[];
  latest_commitment_transaction_hash: Hash256 | null;
  /** Milliseconds since UNIX epoch. */
  created_at: HexU64;
  enabled: boolean;
  /** Milliseconds. */
  tlc_expiry_delta: HexU64;
  tlc_fee_proportional_millionths: HexU128;
  shutdown_transaction_hash: Hash256 | null;
  failure_detail: string | null;
}

export interface ListChannelsResult {
  channels: FiberChannel[];
}

export interface NewInvoiceParams {
  amount: HexU128;
  currency: FiberCurrency;
  /** Max 639 UTF-8 bytes. */
  description?: string | null;
  /** Mutually exclusive with `payment_hash`. */
  payment_preimage?: string | null;
  /** Mutually exclusive with `payment_preimage` (creates a hold invoice when set alone). */
  payment_hash?: string | null;
  /** Expiry in **seconds** relative to `timestamp`. If omitted, invoice never expires. */
  expiry?: HexU64 | null;
  fallback_address?: string | null;
  /** Milliseconds. Release build bounds: [9_600_000, 1_209_600_000]. */
  final_expiry_delta?: HexU64 | null;
  udt_type_script?: CkbScript | null;
  /** Defaults to `"sha256"` in `FiberRpcClient.newInvoice` (server default is `"ckb_hash"`). */
  hash_algorithm?: FiberHashAlgorithm | null;
  allow_mpp?: boolean | null;
  allow_trampoline_routing?: boolean | null;
}

export type InvoiceAttribute =
  | { final_htlc_timeout: HexU64 }
  | { final_htlc_minimum_expiry_delta: HexU64 }
  | { expiry_time: HexU64 }
  | { description: string }
  | { fallback_addr: string }
  | { udt_script: EntityHex }
  | { payee_public_key: FiberPubkey }
  | { hash_algorithm: FiberHashAlgorithm }
  | { feature: string[] }
  | { payment_secret: Hash256 };

export interface CkbInvoiceData {
  /** **Milliseconds** since UNIX epoch (`U128Hex`). */
  timestamp: HexU128;
  payment_hash: Hash256;
  attrs: InvoiceAttribute[];
}

export interface CkbInvoice {
  currency: FiberCurrency;
  amount: HexU128 | null;
  /**
   * 208 lowercase hex chars (no `0x` prefix; hex of 104 base32 u5 bytes), or `null` if unsigned.
   * NOTE: `parse_invoice` succeeds with `signature: null` — always validate with `validateStagedInvoice`.
   */
  signature: string | null;
  data: CkbInvoiceData;
}

export interface InvoiceResult {
  invoice_address: string;
  invoice: CkbInvoice;
}

export interface ParseInvoiceResult {
  invoice: CkbInvoice;
}

export interface GetInvoiceResult {
  invoice_address: string;
  invoice: CkbInvoice;
  status: FiberInvoiceStatus;
}

export interface HopHint {
  pubkey: FiberPubkey;
  channel_outpoint: EntityHex;
  fee_rate: HexU64;
  tlc_expiry_delta: HexU64;
}

/**
 * Exact `SendPaymentCommandParams` for Fiber v0.10.1.
 *
 * NOTE: There is NO `allow_mpp` parameter on `send_payment` in v0.10.1 (`allow_mpp` is on `new_invoice`).
 * Single-part vs. MPP routing is controlled via `max_parts` (`[1, 24]`):
 * - For non-MPP invoices (`allow_mpp` false/omitted), omit `max_parts` or pass `"0x1"`.
 * - For MPP invoices (`allow_mpp: true`), passing `"0x1"` is rejected by `fnn`.
 */
export interface SendPaymentParams {
  invoice?: string | null;
  target_pubkey?: FiberPubkey | null;
  amount?: HexU128 | null;
  payment_hash?: string | null;
  /** Milliseconds. Ignored by `fnn` if the invoice specifies `final_htlc_minimum_expiry_delta`. */
  final_tlc_expiry_delta?: HexU64 | null;
  /** Milliseconds. */
  tlc_expiry_limit?: HexU64 | null;
  /** **Seconds**. */
  timeout?: HexU64 | null;
  /**
   * Shannons. NOTE: Effective cap is `min(max_fee_amount, ceil(amount * max_fee_rate / 1000))`.
   * Raise `max_fee_rate` alongside `max_fee_amount` when paying small invoices across multiple hops.
   */
  max_fee_amount?: HexU128 | null;
  /** Parts per thousand (‰). Server defaults to `0x5` (0.5%). */
  max_fee_rate?: HexU64 | null;
  /** Range `[1, 24]`. Omit or set `"0x1"` for single-part (non-MPP) invoices. */
  max_parts?: HexU64 | null;
  /** 1–5 unique pubkeys (not containing `target_pubkey`). Incompatible with `allow_self_payment`. */
  trampoline_hops?: FiberPubkey[] | null;
  /** When `true`, forbids both `invoice` and `payment_hash`. */
  keysend?: boolean | null;
  udt_type_script?: CkbScript | null;
  allow_self_payment?: boolean | null;
  /** Keys must be in `0x0..=0xffff`. */
  custom_records?: Record<string, SliceHex> | null;
  /** Rejected by `fnn` unless invoice sets `allow_trampoline_routing: true`. */
  hop_hints?: HopHint[] | null;
  dry_run?: boolean | null;
}

export interface GetPaymentResult {
  payment_hash: Hash256;
  /** `"0x"` + 64 lowercase hex on `Success`, else `null`. */
  payment_preimage: Hash256 | null;
  status: FiberPaymentStatus;
  /** **Milliseconds** since UNIX epoch. */
  created_at: HexU64;
  /** **Milliseconds** since UNIX epoch. */
  last_updated_at: HexU64;
  failed_error: string | null;
  fee: HexU128;
  custom_records: Record<string, SliceHex> | null;
}

export interface RpcCallOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}
