import { describe, expect, it } from 'vitest';
import {
  buildOfferAad,
  createLogger,
  decryptOfferAsset,
  decryptOfferAssetWithTag,
  deriveOfferKey,
  encryptOfferAsset,
  hashPassToken,
  hashPassword,
  maskHex,
  OfferDecryptionError,
  randomBytes32Hex,
  randomPassToken,
  REDACTED,
  redactValue,
  sealSecret,
  sha256Hex,
  splitCiphertextWithTag,
  unsealSecret,
  ValidationError,
  verifyPassword,
  verifyPreimageMatchesHash,
  type LogEntry,
  type OfferAadInput,
} from '../src/index.js';

function flipFirstHexByte(hex: string): string {
  const firstByte = Number.parseInt(hex.slice(0, 2), 16);
  const flipped = (firstByte ^ 0x01).toString(16).padStart(2, '0');
  return flipped + hex.slice(2);
}

describe('random helpers & hashing', () => {
  it('generates 32-byte lowercase hex values', () => {
    const a = randomBytes32Hex();
    const b = randomBytes32Hex();
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(b).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toBe(b);
  });

  it('generates 256-bit base64url pass tokens and hashes them deterministically', () => {
    const tokenA = randomPassToken();
    const tokenB = randomPassToken();
    expect(tokenA).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(tokenB).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(tokenA).not.toBe(tokenB);

    const hashed = hashPassToken(tokenA);
    expect(hashed).toMatch(/^[0-9a-f]{64}$/);
    expect(hashed).toBe(sha256Hex(tokenA));
    expect(hashPassToken(tokenA)).not.toBe(hashPassToken(tokenB));
  });

  it('rejects empty, whitespace, or control-char pass tokens', () => {
    expect(() => hashPassToken('')).toThrow(ValidationError);
    expect(() => hashPassToken('abc def')).toThrow(ValidationError);
    expect(() => hashPassToken('abc\ndef')).toThrow(ValidationError);
    expect(() => hashPassToken('abc\u0000def')).toThrow(ValidationError);
  });

  it('verifies preimage against SHA-256 payment hash with optional 0x prefix', () => {
    const preimage = randomBytes32Hex();
    const paymentHash = sha256Hex(Buffer.from(preimage, 'hex'));

    expect(verifyPreimageMatchesHash(preimage, paymentHash)).toBe(true);
    expect(verifyPreimageMatchesHash(`0x${preimage}`, `0x${paymentHash}`)).toBe(true);
    expect(verifyPreimageMatchesHash(preimage.toUpperCase(), paymentHash.toUpperCase())).toBe(true);

    expect(verifyPreimageMatchesHash(flipFirstHexByte(preimage), paymentHash)).toBe(false);
    expect(verifyPreimageMatchesHash(preimage, flipFirstHexByte(paymentHash))).toBe(false);
    expect(verifyPreimageMatchesHash('not-hex', paymentHash)).toBe(false);
    expect(verifyPreimageMatchesHash(preimage.slice(0, 62), paymentHash)).toBe(false);
    expect(verifyPreimageMatchesHash(`${preimage}00`, paymentHash)).toBe(false);
  });

  it('masks hex strings safely without exposing the full value', () => {
    const full = '0123456789abcdef'.repeat(4);
    expect(maskHex(full)).toBe('012345...abcdef');
    expect(maskHex(`0x${full}`)).toBe('0x012345...abcdef');
    expect(maskHex(full, 4)).toBe('0123...cdef');
    expect(maskHex('0xabcd')).toBe('0x****');
    expect(maskHex('abcdef0123', 6)).toBe('ab...23');
    expect(maskHex('')).toBe('****');
  });
});

describe('AAD canonicalization & delimiter-collision resistance', () => {
  const baseAad: OfferAadInput = {
    eventId: 'evt_2026_marathon',
    offerId: 'off_001',
    photographerId: 'ph_alice',
    priceShannons: 500_000_000n,
  };

  it('matches bigint and canonical decimal string price representations', () => {
    const fromBigInt = buildOfferAad(baseAad);
    const fromString = buildOfferAad({ ...baseAad, priceShannons: '500000000' });
    expect(fromBigInt.equals(fromString)).toBe(true);
  });

  it('is immune to delimiter collisions across adjacent fields', () => {
    const a = buildOfferAad({ ...baseAad, eventId: 'a:b', offerId: 'c' });
    const b = buildOfferAad({ ...baseAad, eventId: 'a', offerId: 'b:c' });
    expect(a.equals(b)).toBe(false);

    const c = buildOfferAad({ ...baseAad, offerId: 'x|y', photographerId: 'z' });
    const d = buildOfferAad({ ...baseAad, offerId: 'x', photographerId: 'y|z' });
    expect(c.equals(d)).toBe(false);

    const e = buildOfferAad({ ...baseAad, eventId: 'ab', offerId: 'cd' });
    const f = buildOfferAad({ ...baseAad, eventId: 'abc', offerId: 'd' });
    expect(e.equals(f)).toBe(false);
  });

  it('rejects empty, control, padded-whitespace, and invalid price values', () => {
    expect(() => buildOfferAad({ ...baseAad, eventId: '' })).toThrow(ValidationError);
    expect(() => buildOfferAad({ ...baseAad, offerId: ' off_1' })).toThrow(ValidationError);
    expect(() => buildOfferAad({ ...baseAad, photographerId: 'ph_1 ' })).toThrow(ValidationError);
    expect(() => buildOfferAad({ ...baseAad, eventId: 'evt\u00001' })).toThrow(ValidationError);
    expect(() => buildOfferAad({ ...baseAad, offerId: 'off\n1' })).toThrow(ValidationError);
    expect(() => buildOfferAad({ ...baseAad, photographerId: 'ph\x7f1' })).toThrow(ValidationError);
    expect(() => buildOfferAad({ ...baseAad, priceShannons: -1n })).toThrow(ValidationError);
    expect(() => buildOfferAad({ ...baseAad, priceShannons: '00500' })).toThrow(ValidationError);
    expect(() => buildOfferAad({ ...baseAad, priceShannons: '1.5' })).toThrow(ValidationError);
    expect(() => buildOfferAad({ ...baseAad, priceShannons: '-10' })).toThrow(ValidationError);
    expect(() => buildOfferAad({ ...baseAad, priceShannons: '' })).toThrow(ValidationError);
    expect(() => buildOfferAad({ ...baseAad, eventId: 'e'.repeat(257) })).toThrow(ValidationError);
  });

  it('derives distinct offer keys across delimiter-shifted eventId/offerId pairs', () => {
    const preimage = randomBytes32Hex();
    const secret = randomBytes32Hex();
    const k1 = deriveOfferKey({
      paymentPreimageHex: preimage,
      derivationSecretHex: secret,
      eventId: 'a:b',
      offerId: 'c',
    });
    const k2 = deriveOfferKey({
      paymentPreimageHex: preimage,
      derivationSecretHex: secret,
      eventId: 'a',
      offerId: 'b:c',
    });
    expect(k1.byteLength).toBe(32);
    expect(k2.byteLength).toBe(32);
    expect(k1.equals(k2)).toBe(false);
  });
});

describe('offer asset AES-256-GCM encryption & decryption', () => {
  const preimage = randomBytes32Hex();
  const derivationSecret = randomBytes32Hex();
  const aad: OfferAadInput = {
    eventId: 'evt_dhaka_10k',
    offerId: 'off_finish_0042',
    photographerId: 'ph_studio_north',
    priceShannons: 1_500_000_000n,
  };
  const plaintext = Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...Buffer.from('fake-jpeg-bytes-12345')]);

  it('round-trips via split ciphertext/tag and combined ciphertextWithTag', () => {
    const encrypted = encryptOfferAsset({
      plaintext,
      paymentPreimageHex: preimage,
      derivationSecretHex: derivationSecret,
      aad,
    });

    expect(encrypted.ivHex).toMatch(/^[0-9a-f]{24}$/);
    expect(encrypted.authTagHex).toMatch(/^[0-9a-f]{32}$/);
    expect(encrypted.ciphertext.byteLength).toBe(plaintext.byteLength);
    expect(encrypted.ciphertextWithTag.byteLength).toBe(plaintext.byteLength + 16);
    expect(encrypted.plaintextBytes).toBe(plaintext.byteLength);
    expect(encrypted.ciphertextBytes).toBe(encrypted.ciphertextWithTag.byteLength);
    expect(encrypted.ciphertextSha256Hex).toBe(sha256Hex(encrypted.ciphertextWithTag));
    expect(encrypted.ciphertext.equals(plaintext)).toBe(false);

    const decrypted = decryptOfferAsset({
      ciphertext: encrypted.ciphertext,
      ivHex: encrypted.ivHex,
      authTagHex: encrypted.authTagHex,
      paymentPreimageHex: `0x${preimage}`,
      derivationSecretHex: derivationSecret.toUpperCase(),
      aad: { ...aad, priceShannons: '1500000000' },
    });
    expect(decrypted.equals(plaintext)).toBe(true);

    const decryptedBlob = decryptOfferAssetWithTag({
      ciphertextWithTag: encrypted.ciphertextWithTag,
      ivHex: encrypted.ivHex,
      paymentPreimageHex: preimage,
      derivationSecretHex: derivationSecret,
      aad,
    });
    expect(decryptedBlob.equals(plaintext)).toBe(true);
  });

  it('uses a fresh random IV on every encryption call', () => {
    const enc1 = encryptOfferAsset({
      plaintext,
      paymentPreimageHex: preimage,
      derivationSecretHex: derivationSecret,
      aad,
    });
    const enc2 = encryptOfferAsset({
      plaintext,
      paymentPreimageHex: preimage,
      derivationSecretHex: derivationSecret,
      aad,
    });
    expect(enc1.ivHex).not.toBe(enc2.ivHex);
    expect(enc1.ciphertext.equals(enc2.ciphertext)).toBe(false);
  });

  it('handles empty plaintext', () => {
    const empty = new Uint8Array(0);
    const enc = encryptOfferAsset({
      plaintext: empty,
      paymentPreimageHex: preimage,
      derivationSecretHex: derivationSecret,
      aad,
    });
    expect(enc.ciphertext.byteLength).toBe(0);
    expect(enc.ciphertextWithTag.byteLength).toBe(16);
    const dec = decryptOfferAsset({
      ciphertext: enc.ciphertext,
      ivHex: enc.ivHex,
      authTagHex: enc.authTagHex,
      paymentPreimageHex: preimage,
      derivationSecretHex: derivationSecret,
      aad,
    });
    expect(dec.byteLength).toBe(0);
  });

  it('fails with OfferDecryptionError when tampering with any AAD field', () => {
    const enc = encryptOfferAsset({
      plaintext,
      paymentPreimageHex: preimage,
      derivationSecretHex: derivationSecret,
      aad,
    });

    const tamperedAads: OfferAadInput[] = [
      { ...aad, eventId: 'evt_other' },
      { ...aad, offerId: 'off_other' },
      { ...aad, photographerId: 'ph_other' },
      { ...aad, priceShannons: 1_500_000_001n },
    ];

    for (const badAad of tamperedAads) {
      expect(() =>
        decryptOfferAsset({
          ciphertext: enc.ciphertext,
          ivHex: enc.ivHex,
          authTagHex: enc.authTagHex,
          paymentPreimageHex: preimage,
          derivationSecretHex: derivationSecret,
          aad: badAad,
        }),
      ).toThrow(OfferDecryptionError);
    }
  });

  it('fails with OfferDecryptionError on wrong preimage or wrong derivation secret', () => {
    const enc = encryptOfferAsset({
      plaintext,
      paymentPreimageHex: preimage,
      derivationSecretHex: derivationSecret,
      aad,
    });

    expect(() =>
      decryptOfferAsset({
        ciphertext: enc.ciphertext,
        ivHex: enc.ivHex,
        authTagHex: enc.authTagHex,
        paymentPreimageHex: randomBytes32Hex(),
        derivationSecretHex: derivationSecret,
        aad,
      }),
    ).toThrow(OfferDecryptionError);

    expect(() =>
      decryptOfferAsset({
        ciphertext: enc.ciphertext,
        ivHex: enc.ivHex,
        authTagHex: enc.authTagHex,
        paymentPreimageHex: preimage,
        derivationSecretHex: randomBytes32Hex(),
        aad,
      }),
    ).toThrow(OfferDecryptionError);
  });

  it('fails with OfferDecryptionError on corrupted ciphertext, tag, or IV', () => {
    const enc = encryptOfferAsset({
      plaintext,
      paymentPreimageHex: preimage,
      derivationSecretHex: derivationSecret,
      aad,
    });

    const badCiphertext = Buffer.from(enc.ciphertext);
    badCiphertext[0] = (badCiphertext[0] ?? 0) ^ 0xff;
    expect(() =>
      decryptOfferAsset({
        ciphertext: badCiphertext,
        ivHex: enc.ivHex,
        authTagHex: enc.authTagHex,
        paymentPreimageHex: preimage,
        derivationSecretHex: derivationSecret,
        aad,
      }),
    ).toThrow(OfferDecryptionError);

    expect(() =>
      decryptOfferAsset({
        ciphertext: enc.ciphertext,
        ivHex: enc.ivHex,
        authTagHex: flipFirstHexByte(enc.authTagHex),
        paymentPreimageHex: preimage,
        derivationSecretHex: derivationSecret,
        aad,
      }),
    ).toThrow(OfferDecryptionError);

    expect(() =>
      decryptOfferAsset({
        ciphertext: enc.ciphertext,
        ivHex: flipFirstHexByte(enc.ivHex),
        authTagHex: enc.authTagHex,
        paymentPreimageHex: preimage,
        derivationSecretHex: derivationSecret,
        aad,
      }),
    ).toThrow(OfferDecryptionError);
  });

  it('rejects malformed key/IV/tag lengths and truncated ciphertextWithTag', () => {
    const enc = encryptOfferAsset({
      plaintext,
      paymentPreimageHex: preimage,
      derivationSecretHex: derivationSecret,
      aad,
    });

    expect(() =>
      decryptOfferAsset({
        ciphertext: enc.ciphertext,
        ivHex: enc.ivHex.slice(0, 22),
        authTagHex: enc.authTagHex,
        paymentPreimageHex: preimage,
        derivationSecretHex: derivationSecret,
        aad,
      }),
    ).toThrow(ValidationError);

    expect(() =>
      decryptOfferAsset({
        ciphertext: enc.ciphertext,
        ivHex: enc.ivHex,
        authTagHex: enc.authTagHex.slice(0, 30),
        paymentPreimageHex: preimage,
        derivationSecretHex: derivationSecret,
        aad,
      }),
    ).toThrow(ValidationError);

    expect(() =>
      deriveOfferKey({
        paymentPreimageHex: 'abcd',
        derivationSecretHex: derivationSecret,
        eventId: aad.eventId,
        offerId: aad.offerId,
      }),
    ).toThrow(ValidationError);

    expect(() => splitCiphertextWithTag(new Uint8Array(15))).toThrow(OfferDecryptionError);
  });
});

describe('sealSecret & unsealSecret', () => {
  const sealKey = randomBytes32Hex();

  it('round-trips UTF-8 secrets and uses fresh random IVs', () => {
    const secretValue = `preimage:${randomBytes32Hex()}:✓`;
    const sealed1 = sealSecret(secretValue, sealKey, 'claim:clm_001');
    const sealed2 = sealSecret(secretValue, sealKey, 'claim:clm_001');
    expect(sealed1).toMatch(/^v1:[0-9a-f]{24}:[0-9a-f]{32}:[A-Za-z0-9_-]+$/);
    expect(sealed1).not.toBe(sealed2);
    expect(unsealSecret(sealed1, sealKey, 'claim:clm_001')).toBe(secretValue);
    expect(unsealSecret(sealed2, `0x${sealKey}`, 'claim:clm_001')).toBe(secretValue);
  });

  it('supports sealing empty strings', () => {
    const sealed = sealSecret('', sealKey, 'offer:off_empty');
    expect(unsealSecret(sealed, sealKey, 'offer:off_empty')).toBe('');
  });

  it('rejects wrong context, wrong key, and tampered envelopes', () => {
    const sealed = sealSecret('super-secret', sealKey, 'claim:clm_001');
    expect(() => unsealSecret(sealed, sealKey, 'claim:clm_002')).toThrow(OfferDecryptionError);
    expect(() => unsealSecret(sealed, sealKey, 'offer:clm_001')).toThrow(OfferDecryptionError);
    expect(() => unsealSecret(sealed, randomBytes32Hex(), 'claim:clm_001')).toThrow(
      OfferDecryptionError,
    );
    expect(() => unsealSecret(sealed.replace(/^v1:/, 'v2:'), sealKey, 'claim:clm_001')).toThrow(
      OfferDecryptionError,
    );
    expect(() => unsealSecret('v1:only:three', sealKey, 'claim:clm_001')).toThrow(
      OfferDecryptionError,
    );
    expect(() => unsealSecret(`${sealed}A`, sealKey, 'claim:clm_001')).toThrow(
      OfferDecryptionError,
    );
    const sealedParts = sealed.split(':');
    expect(() =>
      unsealSecret(
        [sealedParts[0], flipFirstHexByte(sealedParts[1] ?? ''), sealedParts[2], sealedParts[3]].join(':'),
        sealKey,
        'claim:clm_001',
      ),
    ).toThrow(OfferDecryptionError);
    expect(() =>
      unsealSecret(
        [sealedParts[0], sealedParts[1], flipFirstHexByte(sealedParts[2] ?? ''), sealedParts[3]].join(':'),
        sealKey,
        'claim:clm_001',
      ),
    ).toThrow(OfferDecryptionError);
    // Reject uppercase hex in ivHex / authTagHex specifically (sealSecret emits lowercase only)
    let sealedWithHexLetters = sealed;
    while (
      !/[a-f]/.test(sealedWithHexLetters.split(':')[1] ?? '') ||
      !/[a-f]/.test(sealedWithHexLetters.split(':')[2] ?? '')
    ) {
      sealedWithHexLetters = sealSecret('super-secret', sealKey, 'claim:clm_001');
    }
    const [sv, siv, stag, sct] = sealedWithHexLetters.split(':') as [
      string,
      string,
      string,
      string,
    ];
    expect(() => unsealSecret([sv, siv.toUpperCase(), stag, sct].join(':'), sealKey, 'claim:clm_001')).toThrow(
      /invalid version or fields/,
    );
    expect(() => unsealSecret([sv, siv, stag.toUpperCase(), sct].join(':'), sealKey, 'claim:clm_001')).toThrow(
      /invalid version or fields/,
    );
    expect(() => unsealSecret('', sealKey, 'claim:clm_001')).toThrow(OfferDecryptionError);
  });
});

describe('hashPassword & verifyPassword', () => {
  it('hashes with unique salts and verifies correctly', () => {
    const h1 = hashPassword('correct-horse-battery-staple');
    const h2 = hashPassword('correct-horse-battery-staple');
    expect(h1).toMatch(/^scrypt\$v1\$16384\$8\$1\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
    expect(h1).not.toBe(h2);
    expect(verifyPassword('correct-horse-battery-staple', h1)).toBe(true);
    expect(verifyPassword('correct-horse-battery-staple', h2)).toBe(true);
    expect(verifyPassword('wrong-password', h1)).toBe(false);
    expect(verifyPassword('', h1)).toBe(false);
  });

  it('rejects empty or oversized passwords on hash', () => {
    expect(() => hashPassword('')).toThrow(ValidationError);
    expect(() => hashPassword('a'.repeat(1025))).toThrow(ValidationError);
  });

  it('returns false for malformed or tampered stored hashes', () => {
    const valid = hashPassword('secret-pass');
    expect(verifyPassword('secret-pass', '')).toBe(false);
    expect(verifyPassword('secret-pass', 'bcrypt$v1$1$2$3$4$5')).toBe(false);
    expect(verifyPassword('secret-pass', valid.replace('$v1$', '$v2$'))).toBe(false);
    expect(verifyPassword('secret-pass', valid.replace('$16384$', '$12345$'))).toBe(false);
    expect(verifyPassword('secret-pass', valid.replace('$16384$', '$512$'))).toBe(false);
    expect(verifyPassword('secret-pass', valid.slice(0, -2))).toBe(false);
    const parts = valid.split('$');
    parts[6] = flipFirstHexByte(parts[6] ?? '');
    expect(verifyPassword('secret-pass', parts.join('$'))).toBe(false);
  });
});

describe('structured logger redaction', () => {
  it('recursively redacts all sensitive keys and preserves safe fields', () => {
    const lines: string[] = [];
    const entries: LogEntry[] = [];
    const logger = createLogger({
      service: 'test-api',
      level: 'debug',
      bindings: { sealKey: 'root-seal-secret', env: 'test' },
      sink: (line, entry) => {
        lines.push(line);
        entries.push(entry);
      },
    });

    const sensitivePayload = {
      token: 's-token',
      passToken: 's-passToken',
      preimage: 's-preimage',
      payment_preimage: 's-payment_preimage',
      paymentPreimage: 's-paymentPreimage',
      paymentPreimageHex: 's-paymentPreimageHex',
      derivationSecret: 's-derivationSecret',
      derivation_secret: 's-derivation_secret',
      derivationSecretHex: 's-derivationSecretHex',
      key: 's-key',
      secret: 's-secret',
      password: 's-password',
      authorization: 'Bearer s-auth',
      cookie: 'session=s-cookie',
      sealKey: 's-sealKey',
      privateKey: 's-privateKey',
      seed: 's-seed',
      offerKeyHex: 's-offerKeyHex',
      privKeyHex: 's-privKeyHex',
      seedHex: 's-seedHex',
      passphrase: 's-passphrase',
      sk: 's-sk',
      biscuit: 's-biscuit',
      biscuitToken: 's-biscuitToken',
      nested: {
        headers: {
          Authorization: 'Bearer s-nested-auth',
          'X-API-Key': 's-x-api-key',
        },
        list: [{ payment_preimage: 's-array-preimage', offerId: 'off_1' }],
      },
      // Safe metadata that must remain visible
      offerId: 'off_1',
      paymentHash: '0x123456',
      payeePubkey: '0x02abcdef',
      payee_public_key: '02abcdef',
      biscuit_public_key: 'ed25519pub',
      pubkeyHex: '03abcdef',
      task: 'sync',
      disk: 'D:',
      idempotencyKey: 'idem-1',
      maskedPreimage: '0x1234...abcd',
      amountShannons: 100_000_000n,
    };

    const child = logger.child({ requestId: 'req_1', apiKey: 'child-api-secret' });
    child.info('claim processed', sensitivePayload);

    expect(lines).toHaveLength(1);
    const raw = lines[0] ?? '';
    expect(raw).not.toContain('s-token');
    expect(raw).not.toContain('s-passToken');
    expect(raw).not.toContain('s-preimage');
    expect(raw).not.toContain('s-payment_preimage');
    expect(raw).not.toContain('s-paymentPreimage');
    expect(raw).not.toContain('s-paymentPreimageHex');
    expect(raw).not.toContain('s-derivationSecret');
    expect(raw).not.toContain('s-derivation_secret');
    expect(raw).not.toContain('s-derivationSecretHex');
    expect(raw).not.toContain('s-key');
    expect(raw).not.toContain('s-secret');
    expect(raw).not.toContain('s-password');
    expect(raw).not.toContain('s-auth');
    expect(raw).not.toContain('s-cookie');
    expect(raw).not.toContain('s-sealKey');
    expect(raw).not.toContain('s-privateKey');
    expect(raw).not.toContain('s-seed');
    expect(raw).not.toContain('s-offerKeyHex');
    expect(raw).not.toContain('s-privKeyHex');
    expect(raw).not.toContain('s-seedHex');
    expect(raw).not.toContain('s-passphrase');
    expect(raw).not.toContain('s-sk');
    expect(raw).not.toContain('s-biscuit');
    expect(raw).not.toContain('s-biscuitToken');
    expect(raw).not.toContain('s-nested-auth');
    expect(raw).not.toContain('s-x-api-key');
    expect(raw).not.toContain('s-array-preimage');
    expect(raw).not.toContain('root-seal-secret');
    expect(raw).not.toContain('child-api-secret');

    const entry = entries[0]!;
    expect(entry['token']).toBe(REDACTED);
    expect(entry['sealKey']).toBe(REDACTED);
    expect(entry['apiKey']).toBe(REDACTED);
    expect(entry['offerId']).toBe('off_1');
    expect(entry['paymentHash']).toBe('0x123456');
    expect(entry['payeePubkey']).toBe('0x02abcdef');
    expect(entry['payee_public_key']).toBe('02abcdef');
    expect(entry['biscuit_public_key']).toBe('ed25519pub');
    expect(entry['pubkeyHex']).toBe('03abcdef');
    expect(entry['task']).toBe('sync');
    expect(entry['disk']).toBe('D:');
    expect(entry['idempotencyKey']).toBe('idem-1');
    expect(entry['maskedPreimage']).toBe('0x1234...abcd');
    expect(entry['amountShannons']).toBe('100000000');
  });

  it('handles circular references, Map, Set, Uint8Array, and Errors without throwing', () => {
    const circular: Record<string, unknown> = { name: 'node', secret: 'hidden' };
    circular['self'] = circular;
    const redacted = redactValue(circular) as Record<string, unknown>;
    expect(redacted['secret']).toBe(REDACTED);
    expect(redacted['self']).toBe('[Circular]');

    const map = new Map<string, unknown>([
      ['password', 'pw'],
      ['ok', 1],
    ]);
    expect(redactValue(map)).toEqual({ password: REDACTED, ok: 1 });
    expect(redactValue(new Set([1n, 2n]))).toEqual(['1', '2']);
    expect(redactValue(new Uint8Array([1, 2, 3]))).toBe('[Binary 3 bytes]');

    const err = Object.assign(new Error('boom'), { token: 'leak', code: 'E_FAIL' });
    const serializedErr = redactValue(err) as Record<string, unknown>;
    expect(serializedErr['token']).toBe(REDACTED);
    expect(serializedErr['code']).toBe('E_FAIL');
  });

  it('drops __proto__, constructor, and prototype keys without prototype pollution', () => {
    const parsed = JSON.parse(
      '{"__proto__":{"polluted":true,"secret":"hidden"},"constructor":{"bad":1},"prototype":{"bad":2},"ok":1}',
    ) as Record<string, unknown>;
    const out = redactValue(parsed) as Record<string, unknown>;
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect(Object.keys(out)).toEqual(['ok']);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    expect(JSON.stringify(out)).toBe('{"ok":1}');

    const mapWithProto = new Map<string, unknown>([
      ['__proto__', { polluted: true }],
      ['ok', 2],
    ]);
    const mapOut = redactValue(mapWithProto) as Record<string, unknown>;
    expect(Object.getPrototypeOf(mapOut)).toBe(Object.prototype);
    expect(Object.keys(mapOut)).toEqual(['ok']);
  });

  it('respects minimum log level', () => {
    const entries: LogEntry[] = [];
    const logger = createLogger({
      service: 'lvl',
      level: 'warn',
      sink: (_line, entry) => entries.push(entry),
    });
    logger.debug('skip');
    logger.info('skip');
    logger.warn('keep-warn');
    logger.error('keep-error');
    expect(entries.map((e) => e.level)).toEqual(['warn', 'error']);
  });
});
