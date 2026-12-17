import { ValidationError } from './errors.js';
import { normalizeHexFixed, strip0x } from './hex.js';

/** Bech32m checksum constant (BIP-350 / CKB RFC-0021 CKB2021 full format). */
const BECH32M_CONST = 0x2bc830a3;
const BECH32_LEGACY_CONST = 1;

/** CKB RFC-0021 payload format byte for CKB2021 full-format addresses. */
export const CKB_FULL_ADDRESS_FORMAT_TYPE = 0x00 as const;

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const CHARSET_MAP = new Map<string, number>(
  Array.from(CHARSET, (ch, idx) => [ch, idx] as const),
);
const GENERATORS = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3] as const;
const HEX_CHARS_RE = /^[0-9a-fA-F]*$/;

export type CkbHashType = 'data' | 'type' | 'data1' | 'data2';
export type CkbNetwork = 'testnet' | 'mainnet';

export interface CkbScript {
  code_hash: string;
  hash_type: CkbHashType;
  args: string;
}

export interface DecodedCkbAddress {
  network: CkbNetwork;
  formatType: typeof CKB_FULL_ADDRESS_FORMAT_TYPE;
  script: CkbScript;
}

const HASH_TYPE_TO_BYTE: Record<CkbHashType, number> = {
  data: 0x00,
  type: 0x01,
  data1: 0x02,
  data2: 0x04,
};

const BYTE_TO_HASH_TYPE: Record<number, CkbHashType> = {
  0x00: 'data',
  0x01: 'type',
  0x02: 'data1',
  0x04: 'data2',
};

const NETWORK_TO_HRP: Record<CkbNetwork, string> = {
  mainnet: 'ckb',
  testnet: 'ckt',
};

const HRP_TO_NETWORK: Record<string, CkbNetwork> = {
  ckb: 'mainnet',
  ckt: 'testnet',
};

function polymod(values: readonly number[]): number {
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = (((chk & 0x1ffffff) << 5) ^ v) >>> 0;
    for (let i = 0; i < 5; i++) {
      if (((top >>> i) & 1) !== 0) {
        chk = (chk ^ GENERATORS[i]!) >>> 0;
      }
    }
  }
  return chk >>> 0;
}

function hrpExpand(hrp: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < hrp.length; i++) {
    out.push(hrp.charCodeAt(i) >>> 5);
  }
  out.push(0);
  for (let i = 0; i < hrp.length; i++) {
    out.push(hrp.charCodeAt(i) & 31);
  }
  return out;
}

function createChecksum(hrp: string, data: readonly number[]): number[] {
  const values = [...hrpExpand(hrp), ...data, 0, 0, 0, 0, 0, 0];
  const mod = (polymod(values) ^ BECH32M_CONST) >>> 0;
  const checksum: number[] = [];
  for (let i = 0; i < 6; i++) {
    checksum.push((mod >>> (5 * (5 - i))) & 31);
  }
  return checksum;
}

function convertBits(
  data: ArrayLike<number>,
  fromBits: number,
  toBits: number,
  pad: boolean,
): number[] {
  let acc = 0;
  let bits = 0;
  const ret: number[] = [];
  const maxv = (1 << toBits) - 1;
  const maxAcc = (1 << (fromBits + toBits - 1)) - 1;

  for (let i = 0; i < data.length; i++) {
    const value = data[i]!;
    if (value < 0 || value >>> fromBits !== 0) {
      throw new ValidationError('Invalid data group value in Bech32m bit conversion');
    }
    acc = ((acc << fromBits) | value) & maxAcc;
    bits += fromBits;
    while (bits >= toBits) {
      bits -= toBits;
      ret.push((acc >>> bits) & maxv);
    }
  }

  if (pad) {
    if (bits > 0) {
      ret.push((acc << (toBits - bits)) & maxv);
    }
  } else if (bits >= fromBits || ((acc << (toBits - bits)) & maxv) !== 0) {
    throw new ValidationError('Invalid zero-padding bits in Bech32m address');
  }

  return ret;
}

function hexToBytes(hexNoPrefix: string): Uint8Array {
  const bytes = new Uint8Array(hexNoPrefix.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(hexNoPrefix.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

function parseOptionalEmptyHexBytes(hex: string, label: string): Uint8Array {
  if (typeof hex !== 'string') {
    throw new ValidationError(`${label} must be a hex string`);
  }
  const body = strip0x(hex);
  if (body.length === 0) {
    return new Uint8Array(0);
  }
  if (body.length % 2 !== 0 || !HEX_CHARS_RE.test(body)) {
    throw new ValidationError(`${label} must be a valid even-length hex string`);
  }
  return hexToBytes(body.toLowerCase());
}

/**
 * Encodes a CKB lock script into a CKB2021 full-format Bech32m address (RFC-0021).
 *
 * Payload format: `0x00 || code_hash (32 bytes) || hash_type_byte (1 byte) || args (N bytes)`
 * - HRP: `"ckb"` for `"mainnet"`, `"ckt"` for `"testnet"`.
 * - `hash_type` bytes: `data=0x00`, `type=0x01`, `data1=0x02`, `data2=0x04`.
 * - Per RFC-0021, no 90-character length cap is enforced.
 */
export function encodeCkbAddress(
  script: { code_hash: string; hash_type: 'data' | 'type' | 'data1' | 'data2'; args: string },
  network: 'testnet' | 'mainnet',
): string {
  if (typeof network !== 'string' || !Object.hasOwn(NETWORK_TO_HRP, network)) {
    throw new ValidationError('network must be "testnet" or "mainnet"');
  }
  if (typeof script !== 'object' || script === null) {
    throw new ValidationError('script must be an object');
  }
  if (typeof script.hash_type !== 'string' || !Object.hasOwn(HASH_TYPE_TO_BYTE, script.hash_type)) {
    throw new ValidationError('script.hash_type must be one of "data", "type", "data1", "data2"');
  }

  const codeHashHex = normalizeHexFixed(script.code_hash, 32, 'script.code_hash');
  const codeHashBytes = hexToBytes(codeHashHex);
  const hashTypeByte = HASH_TYPE_TO_BYTE[script.hash_type];
  const argsBytes = parseOptionalEmptyHexBytes(script.args, 'script.args');

  const payload = new Uint8Array(1 + 32 + 1 + argsBytes.length);
  payload[0] = CKB_FULL_ADDRESS_FORMAT_TYPE;
  payload.set(codeHashBytes, 1);
  payload[33] = hashTypeByte;
  payload.set(argsBytes, 34);

  const hrp = NETWORK_TO_HRP[network];
  const data5 = convertBits(payload, 8, 5, true);
  const combined = [...data5, ...createChecksum(hrp, data5)];

  let encoded = `${hrp}1`;
  for (const v of combined) {
    encoded += CHARSET[v]!;
  }
  return encoded;
}

/**
 * Decodes and strictly verifies a CKB2021 full-format Bech32m address (RFC-0021).
 * Rejects deprecated Bech32 addresses, non-`0x00` payload types, unknown HRPs,
 * mixed-case strings, invalid padding bits, and unknown `hash_type` bytes.
 */
export function decodeCkbAddress(address: string): DecodedCkbAddress {
  if (typeof address !== 'string' || address.length === 0) {
    throw new ValidationError('CKB address must be a non-empty string');
  }

  let hasLower = false;
  let hasUpper = false;
  for (let i = 0; i < address.length; i++) {
    const code = address.charCodeAt(i);
    if (code < 0x21 || code > 0x7e) {
      throw new ValidationError('CKB address contains invalid or whitespace characters');
    }
    if (code >= 0x61 && code <= 0x7a) {
      hasLower = true;
    } else if (code >= 0x41 && code <= 0x5a) {
      hasUpper = true;
    }
  }
  if (hasLower && hasUpper) {
    throw new ValidationError('CKB address must not mix uppercase and lowercase characters');
  }

  const lower = address.toLowerCase();
  const sepIndex = lower.lastIndexOf('1');
  if (sepIndex < 1 || sepIndex + 7 > lower.length) {
    throw new ValidationError('CKB address is missing separator or 6-character checksum');
  }

  const hrp = lower.slice(0, sepIndex);
  if (!Object.hasOwn(HRP_TO_NETWORK, hrp)) {
    throw new ValidationError(`Unsupported CKB address prefix "${hrp}" (expected "ckb" or "ckt")`);
  }
  const network = HRP_TO_NETWORK[hrp]!;

  const dataPart = lower.slice(sepIndex + 1);
  const values: number[] = [];
  for (let i = 0; i < dataPart.length; i++) {
    const mapped = CHARSET_MAP.get(dataPart[i]!);
    if (mapped === undefined) {
      throw new ValidationError(`Invalid Bech32m character "${dataPart[i]}" in CKB address`);
    }
    values.push(mapped);
  }

  const check = polymod([...hrpExpand(hrp), ...values]);
  if (check === BECH32_LEGACY_CONST) {
    throw new ValidationError(
      'CKB2021 full address must use Bech32m encoding (deprecated Bech32 detected)',
    );
  }
  if (check !== BECH32M_CONST) {
    throw new ValidationError('Invalid CKB address Bech32m checksum');
  }

  const payload5 = values.slice(0, -6);
  const payload = Uint8Array.from(convertBits(payload5, 5, 8, false));

  if (payload.length < 1) {
    throw new ValidationError('CKB address payload is empty');
  }
  const formatType = payload[0]!;
  if (formatType !== CKB_FULL_ADDRESS_FORMAT_TYPE) {
    throw new ValidationError(
      `Unsupported CKB address format type 0x${formatType.toString(16).padStart(2, '0')} (only CKB2021 full format 0x00 is supported)`,
    );
  }
  if (payload.length < 34) {
    throw new ValidationError(
      `CKB2021 full address payload is too short (${payload.length} bytes; expected at least 34)`,
    );
  }

  const hashTypeByte = payload[33]!;
  if (!Object.hasOwn(BYTE_TO_HASH_TYPE, hashTypeByte)) {
    throw new ValidationError(
      `Unsupported CKB script hash_type byte 0x${hashTypeByte.toString(16).padStart(2, '0')}`,
    );
  }

  return {
    network,
    formatType: CKB_FULL_ADDRESS_FORMAT_TYPE,
    script: {
      code_hash: `0x${bytesToHex(payload.subarray(1, 33))}`,
      hash_type: BYTE_TO_HASH_TYPE[hashTypeByte]!,
      args: `0x${bytesToHex(payload.subarray(34))}`,
    },
  };
}
