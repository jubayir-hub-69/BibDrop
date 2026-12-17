import { describe, expect, it } from 'vitest';
import {
  CKB_FULL_ADDRESS_FORMAT_TYPE,
  decodeCkbAddress,
  encodeCkbAddress,
  type CkbHashType,
  type CkbNetwork,
} from '../src/ckb-address.js';
import { ValidationError } from '../src/errors.js';
import * as browserExports from '../src/browser.js';
import * as indexExports from '../src/index.js';

const SECP256K1_CODE_HASH =
  '0x9bd7e06f3ecf4be0f2fcd2188b23f1b9fcc88e5d4b65a8637b17723bbda3cce8';
const RFC21_ARGS = '0xb39bbc0b3673c7d36450bc14cfcdad2d559c6c64';

describe('CKB2021 full-format Bech32m address (RFC-0021)', () => {
  it('is exported from both index and browser entrypoints', () => {
    expect(indexExports.encodeCkbAddress).toBe(encodeCkbAddress);
    expect(indexExports.decodeCkbAddress).toBe(decodeCkbAddress);
    expect(browserExports.encodeCkbAddress).toBe(encodeCkbAddress);
    expect(browserExports.decodeCkbAddress).toBe(decodeCkbAddress);
  });

  // Verbatim official vectors from nervosnetwork/rfcs RFC-0021 and
  // nervosnetwork/ckb-sdk-rust/src/types/address.rs (cross-checked with BIP-350 segwit_addr.py).
  const officialVectors: Array<{
    label: string;
    network: CkbNetwork;
    code_hash: string;
    hash_type: CkbHashType;
    args: string;
    address: string;
  }> = [
    {
      label: 'RFC-0021 mainnet secp256k1/blake160 (type = 0x01)',
      network: 'mainnet',
      code_hash: SECP256K1_CODE_HASH,
      hash_type: 'type',
      args: RFC21_ARGS,
      address:
        'ckb1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqdnnw7qkdnnclfkg59uzn8umtfd2kwxceqxwquc4',
    },
    {
      label: 'ckb-sdk-rust mainnet secp256k1/blake160 (data = 0x00)',
      network: 'mainnet',
      code_hash: SECP256K1_CODE_HASH,
      hash_type: 'data',
      args: RFC21_ARGS,
      address:
        'ckb1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsq9nnw7qkdnnclfkg59uzn8umtfd2kwxceqvguktl',
    },
    {
      label: 'ckb-sdk-rust mainnet secp256k1/blake160 (data1 = 0x02)',
      network: 'mainnet',
      code_hash: SECP256K1_CODE_HASH,
      hash_type: 'data1',
      args: RFC21_ARGS,
      address:
        'ckb1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsq4nnw7qkdnnclfkg59uzn8umtfd2kwxceqcydzyt',
    },
    {
      label: 'BIP-350 ref mainnet secp256k1/blake160 (data2 = 0x04)',
      network: 'mainnet',
      code_hash: SECP256K1_CODE_HASH,
      hash_type: 'data2',
      args: RFC21_ARGS,
      address:
        'ckb1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsp9nnw7qkdnnclfkg59uzn8umtfd2kwxceqzcxpsa',
    },
    {
      label: 'ckb-sdk-rust mainnet second account (type = 0x01)',
      network: 'mainnet',
      code_hash: SECP256K1_CODE_HASH,
      hash_type: 'type',
      args: '0x0c4bec5862af847a2d852cb939c6dfb70c25e52e',
      address:
        'ckb1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqgvf0k9sc40s3azmpfvhyuudhahpsj72tsr8cx3d',
    },
    {
      label: 'BIP-350 ref testnet secp256k1/blake160 (type = 0x01)',
      network: 'testnet',
      code_hash: SECP256K1_CODE_HASH,
      hash_type: 'type',
      args: RFC21_ARGS,
      address:
        'ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqdnnw7qkdnnclfkg59uzn8umtfd2kwxceqgutnjd',
    },
    {
      label: 'BIP-350 ref testnet secp256k1/blake160 (data = 0x00)',
      network: 'testnet',
      code_hash: SECP256K1_CODE_HASH,
      hash_type: 'data',
      args: RFC21_ARGS,
      address:
        'ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsq9nnw7qkdnnclfkg59uzn8umtfd2kwxceqz6hep8',
    },
    {
      label: 'BIP-350 ref testnet secp256k1/blake160 (data1 = 0x02)',
      network: 'testnet',
      code_hash: SECP256K1_CODE_HASH,
      hash_type: 'data1',
      args: RFC21_ARGS,
      address:
        'ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsq4nnw7qkdnnclfkg59uzn8umtfd2kwxceqkkxdwn',
    },
    {
      label: 'BIP-350 ref testnet secp256k1/blake160 (data2 = 0x04)',
      network: 'testnet',
      code_hash: SECP256K1_CODE_HASH,
      hash_type: 'data2',
      args: RFC21_ARGS,
      address:
        'ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsp9nnw7qkdnnclfkg59uzn8umtfd2kwxceqv2dw69',
    },
    {
      label: 'BIP-350 ref testnet empty args (0x)',
      network: 'testnet',
      code_hash: SECP256K1_CODE_HASH,
      hash_type: 'type',
      args: '0x',
      address: 'ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqgmedtt9',
    },
  ];

  for (const vec of officialVectors) {
    it(`encodes and decodes ${vec.label}`, () => {
      const encoded = encodeCkbAddress(
        { code_hash: vec.code_hash, hash_type: vec.hash_type, args: vec.args },
        vec.network,
      );
      expect(encoded).toBe(vec.address);
      expect(encoded.length).toBeGreaterThanOrEqual(65);

      const decoded = decodeCkbAddress(vec.address);
      expect(decoded).toEqual({
        network: vec.network,
        formatType: CKB_FULL_ADDRESS_FORMAT_TYPE,
        script: {
          code_hash: vec.code_hash,
          hash_type: vec.hash_type,
          args: vec.args,
        },
      });
    });
  }

  it('normalizes uppercase and prefixless hex inputs and supports empty/long args (>90 chars)', () => {
    const encoded = encodeCkbAddress(
      {
        code_hash: SECP256K1_CODE_HASH.slice(2).toUpperCase(),
        hash_type: 'type',
        args: RFC21_ARGS.slice(2).toUpperCase(),
      },
      'testnet',
    );
    expect(encoded).toBe(
      'ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqdnnw7qkdnnclfkg59uzn8umtfd2kwxceqgutnjd',
    );
    expect(decodeCkbAddress(encoded.toUpperCase())).toEqual(decodeCkbAddress(encoded));

    const emptyNoPrefix = encodeCkbAddress(
      { code_hash: SECP256K1_CODE_HASH, hash_type: 'type', args: '' },
      'testnet',
    );
    expect(decodeCkbAddress(emptyNoPrefix).script.args).toBe('0x');

    // RFC-0021 removes the 90-char Bech32m limit (e.g. 64-byte args -> 165 chars)
    const longArgs = `0x${'ab'.repeat(64)}`;
    const longAddr = encodeCkbAddress(
      { code_hash: SECP256K1_CODE_HASH, hash_type: 'data2', args: longArgs },
      'testnet',
    );
    expect(longAddr.length).toBeGreaterThan(150);
    expect(decodeCkbAddress(longAddr).script.args).toBe(longArgs);
  });

  it('rejects deprecated Bech32-encoded and non-0x00 CKB addresses (ckb-sdk-rust vectors)', () => {
    const deprecatedAndInvalid = [
      // Legacy short Bech32 (0x01)
      'ckb1qyqt8xaupvm8837nv3gtc9x0ekkj64vud3jqfwyw5v',
      // Legacy short Bech32m (0x01)
      'ckb1qyqylv479ewscx3ms620sv34pgeuz6zagaaqh0knz7',
      // Legacy full Bech32 (0x04)
      'ckb1qjda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xw3vumhs9nvu786dj9p0q5elx66t24n3kxgj53qks',
      // Legacy full Bech32m (0x02)
      'ckb1q2da0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsnajhch96rq68wrqn2tmhm',
      // CKB2021 payload (0x00) encoded with deprecated Bech32 instead of Bech32m (type, data, data1)
      'ckb1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsq20k2lzuhgvrgacv4tmr88',
      'ckb1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqz0k2lzuhgvrgacvhcym08',
      'ckb1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqj0k2lzuhgvrgacvnhnzl8',
    ];
    for (const addr of deprecatedAndInvalid) {
      expect(() => decodeCkbAddress(addr), addr).toThrow(ValidationError);
    }
  });

  it('rejects corrupted checksums, mixed case, wrong HRP, and malformed decode inputs', () => {
    const valid =
      'ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqdnnw7qkdnnclfkg59uzn8umtfd2kwxceqgutnjd';
    // Flip last checksum char
    const badChecksum = `${valid.slice(0, -1)}${valid.endsWith('d') ? 'f' : 'd'}`;
    expect(() => decodeCkbAddress(badChecksum)).toThrow(ValidationError);
    // Flip prefix without updating checksum
    expect(() => decodeCkbAddress(`ckb${valid.slice(3)}`)).toThrow(ValidationError);
    // Mixed case
    expect(() => decodeCkbAddress(`CKT${valid.slice(3)}`)).toThrow(ValidationError);
    // Whitespace / empty / invalid chars / missing separator / too short
    expect(() => decodeCkbAddress('')).toThrow(ValidationError);
    expect(() => decodeCkbAddress(` ${valid}`)).toThrow(ValidationError);
    expect(() => decodeCkbAddress('ckt1qqqqqq')).toThrow(ValidationError);
    expect(() => decodeCkbAddress('bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4')).toThrow(
      ValidationError,
    );
    expect(() => decodeCkbAddress('ckt1invalid1char!withbad')).toThrow(ValidationError);
    expect(() => decodeCkbAddress('noseparator')).toThrow(ValidationError);
  });

  it('rejects invalid script or network inputs on encode', () => {
    expect(() =>
      encodeCkbAddress(
        { code_hash: '0x1234', hash_type: 'type', args: '0x' },
        'testnet',
      ),
    ).toThrow(ValidationError);
    expect(() =>
      encodeCkbAddress(
        { code_hash: SECP256K1_CODE_HASH, hash_type: 'type', args: '0x123' },
        'testnet',
      ),
    ).toThrow(ValidationError);
    expect(() =>
      encodeCkbAddress(
        { code_hash: SECP256K1_CODE_HASH, hash_type: 'data3' as CkbHashType, args: '0x' },
        'testnet',
      ),
    ).toThrow(ValidationError);
    expect(() =>
      encodeCkbAddress(
        { code_hash: SECP256K1_CODE_HASH, hash_type: 'toString' as CkbHashType, args: '0x' },
        'testnet',
      ),
    ).toThrow(ValidationError);
    expect(() =>
      encodeCkbAddress(
        { code_hash: SECP256K1_CODE_HASH, hash_type: 'type', args: '0x' },
        'devnet' as CkbNetwork,
      ),
    ).toThrow(ValidationError);
  });
});
