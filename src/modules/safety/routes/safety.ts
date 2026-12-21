import express from 'express';
import type { IdentityConfig } from '../../../shared/config/identity.js';
import { ApiError } from '../../../shared/errors/api-error.js';
import { createBrowserCsrf } from '../../../shared/middleware/browser-csrf.js';
import { parseDto } from '../../../shared/utils/parse-dto.js';
import type { SessionsService } from '../../users/service/sessions.js';
import { emptySocialInput } from '../../friends/dto/friends.js';
import { socialAccess } from '../../friends/controller/friends.js';
import { safetyController } from '../controller/safety.js';
import type { SafetyService } from '../service/safety.js';

function createMutationGuard(
  sessions: SessionsService,
  csrf: ReturnType<typeof createBrowserCsrf>,
  requireBody: boolean,
): express.RequestHandler {
  return async (req, _res, next) => {
    const context = csrf.verify(req);
    await sessions.authenticate(socialAccess(req), context);
    parseDto(emptySocialInput, req.query);
    const hasBody =
      req.headers['transfer-encoding'] !== undefined ||
      Number(req.get('Content-Length') ?? '0') > 0;
    if (requireBody && !req.is('application/json')) {
      throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Envía JSON.');
    }
    if (
      !requireBody &&
      (hasBody || req.get('Content-Type')) &&
      !req.is('application/json')
    ) {
      throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Envía JSON.');
    }
    next();
  };
}

export function blocksRoutes(
  service: SafetyService,
  sessions: SessionsService,
  config: IdentityConfig,
) {
  const router = express.Router();
  const csrf = createBrowserCsrf(config);
  const controller = safetyController(service, csrf);
  const json = express.json({ limit: '4kb' });

  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    next();
  });

  router.get('/', controller.listBlocks);
  router.post(
    '/',
    createMutationGuard(sessions, csrf, true),
    json,
    controller.blockUser,
  );
  router.delete(
    '/:publicId',
    createMutationGuard(sessions, csrf, false),
    controller.unblockUser,
  );
  return router;
}

export function reportsRoutes(
  service: SafetyService,
  sessions: SessionsService,
  config: IdentityConfig,
) {
  const router = express.Router();
  const csrf = createBrowserCsrf(config);
  const controller = safetyController(service, csrf);
  const json = express.json({ limit: '8kb' });

  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    next();
  });

  router.post(
    '/',
    createMutationGuard(sessions, csrf, true),
    json,
    controller.createReport,
  );
  return router;
}
