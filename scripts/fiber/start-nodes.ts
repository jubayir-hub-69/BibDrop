#!/usr/bin/env tsx
/**
 * Starts the native Fiber v0.10.1 testnet node(s) (`sponsor` and `seller`) detached,
 * passing `FIBER_SECRET_KEY_PASSWORD` strictly via child process environment, and
 * waits until `node_info` responds on each node's loopback JSON-RPC endpoint.
 *
 * Windows Job Object note: in an interactive PowerShell terminal, detached `fnn.exe`
 * children stay alive after this script exits. When launched inside a Windows Job
 * Object configured with `KILL_ON_JOB_CLOSE` (e.g. an automated non-daemon shell
 * runner), child processes are terminated when the parent shell exits — chain follow-up
 * commands in the same shell invocation or run under a daemon task.
 *
 * Usage:
 *   npx tsx scripts/fiber/start-nodes.ts [--role sponsor|seller] [--timeout-ms 60000] [--connect | --no-connect]
 *   (`--connect` defaults to true when starting both nodes, false for a single `--role`.)
 */

import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { TESTNET_CHAIN_HASH, type NodeInfoResult } from '../../api/src/fiber/index.js';
import {
  FIBER_DATA_DIR,
  NODE_ROLES,
  createNodeClient,
  ensureSponsorSellerConnected,
  getFnnBinaryPath,
  getNodeSpec,
  isProcessAlive,
  parseCliFlag,
  parseDotEnv,
  parsePositiveIntFlag,
  readPidFile,
  resolveNodePassword,
  sleep,
  tailFileLines,
  type NodeRole,
  type NodeSpec,
} from './_common.js';
import { stopNode } from './stop-nodes.js';

export async function startNode(
  spec: NodeSpec,
  dotEnv: Record<string, string>,
  timeoutMs = 60_000,
): Promise<{ pid: number | null; info: NodeInfoResult; alreadyRunning: boolean }> {
  const fnnBin = getFnnBinaryPath();
  if (!existsSync(fnnBin)) {
    throw new Error(`Missing fnn binary at ${fnnBin}. Run: node scripts/fiber/install-fnn.mjs`);
  }
  if (!existsSync(spec.configPath) || !existsSync(spec.ckbKeyPath)) {
    throw new Error(
      `Node ${spec.role} is not initialized (missing config.yml or ckb/key). Run: npx tsx scripts/fiber/setup-nodes.ts`,
    );
  }

  const client = createNodeClient(spec, 3_000);
  const existingPid = readPidFile(spec.pidPath);
  if (existingPid !== null) {
    if (isProcessAlive(existingPid)) {
      try {
        const info = await client.nodeInfo({ timeoutMs: 2_500 });
        console.log(
          `[${spec.role}] already running (pid=${existingPid}, version=${info.version}, pubkey=${info.pubkey})`,
        );
        return { pid: existingPid, info, alreadyRunning: true };
      } catch {
        // Process is alive and may still be finishing scrypt key decrypt; wait below.
        console.log(`[${spec.role}] process pid=${existingPid} already alive; waiting for RPC...`);
        const info = await waitForNodeInfo(spec, existingPid, timeoutMs);
        return { pid: existingPid, info, alreadyRunning: true };
      }
    }
    rmSync(spec.pidPath, { force: true });
  } else {
    // Guard against spawning a second fnn against the same RocksDB directory when PID file was removed.
    try {
      const info = await client.nodeInfo({ timeoutMs: 1_500 });
      console.log(
        `[${spec.role}] RPC ${spec.rpcUrl} already responding (no pid file, node_name=${String(info.node_name)}, pubkey=${info.pubkey}); skipping spawn.`,
      );
      return { pid: null, info, alreadyRunning: true };
    } catch {
      // Expected when not running.
    }
  }

  const { password, source } = resolveNodePassword(spec, dotEnv, { createIfMissing: false });
  mkdirSync(spec.dir, { recursive: true });

  const stdoutFd = openSync(spec.stdoutLogPath, 'a');
  const stderrFd = openSync(spec.stderrLogPath, 'a');
  let childPid: number | undefined;
  try {
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      FIBER_SECRET_KEY_PASSWORD: password,
      RUST_LOG: process.env['RUST_LOG'] || 'info',
      NO_PROXY: '127.0.0.1,localhost',
      no_proxy: '127.0.0.1,localhost',
      TMP: FIBER_DATA_DIR,
      TEMP: FIBER_DATA_DIR,
      TMPDIR: FIBER_DATA_DIR,
    };

    const child = spawn(
      fnnBin,
      ['--fiber-chain', 'testnet', '-d', spec.dir, '-c', spec.configPath],
      {
        cwd: spec.dir,
        env: childEnv,
        detached: true,
        windowsHide: true,
        stdio: ['ignore', stdoutFd, stderrFd],
      },
    );

    if (!child.pid) {
      throw new Error(`Failed to spawn fnn process for ${spec.role}`);
    }
    childPid = child.pid;
    child.unref();
  } finally {
    closeSync(stdoutFd);
    closeSync(stderrFd);
  }

  writeFileSync(spec.pidPath, `${childPid}\n`, 'utf8');
  console.log(
    `[${spec.role}] spawned pid=${childPid} (password source=${source}) -> waiting for ${spec.rpcUrl} ...`,
  );

  const info = await waitForNodeInfo(spec, childPid, timeoutMs);
  if (info.chain_hash !== TESTNET_CHAIN_HASH) {
    try {
      await stopNode(spec);
    } catch {
      // Best-effort cleanup of the newly spawned wrong-network node before throwing.
    }
    throw new Error(
      `[${spec.role}] unexpected chain_hash ${info.chain_hash} (expected CKB testnet ${TESTNET_CHAIN_HASH}); stopped spawned node pid=${childPid}`,
    );
  }
  console.log(
    `[${spec.role}] READY pid=${childPid} version=${info.version} name=${String(info.node_name)} pubkey=${info.pubkey}`,
  );
  console.log(`  logs: stdout=${spec.stdoutLogPath} | stderr=${spec.stderrLogPath}`);
  return { pid: childPid, info, alreadyRunning: false };
}

async function waitForNodeInfo(
  spec: NodeSpec,
  pid: number,
  timeoutMs: number,
): Promise<NodeInfoResult> {
  const client = createNodeClient(spec, 3_000);
  const deadline = Date.now() + timeoutMs;
  let lastErr = 'no response yet';

  while (Date.now() < deadline) {
    if (!isProcessAlive(pid)) {
      rmSync(spec.pidPath, { force: true });
      const stderrTail = tailFileLines(spec.stderrLogPath, 40);
      const stdoutTail = tailFileLines(spec.stdoutLogPath, 40);
      throw new Error(
        `[${spec.role}] fnn exited prematurely (pid=${pid}).\n` +
          (stderrTail ? `--- stderr tail ---\n${stderrTail}\n` : '') +
          (stdoutTail ? `--- stdout tail ---\n${stdoutTail}\n` : ''),
      );
    }
    try {
      return await client.nodeInfo({ timeoutMs: 2_500 });
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
    await sleep(500);
  }

  const stderrTail = tailFileLines(spec.stderrLogPath, 30);
  throw new Error(
    `[${spec.role}] timed out after ${timeoutMs}ms waiting for node_info at ${spec.rpcUrl} (pid=${pid}, last error: ${lastErr}).` +
      (stderrTail ? `\n--- stderr tail ---\n${stderrTail}` : ''),
  );
}

export async function startNodes(
  roles: readonly NodeRole[] = NODE_ROLES,
  timeoutMs = 60_000,
  options: { connect?: boolean } = {},
): Promise<void> {
  const dotEnv = parseDotEnv();
  for (const role of roles) {
    const spec = getNodeSpec(role, dotEnv);
    await startNode(spec, dotEnv, timeoutMs);
  }
  const bothStarted = roles.includes('sponsor') && roles.includes('seller');
  const shouldConnect = options.connect ?? bothStarted;
  if (shouldConnect) {
    await ensureSponsorSellerConnected(dotEnv);
  }
}

const isMain = process.argv[1]?.replace(/\\/g, '/').endsWith('scripts/fiber/start-nodes.ts');
if (isMain) {
  const argv = process.argv.slice(2);
  const roleFlag = parseCliFlag(argv, 'role');
  const hasConnect = argv.includes('--connect');
  const hasNoConnect = argv.includes('--no-connect');
  if (hasConnect && hasNoConnect) {
    console.error('[start-nodes] ERROR: cannot pass both --connect and --no-connect');
    process.exit(1);
  }
  let timeoutMs: number;
  try {
    timeoutMs = parsePositiveIntFlag(parseCliFlag(argv, 'timeout-ms'), 60_000, 'timeout-ms');
  } catch (err) {
    console.error(`[start-nodes] ERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
  let roles: readonly NodeRole[] = NODE_ROLES;
  if (roleFlag !== undefined) {
    if (roleFlag !== 'sponsor' && roleFlag !== 'seller') {
      console.error(`[start-nodes] ERROR: invalid --role "${roleFlag}" (expected sponsor or seller)`);
      process.exit(1);
    }
    roles = [roleFlag];
  }
  const connectOpt = hasConnect ? true : hasNoConnect ? false : undefined;
  startNodes(roles, timeoutMs, connectOpt !== undefined ? { connect: connectOpt } : {}).catch((err) => {
    console.error(`[start-nodes] ERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
