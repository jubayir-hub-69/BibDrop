import type { CookieSerializeOptions } from '@fastify/cookie';
import type { ApiConfig } from '../config.js';

export const PASS_SESSION_COOKIE = 'bibdrop_pass_session';
export const ADMIN_SESSION_COOKIE = 'bibdrop_admin_session';

export type CookiePolicyConfig = Pick<ApiConfig, 'publicAppUrl'>;

export function isHttpsPublicUrl(publicAppUrl: string): boolean {
  try {
    return new URL(publicAppUrl).protocol === 'https:';
  } catch {
    return false;
  }
}

export function buildCookieOptions(
  config: CookiePolicyConfig,
  maxAgeMs: number,
): CookieSerializeOptions {
  const maxAgeSeconds = Number.isFinite(maxAgeMs) ? Math.max(0, Math.floor(maxAgeMs / 1000)) : 0;
  return {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: isHttpsPublicUrl(config.publicAppUrl),
    maxAge: maxAgeSeconds,
  };
}

export function buildClearCookieOptions(config: CookiePolicyConfig): CookieSerializeOptions {
  return buildCookieOptions(config, 0);
}
