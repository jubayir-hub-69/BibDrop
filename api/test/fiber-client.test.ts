import { createHash } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MAX_FIBER_CKB_SHANNONS, MAX_U64_SHANNONS, ValidationError, bigintToHexQuantity } from '@bibdrop/shared';
import {
  FiberRpcClient,
  FiberRpcError,
  FiberTransportError,
  InvoiceValidationError,
  derivePeerIdFromPubkey,
  extractLocalPeerMultiaddr,
  isChannelReady,
  isDuplicatePaymentError,
  isFiberRpcError,
  isFiberTransportError,
  normalizeFiberPubkey,
  normalizeHash256,
  parseStrictHexQuantity,
  validateStagedInvoice,
  type CkbInvoice,
  type FiberChannel,
  type ValidateStagedInvoiceInput,
} from '../src/fiber/index.js';

const VALID_PUBKEY_A = `02${'ab'.repeat(32)}`;
const VALID_PUBKEY_B = `03${'cd'.repeat(32)}`;
const VALID_PREIMAGE: `0x${string}` = `0x${'11'.repeat(32)}`;
const VALID_PAYMENT_HASH: `0x${string}` = `0x${createHash('sha256').update(Buffer.from('11'.repeat(32), 'hex')).digest('hex')}`;
const OTHER_PAYMENT_HASH: `0x${string}` = `0x${'22'.repeat(32)}`;
const VALID_SIGNATURE = 'a'.repeat(208);

interface RecordedRequest {
  method: string | undefined;
  url: string | undefined;
  headers: http.IncomingHttpHeaders;
  bodyText: string;
  bodyJson: Record<string, unknown> | null;
}

type MockHandler = (req: RecordedRequest, res: http.ServerResponse) => void;

let server: http.Server;
let baseUrl: string;
let requests: RecordedRequest[] = [];
let currentHandler: MockHandler;

function respondJson(res: http.ServerResponse, payload: unknown, status = 200): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const bodyText = Buffer.concat(chunks).toString('utf8');
      let bodyJson: Record<string, unknown> | null = null;
      try {
        bodyJson = JSON.parse(bodyText) as Record<string, unknown>;
      } catch {
        bodyJson = null;
      }
      const recorded: RecordedRequest = {
        method: req.method,
        url: req.url,
        headers: req.headers,
        bodyText,
        bodyJson,
      };
      requests.push(recorded);
      currentHandler(recorded, res);
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}/`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
});

beforeEach(() => {
  requests = [];
  currentHandler = (req, res) => {
    respondJson(res, { jsonrpc: '2.0', id: req.bodyJson?.['id'] ?? 1, result: null });
  };
});

describe('hex & scalar normalization helpers', () => {
  it('normalizes 32-byte hashes to lowercase 0x-prefixed 64 hex chars', () => {
    expect(normalizeHash256('AA'.repeat(32))).toBe(`0x${'aa'.repeat(32)}`);
    expect(normalizeHash256(`0X${'Ab'.repeat(32)}`)).toBe(`0x${'ab'.repeat(32)}`);
    expect(() => normalizeHash256('0x1234')).toThrow(ValidationError);
    expect(() => normalizeHash256('0x' + 'gg'.repeat(32))).toThrow(ValidationError);
  });

  it('normalizes 33-byte compressed pubkeys to lowercase 66 hex chars without 0x', () => {
    expect(normalizeFiberPubkey(`0x${VALID_PUBKEY_A.toUpperCase()}`)).toBe(VALID_PUBKEY_A);
    expect(normalizeFiberPubkey(VALID_PUBKEY_B)).toBe(VALID_PUBKEY_B);
    expect(() => normalizeFiberPubkey(`04${'ab'.repeat(32)}`)).toThrow(ValidationError);
    expect(() => normalizeFiberPubkey(`00${'ab'.repeat(32)}`)).toThrow(ValidationError);
    expect(() => normalizeFiberPubkey('ab'.repeat(32))).toThrow(ValidationError);
  });

  it('enforces strict canonical lowercase hex quantities (rejects 0x00, 0x01, 0X1, uppercase A-F)', () => {
    expect(parseStrictHexQuantity('0x0', 1000n, 'q')).toEqual({ hex: '0x0', value: 0n });
    expect(parseStrictHexQuantity('0x5f5e100', 1_000_000_000n, 'q')).toEqual({
      hex: '0x5f5e100',
      value: 100_000_000n,
    });
    expect(() => parseStrictHexQuantity('0x5F5E100', 1_000_000_000n, 'q')).toThrow(ValidationError);
    expect(() => parseStrictHexQuantity('0x00', 1000n, 'q')).toThrow(ValidationError);
    expect(() => parseStrictHexQuantity('0x01', 1000n, 'q')).toThrow(ValidationError);
    expect(() => parseStrictHexQuantity('0X1', 1000n, 'q')).toThrow(ValidationError);
    expect(() => parseStrictHexQuantity('10', 1000n, 'q')).toThrow(ValidationError);
    expect(() => parseStrictHexQuantity('0x', 1000n, 'q')).toThrow(ValidationError);
    expect(() => parseStrictHexQuantity('0x100', 0xffn, 'q')).toThrow(ValidationError);
  });

  it('detects PascalCase ChannelReady (not CHANNEL_READY) and enabled=true', () => {
    const base = {
      state: { state_name: 'ChannelReady' },
      enabled: true,
    } as FiberChannel;
    expect(isChannelReady(base)).toBe(true);
    expect(isChannelReady({ ...base, enabled: false })).toBe(false);
    expect(
      isChannelReady({
        ...base,
        state: { state_name: 'AwaitingChannelReady', state_flags: 'OUR_CHANNEL_READY' },
      }),
    ).toBe(false);
    expect(
      isChannelReady({
        ...base,
        state: { state_name: 'CHANNEL_READY' } as unknown as FiberChannel['state'],
      }),
    ).toBe(false);
  });

  it('derives tentacle PeerId and builds local TCP multiaddr with /p2p/', () => {
    const sponsorPubkey = '03da69047570bc02aa01a16a160588496bff6168ce6776648e47593d3e133cfa41';
    const sellerPubkey = '03a972d8db780c24e297eaa2a4fb9aafd850af2294d05f6661e3882de9088fa8ca';
    expect(derivePeerIdFromPubkey(sponsorPubkey)).toBe(
      'QmYoDwBzWGHv2tkrBECExfLZ8V6UafgSETMYyh52kDeqpZ',
    );
    expect(derivePeerIdFromPubkey(sellerPubkey)).toBe(
      'QmSrC9P4Cc32XmJoSJy4kKDGYtMVNbEuAixs1KiRtghTbt',
    );

    // Replaces 0.0.0.0 with fallbackHost, prefers plain TCP over /ws, preserves /p2p/.
    expect(
      extractLocalPeerMultiaddr(
        {
          pubkey: sellerPubkey,
          addresses: [
            '/ip4/0.0.0.0/tcp/8226/ws/p2p/QmSrC9P4Cc32XmJoSJy4kKDGYtMVNbEuAixs1KiRtghTbt',
            '/ip4/0.0.0.0/tcp/8226/p2p/QmSrC9P4Cc32XmJoSJy4kKDGYtMVNbEuAixs1KiRtghTbt',
          ],
        },
        '127.0.0.1',
        8226,
      ),
    ).toBe('/ip4/127.0.0.1/tcp/8226/p2p/QmSrC9P4Cc32XmJoSJy4kKDGYtMVNbEuAixs1KiRtghTbt');

    // Empty announced addresses (announce_listening_addr: false) derives /p2p/ from pubkey.
    expect(
      extractLocalPeerMultiaddr({ pubkey: sellerPubkey, addresses: [] }, '127.0.0.1', 8226),
    ).toBe('/ip4/127.0.0.1/tcp/8226/p2p/QmSrC9P4Cc32XmJoSJy4kKDGYtMVNbEuAixs1KiRtghTbt');

    // Replaces wildcard IPv6 :: with fallbackHost.
    expect(
      extractLocalPeerMultiaddr(
        { pubkey: sellerPubkey, addresses: ['/ip6/::/tcp/9000/p2p/QmCustomPeerId'] },
        '127.0.0.1',
        8226,
      ),
    ).toBe('/ip4/127.0.0.1/tcp/9000/p2p/QmCustomPeerId');

    // Preserves explicit concrete address & appends derived /p2p/ when missing.
    expect(
      extractLocalPeerMultiaddr(
        { pubkey: sellerPubkey, addresses: ['/ip4/127.0.0.1/tcp/8226'] },
        '127.0.0.1',
        8226,
      ),
    ).toBe('/ip4/127.0.0.1/tcp/8226/p2p/QmSrC9P4Cc32XmJoSJy4kKDGYtMVNbEuAixs1KiRtghTbt');

    // Invalid pubkey with empty addresses falls back cleanly without /p2p/.
    expect(
      extractLocalPeerMultiaddr({ pubkey: 'not-a-pubkey', addresses: [] }, '127.0.0.1', 8226),
    ).toBe('/ip4/127.0.0.1/tcp/8226');
  });
});

describe('FiberRpcClient JSON-RPC 2.0 framing & validation', () => {
  it('rejects invalid URLs and non-positive timeouts in constructor', () => {
    expect(() => new FiberRpcClient({ url: 'not-a-url' })).toThrow(ValidationError);
    expect(() => new FiberRpcClient({ url: 'ws://127.0.0.1:8227' })).toThrow(ValidationError);
    expect(() => new FiberRpcClient({ url: baseUrl, timeoutMs: 0 })).toThrow(ValidationError);
    expect(() => new FiberRpcClient({ url: baseUrl, timeoutMs: -5 })).toThrow(ValidationError);
    expect(() => new FiberRpcClient({ url: baseUrl, bearerToken: '' })).toThrow(ValidationError);
  });

  it('sends proper JSON-RPC envelopes for 0-arg methods and increments id', async () => {
    currentHandler = (req, res) => {
      if (req.bodyJson?.['method'] === 'node_info') {
        respondJson(res, { jsonrpc: '2.0', id: req.bodyJson['id'], result: { version: '0.10.1' } });
        return;
      }
      respondJson(res, { jsonrpc: '2.0', id: req.bodyJson?.['id'], result: { peers: [] } });
    };

    const client = new FiberRpcClient({ url: baseUrl, bearerToken: 'test-biscuit-secret' });
    const info = await client.nodeInfo();
    const peers = await client.listPeers();

    expect(info.version).toBe('0.10.1');
    expect(peers.peers).toEqual([]);
    expect(requests).toHaveLength(2);
    expect(requests[0]?.method).toBe('POST');
    expect(requests[0]?.headers['authorization']).toBe('Bearer test-biscuit-secret');
    expect(requests[0]?.bodyJson).toEqual({
      jsonrpc: '2.0',
      id: 1,
      method: 'node_info',
      params: [],
    });
    expect(requests[1]?.bodyJson).toEqual({
      jsonrpc: '2.0',
      id: 2,
      method: 'list_peers',
      params: [],
    });
  });

  it('sends [{}] for listChannels() and validates mutually exclusive flags', async () => {
    currentHandler = (req, res) => {
      respondJson(res, { jsonrpc: '2.0', id: req.bodyJson?.['id'], result: { channels: [] } });
    };
    const client = new FiberRpcClient({ url: baseUrl });
    await client.listChannels();
    await client.listChannels({ pubkey: `0x${VALID_PUBKEY_A.toUpperCase()}`, only_pending: true });

    expect(requests[0]?.bodyJson?.['params']).toEqual([{}]);
    expect(requests[1]?.bodyJson?.['params']).toEqual([
      { pubkey: VALID_PUBKEY_A, only_pending: true },
    ]);
    await expect(
      client.listChannels({ include_closed: true, only_pending: true }),
    ).rejects.toThrow(ValidationError);
  });

  it('validates connectPeer and openChannel constraints', async () => {
    currentHandler = (req, res) => {
      if (req.bodyJson?.['method'] === 'open_channel') {
        respondJson(res, {
          jsonrpc: '2.0',
          id: req.bodyJson['id'],
          result: { temporary_channel_id: OTHER_PAYMENT_HASH },
        });
        return;
      }
      respondJson(res, { jsonrpc: '2.0', id: req.bodyJson?.['id'], result: null });
    };
    const client = new FiberRpcClient({ url: baseUrl });

    await expect(client.connectPeer({})).rejects.toThrow(ValidationError);
    await expect(client.connectPeer({ address: '   ' })).rejects.toThrow(ValidationError);
    await client.connectPeer({ address: '/ip4/127.0.0.1/tcp/8226', save: true });
    expect(requests[0]?.bodyJson?.['params']).toEqual([
      { address: '/ip4/127.0.0.1/tcp/8226', save: true },
    ]);

    await expect(
      client.openChannel({
        pubkey: VALID_PUBKEY_A,
        funding_amount: '0xba43b7400',
        one_way: true,
        public: true,
      }),
    ).rejects.toThrow(ValidationError);
    await expect(
      client.openChannel({
        pubkey: VALID_PUBKEY_A,
        funding_amount: '0xba43b7400',
        one_way: true,
      }),
    ).rejects.toThrow(ValidationError);
    await expect(
      client.openChannel({
        pubkey: VALID_PUBKEY_A,
        funding_amount: '0xba43b7400',
        one_way: true,
        public: null,
      }),
    ).rejects.toThrow(ValidationError);
    await expect(
      client.openChannel({
        pubkey: VALID_PUBKEY_A,
        funding_amount: '0x0ba43b7400',
      }),
    ).rejects.toThrow(ValidationError);
    await expect(
      client.openChannel({
        pubkey: VALID_PUBKEY_A,
        funding_amount: '0xBA43B7400',
      }),
    ).rejects.toThrow(ValidationError);

    const openRes = await client.openChannel({
      pubkey: `0x${VALID_PUBKEY_B.toUpperCase()}`,
      funding_amount: '0xba43b7400',
      one_way: true,
      public: false,
    });
    expect(openRes.temporary_channel_id).toBe(OTHER_PAYMENT_HASH);
    expect(requests[1]?.bodyJson?.['params']).toEqual([
      { pubkey: VALID_PUBKEY_B, funding_amount: '0xba43b7400', one_way: true, public: false },
    ]);
  });

  it('defaults newInvoice hash_algorithm to sha256 and forbids setting both preimage and hash', async () => {
    currentHandler = (req, res) => {
      respondJson(res, {
        jsonrpc: '2.0',
        id: req.bodyJson?.['id'],
        result: { invoice_address: 'fibt1test', invoice: {} },
      });
    };
    const client = new FiberRpcClient({ url: baseUrl });

    await expect(
      client.newInvoice({
        amount: '0x5f5e100',
        currency: 'Fibt',
        payment_preimage: VALID_PREIMAGE,
        payment_hash: VALID_PAYMENT_HASH,
      }),
    ).rejects.toThrow(ValidationError);

    await expect(
      client.newInvoice({
        amount: '0x5f5e100',
        currency: 'Fibt',
        description: 'x'.repeat(640),
      }),
    ).rejects.toThrow(ValidationError);

    await client.newInvoice({
      amount: '0x5f5e100',
      currency: 'Fibt',
      expiry: '0xe10',
      payment_preimage: VALID_PREIMAGE.slice(2).toUpperCase(),
      description: 'BibDrop finish photo',
    });

    expect(requests[0]?.bodyJson?.['params']).toEqual([
      {
        amount: '0x5f5e100',
        currency: 'Fibt',
        hash_algorithm: 'sha256',
        expiry: '0xe10',
        payment_preimage: VALID_PREIMAGE,
        description: 'BibDrop finish photo',
      },
    ]);
  });

  it('frames parseInvoice, getInvoice, sendPayment (max_parts, fees), and getPayment', async () => {
    currentHandler = (req, res) => {
      respondJson(res, { jsonrpc: '2.0', id: req.bodyJson?.['id'], result: { ok: true } });
    };
    const client = new FiberRpcClient({ url: baseUrl });

    await client.parseInvoice('fibt1000000001pexample');
    await client.getInvoice(VALID_PAYMENT_HASH.slice(2).toUpperCase());
    await client.sendPayment({
      invoice: 'fibt1000000001pexample',
      max_fee_amount: '0x186a0',
      max_fee_rate: '0x5',
      max_parts: '0x1',
    });
    await client.getPayment(VALID_PAYMENT_HASH);

    expect(requests[0]?.bodyJson?.['method']).toBe('parse_invoice');
    expect(requests[0]?.bodyJson?.['params']).toEqual([{ invoice: 'fibt1000000001pexample' }]);
    expect(requests[1]?.bodyJson?.['params']).toEqual([{ payment_hash: VALID_PAYMENT_HASH }]);
    expect(requests[2]?.bodyJson?.['params']).toEqual([
      {
        invoice: 'fibt1000000001pexample',
        max_fee_amount: '0x186a0',
        max_fee_rate: '0x5',
        max_parts: '0x1',
      },
    ]);
    expect(requests[3]?.bodyJson?.['params']).toEqual([{ payment_hash: VALID_PAYMENT_HASH }]);

    await expect(client.sendPayment({ invoice: 'fibt1x', max_parts: '0x0' })).rejects.toThrow(
      ValidationError,
    );
    await expect(client.sendPayment({ invoice: 'fibt1x', max_parts: '0x19' })).rejects.toThrow(
      ValidationError,
    );
    await expect(client.sendPayment({ keysend: true, invoice: 'fibt1x' })).rejects.toThrow(
      ValidationError,
    );
    await expect(client.sendPayment({})).rejects.toThrow(ValidationError);
  });

  it('throws typed FiberRpcError without leaking request parameters or bearer token', async () => {
    const secretPreimage = `0x${'9f'.repeat(32)}`;
    const secretToken = 'super-secret-biscuit-token';
    currentHandler = (req, res) => {
      respondJson(res, {
        jsonrpc: '2.0',
        id: req.bodyJson?.['id'],
        error: { code: -32000, message: 'invoice already exists', data: { hint: 'dup' } },
      });
    };
    const client = new FiberRpcClient({ url: baseUrl, bearerToken: secretToken });

    let caught: unknown;
    try {
      await client.newInvoice({
        amount: '0x5f5e100',
        currency: 'Fibt',
        payment_preimage: secretPreimage,
      });
    } catch (err) {
      caught = err;
    }

    expect(isFiberRpcError(caught)).toBe(true);
    const rpcErr = caught as FiberRpcError;
    expect(rpcErr.code).toBe(-32000);
    expect(rpcErr.method).toBe('new_invoice');
    expect(rpcErr.data).toEqual({ hint: 'dup' });
    expect(rpcErr.message).toContain('invoice already exists');
    const serialized = `${rpcErr.message} ${JSON.stringify(rpcErr)}`;
    expect(serialized).not.toContain(secretPreimage.slice(2));
    expect(serialized).not.toContain(secretToken);
  });

  it('classifies Fiber v0.10.1 duplicate payment_hash errors via isDuplicatePaymentError', () => {
    const mkRpc = (message: string) =>
      new FiberRpcError({ code: -32000, message, method: 'send_payment', requestId: 1 });

    expect(
      isDuplicatePaymentError(
        mkRpc('Payment session already exists, stop start new payment actor for 0x11'),
      ),
    ).toBe(true);
    expect(
      isDuplicatePaymentError(
        mkRpc(
          'InvalidParameter: Payment session already exists: Hash256(0x11) with payment session status: Inflight',
        ),
      ),
    ).toBe(true);
    expect(
      isDuplicatePaymentError(
        mkRpc('Payment session already exists: 0x11 with payment session status: Success'),
      ),
    ).toBe(true);
    expect(
      isDuplicatePaymentError(
        mkRpc('Payment session 0x11 has attempts that are in flight state, can not retry'),
      ),
    ).toBe(true);

    expect(isDuplicatePaymentError(mkRpc('Payment session not found: 0x11'))).toBe(false);
    expect(isDuplicatePaymentError(mkRpc('no route found'))).toBe(false);
    expect(
      isDuplicatePaymentError(
        new FiberTransportError({
          kind: 'timeout',
          message: 'Payment session already exists',
          method: 'send_payment',
          requestId: 1,
          endpoint: baseUrl,
        }),
      ),
    ).toBe(false);
    expect(isDuplicatePaymentError(new Error('Payment session already exists'))).toBe(false);
  });

  it('throws FiberTransportError(timeout) when request exceeds timeout', async () => {
    currentHandler = (_req, res) => {
      setTimeout(() => {
        if (!res.writableEnded) {
          respondJson(res, { jsonrpc: '2.0', id: 1, result: null });
        }
      }, 250);
    };
    const client = new FiberRpcClient({ url: baseUrl, timeoutMs: 40 });

    let caught: unknown;
    try {
      await client.sendPayment({ invoice: 'fibt1slow' });
    } catch (err) {
      caught = err;
    }

    expect(isFiberTransportError(caught)).toBe(true);
    const trErr = caught as FiberTransportError;
    expect(trErr.kind).toBe('timeout');
    expect(trErr.outcomeUnknown).toBe(true);
    expect(trErr.method).toBe('send_payment');
    expect(trErr.message).not.toContain('fibt1slow');
  });

  it('throws FiberTransportError(network) on unreachable port', async () => {
    // Bind and close an ephemeral port to obtain an unused loopback port.
    const tmp = http.createServer();
    await new Promise<void>((resolve) => tmp.listen(0, '127.0.0.1', resolve));
    const deadPort = (tmp.address() as AddressInfo).port;
    await new Promise<void>((resolve) => tmp.close(() => resolve()));

    const client = new FiberRpcClient({ url: `http://127.0.0.1:${deadPort}/`, timeoutMs: 2000 });
    let caught: unknown;
    try {
      await client.nodeInfo();
    } catch (err) {
      caught = err;
    }

    expect(isFiberTransportError(caught)).toBe(true);
    expect((caught as FiberTransportError).kind).toBe('network');
    expect((caught as FiberTransportError).outcomeUnknown).toBe(true);
  });

  it('throws FiberTransportError(http) on 5xx and FiberTransportError(protocol) on malformed responses', async () => {
    const client = new FiberRpcClient({ url: baseUrl });

    currentHandler = (_req, res) => {
      respondJson(res, { error: 'gateway timeout' }, 504);
    };
    await expect(client.getPayment(VALID_PAYMENT_HASH)).rejects.toMatchObject({
      name: 'FiberTransportError',
      kind: 'http',
      httpStatus: 504,
      outcomeUnknown: true,
    });

    currentHandler = (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{not json');
    };
    await expect(client.nodeInfo()).rejects.toMatchObject({
      name: 'FiberTransportError',
      kind: 'protocol',
    });

    currentHandler = (_req, res) => {
      respondJson(res, { jsonrpc: '2.0', id: 999999, result: {} });
    };
    await expect(client.nodeInfo()).rejects.toMatchObject({
      name: 'FiberTransportError',
      kind: 'protocol',
    });

    currentHandler = (req, res) => {
      respondJson(res, { jsonrpc: '2.0', id: req.bodyJson?.['id'] });
    };
    await expect(client.nodeInfo()).rejects.toMatchObject({
      name: 'FiberTransportError',
      kind: 'protocol',
    });
  });
});

describe('validateStagedInvoice', () => {
  const BASE_NOW_MS = 1_766_000_000_000;
  const BASE_TIMESTAMP_MS = BASE_NOW_MS - 10_000; // 10s ago (ms)
  const BASE_EXPIRY_S = 3_600; // 1 hour (s)

  function makeValidInvoice(overrides?: {
    currency?: CkbInvoice['currency'];
    amount?: CkbInvoice['amount'];
    signature?: CkbInvoice['signature'];
    timestamp?: CkbInvoice['data']['timestamp'];
    payment_hash?: CkbInvoice['data']['payment_hash'];
    attrs?: CkbInvoice['data']['attrs'];
  }): CkbInvoice {
    return {
      currency: overrides?.currency ?? 'Fibt',
      amount: overrides && 'amount' in overrides ? (overrides.amount ?? null) : '0x5f5e100',
      signature:
        overrides && 'signature' in overrides ? (overrides.signature ?? null) : VALID_SIGNATURE,
      data: {
        timestamp: overrides?.timestamp ?? bigintToHexQuantity(BigInt(BASE_TIMESTAMP_MS)),
        payment_hash: overrides?.payment_hash ?? VALID_PAYMENT_HASH,
        attrs: overrides?.attrs ?? [
          { description: 'BibDrop race photo #42' },
          { expiry_time: bigintToHexQuantity(BigInt(BASE_EXPIRY_S)) },
          { final_htlc_minimum_expiry_delta: '0x927c00' },
          { hash_algorithm: 'sha256' },
          { payee_public_key: VALID_PUBKEY_A },
        ],
      },
    };
  }

  function makeInput(
    overrides?: Partial<ValidateStagedInvoiceInput>,
  ): ValidateStagedInvoiceInput {
    return {
      parsed: makeValidInvoice(),
      rawInvoice: 'fibt1000000001pvalidbech32mplaceholder',
      expectedCurrency: 'Fibt',
      expectedPayeePubkey: VALID_PUBKEY_A,
      expectedAmountShannons: 100_000_000n,
      expectedPaymentHash: VALID_PAYMENT_HASH,
      minRemainingSeconds: 600,
      nowMs: BASE_NOW_MS,
      ...overrides,
    };
  }

  function expectRejected(input: ValidateStagedInvoiceInput, reason: string): void {
    let caught: unknown;
    try {
      validateStagedInvoice(input);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(InvoiceValidationError);
    expect((caught as InvoiceValidationError).reason).toBe(reason);
  }

  it('accepts a valid signed Fibt sha256 invoice and computes unit-correct timestamps', () => {
    const result = validateStagedInvoice(makeInput());
    expect(result.currency).toBe('Fibt');
    expect(result.amountShannons).toBe(100_000_000n);
    expect(result.payeePubkey).toBe(VALID_PUBKEY_A);
    expect(result.paymentHash).toBe(VALID_PAYMENT_HASH);
    expect(result.hashAlgorithm).toBe('sha256');
    expect(result.timestampMs).toBe(BigInt(BASE_TIMESTAMP_MS));
    expect(result.expirySeconds).toBe(3600n);
    expect(result.expiresAtMs).toBe(BigInt(BASE_TIMESTAMP_MS) + 3_600_000n);
    expect(result.remainingSeconds).toBe(3590);
    expect(result.allowMpp).toBe(false);
    expect(result.finalHtlcMinimumExpiryDeltaMs).toBe(9_600_000n);
  });

  it('rejects unsigned invoices (signature === null) and malformed signatures', () => {
    expectRejected(makeInput({ parsed: makeValidInvoice({ signature: null }) }), 'UNSIGNED_INVOICE');
    expectRejected(makeInput({ parsed: makeValidInvoice({ signature: '' }) }), 'INVALID_SIGNATURE');
    expectRejected(
      makeInput({ parsed: makeValidInvoice({ signature: `0x${VALID_SIGNATURE}` }) }),
      'INVALID_SIGNATURE',
    );
    expectRejected(
      makeInput({ parsed: makeValidInvoice({ signature: 'a'.repeat(130) }) }),
      'INVALID_SIGNATURE',
    );
  });

  it('rejects wrong currency and rawInvoice prefix mismatch', () => {
    expectRejected(
      makeInput({ parsed: makeValidInvoice({ currency: 'Fibb' }) }),
      'CURRENCY_MISMATCH',
    );
    expectRejected(
      makeInput({ rawInvoice: 'fibb1000000001pwrongnetwork' }),
      'INVALID_RAW_INVOICE',
    );
    expectRejected(
      makeInput({ rawInvoice: 'Fibt1mixedcase' }),
      'INVALID_RAW_INVOICE',
    );
  });

  it('rejects wrong seller pubkey and missing seller pubkey', () => {
    expectRejected(
      makeInput({ expectedPayeePubkey: VALID_PUBKEY_B }),
      'PAYEE_PUBKEY_MISMATCH',
    );
    expectRejected(
      makeInput({
        parsed: makeValidInvoice({
          attrs: [
            { expiry_time: '0xe10' },
            { hash_algorithm: 'sha256' },
          ],
        }),
      }),
      'MISSING_PAYEE_PUBKEY',
    );
  });

  it('rejects wrong, missing, non-canonical, or >= u64::MAX CKB amount (while allowing UDT uint128)', () => {
    expectRejected(makeInput({ expectedAmountShannons: 100_000_001n }), 'AMOUNT_MISMATCH');
    expectRejected(makeInput({ parsed: makeValidInvoice({ amount: null }) }), 'MISSING_AMOUNT');
    expectRejected(
      makeInput({ parsed: makeValidInvoice({ amount: '0x05f5e100' }) }),
      'INVALID_AMOUNT',
    );
    expectRejected(
      makeInput({ parsed: makeValidInvoice({ amount: '0x5F5E100' }) }),
      'INVALID_AMOUNT',
    );
    expectRejected(
      makeInput({
        expectedAmountShannons: MAX_FIBER_CKB_SHANNONS,
        parsed: makeValidInvoice({ amount: bigintToHexQuantity(MAX_U64_SHANNONS) }),
      }),
      'INVALID_AMOUNT',
    );
    expect(() =>
      validateStagedInvoice(
        makeInput({
          expectedAmountShannons: MAX_U64_SHANNONS,
          parsed: makeValidInvoice({ amount: bigintToHexQuantity(MAX_U64_SHANNONS) }),
        }),
      ),
    ).toThrow(ValidationError);

    // UDT invoices may exceed u64::MAX (up to u128::MAX).
    const udtAmount = MAX_U64_SHANNONS + 1n;
    const udtInvoice = makeValidInvoice({
      amount: bigintToHexQuantity(udtAmount),
      attrs: [
        { expiry_time: '0xe10' },
        { hash_algorithm: 'sha256' },
        { payee_public_key: VALID_PUBKEY_A },
        { udt_script: '0xdeadbeef' },
      ],
    });
    expect(
      validateStagedInvoice(
        makeInput({
          parsed: udtInvoice,
          expectedAmountShannons: udtAmount,
          expectedUdtScriptHex: '0xdeadbeef',
        }),
      ).amountShannons,
    ).toBe(udtAmount);
  });

  it('rejects missing or non-sha256 hash_algorithm', () => {
    expectRejected(
      makeInput({
        parsed: makeValidInvoice({
          attrs: [
            { expiry_time: '0xe10' },
            { payee_public_key: VALID_PUBKEY_A },
          ],
        }),
      }),
      'MISSING_HASH_ALGORITHM',
    );
    expectRejected(
      makeInput({
        parsed: makeValidInvoice({
          attrs: [
            { expiry_time: '0xe10' },
            { hash_algorithm: 'ckb_hash' },
            { payee_public_key: VALID_PUBKEY_A },
          ],
        }),
      }),
      'UNSUPPORTED_HASH_ALGORITHM',
    );
  });

  it('rejects payment_hash mismatch', () => {
    expectRejected(
      makeInput({ expectedPaymentHash: OTHER_PAYMENT_HASH }),
      'PAYMENT_HASH_MISMATCH',
    );
  });

  it('rejects missing expiry, zero expiry, expired, and expiring-soon invoices (ms timestamp vs s expiry)', () => {
    expectRejected(
      makeInput({
        parsed: makeValidInvoice({
          attrs: [
            { hash_algorithm: 'sha256' },
            { payee_public_key: VALID_PUBKEY_A },
          ],
        }),
      }),
      'MISSING_EXPIRY',
    );
    expectRejected(
      makeInput({
        parsed: makeValidInvoice({
          attrs: [
            { expiry_time: '0x0' },
            { hash_algorithm: 'sha256' },
            { payee_public_key: VALID_PUBKEY_A },
          ],
        }),
      }),
      'INVALID_EXPIRY',
    );

    // Exact ms-vs-s check: timestamp = T (ms), expiry = 60 (s) => expires at T + 60_000 ms.
    const tMs = 1_766_000_000_000;
    const shortInvoice = makeValidInvoice({
      timestamp: bigintToHexQuantity(BigInt(tMs)),
      attrs: [
        { expiry_time: '0x3c' }, // 60 seconds
        { hash_algorithm: 'sha256' },
        { payee_public_key: VALID_PUBKEY_A },
      ],
    });
    // At T + 30_000 ms, exactly 30s remain -> passes minRemainingSeconds = 30.
    expect(
      validateStagedInvoice(
        makeInput({ parsed: shortInvoice, nowMs: tMs + 30_000, minRemainingSeconds: 30 }),
      ).remainingSeconds,
    ).toBe(30);
    // At T + 30_001 ms, 29.999s remain -> rejected as EXPIRY_TOO_SOON.
    expectRejected(
      makeInput({ parsed: shortInvoice, nowMs: tMs + 30_001, minRemainingSeconds: 30 }),
      'EXPIRY_TOO_SOON',
    );
    // At T + 60_000 ms, exactly expired -> rejected as INVOICE_EXPIRED.
    expectRejected(
      makeInput({ parsed: shortInvoice, nowMs: tMs + 60_000, minRemainingSeconds: 0 }),
      'INVOICE_EXPIRED',
    );
    // If expiry were mistakenly treated as milliseconds, T + 100 ms would already look expired;
    // verify it passes with 59s remaining!
    expect(
      validateStagedInvoice(
        makeInput({ parsed: shortInvoice, nowMs: tMs + 100, minRemainingSeconds: 59 }),
      ).remainingSeconds,
    ).toBe(59);
    // If timestamp were mistakenly passed in seconds instead of ms, it is rejected as expired.
    const secondsTimestampInvoice = makeValidInvoice({
      timestamp: bigintToHexQuantity(BigInt(Math.floor(tMs / 1000))),
    });
    expectRejected(
      makeInput({ parsed: secondsTimestampInvoice, nowMs: tMs, minRemainingSeconds: 0 }),
      'INVOICE_EXPIRED',
    );
  });

  it('rejects unexpected udt_script, duplicate singleton attributes, and optional MPP rejection', () => {
    expectRejected(
      makeInput({
        parsed: makeValidInvoice({
          attrs: [
            { expiry_time: '0xe10' },
            { hash_algorithm: 'sha256' },
            { payee_public_key: VALID_PUBKEY_A },
            { udt_script: '0xdeadbeef' },
          ],
        }),
      }),
      'UNEXPECTED_UDT_SCRIPT',
    );
    expectRejected(
      makeInput({
        parsed: makeValidInvoice({
          attrs: [
            { expiry_time: '0xe10' },
            { hash_algorithm: 'sha256' },
            { payee_public_key: VALID_PUBKEY_A },
            { payee_public_key: VALID_PUBKEY_B },
          ],
        }),
      }),
      'DUPLICATE_ATTRIBUTE',
    );
    const mppInvoice = makeValidInvoice({
      attrs: [
        { expiry_time: '0xe10' },
        { hash_algorithm: 'sha256' },
        { payee_public_key: VALID_PUBKEY_A },
        { payment_secret: `0x${'33'.repeat(32)}` },
      ],
    });
    expect(validateStagedInvoice(makeInput({ parsed: mppInvoice })).allowMpp).toBe(true);
    expectRejected(
      makeInput({ parsed: mppInvoice, rejectMpp: true }),
      'UNEXPECTED_MPP',
    );
  });
});
