import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { BibDropRepository, openDatabase } from './db/index.js';
import { FiberRpcClient } from './fiber/index.js';
import { createDefaultLogger } from './routes/helpers.js';
import { BlobStore } from './storage/blob-store.js';

export { createApp } from './app.js';
export type {
  BibDropApp,
  CreateAppOptions,
  CreateAppRateLimitOverrides,
  RateLimitOverride,
} from './app.js';
export { ClaimDispatcher } from './claims/dispatcher.js';
export type { ClaimDispatcherOptions, ClaimDispatcherStats } from './claims/dispatcher.js';
export { ClaimEventBus } from './claims/events.js';
export type { ClaimEventListener } from './claims/events.js';
export {
  decryptClaimPhoto,
  decryptOfferBlobWithPreimage,
  verifySettledClaimBlob,
} from './claims/decrypt.js';
export type {
  DecryptClaimPhotoDeps,
  DecryptOfferBlobParams,
  DecryptedClaimPhoto,
} from './claims/decrypt.js';
export { ClaimReconciler, isPaymentNotFoundError } from './reconcile/reconciler.js';
export type {
  ClaimReconcilerOptions,
  ReconcileClaimResult,
  ReconcilerStats,
} from './reconcile/reconciler.js';
export * from './config.js';
export * from './db/index.js';
export * from './storage/blob-store.js';
export * from './security/index.js';

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (typeof entry !== 'string' || entry.length === 0) {
    return false;
  }
  return path.resolve(entry) === path.resolve(fileURLToPath(import.meta.url));
}

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createDefaultLogger(config.logLevel);
  const db = openDatabase(config.databasePath);
  const repo = new BibDropRepository(db);
  const blobStore = new BlobStore(config.storageDir);
  const fiberClient = new FiberRpcClient({
    url: config.sponsorFiberRpcUrl,
    timeoutMs: config.fiberRpcTimeoutMs,
  });

  const server = await createApp({
    config,
    db,
    repo,
    blobStore,
    fiberClient,
    logger,
    startBackground: true,
  });

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info('Shutting down Sponsor API', { signal });
    try {
      await server.close();
    } catch (err) {
      logger.error('Error while closing Sponsor API server', { err });
    } finally {
      db.close();
    }
    process.exit(0);
  };

  process.once('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.once('SIGTERM', () => {
    void shutdown('SIGTERM');
  });

  try {
    await server.app.listen({ host: config.host, port: config.port });
    logger.info('BibDrop Sponsor API listening', {
      host: config.host,
      port: config.port,
      network: config.fiberNetwork,
      currency: config.fiberCurrency,
      schemaVersion: db.schemaVersion,
    });
  } catch (err) {
    logger.error('Failed to start BibDrop Sponsor API', { err });
    await server.close().catch(() => undefined);
    db.close();
    process.exit(1);
  }
}

if (isMainModule()) {
  void main();
}
