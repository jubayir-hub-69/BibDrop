import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FiberRpcClient } from '@bibdrop/api/fiber';
import { createLogger } from '@bibdrop/shared';
import type { FastifyInstance } from 'fastify';
import { type LoadSellerConfigOptions, type SellerConfig, loadSellerConfig } from './config.js';
import { createGalleryServer } from './gallery-server.js';
import { SponsorStageClient } from './stage-client.js';
import { SellerStore } from './store.js';

export * from './config.js';
export * from './store.js';
export * from './stage-client.js';
export * from './pack.js';
export * from './gallery-server.js';

export interface StartedGalleryServer {
  app: FastifyInstance;
  config: SellerConfig;
  store: SellerStore;
  address: string;
  stop: () => Promise<void>;
  waitUntilClosed: Promise<void>;
}

/**
 * Starts the standalone stoppable seller gallery server and attaches graceful SIGINT/SIGTERM handlers.
 */
export async function startGalleryServer(
  options?: LoadSellerConfigOptions & { installSignalHandlers?: boolean },
): Promise<StartedGalleryServer> {
  const config = loadSellerConfig(options);
  const logger = createLogger({ service: 'bibdrop-seller-gallery' });
  const store = new SellerStore({ dataDir: config.dataDir, dbPath: config.dbPath });
  const fiberClient =
    config.fiberRpcBearerToken !== undefined
      ? new FiberRpcClient({
          url: config.fiberRpcUrl,
          timeoutMs: config.fiberRpcTimeoutMs,
          bearerToken: config.fiberRpcBearerToken,
        })
      : new FiberRpcClient({
          url: config.fiberRpcUrl,
          timeoutMs: config.fiberRpcTimeoutMs,
        });
  const stageClient = new SponsorStageClient({
    baseUrl: config.sponsorApiUrl,
    apiKey: config.stagingApiKey,
  });

  const app = await createGalleryServer({
    config,
    store,
    fiberClient,
    stageClient,
    logger,
    closeStoreOnClose: true,
  });

  let address: string;
  try {
    address = await app.listen({ host: config.host, port: config.port });
  } catch (err) {
    await app.close().catch(() => {});
    store.close();
    throw err;
  }

  let resolveClosed!: () => void;
  const waitUntilClosed = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });

  let closingPromise: Promise<void> | null = null;
  const stop = (): Promise<void> => {
    if (closingPromise !== null) {
      return closingPromise;
    }
    closingPromise = (async () => {
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
      logger.info('Stopping seller gallery server');
      try {
        await app.close();
      } finally {
        store.close();
        resolveClosed();
      }
    })();
    return closingPromise;
  };

  const onSignal = (signal: NodeJS.Signals): void => {
    logger.info('Received shutdown signal', { signal });
    void stop();
  };

  if (options?.installSignalHandlers !== false) {
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);
  }

  logger.info('Seller gallery server listening', {
    address,
    fiberRpcUrl: fiberClient.endpoint,
    sponsorApiUrl: stageClient.baseUrl,
    currency: config.currency,
  });

  return { app, config, store, address, stop, waitUntilClosed };
}

const isMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  startGalleryServer().catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`Failed to start seller gallery server: ${msg}`);
    process.exitCode = 1;
  });
}
