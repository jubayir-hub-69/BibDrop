import { createHash, randomBytes } from 'node:crypto';
import { createReadStream as fsCreateReadStream, type ReadStream } from 'node:fs';
import { mkdir, open, readFile, rename, stat as fsStat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { ValidationError } from '@bibdrop/shared';

export type BlobKind = 'enc' | 'pre';

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const SAFE_PREFIX_RE = /^[a-z0-9][a-z0-9_-]$/;
const SAFE_REVISION_RE = /^[a-z0-9]{1,32}$/;
const SAFE_EXT_RE = /^[a-z0-9]{1,10}$/;
const WINDOWS_RESERVED_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const RENAME_RETRY_DELAYS_MS = [15, 30, 60, 120] as const;

export interface BlobPathParams {
  eventId: string;
  kind: BlobKind;
  offerId: string;
  ext: string;
  /** Optional unique revision segment (`1–32` lowercase alphanumeric chars) to avoid overwriting live blobs prior to DB commit. */
  revision?: string;
}

export interface BlobWriteResult {
  relPath: string;
  bytes: number;
  sha256Hex: string;
}

export interface BlobReadResult {
  buffer: Buffer;
  bytes: number;
  sha256Hex: string;
}

export interface BlobStatResult {
  bytes: number;
  mtimeMs: number;
}

export interface BlobReadStreamOptions {
  start?: number;
  end?: number;
  highWaterMark?: number;
}

function assertSafeIdentifier(value: string, label: string): string {
  if (typeof value !== 'string' || !SAFE_ID_RE.test(value)) {
    throw new ValidationError(
      `${label} must match ${SAFE_ID_RE.source} (no dots, slashes, or drive colons)`,
      { code: 'INVALID_BLOB_PATH' },
    );
  }
  if (WINDOWS_RESERVED_RE.test(value)) {
    throw new ValidationError(`${label} must not be a reserved filesystem device name`, {
      code: 'INVALID_BLOB_PATH',
    });
  }
  return value;
}

function assertSafeKind(kind: string): BlobKind {
  if (kind !== 'enc' && kind !== 'pre') {
    throw new ValidationError('blob kind must be "enc" or "pre"', {
      code: 'INVALID_BLOB_PATH',
    });
  }
  return kind;
}

function assertSafeExt(ext: string): string {
  if (typeof ext !== 'string' || !SAFE_EXT_RE.test(ext)) {
    throw new ValidationError('blob extension must be 1–10 lowercase alphanumeric characters', {
      code: 'INVALID_BLOB_PATH',
    });
  }
  return ext;
}

function assertSafeRevision(revision: string): string {
  if (typeof revision !== 'string' || !SAFE_REVISION_RE.test(revision)) {
    throw new ValidationError('blob revision must be 1–32 lowercase alphanumeric characters', {
      code: 'INVALID_BLOB_PATH',
    });
  }
  return revision;
}

async function renameWithWindowsRetry(fromPath: string, toPath: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(fromPath, toPath);
      return;
    } catch (err) {
      const code = isErrnoException(err) ? err.code : undefined;
      const delay = RENAME_RETRY_DELAYS_MS[attempt];
      if ((code === 'EPERM' || code === 'EBUSY') && delay !== undefined) {
        await new Promise((resolve) => setTimeout(resolve, delay));
        continue;
      }
      throw err;
    }
  }
}

function shardPrefix(offerId: string): string {
  const lower = offerId.toLowerCase();
  return lower.length >= 2 ? lower.slice(0, 2) : `${lower}_`;
}

function isErrnoException(err: unknown): err is NodeJS.ErrnoException {
  return err instanceof Error && 'code' in err;
}

/**
 * Builds the canonical POSIX relative blob path:
 * `events/<eventId>/<enc|pre>/<prefix2>/<offerId>[.<revision>].<ext>`
 */
export function buildBlobRelPath(params: BlobPathParams): string {
  const eventId = assertSafeIdentifier(params.eventId, 'eventId');
  const kind = assertSafeKind(params.kind);
  const offerId = assertSafeIdentifier(params.offerId, 'offerId');
  const ext = assertSafeExt(params.ext);
  const prefix2 = shardPrefix(offerId);
  if (params.revision !== undefined) {
    const revision = assertSafeRevision(params.revision);
    return `events/${eventId}/${kind}/${prefix2}/${offerId}.${revision}.${ext}`;
  }
  return `events/${eventId}/${kind}/${prefix2}/${offerId}.${ext}`;
}

/**
 * Builds a collision-free POSIX relative blob path with a fresh 96-bit lowercase hex revision
 * (unless `revision` is explicitly provided). Use this for `stage` and `repair` writes so a
 * rejected DB transaction never overwrites or deletes the currently committed live blob.
 */
export function buildUniqueBlobRelPath(params: BlobPathParams): string {
  return buildBlobRelPath({
    ...params,
    revision: params.revision ?? randomBytes(12).toString('hex'),
  });
}

/**
 * Content-addressed-safe sharded local blob store with strict path containment
 * and atomic temp-file-plus-rename writes.
 */
export class BlobStore {
  readonly rootDir: string;

  constructor(rootDir: string) {
    if (typeof rootDir !== 'string' || rootDir.trim().length === 0) {
      throw new ValidationError('storage rootDir must be a non-empty string', {
        code: 'INVALID_BLOB_PATH',
      });
    }
    this.rootDir = path.resolve(rootDir);
  }

  buildRelPath(params: BlobPathParams): string {
    return buildBlobRelPath(params);
  }

  buildUniqueRelPath(params: BlobPathParams): string {
    return buildUniqueBlobRelPath(params);
  }

  /**
   * Validates and resolves a canonical POSIX relative blob path under `rootDir`.
   * Rejects traversal, backslashes, NUL bytes, absolute/drive paths, and non-sharded paths.
   */
  resolveSafe(relPath: string): string {
    if (
      typeof relPath !== 'string' ||
      relPath.length === 0 ||
      relPath.includes('\0') ||
      relPath.includes('\\') ||
      relPath.startsWith('/') ||
      relPath.includes(':')
    ) {
      throw new ValidationError('Invalid blob relative path', { code: 'INVALID_BLOB_PATH' });
    }

    const segments = relPath.split('/');
    if (segments.length !== 5 || segments[0] !== 'events') {
      throw new ValidationError(
        'Blob path must match events/<eventId>/<enc|pre>/<prefix2>/<offerId>[.<revision>].<ext>',
        {
          code: 'INVALID_BLOB_PATH',
        },
      );
    }

    const [, eventId, kind, prefix2, fileName] = segments as [
      string,
      string,
      string,
      string,
      string,
    ];
    assertSafeIdentifier(eventId, 'eventId');
    assertSafeKind(kind);
    if (!SAFE_PREFIX_RE.test(prefix2)) {
      throw new ValidationError('Invalid blob shard prefix', { code: 'INVALID_BLOB_PATH' });
    }

    const fileParts = fileName.split('.');
    let offerId: string;
    let ext: string;
    if (fileParts.length === 2) {
      [offerId, ext] = fileParts as [string, string];
    } else if (fileParts.length === 3) {
      const [idPart, revPart, extPart] = fileParts as [string, string, string];
      assertSafeRevision(revPart);
      offerId = idPart;
      ext = extPart;
    } else {
      throw new ValidationError('Invalid blob filename', { code: 'INVALID_BLOB_PATH' });
    }
    assertSafeIdentifier(offerId, 'offerId');
    assertSafeExt(ext);
    if (prefix2 !== shardPrefix(offerId)) {
      throw new ValidationError('Blob shard prefix does not match offerId', {
        code: 'INVALID_BLOB_PATH',
      });
    }

    const resolved = path.resolve(this.rootDir, 'events', eventId, kind, prefix2, fileName);
    const relative = path.relative(this.rootDir, resolved);
    if (
      relative.length === 0 ||
      relative === '.' ||
      relative === '..' ||
      relative.startsWith(`..${path.sep}`) ||
      relative.startsWith('../') ||
      path.isAbsolute(relative)
    ) {
      throw new ValidationError('Resolved blob path escapes storage root', {
        code: 'INVALID_BLOB_PATH',
      });
    }

    return resolved;
  }

  /**
   * Atomically writes bytes to `relPath` via a unique sibling temp file, fsync, and rename.
   * Removes the temp file on any failure.
   */
  async writeAtomic(relPath: string, data: Uint8Array): Promise<BlobWriteResult> {
    if (!(data instanceof Uint8Array)) {
      throw new ValidationError('Blob payload must be a Uint8Array or Buffer');
    }
    const absPath = this.resolveSafe(relPath);
    const dir = path.dirname(absPath);
    await mkdir(dir, { recursive: true });

    const tmpPath = `${absPath}.tmp-${process.pid}-${randomBytes(8).toString('hex')}`;
    const sha256Hex = createHash('sha256').update(data).digest('hex');

    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      handle = await open(tmpPath, 'wx', 0o600);
      await handle.writeFile(data);
      await handle.datasync();
      await handle.close();
      handle = undefined;
      await renameWithWindowsRetry(tmpPath, absPath);
      return {
        relPath,
        bytes: data.byteLength,
        sha256Hex,
      };
    } catch (err) {
      if (handle !== undefined) {
        await handle.close().catch(() => undefined);
      }
      await unlink(tmpPath).catch(() => undefined);
      throw err;
    }
  }

  createReadStream(relPath: string, options?: BlobReadStreamOptions): ReadStream {
    const absPath = this.resolveSafe(relPath);
    return fsCreateReadStream(absPath, options);
  }

  async readBufferWithSha256(relPath: string): Promise<BlobReadResult> {
    const absPath = this.resolveSafe(relPath);
    const buffer = await readFile(absPath);
    const sha256Hex = createHash('sha256').update(buffer).digest('hex');
    return {
      buffer,
      bytes: buffer.byteLength,
      sha256Hex,
    };
  }

  async stat(relPath: string): Promise<BlobStatResult | null> {
    const absPath = this.resolveSafe(relPath);
    try {
      const info = await fsStat(absPath);
      if (!info.isFile()) {
        return null;
      }
      return {
        bytes: info.size,
        mtimeMs: info.mtimeMs,
      };
    } catch (err) {
      if (isErrnoException(err) && err.code === 'ENOENT') {
        return null;
      }
      throw err;
    }
  }

  async removeIfExists(relPath: string): Promise<boolean> {
    const absPath = this.resolveSafe(relPath);
    try {
      await unlink(absPath);
      return true;
    } catch (err) {
      if (isErrnoException(err) && err.code === 'ENOENT') {
        return false;
      }
      throw err;
    }
  }
}

export function createBlobStore(rootDir: string): BlobStore {
  return new BlobStore(rootDir);
}
