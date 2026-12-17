import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FiberRpcClient,
  extractLocalPeerMultiaddr,
  type CkbScript,
  type HexU64,
} from '../../api/src/fiber/index.js';
import { MAX_U64_SHANNONS, hexQuantityToBigInt } from '@bibdrop/shared';

export type NodeRole = 'sponsor' | 'seller';
export const NODE_ROLES: readonly NodeRole[] = ['sponsor', 'seller'];

export interface NodeSpec {
  role: NodeRole;
  announcedName: string;
  rpcHost: string;
  rpcPort: number;
  p2pHost: string;
  p2pPort: number;
  rpcUrl: string;
  p2pMultiaddr: string;
  dir: string;
  configPath: string;
  ckbDir: string;
  ckbKeyPath: string;
  pidPath: string;
  stdoutLogPath: string;
  stderrLogPath: string;
  passwordEnvKey: 'SPONSOR_FIBER_KEY_PASSWORD' | 'SELLER_FIBER_KEY_PASSWORD';
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..', '..');
export const ENV_PATH = path.join(REPO_ROOT, '.env');
export const FIBER_DATA_DIR = path.join(REPO_ROOT, '.fiber-data');
export const BIN_DIR = path.join(FIBER_DATA_DIR, 'bin');
export const BUNDLED_TESTNET_CONFIG = path.join(BIN_DIR, 'config', 'testnet', 'config.yml');
export const PASSWORDS_PATH = path.join(FIBER_DATA_DIR, '.node-passwords.json');
export const DEFAULT_CKB_RPC_URL = 'https://testnet.ckbapp.dev/';
export const ENABLED_RPC_MODULES = ['info', 'peer', 'channel', 'invoice', 'payment', 'graph'] as const;

export function getFnnBinaryPath(): string {
  return path.join(BIN_DIR, process.platform === 'win32' ? 'fnn.exe' : 'fnn');
}

export function getFnnCliBinaryPath(): string {
  return path.join(BIN_DIR, process.platform === 'win32' ? 'fnn-cli.exe' : 'fnn-cli');
}

export function parseDotEnv(envPath: string = ENV_PATH): Record<string, string> {
  if (!existsSync(envPath)) {
    return {};
  }
  const content = readFileSync(envPath, 'utf8').replace(/^\uFEFF/, '');
  const out: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith('#')) {
      continue;
    }
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) {
      continue;
    }
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

export function getEnvValue(key: string, dotEnv: Record<string, string>): string | undefined {
  const fromProc = process.env[key];
  if (fromProc !== undefined && fromProc.trim().length > 0) {
    return fromProc.trim();
  }
  const fromFile = dotEnv[key];
  if (fromFile !== undefined && fromFile.trim().length > 0) {
    return fromFile.trim();
  }
  return undefined;
}

function isPlaceholderSecret(value: string): boolean {
  return value.startsWith('CHANGE_ME');
}

export function getNodeSpec(role: NodeRole, dotEnv: Record<string, string> = parseDotEnv()): NodeSpec {
  const isSponsor = role === 'sponsor';
  const defaultRpcUrl = isSponsor ? 'http://127.0.0.1:8227' : 'http://127.0.0.1:8229';
  const rpcUrlRaw = getEnvValue(isSponsor ? 'SPONSOR_FIBER_RPC_URL' : 'SELLER_FIBER_RPC_URL', dotEnv) ?? defaultRpcUrl;
  const parsedRpc = new URL(rpcUrlRaw);
  const rpcHost = parsedRpc.hostname || '127.0.0.1';
  const rpcPort = parsedRpc.port ? Number(parsedRpc.port) : isSponsor ? 8227 : 8229;
  const p2pHost = '127.0.0.1';
  const defaultP2pPort = isSponsor ? 8228 : 8226;
  const p2pPortRaw = getEnvValue(isSponsor ? 'SPONSOR_FIBER_P2P_PORT' : 'SELLER_FIBER_P2P_PORT', dotEnv);
  const p2pPort = p2pPortRaw !== undefined ? Number(p2pPortRaw) : defaultP2pPort;
  if (!Number.isInteger(p2pPort) || p2pPort < 1 || p2pPort > 65535) {
    throw new Error(`Invalid P2P port for ${role}: ${String(p2pPortRaw)}`);
  }
  const dir = path.join(FIBER_DATA_DIR, role);
  const ckbDir = path.join(dir, 'ckb');
  return {
    role,
    announcedName: isSponsor ? 'bibdrop-sponsor' : 'bibdrop-seller',
    rpcHost,
    rpcPort,
    p2pHost,
    p2pPort,
    rpcUrl: `http://${rpcHost}:${rpcPort}`,
    p2pMultiaddr: `/ip4/${p2pHost}/tcp/${p2pPort}`,
    dir,
    configPath: path.join(dir, 'config.yml'),
    ckbDir,
    ckbKeyPath: path.join(ckbDir, 'key'),
    pidPath: path.join(dir, 'fnn.pid'),
    stdoutLogPath: path.join(dir, 'fnn.stdout.log'),
    stderrLogPath: path.join(dir, 'fnn.stderr.log'),
    passwordEnvKey: isSponsor ? 'SPONSOR_FIBER_KEY_PASSWORD' : 'SELLER_FIBER_KEY_PASSWORD',
  };
}

export interface StoredPasswords {
  sponsor?: string;
  seller?: string;
}

export function readStoredPasswords(): StoredPasswords {
  if (!existsSync(PASSWORDS_PATH)) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(PASSWORDS_PATH, 'utf8'));
  } catch (err) {
    throw new Error(
      `Failed to parse ${PASSWORDS_PATH} as JSON (${err instanceof Error ? err.message : 'invalid JSON'}). Refusing to overwrite because existing ckb/key files may be encrypted with its passwords.`,
    );
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(
      `Invalid format in ${PASSWORDS_PATH}: expected a JSON object. Refusing to overwrite because existing ckb/key files may be encrypted with its passwords.`,
    );
  }
  return parsed as StoredPasswords;
}

/**
 * Resolves `FIBER_SECRET_KEY_PASSWORD` for a node role without ever logging it.
 * Precedence:
 *   1. `<ROLE>_FIBER_KEY_PASSWORD` from process env or `.env` (unless `CHANGE_ME*`)
 *   2. `FIBER_SECRET_KEY_PASSWORD` from process env or `.env` (unless `CHANGE_ME*`)
 *   3. `.fiber-data/.node-passwords.json` (created with random 32-byte base64url when `createIfMissing` is true)
 */
export function resolveNodePassword(
  spec: NodeSpec,
  dotEnv: Record<string, string>,
  options: { createIfMissing: boolean },
): { password: string; source: string } {
  const roleSpecific = getEnvValue(spec.passwordEnvKey, dotEnv);
  if (roleSpecific !== undefined && !isPlaceholderSecret(roleSpecific)) {
    return { password: roleSpecific, source: `env:${spec.passwordEnvKey}` };
  }
  const shared = getEnvValue('FIBER_SECRET_KEY_PASSWORD', dotEnv);
  if (shared !== undefined && !isPlaceholderSecret(shared)) {
    return { password: shared, source: 'env:FIBER_SECRET_KEY_PASSWORD' };
  }

  const stored = readStoredPasswords();
  const existing = stored[spec.role];
  if (typeof existing === 'string' && existing.length > 0) {
    return { password: existing, source: '.fiber-data/.node-passwords.json' };
  }

  if (!options.createIfMissing) {
    throw new Error(
      `No keystore password found for ${spec.role}. Run setup-nodes.ts first or set ${spec.passwordEnvKey} / FIBER_SECRET_KEY_PASSWORD in .env.`,
    );
  }

  mkdirSync(FIBER_DATA_DIR, { recursive: true });
  stored[spec.role] = randomBytes(32).toString('base64url');
  writeFileSync(PASSWORDS_PATH, `${JSON.stringify(stored, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  return { password: stored[spec.role]!, source: '.fiber-data/.node-passwords.json (generated)' };
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === 'EPERM';
  }
}

export function readPidFile(pidPath: string): number | null {
  if (!existsSync(pidPath)) {
    return null;
  }
  const raw = readFileSync(pidPath, 'utf8').trim();
  const pid = Number(raw);
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function tailFileLines(filePath: string, maxLines = 30): string {
  if (!existsSync(filePath)) {
    return '';
  }
  const content = readFileSync(filePath, 'utf8');
  const lines = content.split(/\r?\n/).filter((l) => l.length > 0);
  return lines.slice(-maxLines).join('\n');
}

export function createNodeClient(spec: NodeSpec, timeoutMs = 10_000): FiberRpcClient {
  return new FiberRpcClient({ url: spec.rpcUrl, timeoutMs });
}

export function getCkbRpcUrl(dotEnv: Record<string, string>): string {
  return getEnvValue('CKB_RPC_URL', dotEnv) ?? getEnvValue('CKB_NODE_RPC_URL', dotEnv) ?? DEFAULT_CKB_RPC_URL;
}

export async function queryCkbCellsCapacity(
  ckbRpcUrl: string,
  lockScript: CkbScript,
  timeoutMs = 15_000,
): Promise<{ capacityShannons: bigint; capacityHex: HexU64; blockNumber: HexU64 | null }> {
  const res = await fetch(ckbRpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'get_cells_capacity',
      params: [
        {
          script: {
            code_hash: lockScript.code_hash,
            hash_type: lockScript.hash_type,
            args: lockScript.args,
          },
          script_type: 'lock',
        },
      ],
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`CKB RPC HTTP ${res.status} ${res.statusText}`);
  }
  const json = (await res.json()) as {
    result?: { capacity?: string; block_number?: string } | null;
    error?: { code: number; message: string };
  };
  if (json.error) {
    throw new Error(`CKB RPC get_cells_capacity failed (${json.error.code}): ${json.error.message}`);
  }
  if (!json.result || typeof json.result.capacity !== 'string') {
    throw new Error('CKB RPC get_cells_capacity returned unexpected result');
  }
  const capacityShannons = hexQuantityToBigInt(json.result.capacity, {
    max: MAX_U64_SHANNONS,
    strict: false,
    label: 'capacity',
  });
  return {
    capacityShannons,
    capacityHex: json.result.capacity as HexU64,
    blockNumber: (json.result.block_number as HexU64 | undefined) ?? null,
  };
}

export function parseCliFlag(argv: readonly string[], name: string): string | undefined {
  const prefix = `--${name}=`;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined) continue;
    if (arg === `--${name}`) {
      return argv[i + 1];
    }
    if (arg.startsWith(prefix)) {
      return arg.slice(prefix.length);
    }
  }
  return undefined;
}

export function parsePositiveIntFlag(
  raw: string | undefined,
  fallback: number,
  label: string,
): number {
  if (raw === undefined) {
    return fallback;
  }
  if (!/^[1-9][0-9]*$/.test(raw)) {
    throw new Error(`Invalid --${label} "${raw}": expected a positive base-10 integer`);
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid --${label} "${raw}": exceeds safe positive integer range`);
  }
  return parsed;
}

/**
 * Idempotently connects the Sponsor Fiber node to the Seller Fiber node using the
 * Seller's full TCP multiaddr (with `/p2p/<peer_id>` when available) and `save: true`
 * only when `/p2p/` is present so `fnn` persists it cleanly in its peer store.
 */
export async function ensureSponsorSellerConnected(
  dotEnv: Record<string, string> = parseDotEnv(),
  options: { timeoutMs?: number; quiet?: boolean } = {},
): Promise<{ alreadyConnected: boolean; multiaddr: string; sellerPubkey: string; saved: boolean }> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const sponsorSpec = getNodeSpec('sponsor', dotEnv);
  const sellerSpec = getNodeSpec('seller', dotEnv);
  const sponsor = createNodeClient(sponsorSpec, 10_000);
  const seller = createNodeClient(sellerSpec, 10_000);

  const [sellerInfo, peersBefore] = await Promise.all([seller.nodeInfo(), sponsor.listPeers()]);
  const multiaddr = extractLocalPeerMultiaddr(sellerInfo, sellerSpec.p2pHost, sellerSpec.p2pPort);
  const canSave = /\/p2p\/[^/]+/.test(multiaddr);

  if (peersBefore.peers.some((p) => p.pubkey === sellerInfo.pubkey)) {
    if (!options.quiet) {
      console.log(`Peers already connected (sponsor <-> seller @ ${multiaddr}).`);
    }
    return { alreadyConnected: true, multiaddr, sellerPubkey: sellerInfo.pubkey, saved: false };
  }

  if (!options.quiet) {
    console.log(`Connecting sponsor -> seller at ${multiaddr} (save=${canSave})...`);
  }
  await sponsor.connectPeer({ address: multiaddr, save: canSave });

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const peersNow = await sponsor.listPeers();
    if (peersNow.peers.some((p) => p.pubkey === sellerInfo.pubkey)) {
      if (!options.quiet) {
        console.log('Connected sponsor <-> seller successfully.');
      }
      return { alreadyConnected: false, multiaddr, sellerPubkey: sellerInfo.pubkey, saved: canSave };
    }
    await sleep(400);
  }

  throw new Error(
    `connect_peer succeeded for ${multiaddr} but seller pubkey did not appear in sponsor list_peers within ${timeoutMs}ms`,
  );
}
