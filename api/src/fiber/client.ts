import {
  FiberCurrency,
  MAX_U128_SHANNONS,
  MAX_U64_SHANNONS,
  ValidationError,
  bigintToHexQuantity,
  hexQuantityToBigInt,
  normalizeHex,
  normalizeHexFixed,
  sha256Bytes,
} from '@bibdrop/shared';
import type {
  CkbScript,
  ConnectPeerParams,
  FiberChannel,
  FiberHashAlgorithm,
  FiberPubkey,
  GetInvoiceResult,
  GetPaymentResult,
  Hash256,
  HexQuantity,
  InvoiceResult,
  ListChannelsParams,
  ListChannelsResult,
  ListPeersResult,
  NewInvoiceParams,
  NodeInfoResult,
  OpenChannelParams,
  OpenChannelResult,
  ParseInvoiceResult,
  RpcCallOptions,
  SendPaymentParams,
  SliceHex,
} from './types.js';

export type * from './types.js';

export const DEFAULT_FIBER_RPC_TIMEOUT_MS = 15_000;
export const TESTNET_CHAIN_HASH: Hash256 =
  '0x10639e0895502b5688a6be8cf69460d76541bfa4821629d86d62ba0aae3f9606';
export const MAINNET_CHAIN_HASH: Hash256 =
  '0x92b197aa1fba0f63633922c61c92375c9c074a93e85963554f5499fe1450d0e5';

/** Release-build `MIN_TLC_EXPIRY_DELTA` (160 min in ms). */
export const MIN_FINAL_EXPIRY_DELTA_MS = 9_600_000n;
/** Release-build `MAX_PAYMENT_TLC_EXPIRY_LIMIT` (14 days in ms). */
export const MAX_FINAL_EXPIRY_DELTA_MS = 1_209_600_000n;
export const MAX_INVOICE_DESCRIPTION_BYTES = 639;
export const MAX_PAYMENT_PARTS = 24n;
export const MAX_CUSTOM_RECORD_KEY = 0xffffn;
export const MAX_U32 = 0xffff_ffffn;

const VALID_CURRENCIES = new Set<string>(Object.values(FiberCurrency));
const VALID_HASH_ALGORITHMS = new Set<FiberHashAlgorithm>(['sha256', 'ckb_hash']);
const VALID_HASH_TYPES = new Set<CkbScript['hash_type']>(['data', 'type', 'data1', 'data2']);
const VALID_TRANSPORT_TYPES = new Set(['tcp', 'ws', 'wss']);

export type FiberTransportErrorKind = 'timeout' | 'network' | 'http' | 'protocol';

/**
 * JSON-RPC 2.0 application/protocol error returned by a Fiber node.
 * Never embeds request parameters, bearer tokens, or payment preimages.
 */
export class FiberRpcError extends Error {
  readonly code: number;
  readonly data: unknown;
  readonly method: string;
  readonly requestId: number;

  constructor(params: {
    code: number;
    message: string;
    data?: unknown;
    method: string;
    requestId: number;
  }) {
    super(`Fiber RPC ${params.method} failed (${params.code}): ${params.message}`);
    this.name = 'FiberRpcError';
    this.code = params.code;
    this.data = params.data;
    this.method = params.method;
    this.requestId = params.requestId;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * Transport-level failure (timeout, TCP/connection error, unexpected HTTP status,
 * or malformed JSON-RPC envelope).
 *
 * For `send_payment`, callers MUST treat this as an ambiguous / `UNKNOWN_OUTCOME`
 * result and hold reservations until confirmed via `get_payment`.
 */
export class FiberTransportError extends Error {
  readonly kind: FiberTransportErrorKind;
  readonly method: string;
  readonly requestId: number;
  readonly endpoint: string;
  readonly httpStatus?: number;
  readonly outcomeUnknown = true as const;

  constructor(params: {
    kind: FiberTransportErrorKind;
    message: string;
    method: string;
    requestId: number;
    endpoint: string;
    httpStatus?: number;
    cause?: unknown;
  }) {
    super(
      `Fiber RPC ${params.method} transport error (${params.kind}): ${params.message}`,
      params.cause !== undefined ? { cause: params.cause } : undefined,
    );
    this.name = 'FiberTransportError';
    this.kind = params.kind;
    this.method = params.method;
    this.requestId = params.requestId;
    this.endpoint = params.endpoint;
    if (params.httpStatus !== undefined) {
      this.httpStatus = params.httpStatus;
    }
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export function isFiberRpcError(err: unknown): err is FiberRpcError {
  return err instanceof FiberRpcError;
}

export function isFiberTransportError(err: unknown): err is FiberTransportError {
  return err instanceof FiberTransportError;
}

/**
 * Returns `true` when `send_payment` rejected a `payment_hash` because a live/persisted
 * payment session already exists (`Created`, `Inflight`, `Success`, or `Failed` with
 * unresolved channel TLC work) per Fiber `v0.10.1` (`rpc-contract.md` §4.8).
 * Callers should fall back to `getPayment(paymentHash)` to read authoritative state.
 */
export function isDuplicatePaymentError(err: unknown): err is FiberRpcError {
  if (!(err instanceof FiberRpcError)) {
    return false;
  }
  const msg = err.message.toLowerCase();
  return (
    msg.includes('payment session already exists') ||
    msg.includes('has attempts that are in flight state, can not retry')
  );
}

/**
 * Returns `true` when a Fiber v0.10.1 channel is fully open (`ChannelReady`) and enabled.
 * Note: v0.10.1 uses PascalCase `ChannelReady`, NOT `CHANNEL_READY`.
 */
export function isChannelReady(channel: FiberChannel): boolean {
  return channel.state.state_name === 'ChannelReady' && channel.enabled === true;
}

/**
 * Normalizes a 32-byte hash/preimage to `"0x"` + 64 lowercase hex chars.
 */
export function normalizeHash256(value: string, label = 'hash'): Hash256 {
  return `0x${normalizeHexFixed(value, 32, label)}`;
}

/**
 * Normalizes a 33-byte compressed secp256k1 pubkey to 66 lowercase hex chars WITHOUT `0x`.
 * Accepts optional `0x`/`0X` on input and enforces `02`/`03` compressed-point prefix.
 */
export function normalizeFiberPubkey(value: string, label = 'pubkey'): FiberPubkey {
  const hex = normalizeHexFixed(value, 33, label);
  if (!hex.startsWith('02') && !hex.startsWith('03')) {
    throw new ValidationError(
      `${label} must be a 33-byte compressed secp256k1 pubkey starting with 02 or 03`,
    );
  }
  return hex;
}

/**
 * Normalizes an arbitrary even-length hex byte slice (including empty `"0x"`).
 */
export function normalizeSliceHex(value: string, label = 'hex bytes'): SliceHex {
  if (typeof value !== 'string') {
    throw new ValidationError(`${label} must be a string`);
  }
  if (value === '0x' || value === '0X') {
    return '0x';
  }
  return `0x${normalizeHex(value, label)}`;
}

/**
 * Validates a strict canonical lowercase `0x`-prefixed hex quantity (rejecting `0X`,
 * uppercase `A-F`, and redundant leading zeros like `0x00`/`0x01`) within `[0, max]`,
 * returning lowercase `0x...` plus its `bigint` value.
 */
export function parseStrictHexQuantity(
  value: string,
  max: bigint,
  label: string,
): { hex: HexQuantity; value: bigint } {
  const parsed = hexQuantityToBigInt(value, {
    max,
    strict: true,
    requireLowercase: true,
    label,
  });
  return { hex: bigintToHexQuantity(parsed, max), value: parsed };
}

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function encodeBase58(bytes: Uint8Array): string {
  let num = 0n;
  for (const byte of bytes) {
    num = (num << 8n) | BigInt(byte);
  }
  let encoded = '';
  while (num > 0n) {
    const rem = Number(num % 58n);
    num /= 58n;
    encoded = BASE58_ALPHABET[rem]! + encoded;
  }
  for (const byte of bytes) {
    if (byte === 0) {
      encoded = `1${encoded}`;
    } else {
      break;
    }
  }
  return encoded;
}

/**
 * Derives a Fiber `v0.10.1` (tentacle) base58btc `PeerId` (`Qm...`) from a 33-byte
 * compressed secp256k1 node pubkey: `base58btc(0x12 || 0x20 || sha256(pubkeyBytes))`.
 */
export function derivePeerIdFromPubkey(pubkey: string): string {
  const norm = normalizeFiberPubkey(pubkey, 'pubkey');
  const digest = sha256Bytes(Buffer.from(norm, 'hex'));
  const multihash = Buffer.allocUnsafe(2 + digest.length);
  multihash[0] = 0x12; // sha2-256 multihash code
  multihash[1] = 0x20; // 32-byte digest length
  digest.copy(multihash, 2);
  return encodeBase58(multihash);
}

function formatHostSegment(host: string): string {
  const trimmed = host.trim().replace(/^\[|\]$/g, '');
  return trimmed.includes(':') ? `/ip6/${trimmed}` : `/ip4/${trimmed}`;
}

/**
 * Builds a connectable TCP multiaddr (preserving or deriving `/p2p/<peer_id>` so
 * `connect_peer` with `save: true` persists cleanly in `fnn`'s peer store).
 *
 * Prefers plain TCP addresses (over `/ws`/`/wss`) from `nodeInfo.addresses`, replaces
 * wildcard hosts (`0.0.0.0`, `::`) with `fallbackHost`, preserves `/p2p/<peer_id>`,
 * and when `nodeInfo.addresses` is empty (e.g. `announce_listening_addr: false`) or
 * omits `/p2p/...`, falls back to `<fallbackHost>/tcp/<fallbackPort>` and appends the
 * deterministic `/p2p/<peer_id>` derived from `nodeInfo.pubkey` when valid.
 */
export function extractLocalPeerMultiaddr(
  nodeInfo: Pick<NodeInfoResult, 'addresses' | 'pubkey'>,
  fallbackHost: string,
  fallbackPort: number,
): string {
  if (typeof fallbackHost !== 'string' || fallbackHost.trim().length === 0) {
    throw new ValidationError('fallbackHost must be a non-empty host string');
  }
  if (!Number.isInteger(fallbackPort) || fallbackPort < 1 || fallbackPort > 65535) {
    throw new ValidationError('fallbackPort must be an integer between 1 and 65535');
  }

  const hostSegment = formatHostSegment(fallbackHost);
  const addresses = Array.isArray(nodeInfo.addresses) ? nodeInfo.addresses : [];
  const tcpCandidates = addresses.filter(
    (addr): addr is string => typeof addr === 'string' && /\/tcp\/\d+/.test(addr),
  );
  const chosen =
    tcpCandidates.find((a) => !/\/wss?(?:\/|$)/.test(a) && /\/p2p\/[^/]+/.test(a)) ??
    tcpCandidates.find((a) => !/\/wss?(?:\/|$)/.test(a)) ??
    tcpCandidates[0];

  let peerId: string | undefined;
  let base: string;
  if (chosen !== undefined) {
    const p2pMatch = chosen.match(/\/p2p\/([^/]+)/);
    if (p2pMatch?.[1]) {
      peerId = p2pMatch[1];
    }
    const portMatch = chosen.match(/\/tcp\/(\d+)/);
    const port = portMatch?.[1] ?? String(fallbackPort);
    const isWildcard = /^\/(?:ip4\/0\.0\.0\.0|ip6\/::)(?:\/|$)/.test(chosen);
    if (isWildcard) {
      base = `${hostSegment}/tcp/${port}`;
    } else {
      const baseMatch = chosen.match(/^(\/(?:ip4|ip6|dns[46]?)\/[^/]+)\/tcp\/(\d+)/);
      base = baseMatch ? `${baseMatch[1]}/tcp/${baseMatch[2]}` : `${hostSegment}/tcp/${port}`;
    }
  } else {
    base = `${hostSegment}/tcp/${fallbackPort}`;
  }

  if (!peerId && typeof nodeInfo.pubkey === 'string' && nodeInfo.pubkey.length > 0) {
    try {
      peerId = derivePeerIdFromPubkey(nodeInfo.pubkey);
    } catch {
      // Leave peerId undefined; caller should only pass save: true when /p2p/ is present.
    }
  }

  return peerId ? `${base}/p2p/${peerId}` : base;
}

function normalizeScript(script: CkbScript, label: string): CkbScript {
  if (typeof script !== 'object' || script === null) {
    throw new ValidationError(`${label} must be an object`);
  }
  if (!VALID_HASH_TYPES.has(script.hash_type)) {
    throw new ValidationError(`${label}.hash_type must be one of data, type, data1, data2`);
  }
  return {
    code_hash: normalizeHash256(script.code_hash, `${label}.code_hash`),
    hash_type: script.hash_type,
    args: normalizeSliceHex(script.args, `${label}.args`),
  };
}

function sanitizeEndpoint(rawUrl: string): { fetchUrl: string; displayUrl: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch (err) {
    throw new ValidationError('Fiber RPC URL must be a valid http(s) URL', { cause: err });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ValidationError(`Fiber RPC URL protocol must be http: or https:, got ${parsed.protocol}`);
  }
  const displayUrl = `${parsed.origin}${parsed.pathname}`;
  return { fetchUrl: parsed.toString(), displayUrl };
}

function validateTimeoutMs(timeoutMs: number, label: string): number {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new ValidationError(`${label} must be a positive finite number of milliseconds`);
  }
  return Math.trunc(timeoutMs) || 1;
}

function isAbortOrTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false;
  }
  return err.name === 'TimeoutError' || err.name === 'AbortError';
}

export interface FiberRpcClientOptions {
  /** Loopback or authenticated Fiber node JSON-RPC HTTP(S) endpoint. */
  url: string;
  /** Default per-request timeout in milliseconds (default: 15000). */
  timeoutMs?: number;
  /** Optional Biscuit bearer token (never logged or included in errors). */
  bearerToken?: string;
}

interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

function isJsonRpcErrorObject(value: unknown): value is JsonRpcErrorObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return typeof record['code'] === 'number' && typeof record['message'] === 'string';
}

/**
 * Typed JSON-RPC 2.0 client for Nervos Fiber Network `v0.10.1`.
 *
 * Talks exclusively to a real Fiber RPC endpoint over native `fetch` (Node 22/24).
 */
export class FiberRpcClient {
  readonly endpoint: string;
  private readonly fetchUrl: string;
  private readonly defaultTimeoutMs: number;
  private readonly bearerToken?: string;
  private nextId = 1;

  constructor(options: FiberRpcClientOptions) {
    if (typeof options !== 'object' || options === null) {
      throw new ValidationError('FiberRpcClient options must be an object');
    }
    const { fetchUrl, displayUrl } = sanitizeEndpoint(options.url);
    this.fetchUrl = fetchUrl;
    this.endpoint = displayUrl;
    this.defaultTimeoutMs =
      options.timeoutMs !== undefined
        ? validateTimeoutMs(options.timeoutMs, 'timeoutMs')
        : DEFAULT_FIBER_RPC_TIMEOUT_MS;
    if (options.bearerToken !== undefined) {
      if (typeof options.bearerToken !== 'string' || options.bearerToken.length === 0) {
        throw new ValidationError('bearerToken must be a non-empty string when provided');
      }
      this.bearerToken = options.bearerToken;
    }
  }

  private async call<T>(
    method: string,
    params: readonly unknown[],
    options?: RpcCallOptions,
  ): Promise<T> {
    const requestId = this.nextId++;
    const timeoutMs =
      options?.timeoutMs !== undefined
        ? validateTimeoutMs(options.timeoutMs, 'options.timeoutMs')
        : this.defaultTimeoutMs;

    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = options?.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;

    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json',
    };
    if (this.bearerToken !== undefined) {
      headers['authorization'] = `Bearer ${this.bearerToken}`;
    }

    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: requestId,
      method,
      params,
    });

    let response: Response;
    try {
      response = await fetch(this.fetchUrl, {
        method: 'POST',
        headers,
        body,
        signal,
      });
    } catch (err) {
      if (isAbortOrTimeoutError(err) || timeoutSignal.aborted || options?.signal?.aborted) {
        throw new FiberTransportError({
          kind: 'timeout',
          message: `request timed out or was aborted after ${timeoutMs}ms`,
          method,
          requestId,
          endpoint: this.endpoint,
          cause: err,
        });
      }
      throw new FiberTransportError({
        kind: 'network',
        message: err instanceof Error ? err.message : 'network request failed',
        method,
        requestId,
        endpoint: this.endpoint,
        cause: err,
      });
    }

    let rawText: string;
    try {
      rawText = await response.text();
    } catch (err) {
      throw new FiberTransportError({
        kind: isAbortOrTimeoutError(err) ? 'timeout' : 'network',
        message: 'failed reading response body',
        method,
        requestId,
        endpoint: this.endpoint,
        httpStatus: response.status,
        cause: err,
      });
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch (err) {
      if (!response.ok) {
        throw new FiberTransportError({
          kind: 'http',
          message: `HTTP ${response.status} ${response.statusText}`,
          method,
          requestId,
          endpoint: this.endpoint,
          httpStatus: response.status,
          cause: err,
        });
      }
      throw new FiberTransportError({
        kind: 'protocol',
        message: 'response body is not valid JSON',
        method,
        requestId,
        endpoint: this.endpoint,
        httpStatus: response.status,
        cause: err,
      });
    }

    // 5xx responses (e.g. proxy 502/503/504) are treated as transport/unknown-outcome errors.
    if (response.status >= 500) {
      throw new FiberTransportError({
        kind: 'http',
        message: `HTTP ${response.status} ${response.statusText}`,
        method,
        requestId,
        endpoint: this.endpoint,
        httpStatus: response.status,
      });
    }

    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new FiberTransportError({
        kind: 'protocol',
        message: 'JSON-RPC response must be an object',
        method,
        requestId,
        endpoint: this.endpoint,
        httpStatus: response.status,
      });
    }

    const envelope = parsed as Record<string, unknown>;
    if (envelope['jsonrpc'] !== '2.0') {
      throw new FiberTransportError({
        kind: 'protocol',
        message: 'JSON-RPC response missing jsonrpc "2.0"',
        method,
        requestId,
        endpoint: this.endpoint,
        httpStatus: response.status,
      });
    }

    const hasError = envelope['error'] !== undefined && envelope['error'] !== null;
    const hasResult = Object.prototype.hasOwnProperty.call(envelope, 'result') && envelope['result'] !== undefined;

    if (hasError) {
      if (!isJsonRpcErrorObject(envelope['error'])) {
        throw new FiberTransportError({
          kind: 'protocol',
          message: 'JSON-RPC error field is malformed',
          method,
          requestId,
          endpoint: this.endpoint,
          httpStatus: response.status,
        });
      }
      throw new FiberRpcError({
        code: envelope['error'].code,
        message: envelope['error'].message,
        data: envelope['error'].data,
        method,
        requestId,
      });
    }

    if (!response.ok) {
      throw new FiberTransportError({
        kind: 'http',
        message: `HTTP ${response.status} ${response.statusText}`,
        method,
        requestId,
        endpoint: this.endpoint,
        httpStatus: response.status,
      });
    }

    if (envelope['id'] !== requestId) {
      throw new FiberTransportError({
        kind: 'protocol',
        message: `JSON-RPC response id mismatch (expected ${requestId}, got ${String(envelope['id'])})`,
        method,
        requestId,
        endpoint: this.endpoint,
        httpStatus: response.status,
      });
    }

    if (!hasResult) {
      throw new FiberTransportError({
        kind: 'protocol',
        message: 'JSON-RPC response missing both result and error',
        method,
        requestId,
        endpoint: this.endpoint,
        httpStatus: response.status,
      });
    }

    return envelope['result'] as T;
  }

  async nodeInfo(options?: RpcCallOptions): Promise<NodeInfoResult> {
    return this.call<NodeInfoResult>('node_info', [], options);
  }

  async connectPeer(params: ConnectPeerParams, options?: RpcCallOptions): Promise<null> {
    if (typeof params !== 'object' || params === null) {
      throw new ValidationError('connectPeer params must be an object');
    }
    const payload: Record<string, unknown> = {};
    const hasAddress = typeof params.address === 'string' && params.address.trim().length > 0;
    const hasPubkey = typeof params.pubkey === 'string' && params.pubkey.trim().length > 0;

    if (params.address !== undefined && params.address !== null) {
      if (typeof params.address !== 'string' || params.address.trim().length === 0) {
        throw new ValidationError('connectPeer.address must be a non-empty multiaddr when provided');
      }
      payload['address'] = params.address;
    }
    if (params.pubkey !== undefined && params.pubkey !== null) {
      payload['pubkey'] = normalizeFiberPubkey(params.pubkey, 'connectPeer.pubkey');
    }
    if (!hasAddress && !hasPubkey) {
      throw new ValidationError('connectPeer requires either address or pubkey');
    }
    if (params.save !== undefined && params.save !== null) {
      if (typeof params.save !== 'boolean') {
        throw new ValidationError('connectPeer.save must be a boolean');
      }
      payload['save'] = params.save;
    }
    if (params.addr_type !== undefined && params.addr_type !== null) {
      if (!VALID_TRANSPORT_TYPES.has(params.addr_type)) {
        throw new ValidationError('connectPeer.addr_type must be tcp, ws, or wss');
      }
      payload['addr_type'] = params.addr_type;
    }
    return this.call<null>('connect_peer', [payload], options);
  }

  async listPeers(options?: RpcCallOptions): Promise<ListPeersResult> {
    return this.call<ListPeersResult>('list_peers', [], options);
  }

  async openChannel(
    params: OpenChannelParams,
    options?: RpcCallOptions,
  ): Promise<OpenChannelResult> {
    if (typeof params !== 'object' || params === null) {
      throw new ValidationError('openChannel params must be an object');
    }
    if (params.one_way === true && params.public !== false) {
      throw new ValidationError(
        'openChannel: a one-way channel must explicitly set public: false (server defaults public to true)',
      );
    }

    const isUdt = params.funding_udt_type_script !== undefined && params.funding_udt_type_script !== null;
    const funding = parseStrictHexQuantity(
      params.funding_amount,
      MAX_U128_SHANNONS,
      'openChannel.funding_amount',
    );
    if (!isUdt && funding.value >= MAX_U64_SHANNONS) {
      throw new ValidationError('openChannel.funding_amount for CKB must be strictly less than u64::MAX');
    }

    const payload: Record<string, unknown> = {
      pubkey: normalizeFiberPubkey(params.pubkey, 'openChannel.pubkey'),
      funding_amount: funding.hex,
    };

    if (params.public !== undefined && params.public !== null) {
      payload['public'] = params.public;
    }
    if (params.one_way !== undefined && params.one_way !== null) {
      payload['one_way'] = params.one_way;
    }
    if (isUdt && params.funding_udt_type_script) {
      payload['funding_udt_type_script'] = normalizeScript(
        params.funding_udt_type_script,
        'openChannel.funding_udt_type_script',
      );
    }
    if (params.shutdown_script !== undefined && params.shutdown_script !== null) {
      payload['shutdown_script'] = normalizeScript(
        params.shutdown_script,
        'openChannel.shutdown_script',
      );
    }

    const optionalU64Fields = [
      'commitment_delay_epoch',
      'commitment_fee_rate',
      'funding_fee_rate',
      'tlc_expiry_delta',
      'max_tlc_number_in_flight',
    ] as const;
    for (const field of optionalU64Fields) {
      const val = params[field];
      if (val !== undefined && val !== null) {
        payload[field] = parseStrictHexQuantity(val, MAX_U64_SHANNONS, `openChannel.${field}`).hex;
      }
    }

    const optionalU128Fields = [
      'tlc_min_value',
      'tlc_fee_proportional_millionths',
      'max_tlc_value_in_flight',
    ] as const;
    for (const field of optionalU128Fields) {
      const val = params[field];
      if (val !== undefined && val !== null) {
        payload[field] = parseStrictHexQuantity(val, MAX_U128_SHANNONS, `openChannel.${field}`).hex;
      }
    }

    return this.call<OpenChannelResult>('open_channel', [payload], options);
  }

  async listChannels(
    params?: ListChannelsParams,
    options?: RpcCallOptions,
  ): Promise<ListChannelsResult> {
    const payload: Record<string, unknown> = {};
    if (params !== undefined && params !== null) {
      if (params.include_closed === true && params.only_pending === true) {
        throw new ValidationError('listChannels: include_closed and only_pending are mutually exclusive');
      }
      if (params.pubkey !== undefined && params.pubkey !== null) {
        payload['pubkey'] = normalizeFiberPubkey(params.pubkey, 'listChannels.pubkey');
      }
      if (params.include_closed !== undefined && params.include_closed !== null) {
        payload['include_closed'] = params.include_closed;
      }
      if (params.only_pending !== undefined && params.only_pending !== null) {
        payload['only_pending'] = params.only_pending;
      }
    }
    return this.call<ListChannelsResult>('list_channels', [payload], options);
  }

  /**
   * Creates a new Fiber invoice.
   * - Defaults `hash_algorithm` to `"sha256"` (Fiber v0.10.1 server default is `"ckb_hash"`).
   * - Forbids setting both `payment_preimage` and `payment_hash`.
   */
  async newInvoice(params: NewInvoiceParams, options?: RpcCallOptions): Promise<InvoiceResult> {
    if (typeof params !== 'object' || params === null) {
      throw new ValidationError('newInvoice params must be an object');
    }
    if (!VALID_CURRENCIES.has(params.currency)) {
      throw new ValidationError('newInvoice.currency must be Fibb, Fibt, or Fibd');
    }

    const hasPreimage = params.payment_preimage !== undefined && params.payment_preimage !== null;
    const hasHash = params.payment_hash !== undefined && params.payment_hash !== null;
    if (hasPreimage && hasHash) {
      throw new ValidationError('newInvoice: payment_preimage and payment_hash are mutually exclusive');
    }

    const hashAlgorithm: FiberHashAlgorithm = params.hash_algorithm ?? 'sha256';
    if (!VALID_HASH_ALGORITHMS.has(hashAlgorithm)) {
      throw new ValidationError('newInvoice.hash_algorithm must be sha256 or ckb_hash');
    }

    const amount = parseStrictHexQuantity(params.amount, MAX_U128_SHANNONS, 'newInvoice.amount');

    const payload: Record<string, unknown> = {
      amount: amount.hex,
      currency: params.currency,
      hash_algorithm: hashAlgorithm,
    };

    if (params.description !== undefined && params.description !== null) {
      if (typeof params.description !== 'string') {
        throw new ValidationError('newInvoice.description must be a string');
      }
      if (Buffer.byteLength(params.description, 'utf8') > MAX_INVOICE_DESCRIPTION_BYTES) {
        throw new ValidationError(
          `newInvoice.description exceeds maximum ${MAX_INVOICE_DESCRIPTION_BYTES} UTF-8 bytes`,
        );
      }
      payload['description'] = params.description;
    }

    if (hasPreimage && params.payment_preimage !== undefined && params.payment_preimage !== null) {
      payload['payment_preimage'] = normalizeHash256(
        params.payment_preimage,
        'newInvoice.payment_preimage',
      );
    }
    if (hasHash && params.payment_hash !== undefined && params.payment_hash !== null) {
      payload['payment_hash'] = normalizeHash256(params.payment_hash, 'newInvoice.payment_hash');
    }

    if (params.expiry !== undefined && params.expiry !== null) {
      payload['expiry'] = parseStrictHexQuantity(
        params.expiry,
        MAX_U64_SHANNONS,
        'newInvoice.expiry',
      ).hex;
    }
    if (params.fallback_address !== undefined && params.fallback_address !== null) {
      if (typeof params.fallback_address !== 'string' || params.fallback_address.length === 0) {
        throw new ValidationError('newInvoice.fallback_address must be a non-empty string');
      }
      payload['fallback_address'] = params.fallback_address;
    }
    if (params.final_expiry_delta !== undefined && params.final_expiry_delta !== null) {
      const delta = parseStrictHexQuantity(
        params.final_expiry_delta,
        MAX_U64_SHANNONS,
        'newInvoice.final_expiry_delta',
      );
      if (delta.value < MIN_FINAL_EXPIRY_DELTA_MS || delta.value > MAX_FINAL_EXPIRY_DELTA_MS) {
        throw new ValidationError(
          `newInvoice.final_expiry_delta must be between ${MIN_FINAL_EXPIRY_DELTA_MS} and ${MAX_FINAL_EXPIRY_DELTA_MS} ms`,
        );
      }
      payload['final_expiry_delta'] = delta.hex;
    }
    if (params.udt_type_script !== undefined && params.udt_type_script !== null) {
      payload['udt_type_script'] = normalizeScript(
        params.udt_type_script,
        'newInvoice.udt_type_script',
      );
    }
    if (params.allow_mpp !== undefined && params.allow_mpp !== null) {
      payload['allow_mpp'] = params.allow_mpp;
    }
    if (params.allow_trampoline_routing !== undefined && params.allow_trampoline_routing !== null) {
      payload['allow_trampoline_routing'] = params.allow_trampoline_routing;
    }

    return this.call<InvoiceResult>('new_invoice', [payload], options);
  }

  async parseInvoice(invoice: string, options?: RpcCallOptions): Promise<ParseInvoiceResult> {
    if (typeof invoice !== 'string' || invoice.trim().length === 0) {
      throw new ValidationError('parseInvoice requires a non-empty invoice string');
    }
    return this.call<ParseInvoiceResult>('parse_invoice', [{ invoice }], options);
  }

  async getInvoice(paymentHash: string, options?: RpcCallOptions): Promise<GetInvoiceResult> {
    const normalized = normalizeHash256(paymentHash, 'getInvoice.paymentHash');
    return this.call<GetInvoiceResult>('get_invoice', [{ payment_hash: normalized }], options);
  }

  /**
   * Dispatches an asynchronous payment (normally returns `status: "Created"`).
   * Poll `getPayment(paymentHash)` until `Success` or `Failed`.
   *
   * NOTE: Duplicate `payment_hash` for an existing `Created`/`Inflight`/`Success` session
   * throws `FiberRpcError` instead of returning existing state — always query `getPayment`.
   */
  async sendPayment(params: SendPaymentParams, options?: RpcCallOptions): Promise<GetPaymentResult> {
    if (typeof params !== 'object' || params === null) {
      throw new ValidationError('sendPayment params must be an object');
    }

    const hasInvoice = params.invoice !== undefined && params.invoice !== null;
    const hasHash = params.payment_hash !== undefined && params.payment_hash !== null;
    if (params.keysend === true && (hasInvoice || hasHash)) {
      throw new ValidationError('sendPayment: keysend cannot be combined with invoice or payment_hash');
    }
    if (!params.keysend && !hasInvoice && !hasHash) {
      throw new ValidationError('sendPayment requires invoice, payment_hash, or keysend: true');
    }

    const payload: Record<string, unknown> = {};
    if (hasInvoice && params.invoice !== undefined && params.invoice !== null) {
      if (typeof params.invoice !== 'string' || params.invoice.trim().length === 0) {
        throw new ValidationError('sendPayment.invoice must be a non-empty string');
      }
      payload['invoice'] = params.invoice;
    }
    if (params.target_pubkey !== undefined && params.target_pubkey !== null) {
      payload['target_pubkey'] = normalizeFiberPubkey(
        params.target_pubkey,
        'sendPayment.target_pubkey',
      );
    }

    const isUdt = params.udt_type_script !== undefined && params.udt_type_script !== null;
    if (params.amount !== undefined && params.amount !== null) {
      const amount = parseStrictHexQuantity(
        params.amount,
        MAX_U128_SHANNONS,
        'sendPayment.amount',
      );
      if (amount.value === 0n) {
        throw new ValidationError('sendPayment.amount must be greater than zero');
      }
      if (!isUdt && amount.value >= MAX_U64_SHANNONS) {
        throw new ValidationError('sendPayment.amount for CKB must be strictly less than u64::MAX');
      }
      payload['amount'] = amount.hex;
    }
    if (hasHash && params.payment_hash !== undefined && params.payment_hash !== null) {
      payload['payment_hash'] = normalizeHash256(params.payment_hash, 'sendPayment.payment_hash');
    }
    if (params.final_tlc_expiry_delta !== undefined && params.final_tlc_expiry_delta !== null) {
      payload['final_tlc_expiry_delta'] = parseStrictHexQuantity(
        params.final_tlc_expiry_delta,
        MAX_U64_SHANNONS,
        'sendPayment.final_tlc_expiry_delta',
      ).hex;
    }
    if (params.tlc_expiry_limit !== undefined && params.tlc_expiry_limit !== null) {
      payload['tlc_expiry_limit'] = parseStrictHexQuantity(
        params.tlc_expiry_limit,
        MAX_U64_SHANNONS,
        'sendPayment.tlc_expiry_limit',
      ).hex;
    }
    if (params.timeout !== undefined && params.timeout !== null) {
      payload['timeout'] = parseStrictHexQuantity(
        params.timeout,
        MAX_U64_SHANNONS,
        'sendPayment.timeout',
      ).hex;
    }
    if (params.max_fee_amount !== undefined && params.max_fee_amount !== null) {
      payload['max_fee_amount'] = parseStrictHexQuantity(
        params.max_fee_amount,
        MAX_U128_SHANNONS,
        'sendPayment.max_fee_amount',
      ).hex;
    }
    if (params.max_fee_rate !== undefined && params.max_fee_rate !== null) {
      payload['max_fee_rate'] = parseStrictHexQuantity(
        params.max_fee_rate,
        MAX_U64_SHANNONS,
        'sendPayment.max_fee_rate',
      ).hex;
    }
    if (params.max_parts !== undefined && params.max_parts !== null) {
      const parts = parseStrictHexQuantity(
        params.max_parts,
        MAX_U64_SHANNONS,
        'sendPayment.max_parts',
      );
      if (parts.value < 1n || parts.value > MAX_PAYMENT_PARTS) {
        throw new ValidationError(
          `sendPayment.max_parts must be between 1 and ${MAX_PAYMENT_PARTS}`,
        );
      }
      payload['max_parts'] = parts.hex;
    }
    if (params.trampoline_hops !== undefined && params.trampoline_hops !== null) {
      if (params.allow_self_payment === true) {
        throw new ValidationError(
          'sendPayment: trampoline_hops is incompatible with allow_self_payment',
        );
      }
      if (!Array.isArray(params.trampoline_hops) || params.trampoline_hops.length === 0 || params.trampoline_hops.length > 5) {
        throw new ValidationError('sendPayment.trampoline_hops must contain 1 to 5 pubkeys');
      }
      const normalizedHops = params.trampoline_hops.map((hop, idx) =>
        normalizeFiberPubkey(hop, `sendPayment.trampoline_hops[${idx}]`),
      );
      if (new Set(normalizedHops).size !== normalizedHops.length) {
        throw new ValidationError('sendPayment.trampoline_hops must be unique');
      }
      payload['trampoline_hops'] = normalizedHops;
    }
    if (params.keysend !== undefined && params.keysend !== null) {
      payload['keysend'] = params.keysend;
    }
    if (isUdt && params.udt_type_script) {
      payload['udt_type_script'] = normalizeScript(
        params.udt_type_script,
        'sendPayment.udt_type_script',
      );
    }
    if (params.allow_self_payment !== undefined && params.allow_self_payment !== null) {
      payload['allow_self_payment'] = params.allow_self_payment;
    }
    if (params.custom_records !== undefined && params.custom_records !== null) {
      const normalizedRecords: Record<string, SliceHex> = {};
      for (const [k, v] of Object.entries(params.custom_records)) {
        const keyParsed = parseStrictHexQuantity(k, MAX_U32, `sendPayment.custom_records key "${k}"`);
        if (keyParsed.value > MAX_CUSTOM_RECORD_KEY) {
          throw new ValidationError(
            `sendPayment.custom_records key ${keyParsed.hex} exceeds maximum 0xffff`,
          );
        }
        normalizedRecords[keyParsed.hex] = normalizeSliceHex(
          v,
          `sendPayment.custom_records[${keyParsed.hex}]`,
        );
      }
      payload['custom_records'] = normalizedRecords;
    }
    if (params.hop_hints !== undefined && params.hop_hints !== null) {
      payload['hop_hints'] = params.hop_hints.map((hint, idx) => ({
        pubkey: normalizeFiberPubkey(hint.pubkey, `sendPayment.hop_hints[${idx}].pubkey`),
        channel_outpoint: normalizeSliceHex(
          hint.channel_outpoint,
          `sendPayment.hop_hints[${idx}].channel_outpoint`,
        ),
        fee_rate: parseStrictHexQuantity(
          hint.fee_rate,
          MAX_U64_SHANNONS,
          `sendPayment.hop_hints[${idx}].fee_rate`,
        ).hex,
        tlc_expiry_delta: parseStrictHexQuantity(
          hint.tlc_expiry_delta,
          MAX_U64_SHANNONS,
          `sendPayment.hop_hints[${idx}].tlc_expiry_delta`,
        ).hex,
      }));
    }
    if (params.dry_run !== undefined && params.dry_run !== null) {
      payload['dry_run'] = params.dry_run;
    }

    return this.call<GetPaymentResult>('send_payment', [payload], options);
  }

  async getPayment(paymentHash: string, options?: RpcCallOptions): Promise<GetPaymentResult> {
    const normalized = normalizeHash256(paymentHash, 'getPayment.paymentHash');
    return this.call<GetPaymentResult>('get_payment', [{ payment_hash: normalized }], options);
  }
}
