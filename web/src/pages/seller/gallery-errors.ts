import { isApiClientError } from '../../api/http';

const PROXY_OFFLINE_STATUSES = new Set([500, 502, 503, 504]);

/**
 * Returns true when an error indicates the stoppable Seller Gallery server (`:4020`)
 * is offline or unreachable — covering both direct transport failures (`networkError`)
 * and Vite/reverse-proxy 500/502/503/504 non-JSON responses (`code === 'SERVER_ERROR'`).
 * Real 5xx responses from `seller/src/gallery-server.ts` always carry explicit JSON
 * error codes such as `INTERNAL_ERROR`, `FIBER_RPC_ERROR`, or `FIBER_UNAVAILABLE`.
 */
export function isGalleryOfflineError(err: unknown): boolean {
  if (!isApiClientError(err)) {
    return false;
  }
  if (err.networkError) {
    return true;
  }
  return err.code === 'SERVER_ERROR' && PROXY_OFFLINE_STATUSES.has(err.status);
}
