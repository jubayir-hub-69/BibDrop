import { describe, expect, it } from 'vitest';
import {
  addShannons,
  bigintToHexQuantity,
  buildPaginationMeta,
  ckbScriptSchema,
  ClaimStatus,
  ConflictError,
  createEventSchema,
  decimalStringToShannons,
  DeliveryStatus,
  ExpiredError,
  FiberChannelStateName,
  fiberChannelStateSchema,
  FiberCurrency,
  FiberHashAlgorithm,
  fiberHash256Schema,
  FiberInvoiceStatus,
  FiberPaymentStatus,
  fiberPubkeySchema,
  formatCkb,
  hexQuantitySchema,
  hexQuantityToBigInt,
  InsufficientCapError,
  isAppError,
  MAX_FIBER_CKB_SHANNONS,
  MAX_U128_SHANNONS,
  MAX_U64_SHANNONS,
  mulShannons,
  NotFoundError,
  OfferStatus,
  paginatedResponseSchema,
  parseCkbToShannons,
  SHANNONS_PER_CKB,
  shannonsToDecimalString,
  stageOfferMetadataSchema,
  subShannons,
  UnauthorizedError,
  ValidationError,
} from '../src/index.js';
import { z } from 'zod';

describe('shannons BigInt arithmetic', () => {
  it('adds, subtracts, and multiplies exactly without floating-point drift', () => {
    expect(SHANNONS_PER_CKB).toBe(100_000_000n);
    expect(addShannons(10n, 20n)).toBe(30n);
    expect(subShannons(30n, 10n)).toBe(20n);
    expect(subShannons(10n, 10n)).toBe(0n);
    expect(mulShannons(150_000_000n, 2000)).toBe(300_000_000_000n);
    expect(mulShannons(150_000_000n, 0)).toBe(0n);
    expect(mulShannons(10n, 3n)).toBe(30n);

    expect(() => addShannons(-1n, 1n)).toThrow(ValidationError);
    expect(() => addShannons(MAX_U128_SHANNONS, 1n)).toThrow(ValidationError);
    expect(() => subShannons(5n, 6n)).toThrow(ValidationError);
    expect(() => mulShannons(10n, 1.5)).toThrow(ValidationError);
    expect(() => mulShannons(10n, -1)).toThrow(ValidationError);
    expect(() => mulShannons(10n, Number.NaN)).toThrow(ValidationError);
    expect(() => mulShannons(10n, Number.MAX_SAFE_INTEGER + 1)).toThrow(ValidationError);
    expect(() => mulShannons(MAX_U128_SHANNONS, 2n)).toThrow(ValidationError);
  });
});

describe('hex quantity conversion', () => {
  it('encodes and decodes canonical CKB/Fiber hex quantities', () => {
    expect(bigintToHexQuantity(0n)).toBe('0x0');
    expect(bigintToHexQuantity(1n)).toBe('0x1');
    expect(bigintToHexQuantity(255n)).toBe('0xff');
    expect(bigintToHexQuantity(100_000_000n)).toBe('0x5f5e100');
    expect(bigintToHexQuantity(MAX_U64_SHANNONS)).toBe('0xffffffffffffffff');
    expect(bigintToHexQuantity(MAX_U128_SHANNONS)).toBe('0xffffffffffffffffffffffffffffffff');

    expect(hexQuantityToBigInt('0x0')).toBe(0n);
    expect(hexQuantityToBigInt('0x5F5E100')).toBe(100_000_000n);
    expect(hexQuantityToBigInt('0xffffffffffffffffffffffffffffffff')).toBe(MAX_U128_SHANNONS);
    expect(hexQuantityToBigInt('0x00ff', { strict: false })).toBe(255n);
    expect(hexQuantityToBigInt('0x5f5e100', { requireLowercase: true })).toBe(100_000_000n);
    expect(hexQuantityToBigInt('0x0a', { strict: false, requireLowercase: true })).toBe(10n);
    expect(() => hexQuantityToBigInt('0x5F5E100', { requireLowercase: true })).toThrow(
      ValidationError,
    );
    expect(() => hexQuantityToBigInt('0x0A', { strict: false, requireLowercase: true })).toThrow(
      ValidationError,
    );
  });

  it('rejects invalid, non-canonical, negative, and overflowing hex quantities', () => {
    expect(() => bigintToHexQuantity(-1n)).toThrow(ValidationError);
    expect(() => bigintToHexQuantity(MAX_U128_SHANNONS + 1n)).toThrow(ValidationError);

    expect(() => hexQuantityToBigInt('')).toThrow(ValidationError);
    expect(() => hexQuantityToBigInt('0x')).toThrow(ValidationError);
    expect(() => hexQuantityToBigInt('100')).toThrow(ValidationError);
    expect(() => hexQuantityToBigInt('0x00')).toThrow(ValidationError);
    expect(() => hexQuantityToBigInt('0x01')).toThrow(ValidationError);
    expect(() => hexQuantityToBigInt('-0x1')).toThrow(ValidationError);
    expect(() => hexQuantityToBigInt('0x1g')).toThrow(ValidationError);
    expect(() => hexQuantityToBigInt(' 0x1 ')).toThrow(ValidationError);
    expect(() => hexQuantityToBigInt('0x100000000000000000000000000000000')).toThrow(
      ValidationError,
    );
  });
});

describe('formatCkb & parseCkbToShannons', () => {
  it('formats shannons accurately with options', () => {
    expect(formatCkb(0n)).toBe('0');
    expect(formatCkb(0n, { minDecimals: 2 })).toBe('0.00');
    expect(formatCkb(1n)).toBe('0.00000001');
    expect(formatCkb(100_000_000n)).toBe('1');
    expect(formatCkb(150_000_000n)).toBe('1.5');
    expect(formatCkb(150_000_000n, { trimTrailingZeros: false })).toBe('1.50000000');
    expect(formatCkb(123_450_000n, { includeUnit: true })).toBe('1.2345 CKB');
    expect(formatCkb(MAX_U64_SHANNONS)).toBe('184467440737.09551615');

    expect(() => formatCkb(-1n)).toThrow(ValidationError);
    expect(() => formatCkb(0n, { minDecimals: 9 })).toThrow(ValidationError);
  });

  it('parses decimal CKB strings up to 8 fractional digits', () => {
    expect(parseCkbToShannons('0')).toBe(0n);
    expect(parseCkbToShannons('0.0')).toBe(0n);
    expect(parseCkbToShannons('0.00000001')).toBe(1n);
    expect(parseCkbToShannons('1')).toBe(100_000_000n);
    expect(parseCkbToShannons(' 1.50 ')).toBe(150_000_000n);
    expect(parseCkbToShannons('99.99999999')).toBe(9_999_999_999n);
    expect(parseCkbToShannons('184467440737.09551615')).toBe(MAX_U64_SHANNONS);
    expect(parseCkbToShannons('00.25')).toBe(25_000_000n);
  });

  it('rejects floats, excess precision, negatives, NaN, Infinity, and overflow', () => {
    expect(() => parseCkbToShannons(1.5 as unknown as string)).toThrow(ValidationError);
    expect(() => parseCkbToShannons(Number.NaN as unknown as string)).toThrow(ValidationError);
    expect(() => parseCkbToShannons('0.000000001')).toThrow(ValidationError);
    expect(() => parseCkbToShannons('1e5')).toThrow(ValidationError);
    expect(() => parseCkbToShannons('1E-2')).toThrow(ValidationError);
    expect(() => parseCkbToShannons('-1')).toThrow(ValidationError);
    expect(() => parseCkbToShannons('-0.01')).toThrow(ValidationError);
    expect(() => parseCkbToShannons('+1')).toThrow(ValidationError);
    expect(() => parseCkbToShannons('NaN')).toThrow(ValidationError);
    expect(() => parseCkbToShannons('Infinity')).toThrow(ValidationError);
    expect(() => parseCkbToShannons('')).toThrow(ValidationError);
    expect(() => parseCkbToShannons('   ')).toThrow(ValidationError);
    expect(() => parseCkbToShannons('.5')).toThrow(ValidationError);
    expect(() => parseCkbToShannons('1.')).toThrow(ValidationError);
    expect(() => parseCkbToShannons('1,000')).toThrow(ValidationError);
    expect(() => parseCkbToShannons('1_000')).toThrow(ValidationError);
    expect(() => parseCkbToShannons('184467440737.09551616')).toThrow(ValidationError);
    expect(() => parseCkbToShannons('0', { allowZero: false })).toThrow(ValidationError);
  });
});

describe('JSON-safe decimal shannon string helpers', () => {
  it('round-trips canonical decimal strings cleanly', () => {
    expect(shannonsToDecimalString(0n)).toBe('0');
    expect(shannonsToDecimalString(MAX_U128_SHANNONS)).toBe(MAX_U128_SHANNONS.toString(10));
    expect(decimalStringToShannons('0')).toBe(0n);
    expect(decimalStringToShannons('100000000')).toBe(100_000_000n);
    expect(decimalStringToShannons(MAX_U128_SHANNONS.toString(10))).toBe(MAX_U128_SHANNONS);
    expect(decimalStringToShannons('0010', { strict: false })).toBe(10n);

    expect(() => decimalStringToShannons('0010')).toThrow(ValidationError);
    expect(() => decimalStringToShannons('1.5')).toThrow(ValidationError);
    expect(() => decimalStringToShannons('-1')).toThrow(ValidationError);
    expect(() => decimalStringToShannons('NaN')).toThrow(ValidationError);
    expect(() => decimalStringToShannons('0', { allowZero: false })).toThrow(ValidationError);
    expect(() => decimalStringToShannons((MAX_U128_SHANNONS + 1n).toString(10))).toThrow(
      ValidationError,
    );
  });
});

describe('domain schemas & error classes', () => {
  it('validates event creation, offer staging, and pagination DTOs', () => {
    const evt = createEventSchema.parse({
      name: 'Dhaka City 10K',
      sponsorName: 'Acme Running Co.',
      budgetCapShannons: '100000000000',
      maxPricePerClaimShannons: '500000000',
      startsAt: '2026-12-18T06:00:00+06:00',
    });
    expect(evt.currency).toBe(FiberCurrency.Fibt);
    expect(evt.maxClaimsPerPass).toBe(1);

    const staged = stageOfferMetadataSchema.parse({
      offerId: 'off_001',
      eventId: 'evt_001',
      photographerId: 'ph_001',
      payeePubkey: '02' + 'ab'.repeat(32),
      bibNumbers: ['1042', 'A-77'],
      priceShannons: '500000000',
      invoiceAddress: 'fibt1qexampleinvoiceaddress0123456789',
      paymentHash: '0x' + '11'.repeat(32),
      derivationSecretHex: '22'.repeat(32),
      ivHex: '33'.repeat(12),
      authTagHex: '44'.repeat(16),
      ciphertextSha256Hex: '55'.repeat(32),
      ciphertextBytes: 1024,
      expiresAt: '2026-12-19T00:00:00Z',
    });
    expect(staged.plaintextMimeType).toBe('image/jpeg');
    expect(staged.currency).toBe('Fibt');

    const meta = buildPaginationMeta({ page: 2, pageSize: 20, total: 45 });
    expect(meta).toEqual({
      page: 2,
      pageSize: 20,
      total: 45,
      totalPages: 3,
      hasNextPage: true,
      hasPrevPage: true,
      nextCursor: null,
    });
    const pageSchema = paginatedResponseSchema(z.string());
    expect(pageSchema.parse({ items: ['a'], pagination: meta }).items).toEqual(['a']);

    expect(OfferStatus.READY).toBe('READY');
    expect(ClaimStatus.UNLOCKED).toBe('UNLOCKED');
    expect(DeliveryStatus.DELIVERED).toBe('DELIVERED');
    expect(FiberPaymentStatus.Inflight).toBe('Inflight');
    expect(FiberInvoiceStatus.Open).toBe('Open');
    expect(FiberChannelStateName.ChannelReady).toBe('ChannelReady');
    expect(FiberHashAlgorithm.sha256).toBe('sha256');
    expect(MAX_FIBER_CKB_SHANNONS).toBe(MAX_U64_SHANNONS - 1n);

    // Fiber v0.10.1 strict wire formats
    expect(fiberChannelStateSchema.parse({ state_name: 'ChannelReady' }).state_name).toBe(
      'ChannelReady',
    );
    expect(() => fiberChannelStateSchema.parse({ state_name: 'CHANNEL_READY' })).toThrow();
    expect(() => fiberPubkeySchema.parse('0x02' + 'ab'.repeat(32))).toThrow();
    expect(() => fiberPubkeySchema.parse('02' + 'AB'.repeat(32))).toThrow();
    expect(() => fiberPubkeySchema.parse('00' + 'ab'.repeat(32))).toThrow();
    expect(() => fiberPubkeySchema.parse('01' + 'ab'.repeat(32))).toThrow();
    expect(() => fiberPubkeySchema.parse('04' + 'ab'.repeat(32))).toThrow();
    expect(fiberPubkeySchema.parse('02' + 'ab'.repeat(32))).toHaveLength(66);
    expect(fiberPubkeySchema.parse('03' + 'ab'.repeat(32))).toHaveLength(66);
    expect(hexQuantitySchema.parse('0x0')).toBe('0x0');
    expect(hexQuantitySchema.parse('0x5f5e100')).toBe('0x5f5e100');
    expect(() => hexQuantitySchema.parse('0x5F5E100')).toThrow();
    expect(() => hexQuantitySchema.parse('0X5f5e100')).toThrow();
    expect(() => hexQuantitySchema.parse('0x01')).toThrow();
    expect(() => fiberHash256Schema.parse('11'.repeat(32))).toThrow();
    expect(fiberHash256Schema.parse('0x' + '11'.repeat(32))).toHaveLength(66);
    expect(
      ckbScriptSchema.parse({
        code_hash: '0x' + '9b'.repeat(32),
        hash_type: 'type',
        args: '0x',
      }).args,
    ).toBe('0x');
  });

  it('constructs typed AppError subclasses with expected status codes', () => {
    const errors = [
      [new ValidationError('bad'), 400],
      [new UnauthorizedError(), 401],
      [new NotFoundError(), 404],
      [new ConflictError('dup'), 409],
      [new InsufficientCapError(), 409],
      [new ExpiredError(), 410],
    ] as const;
    for (const [err, status] of errors) {
      expect(isAppError(err)).toBe(true);
      expect(err.statusCode).toBe(status);
      expect(err.toJSON().statusCode).toBe(status);
    }
    expect(isAppError(new Error('plain'))).toBe(false);
  });
});
