import type { FastifyInstance } from 'fastify';
import type { DatabaseHandle } from '../db/index.js';

export interface HealthRouteDeps {
  db: DatabaseHandle;
  clock: () => number;
  startedAtMs: number;
}

export async function registerHealthRoutes(
  app: FastifyInstance,
  deps: HealthRouteDeps,
): Promise<void> {
  app.get('/api/health', async () => ({
    ok: true,
    service: 'bibdrop-api',
    uptimeMs: Math.max(0, deps.clock() - deps.startedAtMs),
    schemaVersion: deps.db.schemaVersion,
  }));
}
