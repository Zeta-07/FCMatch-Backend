import type { Request, Response } from 'express';
import { setTimeout as delay } from 'node:timers/promises';
import type { AdminAuthConfig } from '../../../shared/config/admin-auth.js';
import {
  ADMIN_CHALLENGE_COOKIE,
  ADMIN_CSRF_COOKIE,
  ADMIN_REFRESH_COOKIE,
  createAdminCsrf,
} from '../../../shared/middleware/admin-csrf.js';
import { readBrowserCookie } from '../../../shared/middleware/browser-csrf.js';
import { parseDto } from '../../../shared/utils/parse-dto.js';
import {
  adminChangePasswordSchema,
  adminEmptySchema,
  adminLoginSchema,
  adminReauthenticateSchema,
  adminRecoveryCodeSchema,
  adminTotpConfirmSchema,
  adminVerifyTotpSchema,
} from '../dto/admin-auth.js';
import {
  ADMIN_CHALLENGE_TTL_SECONDS,
  type AdminAuthService,
  type AdminSessionGrant,
} from '../service/admin-auth.js';
import { adminUnauthenticated } from '../service/admin-access-token.js';

export function adminAuthController(
  service: AdminAuthService,
  config: AdminAuthConfig,
  csrf: ReturnType<typeof createAdminCsrf>,
) {
  const authCookieAttributes = {
    httpOnly: true,
    secure: config.secureCookies,
    sameSite: 'strict' as const,
    path: '/api/v1/admin/auth',
  };

  const csrfCookieAttributes = {
    httpOnly: true,
    secure: config.secureCookies,
    sameSite: 'strict' as const,
    path: '/api/v1/admin',
  };

  const readRefresh = (req: Request) =>
    readBrowserCookie(req, ADMIN_REFRESH_COOKIE);

  const readChallenge = (req: Request) =>
    readBrowserCookie(req, ADMIN_CHALLENGE_COOKIE);

  const readAccess = (req: Request) => {
    const value = req.get('Authorization') ?? '';
    if (!/^Bearer [A-Za-z0-9_.-]{1,4096}$/.test(value))
      throw adminUnauthenticated();
    return value.slice(7);
  };

  function clearSessionCookies(res: Response) {
    res.clearCookie(ADMIN_REFRESH_COOKIE, authCookieAttributes);
    res.clearCookie(ADMIN_CHALLENGE_COOKIE, authCookieAttributes);
    res.clearCookie(ADMIN_CSRF_COOKIE, csrfCookieAttributes);
  }

  function clearChallengeCookie(res: Response) {
    res.clearCookie(ADMIN_CHALLENGE_COOKIE, authCookieAttributes);
  }

  function replyGrant(
    req: Request,
    res: Response,
    grant: AdminSessionGrant,
    renewCsrf = false,
  ) {
    clearChallengeCookie(res);
    res.cookie(ADMIN_REFRESH_COOKIE, grant.refreshToken, {
      ...authCookieAttributes,
      expires: new Date(grant.sessionExpiresAt),
    });
    const proof = csrf.issue(req, res, grant.family, renewCsrf);
    res.json({
      accessToken: grant.accessToken,
      tokenType: grant.tokenType,
      expiresIn: grant.expiresIn,
      sessionExpiresAt: grant.sessionExpiresAt,
      idleExpiresAt: grant.idleExpiresAt,
      recentAuthExpiresAt: grant.recentAuthExpiresAt,
      ...(grant.remainingRecoveryCodes !== undefined
        ? { remainingRecoveryCodes: grant.remainingRecoveryCodes }
        : {}),
      ...proof,
    });
  }

  return {
    async bootstrap(req: Request, res: Response) {
      const context = csrf.context(req, true);
      const binding = await service.binding(readRefresh(req), context.origin);
      res.json(csrf.issue(req, res, binding));
    },

    async login(req: Request, res: Response) {
      const input = parseDto(adminLoginSchema, req.body);
      const context = csrf.verify(req);
      const started = performance.now();
      try {
        const agent =
          [...(req.get('User-Agent') ?? 'Navegador')]
            .filter((c) => c.codePointAt(0)! >= 32)
            .slice(0, 200)
            .join('')
            .trim() || 'Navegador';
        const challenge = await service.loginStep1(
          input.email,
          input.password,
          req.ip ?? 'unknown',
          context,
          agent,
        );
        await delay(Math.max(0, 500 - (performance.now() - started)));
        res.cookie(ADMIN_CHALLENGE_COOKIE, challenge.challengeToken, {
          ...authCookieAttributes,
          maxAge: ADMIN_CHALLENGE_TTL_SECONDS * 1000,
        });
        res.json({
          mfaRequired: true,
          challengeExpiresAt: challenge.challengeExpiresAt,
          mfaMethods: challenge.mfaMethods,
        });
      } catch (error) {
        await delay(Math.max(0, 500 - (performance.now() - started)));
        throw error;
      }
    },

    async verifyTotp(req: Request, res: Response) {
      const input = parseDto(adminVerifyTotpSchema, req.body);
      const context = csrf.verify(req);
      const grant = await service.verifyTotpLogin(
        readChallenge(req),
        input.code,
        req.ip ?? 'unknown',
        context,
      );
      replyGrant(req, res, grant, true);
    },

    async verifyRecoveryCode(req: Request, res: Response) {
      const input = parseDto(adminRecoveryCodeSchema, req.body);
      const context = csrf.verify(req);
      const grant = await service.verifyRecoveryCodeLogin(
        readChallenge(req),
        input.code,
        req.ip ?? 'unknown',
        context,
      );
      replyGrant(req, res, grant, true);
    },

    async refresh(req: Request, res: Response) {
      parseDto(adminEmptySchema, req.body ?? {});
      const context = csrf.verify(req);
      const grant = await service.refresh(readRefresh(req), context);
      replyGrant(req, res, grant, false);
    },

    async session(req: Request, res: Response) {
      const context = csrf.readOnlyContext(req);
      const view = await service.getSession(readAccess(req), context);
      res.json(view);
    },

    async reauthenticate(req: Request, res: Response) {
      const input = parseDto(adminReauthenticateSchema, req.body);
      const context = csrf.verify(req);
      const result = await service.reauthenticate(
        readAccess(req),
        input.password,
        input.totpCode,
        context,
      );
      res.json(result);
    },

    async changePassword(req: Request, res: Response) {
      const input = parseDto(adminChangePasswordSchema, req.body);
      const context = csrf.verify(req);
      await service.changePassword(
        readAccess(req),
        input.currentPassword,
        input.newPassword,
        context,
      );
      clearSessionCookies(res);
      res.sendStatus(204);
    },

    async startTotpSetup(req: Request, res: Response) {
      parseDto(adminEmptySchema, req.body ?? {});
      const context = csrf.verify(req);
      const setup = await service.startTotpRotation(readAccess(req), context);
      res.json(setup);
    },

    async confirmTotpSetup(req: Request, res: Response) {
      const input = parseDto(adminTotpConfirmSchema, req.body);
      const context = csrf.verify(req);
      const result = await service.confirmTotpRotation(
        readAccess(req),
        input.code,
        context,
      );
      res.json(result);
    },

    async cancelTotpSetup(req: Request, res: Response) {
      parseDto(adminEmptySchema, req.body ?? {});
      const context = csrf.verify(req);
      await service.cancelTotpRotation(readAccess(req), context);
      res.sendStatus(204);
    },

    async regenerateRecoveryCodes(req: Request, res: Response) {
      parseDto(adminEmptySchema, req.body ?? {});
      const context = csrf.verify(req);
      const result = await service.regenerateRecoveryCodes(
        readAccess(req),
        context,
      );
      res.json(result);
    },

    async logout(req: Request, res: Response) {
      parseDto(adminEmptySchema, req.body ?? {});
      const context = csrf.verify(req);
      await service.logout(readRefresh(req), context);
      clearSessionCookies(res);
      res.sendStatus(204);
    },

    async logoutAll(req: Request, res: Response) {
      parseDto(adminEmptySchema, req.body ?? {});
      const context = csrf.verify(req);
      await service.logoutAll(readAccess(req), context);
      clearSessionCookies(res);
      res.sendStatus(204);
    },
  };
}
