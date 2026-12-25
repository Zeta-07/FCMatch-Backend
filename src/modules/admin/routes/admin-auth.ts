import express from 'express';
import { rateLimit } from 'express-rate-limit';
import type { AdminAuthConfig } from '../../../shared/config/admin-auth.js';
import {
  ADMIN_REFRESH_COOKIE,
  createAdminCsrf,
} from '../../../shared/middleware/admin-csrf.js';
import { readBrowserCookie } from '../../../shared/middleware/browser-csrf.js';
import { ApiError } from '../../../shared/errors/api-error.js';
import type { AdminAuthService } from '../service/admin-auth.js';
import { adminAuthController } from '../controller/admin-auth.js';

export function adminAuthRoutes(
  service: AdminAuthService,
  config: AdminAuthConfig,
) {
  const router = express.Router();
  const csrf = createAdminCsrf(config);
  const controller = adminAuthController(service, config, csrf);

  const guard =
    (allowEmpty: boolean, requireBindingCheck = true) =>
    async (
      req: express.Request,
      _res: express.Response,
      next: express.NextFunction,
    ) => {
      const context = csrf.verify(req);
      if (Object.keys(req.query).length) {
        throw new ApiError(
          422,
          'VALIDATION_ERROR',
          'No se admiten parámetros en esta solicitud.',
        );
      }
      if (requireBindingCheck) {
        const rawRefresh = readBrowserCookie(req, ADMIN_REFRESH_COOKIE);
        if (rawRefresh) {
          const binding = await service.binding(rawRefresh, context.origin);
          if (binding && binding !== context.csrfFamily) {
            throw new ApiError(
              403,
              'CSRF_INVALID',
              'La protección de la solicitud no es válida.',
            );
          }
        }
      }
      if (
        !req.is('application/json') &&
        !(
          allowEmpty &&
          !req.get('Content-Type') &&
          !req.get('Transfer-Encoding') &&
          (!req.get('Content-Length') || req.get('Content-Length') === '0')
        )
      ) {
        throw new ApiError(
          415,
          'UNSUPPORTED_MEDIA_TYPE',
          'Se requiere contenido JSON.',
        );
      }
      next();
    };

  const limit = (max: number, windowMs = 900_000) =>
    rateLimit({
      windowMs,
      limit: max,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      handler: (_req, res) =>
        res
          .status(429)
          .set('Retry-After', String(Math.ceil(windowMs / 1000)))
          .json({
            error: {
              code: 'RATE_LIMITED',
              message: 'Demasiadas solicitudes. Inténtalo más tarde.',
              details: [],
            },
          }),
    });

  const jsonMutation = [guard(false), express.json({ limit: '8kb' })];
  const emptyMutation = [guard(true), express.json({ limit: '8kb' })];

  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    next();
  });

  router.get('/csrf', controller.bootstrap);
  router.get('/session', controller.session);

  router.post(
    '/login',
    limit(20, 900_000),
    guard(false, false),
    express.json({ limit: '8kb' }),
    controller.login,
  );
  router.post(
    '/verify-totp',
    limit(25, 900_000),
    guard(false, false),
    express.json({ limit: '8kb' }),
    controller.verifyTotp,
  );
  router.post(
    '/recovery-code',
    limit(15, 1_800_000),
    guard(false, false),
    express.json({ limit: '8kb' }),
    controller.verifyRecoveryCode,
  );
  router.post(
    '/refresh',
    limit(30, 900_000),
    ...emptyMutation,
    controller.refresh,
  );
  router.post(
    '/reauthenticate',
    limit(15, 900_000),
    ...jsonMutation,
    controller.reauthenticate,
  );
  router.post(
    '/change-password',
    limit(10, 900_000),
    ...jsonMutation,
    controller.changePassword,
  );
  router.post(
    '/totp/setup/start',
    limit(10, 900_000),
    ...emptyMutation,
    controller.startTotpSetup,
  );
  router.post(
    '/totp/setup/confirm',
    limit(15, 900_000),
    ...jsonMutation,
    controller.confirmTotpSetup,
  );
  router.post(
    '/totp/setup/cancel',
    limit(15, 900_000),
    ...emptyMutation,
    controller.cancelTotpSetup,
  );
  router.post(
    '/recovery-codes/regenerate',
    limit(10, 900_000),
    ...emptyMutation,
    controller.regenerateRecoveryCodes,
  );
  router.post('/logout', ...emptyMutation, controller.logout);
  router.post('/logout-all', ...emptyMutation, controller.logoutAll);

  return router;
}
