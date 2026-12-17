#!/usr/bin/env node
/**
 * Idempotent installer for Nervos Fiber Network node (`fnn`) v0.10.1.
 *
 * Downloads and extracts strictly into `<repo>/.fiber-data/` (never OS temp/home),
 * verifies exact byte size and SHA-256 digest against the pinned GitHub release
 * (`docs/architecture/fiber-v0.10.1-rpc-contract.md`), extracts into
 * `.fiber-data/bin/`, and deletes the `.tar.gz` archive after verification.
 *
 * Usage:
 *   node scripts/fiber/install-fnn.mjs [--force] [--keep-archive]
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

export const FNN_VERSION = 'v0.10.1';
const RELEASE_BASE_URL = `https://github.com/nervosnetwork/fiber/releases/download/${FNN_VERSION}`;

export const RELEASE_ASSETS = {
  'win32-x64': {
    filename: 'fnn_v0.10.1-x86_64-windows.tar.gz',
    size: 23_080_005,
    sha256: 'd4830db4d73e398d20531a512590f1231c694e4d9d42e3fe882bfd0acb5241ac',
    fnnBin: 'fnn.exe',
    cliBin: 'fnn-cli.exe',
  },
  'linux-x64': {
    filename: 'fnn_v0.10.1-x86_64-linux-portable.tar.gz',
    size: 28_219_273,
    sha256: 'a60206ba5f7056ba939cb889c9468f9892f9279c4e735ff3cdd555a692586bd7',
    fnnBin: 'fnn',
    cliBin: 'fnn-cli',
  },
  'linux-arm64': {
    filename: 'fnn_v0.10.1-aarch64-linux-portable.tar.gz',
    size: 28_837_832,
    sha256: '015241859f52abfd3d3c3debb4081f879b97fca73700ec007488c1468e34e06b',
    fnnBin: 'fnn',
    cliBin: 'fnn-cli',
  },
  'darwin-arm64': {
    filename: 'fnn_v0.10.1-aarch64-darwin-portable.tar.gz',
    size: 23_710_638,
    sha256: '8562ae74db9182412f1bc5032f490a061b63aae22d9ce9038d0bfed340f518c8',
    fnnBin: 'fnn',
    cliBin: 'fnn-cli',
  },
  'darwin-x64': {
    filename: 'fnn_v0.10.1-x86_64-darwin-portable.tar.gz',
    size: 24_344_856,
    sha256: 'cf61e8023aca89d19b02a4a5d8faf328715501c9076a9cde7322c8402bf05be2',
    fnnBin: 'fnn',
    cliBin: 'fnn-cli',
  },
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..', '..');
export const FIBER_DATA_DIR = path.join(REPO_ROOT, '.fiber-data');
const DOWNLOADS_DIR = path.join(FIBER_DATA_DIR, 'downloads');
export const BIN_DIR = path.join(FIBER_DATA_DIR, 'bin');
const MANIFEST_PATH = path.join(BIN_DIR, '.install-manifest.json');

async function sha256File(filePath) {
  const hash = createHash('sha256');
  await pipeline(createReadStream(filePath), hash);
  return hash.digest('hex');
}

function getPlatformAsset() {
  const key = `${process.platform}-${process.arch}`;
  const asset = RELEASE_ASSETS[key];
  if (!asset) {
    throw new Error(
      `Unsupported platform/arch "${key}". Supported: ${Object.keys(RELEASE_ASSETS).join(', ')}`,
    );
  }
  return { key, asset };
}

async function isAlreadyInstalled(key, asset) {
  const fnnPath = path.join(BIN_DIR, asset.fnnBin);
  const cliPath = path.join(BIN_DIR, asset.cliBin);
  const testnetConfigPath = path.join(BIN_DIR, 'config', 'testnet', 'config.yml');
  if (!existsSync(MANIFEST_PATH) || !existsSync(fnnPath) || !existsSync(cliPath) || !existsSync(testnetConfigPath)) {
    return false;
  }
  try {
    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
    if (
      manifest.version !== FNN_VERSION ||
      manifest.platformKey !== key ||
      manifest.archiveFilename !== asset.filename ||
      manifest.archiveSha256 !== asset.sha256
    ) {
      return false;
    }
    const [fnnHash, cliHash] = await Promise.all([sha256File(fnnPath), sha256File(cliPath)]);
    return fnnHash === manifest.fnnSha256 && cliHash === manifest.cliSha256;
  } catch {
    return false;
  }
}

async function downloadFile(url, destPath, expectedSize) {
  const partPath = `${destPath}.part`;
  rmSync(partPath, { force: true });

  console.log(`Downloading ${url}`);
  console.log(`  -> ${destPath}`);

  const res = await fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(10 * 60 * 1000),
  });
  if (!res.ok || !res.body) {
    throw new Error(`Download failed: HTTP ${res.status} ${res.statusText} (${url})`);
  }

  const contentLengthHeader = res.headers.get('content-length');
  if (contentLengthHeader !== null) {
    const reported = Number(contentLengthHeader);
    if (Number.isFinite(reported) && reported !== expectedSize) {
      throw new Error(`Unexpected Content-Length: got ${reported}, expected ${expectedSize}`);
    }
  }

  await pipeline(Readable.fromWeb(res.body), createWriteStream(partPath));
  const actualSize = statSync(partPath).size;
  if (actualSize !== expectedSize) {
    rmSync(partPath, { force: true });
    throw new Error(`Downloaded size mismatch: got ${actualSize} bytes, expected ${expectedSize}`);
  }
  renameSync(partPath, destPath);
}

function getTarCommand() {
  if (process.platform === 'win32') {
    const systemRoot = process.env.SystemRoot || 'C:\\Windows';
    const sysTar = path.join(systemRoot, 'System32', 'tar.exe');
    if (existsSync(sysTar)) {
      return sysTar;
    }
  }
  return 'tar';
}

export async function installFnn({ force = false, keepArchive = false } = {}) {
  const { key, asset } = getPlatformAsset();

  if (!force && (await isAlreadyInstalled(key, asset))) {
    console.log(`fnn ${FNN_VERSION} (${key}) is already installed and verified at ${BIN_DIR}`);
    return {
      binDir: BIN_DIR,
      fnnPath: path.join(BIN_DIR, asset.fnnBin),
      cliPath: path.join(BIN_DIR, asset.cliBin),
      skipped: true,
    };
  }

  mkdirSync(DOWNLOADS_DIR, { recursive: true });
  const archivePath = path.join(DOWNLOADS_DIR, asset.filename);

  let needDownload = true;
  if (!force && existsSync(archivePath)) {
    const size = statSync(archivePath).size;
    if (size === asset.size) {
      const existingHash = await sha256File(archivePath);
      if (existingHash === asset.sha256) {
        console.log(`Using verified cached archive: ${archivePath}`);
        needDownload = false;
      } else {
        console.warn(`Cached archive SHA-256 mismatch (got ${existingHash}); re-downloading.`);
        rmSync(archivePath, { force: true });
      }
    } else {
      rmSync(archivePath, { force: true });
    }
  }

  if (needDownload) {
    const url = `${RELEASE_BASE_URL}/${asset.filename}`;
    await downloadFile(url, archivePath, asset.size);
  }

  const actualSha256 = await sha256File(archivePath);
  if (actualSha256 !== asset.sha256) {
    rmSync(archivePath, { force: true });
    throw new Error(
      `SHA-256 verification FAILED for ${asset.filename}!\n  expected: ${asset.sha256}\n  actual:   ${actualSha256}`,
    );
  }
  console.log(`SHA-256 verified OK: ${actualSha256} (${asset.size} bytes)`);

  // Extract into a staging directory inside .fiber-data (same drive as repo, never OS temp).
  const stagingDir = path.join(FIBER_DATA_DIR, `.bin-staging-${process.pid}-${Date.now()}`);
  mkdirSync(stagingDir, { recursive: true });
  try {
    const tarCmd = getTarCommand();
    console.log(`Extracting archive with ${tarCmd} -> ${BIN_DIR}`);
    execFileSync(tarCmd, ['-xzf', archivePath, '-C', stagingDir], {
      stdio: 'inherit',
      env: { ...process.env, TMP: FIBER_DATA_DIR, TEMP: FIBER_DATA_DIR, TMPDIR: FIBER_DATA_DIR },
    });

    const stagedFnn = path.join(stagingDir, asset.fnnBin);
    const stagedCli = path.join(stagingDir, asset.cliBin);
    const stagedTestnetCfg = path.join(stagingDir, 'config', 'testnet', 'config.yml');
    for (const required of [stagedFnn, stagedCli, stagedTestnetCfg]) {
      if (!existsSync(required)) {
        throw new Error(`Expected extracted file missing: ${path.relative(stagingDir, required)}`);
      }
    }

    if (process.platform !== 'win32') {
      chmodSync(stagedFnn, 0o755);
      chmodSync(stagedCli, 0o755);
    }

    const [fnnSha256, cliSha256] = await Promise.all([sha256File(stagedFnn), sha256File(stagedCli)]);
    const manifest = {
      version: FNN_VERSION,
      platformKey: key,
      archiveFilename: asset.filename,
      archiveSize: asset.size,
      archiveSha256: asset.sha256,
      fnnBin: asset.fnnBin,
      fnnSha256,
      cliBin: asset.cliBin,
      cliSha256,
      installedAt: new Date().toISOString(),
    };
    writeFileSync(path.join(stagingDir, '.install-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    const backupDir = path.join(FIBER_DATA_DIR, `.bin-backup-${process.pid}-${Date.now()}`);
    let movedOld = false;
    try {
      if (existsSync(BIN_DIR)) {
        renameSync(BIN_DIR, backupDir);
        movedOld = true;
      }
      renameSync(stagingDir, BIN_DIR);
      if (movedOld) {
        rmSync(backupDir, { recursive: true, force: true });
      }
    } catch (swapErr) {
      if (movedOld && !existsSync(BIN_DIR) && existsSync(backupDir)) {
        renameSync(backupDir, BIN_DIR);
      }
      throw swapErr;
    }
  } finally {
    if (existsSync(stagingDir)) {
      rmSync(stagingDir, { recursive: true, force: true });
    }
  }

  if (!keepArchive) {
    rmSync(archivePath, { force: true });
    console.log(`Removed archive after verified extraction: ${archivePath}`);
  }

  const fnnPath = path.join(BIN_DIR, asset.fnnBin);
  const cliPath = path.join(BIN_DIR, asset.cliBin);
  const versionOut = execFileSync(fnnPath, ['--version'], { encoding: 'utf8' }).trim();
  console.log(`Installed successfully: ${versionOut}`);
  console.log(`  fnn:     ${fnnPath}`);
  console.log(`  fnn-cli: ${cliPath}`);
  console.log(`  config:  ${path.join(BIN_DIR, 'config', 'testnet', 'config.yml')}`);

  return { binDir: BIN_DIR, fnnPath, cliPath, skipped: false, version: versionOut };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = new Set(process.argv.slice(2));
  if (args.has('--help') || args.has('-h')) {
    console.log('Usage: node scripts/fiber/install-fnn.mjs [--force] [--keep-archive]');
    process.exit(0);
  }
  installFnn({
    force: args.has('--force'),
    keepArchive: args.has('--keep-archive'),
  }).catch((err) => {
    console.error(`[install-fnn] ERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
