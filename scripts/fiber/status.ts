#!/usr/bin/env tsx
/**
 * Displays runtime status for both Fiber v0.10.1 testnet nodes (`sponsor` and `seller`):
 *   - PID, `node_info`, `list_peers`, active + pending `list_channels`
 *   - CKB2021 Bech32m `ckt1...` funding address via `encodeCkbAddress`
 *   - Verified `decodeCkbAddress` round-trip against `default_funding_lock_script`
 *   - On-chain tCKB balance queried from `CKB_RPC_URL` (`get_cells_capacity`)
 *   - Exact `open_channel` V2 reserve & recommended funding minimums
 *
 * Usage:
 *   npx tsx scripts/fiber/status.ts [--json]
 */

import {
  MAX_U128_SHANNONS,
  decodeCkbAddress,
  encodeCkbAddress,
  formatCkb,
  hexQuantityToBigInt,
} from '@bibdrop/shared';
import {
  TESTNET_CHAIN_HASH,
  isChannelReady,
  type CkbScript,
  type FiberChannel,
  type NodeInfoResult,
  type PeerInfo,
} from '../../api/src/fiber/index.js';
import {
  NODE_ROLES,
  createNodeClient,
  getCkbRpcUrl,
  getNodeSpec,
  isProcessAlive,
  parseDotEnv,
  queryCkbCellsCapacity,
  readPidFile,
} from './_common.js';

const SPONSOR_MIN_SHANNONS = 200_0000_0000n; // 200 tCKB gross (100 reserve + 100 net default auto-accept)
const SPONSOR_REC_SHANNONS = 500_0000_0000n; // 500 tCKB recommended
const SELLER_MIN_SHANNONS = 100_0000_0000n; // 100 tCKB gross (V2 reserve)
const SELLER_REC_SHANNONS = 200_0000_0000n; // 200 tCKB recommended

interface NodeStatusReport {
  role: string;
  rpcUrl: string;
  p2pMultiaddr: string;
  pid: number | null;
  pidAlive: boolean;
  reachable: boolean;
  error?: string;
  info?: NodeInfoResult;
  chainMatchesTestnet?: boolean;
  fundingAddress?: string;
  addressRoundTripOk?: boolean;
  lockScript?: CkbScript;
  balance?: {
    reachable: boolean;
    capacityShannons?: string;
    capacityTckb?: string;
    blockNumber?: string | null;
    error?: string;
  };
  peers?: PeerInfo[];
  channels?: FiberChannel[];
  pendingChannels?: FiberChannel[];
}

function formatChannelLine(ch: FiberChannel): string {
  const local = formatCkb(hexQuantityToBigInt(ch.local_balance, { max: MAX_U128_SHANNONS }));
  const remote = formatCkb(hexQuantityToBigInt(ch.remote_balance, { max: MAX_U128_SHANNONS }));
  const flags = 'state_flags' in ch.state && ch.state.state_flags ? ` [${ch.state.state_flags}]` : '';
  const readyTag = isChannelReady(ch) ? 'READY' : 'NOT_READY';
  const detail = ch.failure_detail ? ` failure="${ch.failure_detail}"` : '';
  return `    - ${ch.channel_id} peer=${ch.pubkey.slice(0, 12)}... state=${ch.state.state_name}${flags} enabled=${ch.enabled} (${readyTag}) local=${local} tCKB remote=${remote} tCKB public=${ch.is_public}${detail}`;
}

async function main(): Promise<void> {
  const asJson = process.argv.includes('--json');
  const dotEnv = parseDotEnv();
  const ckbRpcUrl = getCkbRpcUrl(dotEnv);
  const reports: NodeStatusReport[] = [];

  for (const role of NODE_ROLES) {
    const spec = getNodeSpec(role, dotEnv);
    const pid = readPidFile(spec.pidPath);
    const pidAlive = pid !== null ? isProcessAlive(pid) : false;
    const report: NodeStatusReport = {
      role,
      rpcUrl: spec.rpcUrl,
      p2pMultiaddr: spec.p2pMultiaddr,
      pid,
      pidAlive,
      reachable: false,
    };

    const client = createNodeClient(spec, 8_000);
    try {
      const info = await client.nodeInfo();
      const [peersRes, channelsRes, pendingRes] = await Promise.all([
        client.listPeers(),
        client.listChannels(),
        client.listChannels({ only_pending: true }),
      ]);

      const lockScript = info.default_funding_lock_script;
      const fundingAddress = encodeCkbAddress(lockScript, 'testnet');
      const decoded = decodeCkbAddress(fundingAddress);
      const addressRoundTripOk =
        decoded.network === 'testnet' &&
        decoded.formatType === 0x00 &&
        decoded.script.code_hash === lockScript.code_hash.toLowerCase() &&
        decoded.script.hash_type === lockScript.hash_type &&
        decoded.script.args === lockScript.args.toLowerCase();

      if (!addressRoundTripOk) {
        throw new Error(`decodeCkbAddress round-trip mismatch for ${role}!`);
      }

      report.reachable = true;
      report.info = info;
      report.chainMatchesTestnet = info.chain_hash === TESTNET_CHAIN_HASH;
      report.fundingAddress = fundingAddress;
      report.addressRoundTripOk = addressRoundTripOk;
      report.lockScript = lockScript;
      report.peers = peersRes.peers;
      report.channels = channelsRes.channels;
      report.pendingChannels = pendingRes.channels;

      try {
        const cap = await queryCkbCellsCapacity(ckbRpcUrl, lockScript);
        report.balance = {
          reachable: true,
          capacityShannons: cap.capacityShannons.toString(10),
          capacityTckb: formatCkb(cap.capacityShannons),
          blockNumber: cap.blockNumber,
        };
      } catch (err) {
        report.balance = {
          reachable: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    } catch (err) {
      report.error = err instanceof Error ? err.message : String(err);
    }

    reports.push(report);
  }

  if (asJson) {
    console.log(JSON.stringify({ ckbRpcUrl, nodes: reports }, null, 2));
    return;
  }

  console.log(`=== BibDrop Fiber v0.10.1 Testnet Status (CKB RPC: ${ckbRpcUrl}) ===\n`);
  for (const r of reports) {
    console.log(`[${r.role.toUpperCase()}] rpc=${r.rpcUrl} p2p=${r.p2pMultiaddr} pid=${r.pid ?? 'none'} (alive=${r.pidAlive})`);
    if (!r.reachable || !r.info || !r.lockScript) {
      console.log(`  status:  UNREACHABLE (${r.error ?? 'unknown error'})\n`);
      continue;
    }
    const chainTag = r.chainMatchesTestnet ? 'CKB testnet OK' : 'MISMATCH!';
    console.log(`  status:  ONLINE | version=${r.info.version} | name=${String(r.info.node_name)}`);
    console.log(`  pubkey:  ${r.info.pubkey}`);
    console.log(`  chain:   ${r.info.chain_hash} (${chainTag})`);
    console.log(`  address: ${r.fundingAddress} (decode round-trip: ${r.addressRoundTripOk ? 'OK' : 'FAIL'})`);
    console.log(
      `  lock:    code_hash=${r.lockScript.code_hash} hash_type=${r.lockScript.hash_type} args=${r.lockScript.args}`,
    );
    if (r.balance?.reachable && r.balance.capacityShannons !== undefined) {
      const balBig = BigInt(r.balance.capacityShannons);
      const min = r.role === 'sponsor' ? SPONSOR_MIN_SHANNONS : SELLER_MIN_SHANNONS;
      const rec = r.role === 'sponsor' ? SPONSOR_REC_SHANNONS : SELLER_REC_SHANNONS;
      const tag = balBig >= rec ? 'OK (meets recommended)' : balBig >= min ? 'OK (meets minimum, below recommended)' : 'NEEDS FUNDING';
      console.log(
        `  balance: ${r.balance.capacityTckb} tCKB (${r.balance.capacityShannons} shannons, tip=${r.balance.blockNumber ?? '?'}) [${tag}]`,
      );
    } else {
      console.log(`  balance: CKB RPC ERROR (${r.balance?.error ?? 'unreachable'})`);
    }

    const peers = r.peers ?? [];
    console.log(`  peers (${peers.length}):`);
    for (const p of peers) {
      console.log(`    - ${p.pubkey} @ ${p.address}`);
    }

    const channels = r.channels ?? [];
    console.log(`  channels (${channels.length}):`);
    for (const ch of channels) {
      console.log(formatChannelLine(ch));
    }

    const pending = r.pendingChannels ?? [];
    if (pending.length > 0) {
      console.log(`  pending_channels (${pending.length}):`);
      for (const ch of pending) {
        console.log(formatChannelLine(ch));
      }
    }
    console.log('');
  }

  console.log('--- open_channel Minimum Funding Requirements (Fiber v0.10.1 V2) ---');
  console.log('  Faucet:  https://faucet.nervos.org/ (CKB Pudge testnet)');
  console.log('  Sponsor: >= 200 tCKB gross for default auto-accept (100 tCKB V2 reserve + 100 tCKB net + tx fee); recommended >= 500 tCKB (600-1000 tCKB for change-cell headroom)');
  console.log('  Seller:  >= 100 tCKB gross (100 tCKB V2 reserve + tx fee, even for one-way channels); recommended >= 200 tCKB');
  console.log('\nCommands:');
  console.log('  npx tsx scripts/fiber/open-channel.ts --funding-ckb 500');
  console.log('  npx tsx scripts/fiber/prove-payment.ts --verify-restart');
}

main().catch((err) => {
  console.error(`[status] ERROR: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
