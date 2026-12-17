#!/usr/bin/env tsx
/**
 * Idempotently initializes or fills `.env` from `.env.example`.
 *
 * - Never overwrites existing non-placeholder values or user comments.
 * - Replaces ONLY missing, empty, or `CHANGE_ME*` managed secret keys with fresh
 *   cryptographically random values.
 * - If `.fiber-data/.node-passwords.json` exists, syncs `sponsor`/`seller`
 *   passwords into `SPONSOR_FIBER_KEY_PASSWORD` / `SELLER_FIBER_KEY_PASSWORD`
 *   when those keys are missing, empty, or `CHANGE_ME*`.
 * - Writes `.env` as UTF-8 WITHOUT BOM (PowerShell 5.1 safe).
 * - NEVER prints any secret value to stdout or stderr (key names only).
 *
 * Usage:
 *   npx tsx scripts/init-env.ts [--dry-run] [--env-path <path>]
 */

import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  ENV_PATH,
  PASSWORDS_PATH,
  REPO_ROOT,
  parseCliFlag,
  readStoredPasswords,
} from './fiber/_common.js';

const ENV_EXAMPLE_PATH = path.join(REPO_ROOT, '.env.example');

const MANAGED_SECRET_GENERATORS: Record<string, () => string> = {
  SPONSOR_SESSION_SECRET: () => randomBytes(32).toString('hex'),
  SPONSOR_SEAL_KEY: () => randomBytes(32).toString('hex'),
  SELLER_SEAL_KEY: () => randomBytes(32).toString('hex'),
  SELLER_STAGING_API_KEY: () => randomBytes(32).toString('hex'),
  SELLER_ADMIN_TOKEN: () => randomBytes(32).toString('hex'),
  // 18 bytes -> exact 24 base64url chars (144 bits of entropy, no padding).
  SPONSOR_ADMIN_PASSWORD: () => randomBytes(18).toString('base64url'),
};

function unquote(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function isMissingOrPlaceholder(rawValue: string | undefined): boolean {
  if (rawValue === undefined) {
    return true;
  }
  const val = unquote(rawValue);
  return val.length === 0 || val.startsWith('CHANGE_ME');
}

function parseAssignment(line: string): { key: string; rawValue: string } | null {
  const trimmed = line.trim();
  if (trimmed.length === 0 || trimmed.startsWith('#')) {
    return null;
  }
  const eqIdx = line.indexOf('=');
  if (eqIdx <= 0) {
    return null;
  }
  const key = line.slice(0, eqIdx).trim();
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
    return null;
  }
  return { key, rawValue: line.slice(eqIdx + 1) };
}

export function initEnv(options: { envPath?: string; dryRun?: boolean } = {}): void {
  if (!existsSync(ENV_EXAMPLE_PATH)) {
    throw new Error(`Missing template file: ${ENV_EXAMPLE_PATH}`);
  }

  const targetPath = options.envPath ? path.resolve(options.envPath) : ENV_PATH;
  const exampleRaw = readFileSync(ENV_EXAMPLE_PATH, 'utf8').replace(/^\uFEFF/, '');
  const exampleLines = exampleRaw.split(/\r?\n/);

  const exampleDefaults = new Map<string, string>();
  const exampleOrder: string[] = [];
  for (const line of exampleLines) {
    const parsed = parseAssignment(line);
    if (parsed && !exampleDefaults.has(parsed.key)) {
      exampleDefaults.set(parsed.key, parsed.rawValue.trim());
      exampleOrder.push(parsed.key);
    }
  }

  const nodePasswords = existsSync(PASSWORDS_PATH) ? readStoredPasswords() : {};
  const syncedPasswordMap: Record<string, string | undefined> = {
    SPONSOR_FIBER_KEY_PASSWORD:
      typeof nodePasswords.sponsor === 'string' && nodePasswords.sponsor.length > 0
        ? nodePasswords.sponsor
        : undefined,
    SELLER_FIBER_KEY_PASSWORD:
      typeof nodePasswords.seller === 'string' && nodePasswords.seller.length > 0
        ? nodePasswords.seller
        : undefined,
  };

  const existed = existsSync(targetPath);
  const existingRaw = existed ? readFileSync(targetPath, 'utf8').replace(/^\uFEFF/, '') : exampleRaw;
  const lines = existingRaw.split(/\r?\n/);

  // Remove a single trailing empty line introduced by final newline split so we emit exactly one `\n`.
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }

  const generatedKeys: string[] = [];
  const syncedKeys: string[] = [];
  const addedDefaultKeys: string[] = [];
  const keptKeys: string[] = [];
  const pendingKeys: string[] = [];
  const seenKeys = new Set<string>();

  const resolveReplacement = (key: string, currentRaw: string | undefined): string | null => {
    const synced = syncedPasswordMap[key];
    if (key in syncedPasswordMap) {
      if (!isMissingOrPlaceholder(currentRaw)) {
        keptKeys.push(key);
        return null;
      }
      if (synced !== undefined) {
        syncedKeys.push(key);
        return synced;
      }
      pendingKeys.push(key);
      return null;
    }

    const generator = MANAGED_SECRET_GENERATORS[key];
    if (generator) {
      if (!isMissingOrPlaceholder(currentRaw)) {
        keptKeys.push(key);
        return null;
      }
      generatedKeys.push(key);
      return generator();
    }

    return null;
  };

  const updatedLines = lines.map((line) => {
    const parsed = parseAssignment(line);
    if (!parsed) {
      return line;
    }
    const { key, rawValue } = parsed;
    if (seenKeys.has(key)) {
      return line;
    }
    seenKeys.add(key);

    const replacement = resolveReplacement(key, rawValue);
    if (replacement !== null) {
      return `${key}=${replacement}`;
    }
    if (existed && !(key in MANAGED_SECRET_GENERATORS) && !(key in syncedPasswordMap)) {
      if (unquote(rawValue).startsWith('CHANGE_ME')) {
        pendingKeys.push(key);
      } else {
        keptKeys.push(key);
      }
    } else if (!existed && unquote(rawValue).startsWith('CHANGE_ME') && !(key in syncedPasswordMap)) {
      pendingKeys.push(key);
    }
    return line;
  });

  // Append any keys present in .env.example or managed maps that were missing from an existing .env.
  const allExpectedKeys = Array.from(
    new Set([
      ...exampleOrder,
      ...Object.keys(MANAGED_SECRET_GENERATORS),
      ...Object.keys(syncedPasswordMap),
    ]),
  );
  const appended: string[] = [];
  for (const key of allExpectedKeys) {
    if (seenKeys.has(key)) {
      continue;
    }
    seenKeys.add(key);
    const replacement = resolveReplacement(key, undefined);
    if (replacement !== null) {
      appended.push(`${key}=${replacement}`);
    } else {
      const def = exampleDefaults.get(key) ?? '';
      appended.push(`${key}=${def}`);
      if (def.startsWith('CHANGE_ME')) {
        if (!pendingKeys.includes(key)) {
          pendingKeys.push(key);
        }
      } else {
        addedDefaultKeys.push(key);
      }
    }
  }

  if (appended.length > 0) {
    updatedLines.push('', '# Added by scripts/init-env.ts from .env.example', ...appended);
  }

  const output = `${updatedLines.join('\n')}\n`;
  if (!options.dryRun) {
    writeFileSync(targetPath, output, { encoding: 'utf8', mode: 0o600 });
  }

  const relTarget = path.relative(REPO_ROOT, targetPath) || targetPath;
  console.log(
    `[init-env] ${options.dryRun ? '(dry-run) ' : ''}${existed ? 'Updated' : 'Created'} ${relTarget} (UTF-8, no BOM; values redacted)`,
  );
  console.log(`  generated (${generatedKeys.length}): ${generatedKeys.length ? generatedKeys.join(', ') : 'none'}`);
  console.log(`  synced from .node-passwords.json (${syncedKeys.length}): ${syncedKeys.length ? syncedKeys.join(', ') : 'none'}`);
  console.log(`  added defaults (${addedDefaultKeys.length}): ${addedDefaultKeys.length ? addedDefaultKeys.join(', ') : 'none'}`);
  console.log(`  kept existing (${keptKeys.length}): ${keptKeys.length ? keptKeys.join(', ') : 'none'}`);
  if (pendingKeys.length > 0) {
    console.log(
      `  still placeholder (${pendingKeys.length}): ${pendingKeys.join(', ')} (run fiber:setup then re-run env:init if needed)`,
    );
  }
}

const isMain = process.argv[1]?.replace(/\\/g, '/').endsWith('scripts/init-env.ts');
if (isMain) {
  const argv = process.argv.slice(2);
  try {
    initEnv({
      dryRun: argv.includes('--dry-run'),
      envPath: parseCliFlag(argv, 'env-path'),
    });
  } catch (err) {
    console.error(`[init-env] ERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
