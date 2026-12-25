import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Request, Response } from 'express';
import type { AdminAuthConfig } from '../config/admin-auth.js';
import { ApiError } from '../errors/api-error.js';
import { readBrowserCookie } from './browser-csrf.js';
import type { AdminBrowserContext } from '../types/admin-browser-context.js';

export const ADMIN_CSRF_COOKIE = 'fcmatch_admin_csrf';
export const ADMIN_REFRESH_COOKIE = 'fcmatch_admin_refresh';
export const ADMIN_CHALLENGE_COOKIE = 'fcmatch_admin_challenge';
export const ADMIN_CSRF_TTL_MS = 3_600_000;
const ADMIN_CSRF_MIN_REMAINING_MS = 360_000; // > 5 min MFA challenge TTL

const equal = (a: string, b: string) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function createAdminCsrf(
  config: AdminAuthConfig,
  now = () => Date.now(),
) {
  const mac = (purpose: string, origin: string, value: string) =>
    createHmac('sha256', config.csrfSecret)
      .update(`admin\0${purpose}\0${origin}\0${value}`)
      .digest('base64url');

  function context(req: Request, bootstrap = false) {
    let origin = req.get('Origin');
    if (
      !origin &&
      bootstrap &&
      req.get('Sec-Fetch-Site') === 'same-origin' &&
      config.apiOrigin === config.adminOrigin
    ) {
      origin = config.adminOrigin;
    }
    if (origin !== config.adminOrigin)
      throw new ApiError(403, 'ORIGIN_NOT_ALLOWED', 'Origen no permitido.');
    return {
      origin,
      client: 'admin_web' as const,
      csrfName: ADMIN_CSRF_COOKIE,
      refreshName: ADMIN_REFRESH_COOKIE,
      challengeName: ADMIN_CHALLENGE_COOKIE,
    };
  }

  function valid(value: string, origin: string) {
    if (
      !/^\d{13}\.[A-Za-z0-9_-]{43}\.(-|[a-f0-9-]{36})\.v1\.[A-Za-z0-9_-]{43}$/.test(
        value,
      )
    )
      return false;
    const [expires, nonce, binding, version, signature] = value.split('.') as [
      string,
      string,
      string,
      string,
      string,
    ];
    return (
      Number(expires) > now() &&
      Number(expires) <= now() + ADMIN_CSRF_TTL_MS &&
      equal(
        signature,
        mac('context', origin, `${expires}.${nonce}.${binding}.${version}`),
      )
    );
  }

  function issue(req: Request, res: Response, binding = '', renew = false) {
    const { origin, csrfName } = context(req, true);
    let cookie = readBrowserCookie(req, csrfName);
    if (
      renew ||
      !valid(cookie, origin) ||
      Number(cookie.split('.')[0]) <= now() + ADMIN_CSRF_MIN_REMAINING_MS ||
      cookie.split('.')[2] !== (binding || '-')
    ) {
      const payload = `${now() + ADMIN_CSRF_TTL_MS}.${randomBytes(32).toString('base64url')}.${binding || '-'}.v1`;
      cookie = `${payload}.${mac('context', origin, payload)}`;
      res.cookie(csrfName, cookie, {
        httpOnly: true,
        secure: config.secureCookies,
        sameSite: 'strict',
        path: '/api/v1/admin',
        maxAge: ADMIN_CSRF_TTL_MS,
      });
    }
    return {
      csrfToken: mac('proof', origin, cookie),
      csrfExpiresAt: new Date(Number(cookie.split('.')[0])).toISOString(),
    };
  }

  function verify(req: Request): AdminBrowserContext {
    const { origin, csrfName } = context(req, false);
    const cookie = readBrowserCookie(req, csrfName);
    const proof = req.get('X-CSRF-Token') ?? '';
    if (
      !valid(cookie, origin) ||
      !/^[A-Za-z0-9_-]{43}$/.test(proof) ||
      !equal(proof, mac('proof', origin, cookie))
    ) {
      throw new ApiError(
        403,
        'CSRF_INVALID',
        'La protección de la solicitud no es válida.',
      );
    }
    const parts = cookie.split('.');
    const rawNonce = parts[1]!;
    const rawBinding = parts[2]!;
    return {
      origin,
      client: 'admin_web',
      csrfFamily: rawBinding === '-' ? '' : rawBinding,
      csrfNonce: rawNonce,
    };
  }

  function readOnlyContext(req: Request): AdminBrowserContext {
    // Allow Sec-Fetch-Site: same-origin fallback when API and AdminWeb share origin
    // (browsers omit Origin on same-origin GET requests).
    const { origin } = context(req, true);
    return {
      origin,
      client: 'admin_web',
      csrfFamily: '',
      csrfNonce: '',
    };
  }

  return {
    context,
    issue,
    verify,
    readOnlyContext,
  };
}
