#!/usr/bin/env tsx
/**
 * Idempotently connects the Sponsor Fiber node to the Seller Fiber node and
 * opens a direct CKB testnet channel (default: 500 tCKB, private) if none
 * exists, waiting until both nodes report `ChannelReady`.
 *
 * Usage:
 *   npx tsx scripts/fiber/open-channel.ts [--funding-ckb 500] [--public] [--connect-only] [--timeout-ms 600000]
 */

import {
  MAX_FIBER_CKB_SHANNONS,
  bigintToHexQuantity,
  formatCkb,
  hexQuantityToBigInt,
  parseCkbToShannons,
} from '@bibdrop/shared';
import { isChannelReady, type FiberChannel } from '../../api/src/fiber/index.js';
import {
  createNodeClient,
  getCkbRpcUrl,
  getEnvValue,
  getNodeSpec,
  parseCliFlag,
  parseDotEnv,
  parsePositiveIntFlag,
  queryCkbCellsCapacity,
  sleep,
} from './_common.js';

const MIN_SPONSOR_GROSS = 200_0000_0000n; // 200 tCKB
const MIN_SELLER_GROSS = 100_0000_0000n; // 100 tCKB

function describeState(ch: FiberChannel): string {
  const flags = 'state_flags' in ch.state && ch.state.state_flags ? `|${ch.state.state_flags}` : '';
  return `${ch.state.state_name}${flags} (enabled=${ch.enabled})`;
}

function isLiveChannel(ch: FiberChannel): boolean {
  return ch.funding_udt_type_script === null && ch.state.state_name !== 'Closed' && ch.state.state_name !== 'ShuttingDown';
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const args = new Set(argv);
  const connectOnly = args.has('--connect-only');
  const isPublic = args.has('--public');
  const forceNew = args.has('--force-new');
  const skipBalanceCheck = args.has('--skip-balance-check');
  const dotEnv = parseDotEnv();

  const fundingCkbStr =
    parseCliFlag(argv, 'funding-ckb') ?? getEnvValue('FIBER_CHANNEL_FUNDING_CKB', dotEnv) ?? '500';
  const fundingShannons = parseCkbToShannons(fundingCkbStr, {
    allowZero: false,
    max: MAX_FIBER_CKB_SHANNONS,
    label: 'funding-ckb',
  });
  const timeoutMs = parsePositiveIntFlag(parseCliFlag(argv, 'timeout-ms'), 600_000, 'timeout-ms');

  const sponsorSpec = getNodeSpec('sponsor', dotEnv);
  const sellerSpec = getNodeSpec('seller', dotEnv);
  const sponsor = createNodeClient(sponsorSpec, 15_000);
  const seller = createNodeClient(sellerSpec, 15_000);

  const [sponsorInfo, sellerInfo] = await Promise.all([sponsor.nodeInfo(), seller.nodeInfo()]);
  console.log(`Sponsor pubkey: ${sponsorInfo.pubkey} (${sponsorSpec.rpcUrl})`);
  console.log(`Seller  pubkey: ${sellerInfo.pubkey} (${sellerSpec.rpcUrl}, p2p=${sellerSpec.p2pMultiaddr})`);

  // 1. Idempotently connect sponsor -> seller.
  const peersBefore = await sponsor.listPeers();
  let connected = peersBefore.peers.some((p) => p.pubkey === sellerInfo.pubkey);
  if (connected) {
    console.log('Peers already connected (sponsor <-> seller).');
  } else {
    console.log(`Connecting sponsor -> seller at ${sellerSpec.p2pMultiaddr}...`);
    await sponsor.connectPeer({ address: sellerSpec.p2pMultiaddr, save: true });
    const connectDeadline = Date.now() + 15_000;
    while (Date.now() < connectDeadline) {
      const peersNow = await sponsor.listPeers();
      if (peersNow.peers.some((p) => p.pubkey === sellerInfo.pubkey)) {
        connected = true;
        break;
      }
      await sleep(500);
    }
    if (!connected) {
      throw new Error('connect_peer succeeded but seller pubkey did not appear in sponsor list_peers within 15s');
    }
    console.log('Connected sponsor <-> seller successfully.');
  }

  if (connectOnly) {
    return;
  }

  // 2. Check existing active or pending CKB channels.
  const findLiveChannels = async (): Promise<FiberChannel[]> => {
    const [active, pending] = await Promise.all([
      sponsor.listChannels({ pubkey: sellerInfo.pubkey }),
      sponsor.listChannels({ pubkey: sellerInfo.pubkey, only_pending: true }),
    ]);
    const byId = new Map<string, FiberChannel>();
    for (const ch of [...active.channels, ...pending.channels]) {
      if (isLiveChannel(ch)) {
        byId.set(ch.channel_id, ch);
      }
    }
    return [...byId.values()];
  };

  let existing = await findLiveChannels();
  const priorLiveIds = new Set(existing.map((ch) => ch.channel_id));
  const priorClosedRes = await sponsor.listChannels({ pubkey: sellerInfo.pubkey, include_closed: true });
  const priorFailedIds = new Set(
    priorClosedRes.channels.filter((ch) => ch.failure_detail !== null).map((ch) => ch.channel_id),
  );

  const ready = existing.find((ch) => isChannelReady(ch));
  if (ready && !forceNew) {
    const local = formatCkb(hexQuantityToBigInt(ready.local_balance));
    const remote = formatCkb(hexQuantityToBigInt(ready.remote_balance));
    console.log(
      `Existing ChannelReady CKB channel found: ${ready.channel_id} (local=${local} tCKB, remote=${remote} tCKB). Nothing to do.`,
    );
    return;
  }

  if (existing.length > 0 && !forceNew) {
    console.log(
      `Found existing pending/opening channel ${existing[0]!.channel_id} (${describeState(existing[0]!)}). Waiting for ChannelReady...`,
    );
  } else {
    // 3. Preflight on-chain balance check (strict > because funding tx also needs miner fee headroom).
    if (fundingShannons < MIN_SPONSOR_GROSS) {
      throw new Error(
        `funding-ckb=${fundingCkbStr} is below Fiber v0.10.1 default auto-accept minimum (200 tCKB gross = 100 reserve + 100 net).`,
      );
    }
    if (!skipBalanceCheck) {
      const ckbRpcUrl = getCkbRpcUrl(dotEnv);
      const [sponsorCap, sellerCap] = await Promise.all([
        queryCkbCellsCapacity(ckbRpcUrl, sponsorInfo.default_funding_lock_script),
        queryCkbCellsCapacity(ckbRpcUrl, sellerInfo.default_funding_lock_script),
      ]);
      console.log(
        `On-chain balances: sponsor=${formatCkb(sponsorCap.capacityShannons)} tCKB, seller=${formatCkb(sellerCap.capacityShannons)} tCKB`,
      );
      if (sponsorCap.capacityShannons <= fundingShannons) {
        throw new Error(
          `Insufficient sponsor balance: have ${formatCkb(sponsorCap.capacityShannons)} tCKB, need > ${formatCkb(fundingShannons)} tCKB (gross funding + on-chain tx fee). Fund sponsor via https://faucet.nervos.org/`,
        );
      }
      if (sellerCap.capacityShannons <= MIN_SELLER_GROSS) {
        throw new Error(
          `Insufficient seller balance: have ${formatCkb(sellerCap.capacityShannons)} tCKB, need > 100 tCKB (100 tCKB V2 reserve + on-chain tx fee; recommended >= 200 tCKB). Fund seller via https://faucet.nervos.org/`,
        );
      }
    }

    const fundingHex = bigintToHexQuantity(fundingShannons);
    console.log(
      `Opening ${isPublic ? 'public' : 'private'} CKB channel: funding_amount=${formatCkb(fundingShannons)} tCKB (${fundingHex})...`,
    );
    const openRes = await sponsor.openChannel({
      pubkey: sellerInfo.pubkey,
      funding_amount: fundingHex,
      public: isPublic,
    });
    console.log(`open_channel accepted: temporary_channel_id=${openRes.temporary_channel_id}`);
  }

  // 4. Poll until both sponsor and seller see ChannelReady (ignoring pre-existing channels on --force-new).
  const deadline = Date.now() + timeoutMs;
  let lastSummary = '';
  while (Date.now() < deadline) {
    existing = await findLiveChannels();
    const trackedLive = forceNew ? existing.filter((ch) => !priorLiveIds.has(ch.channel_id)) : existing;
    const sponsorReady = trackedLive.find((ch) => isChannelReady(ch));
    const sellerActive = await seller.listChannels({ pubkey: sponsorInfo.pubkey });
    const sellerReady = sellerActive.channels.find(
      (ch) => sponsorReady && ch.channel_id === sponsorReady.channel_id && isChannelReady(ch),
    );

    if (sponsorReady && sellerReady) {
      const local = formatCkb(hexQuantityToBigInt(sponsorReady.local_balance));
      const remote = formatCkb(hexQuantityToBigInt(sponsorReady.remote_balance));
      console.log(
        `CHANNEL READY on both nodes! channel_id=${sponsorReady.channel_id} outpoint=${String(sponsorReady.channel_outpoint)} local=${local} tCKB remote=${remote} tCKB`,
      );
      console.log('Next step: npx tsx scripts/fiber/prove-payment.ts --verify-restart');
      return;
    }

    const summary =
      trackedLive.length > 0
        ? trackedLive.map((c) => `${c.channel_id.slice(0, 14)}...=${describeState(c)}`).join('; ')
        : 'no live channel entry yet (checking funding tx/auto-accept...)';
    if (summary !== lastSummary) {
      console.log(`[${new Date().toISOString()}] ${summary}`);
      lastSummary = summary;
    }

    if (trackedLive.length === 0) {
      const failed = await sponsor.listChannels({ pubkey: sellerInfo.pubkey, include_closed: true });
      const newFail = failed.channels.find(
        (c) => c.failure_detail !== null && !priorFailedIds.has(c.channel_id),
      );
      if (newFail) {
        throw new Error(
          `Channel ${newFail.channel_id} closed/failed: ${newFail.failure_detail}`,
        );
      }
    }

    await sleep(4_000);
  }

  throw new Error(`Timed out after ${timeoutMs}ms waiting for channel to reach ChannelReady. Check npx tsx scripts/fiber/status.ts`);
}

main().catch((err) => {
  console.error(`[open-channel] ERROR: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
