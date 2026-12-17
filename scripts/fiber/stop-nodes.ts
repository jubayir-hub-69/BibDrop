#!/usr/bin/env tsx
/**
 * Stops the detached Fiber v0.10.1 node(s) (`sponsor` and `seller`) recorded
 * in `.fiber-data/<role>/fnn.pid` and removes their PID files once exited.
 *
 * Usage:
 *   npx tsx scripts/fiber/stop-nodes.ts [--role sponsor|seller]
 */

import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import {
  NODE_ROLES,
  getNodeSpec,
  isProcessAlive,
  parseCliFlag,
  parseDotEnv,
  readPidFile,
  sleep,
  type NodeRole,
  type NodeSpec,
} from './_common.js';

function isFnnProcessOnWindows(pid: number): boolean {
  try {
    const out = execFileSync(
      'tasklist',
      ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'],
      { encoding: 'utf8', windowsHide: true },
    ).trim();
    return out.toLowerCase().includes('fnn.exe');
  } catch {
    return false;
  }
}

async function waitForExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isProcessAlive(pid)) {
      return true;
    }
    await sleep(250);
  }
  return !isProcessAlive(pid);
}

export async function stopNode(spec: NodeSpec): Promise<void> {
  const pid = readPidFile(spec.pidPath);
  if (pid === null) {
    console.log(`[${spec.role}] already stopped (no pid file)`);
    return;
  }

  if (!isProcessAlive(pid)) {
    rmSync(spec.pidPath, { force: true });
    console.log(`[${spec.role}] already stopped (removed stale pid=${pid})`);
    return;
  }

  if (process.platform === 'win32') {
    if (!isFnnProcessOnWindows(pid)) {
      rmSync(spec.pidPath, { force: true });
      console.warn(
        `[${spec.role}] pid=${pid} is no longer fnn.exe (PID reused); removed stale pid file without killing.`,
      );
      return;
    }
    console.log(`[${spec.role}] stopping fnn.exe pid=${pid}...`);
    try {
      execFileSync('taskkill', ['/PID', String(pid), '/T'], {
        stdio: 'ignore',
        windowsHide: true,
      });
    } catch {
      // Detached console-less Rust binaries often ignore WM_CLOSE; force-terminate below.
    }
    let exited = await waitForExit(pid, 4_000);
    if (!exited) {
      try {
        execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
        });
      } catch {
        // Re-check liveness below.
      }
      exited = await waitForExit(pid, 5_000);
    }
    if (!exited) {
      throw new Error(`[${spec.role}] failed to terminate pid=${pid}`);
    }
  } else {
    console.log(`[${spec.role}] sending SIGTERM to pid=${pid}...`);
    process.kill(pid, 'SIGTERM');
    let exited = await waitForExit(pid, 10_000);
    if (!exited) {
      console.warn(`[${spec.role}] pid=${pid} still alive after SIGTERM; sending SIGKILL`);
      process.kill(pid, 'SIGKILL');
      exited = await waitForExit(pid, 5_000);
    }
    if (!exited) {
      throw new Error(`[${spec.role}] failed to terminate pid=${pid}`);
    }
  }

  rmSync(spec.pidPath, { force: true });
  console.log(`[${spec.role}] stopped pid=${pid}`);
}

export async function stopNodes(roles: readonly NodeRole[] = NODE_ROLES): Promise<void> {
  const dotEnv = parseDotEnv();
  for (const role of roles) {
    const spec = getNodeSpec(role, dotEnv);
    await stopNode(spec);
  }
}

const isMain = process.argv[1]?.replace(/\\/g, '/').endsWith('scripts/fiber/stop-nodes.ts');
if (isMain) {
  const roleFlag = parseCliFlag(process.argv.slice(2), 'role');
  let roles: readonly NodeRole[] = NODE_ROLES;
  if (roleFlag !== undefined) {
    if (roleFlag !== 'sponsor' && roleFlag !== 'seller') {
      console.error(`[stop-nodes] ERROR: invalid --role "${roleFlag}" (expected sponsor or seller)`);
      process.exit(1);
    }
    roles = [roleFlag];
  }
  stopNodes(roles).catch((err) => {
    console.error(`[stop-nodes] ERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
