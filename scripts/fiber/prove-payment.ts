#!/usr/bin/env tsx
/**
 * Real end-to-end Phase 1 Fiber v0.10.1 testnet payment & atomic decryption gate!
 *
 * Flow:
 *   1. Seller generates a test PNG payload, fresh 32-byte `payment_preimage`, and
 *      fresh 32-byte `derivation_secret`, encrypts with `@bibdrop/shared`
 *      `encryptOfferAsset` + canonical AAD, and creates a real `Fibt` `sha256`
 *      invoice on the Seller Fiber node (default: 1 tCKB = 0x5f5e100, expiry 3600s = 0xe10).
 *   2. Sponsor receives ONLY the invoice, payment_hash, ciphertext, IV, AAD, and
 *      derivation_secret (NO `payment_preimage`!).
 *   3. Sponsor parses & strictly validates the invoice via `validateStagedInvoice`,
 *      sends the real Fiber payment via `send_payment`, polls `get_payment` until
 *      `Success`, verifies `SHA-256(payment_preimage) === payment_hash`, and
 *      decrypts the payload.
 *   4. Verifies byte-for-byte SHA-256 match and confirms Seller `get_invoice` is `Paid`.
 *   5. With `--verify-restart`, restarts the Sponsor `fnn.exe` node and confirms
 *      `get_payment(payment_hash)` still returns `Success` with `payment_preimage`
 *      and decrypts cleanly after restart.
 *
 * NEVER prints raw `payment_preimage`, `derivation_secret`, keys, or passwords.
 *
 * Usage:
 *   npx tsx scripts/fiber/prove-payment.ts [--amount-ckb 1] [--expiry-seconds 3600] [--verify-restart]
 */

import { randomBytes } from 'node:crypto';
import {
  MAX_FIBER_CKB_SHANNONS,
  bigintToHexQuantity,
  decimalStringToShannons,
  decryptOfferAssetWithTag,
  encryptOfferAsset,
  formatCkb,
  hexQuantityToBigInt,
  maskHex,
  parseCkbToShannons,
  randomBytes32Hex,
  sha256Hex,
  verifyPreimageMatchesHash,
  type OfferAadInput,
} from '@bibdrop/shared';
import {
  FiberRpcClient,
  TESTNET_CHAIN_HASH,
  isChannelReady,
  validateStagedInvoice,
  type GetPaymentResult,
  type Hash256,
} from '../../api/src/fiber/index.js';
import {
  createNodeClient,
  getEnvValue,
  getNodeSpec,
  parseCliFlag,
  parseDotEnv,
  parsePositiveIntFlag,
  sleep,
} from './_common.js';
import { startNode } from './start-nodes.js';
import { stopNode } from './stop-nodes.js';

async function generateTestPayload(): Promise<{ bytes: Buffer; kind: string }> {
  try {
    const sharpMod = await import('sharp');
    const sharpFn = sharpMod.default;
    const rawPixels = randomBytes(64 * 64 * 4);
    const png = await sharpFn(rawPixels, { raw: { width: 64, height: 64, channels: 4 } })
      .png()
      .toBuffer();
    return { bytes: png, kind: '64x64 RGBA PNG (sharp)' };
  } catch {
    return { bytes: randomBytes(16_384), kind: '16384 random bytes' };
  }
}

/**
 * Isolated Sponsor-side execution: strictly receives NO `payment_preimage`.
 * Recovers the preimage exclusively from the real Fiber `get_payment` RPC.
 */
async function runSponsorPaymentAndUnlock(params: {
  sponsor: FiberRpcClient;
  invoiceAddress: string;
  sellerPubkey: string;
  amountShannons: bigint;
  paymentHash: Hash256;
  derivationSecretHex: string;
  ciphertextWithTag: Buffer;
  ivHex: string;
  aad: OfferAadInput;
  minRemainingSeconds: number;
  maxFeeShannons: bigint;
  maxFeeRate: bigint;
  pollTimeoutMs: number;
}): Promise<{
  payment: GetPaymentResult;
  decryptedSha256: string;
  decryptedBytes: number;
  maskedPreimage: string;
}> {
  const { sponsor } = params;

  const parsed = await sponsor.parseInvoice(params.invoiceAddress);
  const validated = validateStagedInvoice({
    parsed: parsed.invoice,
    rawInvoice: params.invoiceAddress,
    expectedCurrency: 'Fibt',
    expectedPayeePubkey: params.sellerPubkey,
    expectedAmountShannons: params.amountShannons,
    expectedPaymentHash: params.paymentHash,
    minRemainingSeconds: params.minRemainingSeconds,
    rejectMpp: true,
  });
  console.log(
    `[sponsor] invoice validated OK (amount=${formatCkb(validated.amountShannons)} tCKB, hash_alg=${validated.hashAlgorithm}, remaining=${validated.remainingSeconds}s, payee=${validated.payeePubkey.slice(0, 12)}...)`,
  );

  const admitted = await sponsor.sendPayment({
    invoice: params.invoiceAddress,
    max_fee_amount: bigintToHexQuantity(params.maxFeeShannons),
    max_fee_rate: bigintToHexQuantity(params.maxFeeRate),
    max_parts: '0x1',
  });
  console.log(`[sponsor] send_payment admitted: status=${admitted.status} payment_hash=${admitted.payment_hash}`);

  const deadline = Date.now() + params.pollTimeoutMs;
  let current: GetPaymentResult = admitted;
  while (current.status === 'Created' || current.status === 'Inflight') {
    if (Date.now() >= deadline) {
      throw new Error(
        `Timed out after ${params.pollTimeoutMs}ms waiting for payment ${params.paymentHash} (last status=${current.status})`,
      );
    }
    await sleep(500);
    current = await sponsor.getPayment(params.paymentHash);
  }

  if (current.status !== 'Success') {
    throw new Error(
      `Payment ${params.paymentHash} ended with status=${current.status} failed_error=${String(current.failed_error)}`,
    );
  }
  if (current.payment_preimage === null) {
    throw new Error(`Payment ${params.paymentHash} returned status=Success but payment_preimage is null!`);
  }
  if (!verifyPreimageMatchesHash(current.payment_preimage, params.paymentHash)) {
    throw new Error(`Returned payment_preimage does NOT match payment_hash ${params.paymentHash}!`);
  }

  const decrypted = decryptOfferAssetWithTag({
    ciphertextWithTag: params.ciphertextWithTag,
    ivHex: params.ivHex,
    paymentPreimageHex: current.payment_preimage,
    derivationSecretHex: params.derivationSecretHex,
    aad: params.aad,
  });

  const maskedPreimage = maskHex(current.payment_preimage);
  // Strip raw preimage from returned metadata object so callers cannot accidentally log it.
  const sanitizedPayment: GetPaymentResult = { ...current, payment_preimage: null };
  return {
    payment: sanitizedPayment,
    decryptedSha256: sha256Hex(decrypted),
    decryptedBytes: decrypted.byteLength,
    maskedPreimage,
  };
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const verifyRestart = argv.includes('--verify-restart');
  const dotEnv = parseDotEnv();

  const amountCkbStr = parseCliFlag(argv, 'amount-ckb') ?? '1';
  const amountShannons = parseCkbToShannons(amountCkbStr, {
    allowZero: false,
    max: MAX_FIBER_CKB_SHANNONS,
    label: 'amount-ckb',
  });
  const expirySeconds = parsePositiveIntFlag(
    parseCliFlag(argv, 'expiry-seconds'),
    3600,
    'expiry-seconds',
  );
  if (expirySeconds < 60) {
    throw new Error('expiry-seconds must be an integer >= 60');
  }
  const pollTimeoutMs = parsePositiveIntFlag(
    parseCliFlag(argv, 'poll-timeout-ms'),
    120_000,
    'poll-timeout-ms',
  );

  const maxFeeShannons = decimalStringToShannons(
    getEnvValue('FIBER_MAX_FEE_SHANNONS', dotEnv) ?? '100000',
    { label: 'FIBER_MAX_FEE_SHANNONS' },
  );
  const maxFeeRate = decimalStringToShannons(
    getEnvValue('FIBER_MAX_FEE_RATE', dotEnv) ?? '5',
    { label: 'FIBER_MAX_FEE_RATE' },
  );

  const sponsorSpec = getNodeSpec('sponsor', dotEnv);
  const sellerSpec = getNodeSpec('seller', dotEnv);
  const sponsor = createNodeClient(sponsorSpec, 15_000);
  const seller = createNodeClient(sellerSpec, 15_000);

  // 1. Verify both nodes are online on CKB testnet and have a ready channel.
  const [sponsorInfo, sellerInfo] = await Promise.all([sponsor.nodeInfo(), seller.nodeInfo()]);
  if (sponsorInfo.chain_hash !== TESTNET_CHAIN_HASH || sellerInfo.chain_hash !== TESTNET_CHAIN_HASH) {
    throw new Error('Both Fiber nodes must be running on CKB testnet');
  }

  const channelsRes = await sponsor.listChannels({ pubkey: sellerInfo.pubkey });
  const readyChannel = channelsRes.channels.find(
    (ch) =>
      ch.funding_udt_type_script === null &&
      isChannelReady(ch) &&
      hexQuantityToBigInt(ch.local_balance) >= amountShannons,
  );
  if (!readyChannel) {
    throw new Error(
      `No ChannelReady enabled CKB channel from sponsor to seller with local_balance >= ${formatCkb(amountShannons)} tCKB. Run: npx tsx scripts/fiber/open-channel.ts`,
    );
  }
  console.log(
    `Using ChannelReady channel ${readyChannel.channel_id} (local=${formatCkb(hexQuantityToBigInt(readyChannel.local_balance))} tCKB)`,
  );

  // 2. Seller-side encryption & invoice creation (preimage never leaves this scope).
  const payload = await generateTestPayload();
  const plaintextSha256 = sha256Hex(payload.bytes);
  const derivationSecretHex = randomBytes32Hex();
  const offerId = `offer-gate-${Date.now()}`;
  const aad: OfferAadInput = {
    eventId: 'evt-phase1-gate',
    offerId,
    photographerId: 'seller-local',
    priceShannons: amountShannons,
  };

  let invoiceAddress: string;
  let paymentHash: Hash256;
  let ciphertextWithTag: Buffer;
  let ivHex: string;
  {
    const sellerPreimageHex = randomBytes32Hex();
    const expectedHash: Hash256 = `0x${sha256Hex(Buffer.from(sellerPreimageHex, 'hex'))}`;
    const encrypted = encryptOfferAsset({
      plaintext: payload.bytes,
      paymentPreimageHex: sellerPreimageHex,
      derivationSecretHex,
      aad,
    });
    ciphertextWithTag = encrypted.ciphertextWithTag;
    ivHex = encrypted.ivHex;

    const created = await seller.newInvoice({
      amount: bigintToHexQuantity(amountShannons),
      currency: 'Fibt',
      expiry: bigintToHexQuantity(BigInt(expirySeconds)),
      hash_algorithm: 'sha256',
      payment_preimage: `0x${sellerPreimageHex}`,
      description: `BibDrop Phase 1 gate (${offerId})`,
    });
    if (created.invoice.data.payment_hash.toLowerCase() !== expectedHash) {
      throw new Error('Seller new_invoice returned payment_hash mismatch against SHA-256(preimage)');
    }
    invoiceAddress = created.invoice_address;
    paymentHash = expectedHash;
    console.log(
      `[seller] encrypted ${payload.kind} (${payload.bytes.byteLength} B, sha256=${maskHex(plaintextSha256, 8)}) & created Fibt invoice payment_hash=${maskHex(paymentHash, 8)}`,
    );
  }

  // 3. Sponsor-side validation, payment, preimage recovery, and decryption.
  const unlock = await runSponsorPaymentAndUnlock({
    sponsor,
    invoiceAddress,
    sellerPubkey: sellerInfo.pubkey,
    amountShannons,
    paymentHash,
    derivationSecretHex,
    ciphertextWithTag,
    ivHex,
    aad,
    minRemainingSeconds: Math.min(300, Math.floor(expirySeconds / 2)),
    maxFeeShannons,
    maxFeeRate,
    pollTimeoutMs,
  });

  if (unlock.decryptedSha256 !== plaintextSha256 || unlock.decryptedBytes !== payload.bytes.byteLength) {
    throw new Error(
      `Decrypted payload mismatch! expected ${payload.bytes.byteLength}B ${plaintextSha256}, got ${unlock.decryptedBytes}B ${unlock.decryptedSha256}`,
    );
  }

  // 4. Confirm Seller sees invoice as Paid.
  const sellerInvoice = await seller.getInvoice(paymentHash);
  if (sellerInvoice.status !== 'Paid') {
    throw new Error(`Expected seller get_invoice status=Paid, got ${sellerInvoice.status}`);
  }

  const feeShannons = hexQuantityToBigInt(unlock.payment.fee);
  console.log('\n=== Phase 1 Payment & Decryption Gate PASSED (masked receipt) ===');
  console.log(`  offer_id:          ${offerId}`);
  console.log(`  amount:            ${formatCkb(amountShannons)} tCKB (${bigintToHexQuantity(amountShannons)})`);
  console.log(`  fee:               ${formatCkb(feeShannons)} tCKB (${unlock.payment.fee})`);
  console.log(`  payment_hash:      ${paymentHash}`);
  console.log(`  masked_preimage:   ${unlock.maskedPreimage}`);
  console.log(`  payment_status:    ${unlock.payment.status}`);
  console.log(`  invoice_status:    ${sellerInvoice.status}`);
  console.log(`  payload_bytes:     ${payload.bytes.byteLength}`);
  console.log(`  plaintext_sha256:  ${plaintextSha256}`);
  console.log(`  decrypted_sha256:  ${unlock.decryptedSha256}`);
  console.log(`  sha256_match:      true`);

  // 5. Optional restart persistence verification.
  if (verifyRestart) {
    console.log('\n--- Verifying get_payment preimage persistence across Sponsor node restart ---');
    await stopNode(sponsorSpec);
    await startNode(sponsorSpec, dotEnv, 60_000);
    const afterRestart = await sponsor.getPayment(paymentHash);
    if (afterRestart.status !== 'Success' || afterRestart.payment_preimage === null) {
      throw new Error(
        `Restart check FAILED: status=${afterRestart.status} payment_preimage_present=${afterRestart.payment_preimage !== null}`,
      );
    }
    if (!verifyPreimageMatchesHash(afterRestart.payment_preimage, paymentHash)) {
      throw new Error('Restart check FAILED: returned payment_preimage does not match payment_hash');
    }
    const redecrypted = decryptOfferAssetWithTag({
      ciphertextWithTag,
      ivHex,
      paymentPreimageHex: afterRestart.payment_preimage,
      derivationSecretHex,
      aad,
    });
    const redecryptedSha256 = sha256Hex(redecrypted);
    if (redecryptedSha256 !== plaintextSha256) {
      throw new Error('Restart check FAILED: re-decrypted payload SHA-256 mismatch');
    }
    console.log(
      `[restart] PASSED: get_payment status=${afterRestart.status}, masked_preimage=${maskHex(afterRestart.payment_preimage)}, sha256_match=true`,
    );
  }
}

main().catch((err) => {
  console.error(`[prove-payment] ERROR: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
