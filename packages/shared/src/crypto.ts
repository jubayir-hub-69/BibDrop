import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';
import { OfferDecryptionError, ValidationError } from './errors.js';
import { isValidHex, maskHex, normalizeHexFixed } from './hex.js';
import { assertNonNegativeShannons, decimalStringToShannons, MAX_U128_SHANNONS } from './shannons.js';

export { maskHex };

export const AAD_VERSION = 'bibdrop:v1:aad';
export const HKDF_SALT_DOMAIN = 'bibdrop:v1:hkdf-salt';
export const HKDF_INFO_DOMAIN = 'bibdrop:v1:offer-key';
export const SEAL_VERSION = 'v1';
export const SEAL_AAD_DOMAIN = 'bibdrop:v1:seal';

export const AES_256_KEY_BYTES = 32;
export const AES_GCM_IV_BYTES = 12;
export const AES_GCM_TAG_BYTES = 16;
export const PASS_TOKEN_BYTES = 32;

const SCRYPT_ALGORITHM = 'scrypt';
const SCRYPT_VERSION = 'v1';
const SCRYPT_SALT_BYTES = 16;
const SCRYPT_KEY_BYTES = 64;
const SCRYPT_N = 16_384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;
const MAX_PASSWORD_BYTES = 1024;
const MAX_AAD_FIELD_BYTES = 256;

// ASCII control characters (0x00..0x1F) and DEL (0x7F).
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;

export interface OfferAadInput {
  eventId: string;
  offerId: string;
  photographerId: string;
  /** Exact non-negative integer shannons (bigint or canonical base-10 integer string). */
  priceShannons: bigint | string;
}

export interface DeriveOfferKeyInput {
  /** 32-byte Fiber payment preimage (hex, optional `0x` prefix). */
  paymentPreimageHex: string;
  /** 32-byte per-offer derivation secret generated during staging (hex, optional `0x` prefix). */
  derivationSecretHex: string;
  eventId: string;
  offerId: string;
}

export interface EncryptOfferAssetInput {
  plaintext: Uint8Array;
  paymentPreimageHex: string;
  derivationSecretHex: string;
  aad: OfferAadInput;
}

/**
 * Encrypted offer asset output.
 *
 * Wire / storage format:
 * - Cipher: AES-256-GCM with 12-byte random IV and 16-byte authentication tag.
 * - Key: 32-byte key from `deriveOfferKey(preimage, derivationSecret, eventId, offerId)`.
 * - AAD: length-prefixed `buildOfferAad(aad)` binding `bibdrop:v1:aad`, `eventId`,
 *   `offerId`, `photographerId`, and canonical `priceShannons`.
 * - `ciphertext`: raw ciphertext bytes (`length === plaintext.byteLength`).
 * - `ciphertextWithTag`: `ciphertext || authTag (16 bytes)` for single-blob storage.
 * - `ciphertextSha256Hex`: SHA-256 digest of `ciphertextWithTag` (binds ciphertext and tag).
 * - `ivHex` (24 lowercase hex chars) and `authTagHex` (32 lowercase hex chars) are stored
 *   separately in metadata and never prefixed with `0x`.
 */
export interface EncryptedOfferAsset {
  ciphertext: Buffer;
  ciphertextWithTag: Buffer;
  ivHex: string;
  authTagHex: string;
  ciphertextSha256Hex: string;
  plaintextBytes: number;
  ciphertextBytes: number;
}

export interface DecryptOfferAssetInput {
  /** Raw AES-256-GCM ciphertext bytes (without trailing auth tag). */
  ciphertext: Uint8Array;
  ivHex: string;
  authTagHex: string;
  paymentPreimageHex: string;
  derivationSecretHex: string;
  aad: OfferAadInput;
}

export interface DecryptOfferAssetWithTagInput {
  /** Concatenated `ciphertext || authTag (16 bytes)`. */
  ciphertextWithTag: Uint8Array;
  ivHex: string;
  paymentPreimageHex: string;
  derivationSecretHex: string;
  aad: OfferAadInput;
}

function assertValidFramedField(value: string, label: string): string {
  if (typeof value !== 'string') {
    throw new ValidationError(`${label} must be a string`);
  }
  if (value.length === 0) {
    throw new ValidationError(`${label} must not be empty`);
  }
  if (value.trim() !== value) {
    throw new ValidationError(`${label} must not have leading or trailing whitespace`);
  }
  if (CONTROL_CHAR_RE.test(value)) {
    throw new ValidationError(`${label} must not contain control characters`);
  }
  if (Buffer.byteLength(value, 'utf8') > MAX_AAD_FIELD_BYTES) {
    throw new ValidationError(`${label} exceeds maximum length of ${MAX_AAD_FIELD_BYTES} UTF-8 bytes`);
  }
  return value;
}

/**
 * Encodes an ordered sequence of fields using injective big-endian uint32 byte-length prefixes:
 * `len(f0) || f0 || len(f1) || f1 || ...`
 * Prevents delimiter-collision ambiguity across all inputs.
 */
export function encodeLengthPrefixedFields(fields: readonly (string | Uint8Array)[]): Buffer {
  const parts: Buffer[] = [];
  for (const field of fields) {
    const bytes = typeof field === 'string' ? Buffer.from(field, 'utf8') : Buffer.from(field);
    const lenPrefix = Buffer.allocUnsafe(4);
    lenPrefix.writeUInt32BE(bytes.byteLength, 0);
    parts.push(lenPrefix, bytes);
  }
  return Buffer.concat(parts);
}

function parseHexBytes(hex: string, byteLength: number, label: string): Buffer {
  return Buffer.from(normalizeHexFixed(hex, byteLength, label), 'hex');
}

function canonicalizePriceShannons(priceShannons: bigint | string): string {
  if (typeof priceShannons === 'bigint') {
    return assertNonNegativeShannons(priceShannons, 'aad.priceShannons', MAX_U128_SHANNONS).toString(
      10,
    );
  }
  if (typeof priceShannons === 'string') {
    return decimalStringToShannons(priceShannons, {
      label: 'aad.priceShannons',
      max: MAX_U128_SHANNONS,
      strict: true,
    }).toString(10);
  }
  throw new ValidationError('aad.priceShannons must be a bigint or canonical decimal integer string');
}

/** Generates 32 cryptographically random bytes encoded as 64 lowercase hex chars (no `0x`). */
export function randomBytes32Hex(): string {
  return randomBytes(32).toString('hex');
}

/** Generates a 256-bit (32-byte) cryptographically random pass token encoded as base64url (43 chars). */
export function randomPassToken(): string {
  return randomBytes(PASS_TOKEN_BYTES).toString('base64url');
}

/** Computes SHA-256 digest bytes for a UTF-8 string or byte array. */
export function sha256Bytes(data: Uint8Array | string): Buffer {
  return createHash('sha256').update(data).digest();
}

/** Computes SHA-256 digest as 64 lowercase hex chars (no `0x`). */
export function sha256Hex(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}

/** Hashes a runner pass token with SHA-256 (64 lowercase hex chars, no `0x`) for database storage/lookup. */
export function hashPassToken(token: string): string {
  if (typeof token !== 'string' || token.length === 0) {
    throw new ValidationError('pass token must be a non-empty string');
  }
  if (CONTROL_CHAR_RE.test(token) || /\s/.test(token)) {
    throw new ValidationError('pass token must not contain whitespace or control characters');
  }
  return sha256Hex(token);
}

/**
 * Builds the canonical, collision-free, length-prefixed AAD for an encrypted offer asset.
 * Layout: `[bibdrop:v1:aad, eventId, offerId, photographerId, priceShannons]`.
 */
export function buildOfferAad(input: OfferAadInput): Buffer {
  if (typeof input !== 'object' || input === null) {
    throw new ValidationError('aad must be an object');
  }
  const eventId = assertValidFramedField(input.eventId, 'aad.eventId');
  const offerId = assertValidFramedField(input.offerId, 'aad.offerId');
  const photographerId = assertValidFramedField(input.photographerId, 'aad.photographerId');
  const priceShannons = canonicalizePriceShannons(input.priceShannons);
  return encodeLengthPrefixedFields([AAD_VERSION, eventId, offerId, photographerId, priceShannons]);
}

/**
 * Derives a 32-byte AES-256-GCM offer encryption key via HKDF-SHA256:
 * - IKM: `preimageBytes (32) || derivationSecretBytes (32)`
 * - salt: `SHA-256(lenPrefixed("bibdrop:v1:hkdf-salt", eventId, offerId))`
 * - info: `lenPrefixed("bibdrop:v1:offer-key", eventId, offerId)`
 */
export function deriveOfferKey(input: DeriveOfferKeyInput): Buffer {
  if (typeof input !== 'object' || input === null) {
    throw new ValidationError('deriveOfferKey input must be an object');
  }
  const eventId = assertValidFramedField(input.eventId, 'eventId');
  const offerId = assertValidFramedField(input.offerId, 'offerId');
  const preimageBytes = parseHexBytes(input.paymentPreimageHex, 32, 'paymentPreimageHex');
  const derivationSecretBytes = parseHexBytes(
    input.derivationSecretHex,
    32,
    'derivationSecretHex',
  );

  const ikm = Buffer.concat([preimageBytes, derivationSecretBytes]);
  try {
    const salt = sha256Bytes(encodeLengthPrefixedFields([HKDF_SALT_DOMAIN, eventId, offerId]));
    const info = encodeLengthPrefixedFields([HKDF_INFO_DOMAIN, eventId, offerId]);
    const derived = hkdfSync('sha256', ikm, salt, info, AES_256_KEY_BYTES);
    return Buffer.from(derived);
  } finally {
    preimageBytes.fill(0);
    derivationSecretBytes.fill(0);
    ikm.fill(0);
  }
}

/**
 * Encrypts a plaintext offer asset with AES-256-GCM using a fresh 12-byte random IV
 * and a key derived from `(paymentPreimageHex, derivationSecretHex, eventId, offerId)`.
 */
export function encryptOfferAsset(input: EncryptOfferAssetInput): EncryptedOfferAsset {
  if (typeof input !== 'object' || input === null) {
    throw new ValidationError('encryptOfferAsset input must be an object');
  }
  if (!(input.plaintext instanceof Uint8Array)) {
    throw new ValidationError('plaintext must be a Uint8Array or Buffer');
  }
  const aadBytes = buildOfferAad(input.aad);
  const key = deriveOfferKey({
    paymentPreimageHex: input.paymentPreimageHex,
    derivationSecretHex: input.derivationSecretHex,
    eventId: input.aad.eventId,
    offerId: input.aad.offerId,
  });

  try {
    const iv = randomBytes(AES_GCM_IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: AES_GCM_TAG_BYTES });
    cipher.setAAD(aadBytes);
    const ciphertext = Buffer.concat([cipher.update(input.plaintext), cipher.final()]);
    const authTag = cipher.getAuthTag();
    const ciphertextWithTag = Buffer.concat([ciphertext, authTag]);

    return {
      ciphertext,
      ciphertextWithTag,
      ivHex: iv.toString('hex'),
      authTagHex: authTag.toString('hex'),
      ciphertextSha256Hex: sha256Hex(ciphertextWithTag),
      plaintextBytes: input.plaintext.byteLength,
      ciphertextBytes: ciphertextWithTag.byteLength,
    };
  } finally {
    key.fill(0);
  }
}

/**
 * Splits a concatenated `ciphertext || authTag (16 bytes)` buffer into raw ciphertext and hex tag.
 */
export function splitCiphertextWithTag(ciphertextWithTag: Uint8Array): {
  ciphertext: Buffer;
  authTagHex: string;
} {
  if (!(ciphertextWithTag instanceof Uint8Array)) {
    throw new ValidationError('ciphertextWithTag must be a Uint8Array or Buffer');
  }
  if (ciphertextWithTag.byteLength < AES_GCM_TAG_BYTES) {
    throw new OfferDecryptionError('Encrypted payload is shorter than the 16-byte GCM auth tag');
  }
  const buf = Buffer.from(
    ciphertextWithTag.buffer,
    ciphertextWithTag.byteOffset,
    ciphertextWithTag.byteLength,
  );
  const splitAt = buf.byteLength - AES_GCM_TAG_BYTES;
  return {
    ciphertext: Buffer.from(buf.subarray(0, splitAt)),
    authTagHex: buf.subarray(splitAt).toString('hex'),
  };
}

/**
 * Decrypts and authenticates an AES-256-GCM encrypted offer asset.
 * Throws `ValidationError` on malformed inputs/lengths and `OfferDecryptionError` on auth failure.
 */
export function decryptOfferAsset(input: DecryptOfferAssetInput): Buffer {
  if (typeof input !== 'object' || input === null) {
    throw new ValidationError('decryptOfferAsset input must be an object');
  }
  if (!(input.ciphertext instanceof Uint8Array)) {
    throw new ValidationError('ciphertext must be a Uint8Array or Buffer');
  }
  const aadBytes = buildOfferAad(input.aad);
  const iv = parseHexBytes(input.ivHex, AES_GCM_IV_BYTES, 'ivHex');
  const authTag = parseHexBytes(input.authTagHex, AES_GCM_TAG_BYTES, 'authTagHex');
  const key = deriveOfferKey({
    paymentPreimageHex: input.paymentPreimageHex,
    derivationSecretHex: input.derivationSecretHex,
    eventId: input.aad.eventId,
    offerId: input.aad.offerId,
  });

  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv, {
      authTagLength: AES_GCM_TAG_BYTES,
    });
    decipher.setAAD(aadBytes);
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(input.ciphertext), decipher.final()]);
  } catch (err) {
    throw new OfferDecryptionError('Offer asset authentication failed', { cause: err });
  } finally {
    key.fill(0);
  }
}

/**
 * Convenience wrapper for decrypting a single `ciphertext || authTag (16 bytes)` blob.
 */
export function decryptOfferAssetWithTag(input: DecryptOfferAssetWithTagInput): Buffer {
  const { ciphertext, authTagHex } = splitCiphertextWithTag(input.ciphertextWithTag);
  return decryptOfferAsset({
    ciphertext,
    ivHex: input.ivHex,
    authTagHex,
    paymentPreimageHex: input.paymentPreimageHex,
    derivationSecretHex: input.derivationSecretHex,
    aad: input.aad,
  });
}

/**
 * Verifies in constant time that `SHA-256(preimageBytes) === paymentHashBytes`.
 * Accepts optional `0x` prefixes. Returns `false` for malformed or wrong-length hex inputs.
 */
export function verifyPreimageMatchesHash(preimageHex: string, paymentHashHex: string): boolean {
  if (!isValidHex(preimageHex, 32) || !isValidHex(paymentHashHex, 32)) {
    return false;
  }
  const preimageBytes = Buffer.from(normalizeHexFixed(preimageHex, 32, 'preimageHex'), 'hex');
  const expectedHashBytes = Buffer.from(
    normalizeHexFixed(paymentHashHex, 32, 'paymentHashHex'),
    'hex',
  );
  try {
    const actualHashBytes = sha256Bytes(preimageBytes);
    return timingSafeEqual(actualHashBytes, expectedHashBytes);
  } finally {
    preimageBytes.fill(0);
  }
}

/**
 * Encrypts a UTF-8 secret at rest using AES-256-GCM bound to a caller-supplied context AAD
 * (e.g. `claim:<claimId>` or `offer:<offerId>`).
 * Output format: `v1:<ivHex(24)>:<authTagHex(32)>:<ciphertextBase64url>`.
 */
export function sealSecret(plaintextUtf8: string, sealKeyHex: string, context: string): string {
  if (typeof plaintextUtf8 !== 'string') {
    throw new ValidationError('plaintextUtf8 must be a string');
  }
  const validContext = assertValidFramedField(context, 'context');
  const key = parseHexBytes(sealKeyHex, AES_256_KEY_BYTES, 'sealKeyHex');
  try {
    const iv = randomBytes(AES_GCM_IV_BYTES);
    const aad = encodeLengthPrefixedFields([SEAL_AAD_DOMAIN, validContext]);
    const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: AES_GCM_TAG_BYTES });
    cipher.setAAD(aad);
    const ciphertext = Buffer.concat([cipher.update(plaintextUtf8, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return `${SEAL_VERSION}:${iv.toString('hex')}:${authTag.toString('hex')}:${ciphertext.toString('base64url')}`;
  } finally {
    key.fill(0);
  }
}

const BASE64URL_RE = /^[A-Za-z0-9_-]*$/;
const LOWER_HEX_12_RE = /^[0-9a-f]{24}$/;
const LOWER_HEX_16_RE = /^[0-9a-f]{32}$/;

/**
 * Decrypts and authenticates a payload produced by `sealSecret`.
 * Throws `ValidationError` for invalid key/context arguments and `OfferDecryptionError`
 * if the sealed payload is malformed, tampered, or bound to a different context/key.
 */
export function unsealSecret(sealedPayload: string, sealKeyHex: string, context: string): string {
  if (typeof sealedPayload !== 'string' || sealedPayload.length === 0) {
    throw new OfferDecryptionError('Sealed secret payload is empty or invalid');
  }
  const validContext = assertValidFramedField(context, 'context');
  const key = parseHexBytes(sealKeyHex, AES_256_KEY_BYTES, 'sealKeyHex');

  try {
    const parts = sealedPayload.split(':');
    if (parts.length !== 4) {
      throw new OfferDecryptionError('Sealed secret payload has invalid envelope format');
    }
    const [version, ivHex, authTagHex, ciphertextB64u] = parts as [string, string, string, string];
    if (
      version !== SEAL_VERSION ||
      !LOWER_HEX_12_RE.test(ivHex) ||
      !LOWER_HEX_16_RE.test(authTagHex) ||
      !BASE64URL_RE.test(ciphertextB64u) ||
      ciphertextB64u.length % 4 === 1
    ) {
      throw new OfferDecryptionError('Sealed secret payload has invalid version or fields');
    }

    const ciphertext = Buffer.from(ciphertextB64u, 'base64url');
    if (ciphertext.toString('base64url') !== ciphertextB64u) {
      throw new OfferDecryptionError('Sealed secret payload contains non-canonical base64url');
    }

    const iv = Buffer.from(ivHex, 'hex');
    const authTag = Buffer.from(authTagHex, 'hex');
    const aad = encodeLengthPrefixedFields([SEAL_AAD_DOMAIN, validContext]);
    const decipher = createDecipheriv('aes-256-gcm', key, iv, {
      authTagLength: AES_GCM_TAG_BYTES,
    });
    decipher.setAAD(aad);
    decipher.setAuthTag(authTag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return plaintext.toString('utf8');
  } catch (err) {
    if (err instanceof OfferDecryptionError) {
      throw err;
    }
    throw new OfferDecryptionError('Failed to unseal secret payload', { cause: err });
  } finally {
    key.fill(0);
  }
}

/**
 * Hashes a password with Node's `scrypt` and a fresh 16-byte random salt.
 * Output format: `scrypt$v1$16384$8$1$<saltHex>$<derivedHex>`.
 */
export function hashPassword(password: string): string {
  if (typeof password !== 'string' || password.length === 0) {
    throw new ValidationError('password must be a non-empty string');
  }
  if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES) {
    throw new ValidationError(`password exceeds maximum length of ${MAX_PASSWORD_BYTES} bytes`);
  }
  const salt = randomBytes(SCRYPT_SALT_BYTES);
  const derived = scryptSync(password, salt, SCRYPT_KEY_BYTES, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM,
  });
  return [
    SCRYPT_ALGORITHM,
    SCRYPT_VERSION,
    String(SCRYPT_N),
    String(SCRYPT_R),
    String(SCRYPT_P),
    salt.toString('hex'),
    derived.toString('hex'),
  ].join('$');
}

function isPowerOfTwo(n: number): boolean {
  return Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;
}

/**
 * Verifies a password against a hash produced by `hashPassword` using constant-time comparison.
 * Returns `false` on mismatch or malformed stored hash.
 */
export function verifyPassword(password: string, storedHash: string): boolean {
  if (
    typeof password !== 'string' ||
    typeof storedHash !== 'string' ||
    password.length === 0 ||
    Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES
  ) {
    return false;
  }
  const parts = storedHash.split('$');
  if (parts.length !== 7) {
    return false;
  }
  const [alg, ver, nStr, rStr, pStr, saltHex, derivedHex] = parts as [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  if (alg !== SCRYPT_ALGORITHM || ver !== SCRYPT_VERSION) {
    return false;
  }
  if (!/^[0-9]+$/.test(nStr) || !/^[0-9]+$/.test(rStr) || !/^[0-9]+$/.test(pStr)) {
    return false;
  }
  const N = Number(nStr);
  const r = Number(rStr);
  const p = Number(pStr);
  if (
    !isPowerOfTwo(N) ||
    N < 1024 ||
    N > 1 << 20 ||
    !Number.isInteger(r) ||
    r < 1 ||
    r > 32 ||
    !Number.isInteger(p) ||
    p < 1 ||
    p > 16
  ) {
    return false;
  }
  if (
    !isValidHex(saltHex) ||
    !isValidHex(derivedHex) ||
    saltHex.startsWith('0x') ||
    saltHex.startsWith('0X') ||
    derivedHex.startsWith('0x') ||
    derivedHex.startsWith('0X')
  ) {
    return false;
  }
  const saltBytes = Buffer.from(saltHex, 'hex');
  const expectedBytes = Buffer.from(derivedHex, 'hex');
  if (
    saltBytes.byteLength !== SCRYPT_SALT_BYTES ||
    expectedBytes.byteLength !== SCRYPT_KEY_BYTES
  ) {
    return false;
  }
  const requiredMem = 128 * N * r;
  if (requiredMem > SCRYPT_MAXMEM) {
    return false;
  }

  try {
    const actualBytes = scryptSync(password, saltBytes, SCRYPT_KEY_BYTES, {
      N,
      r,
      p,
      maxmem: SCRYPT_MAXMEM * 2,
    });
    return (
      actualBytes.byteLength === expectedBytes.byteLength &&
      timingSafeEqual(actualBytes, expectedBytes)
    );
  } catch {
    return false;
  }
}
