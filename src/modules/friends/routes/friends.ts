import express from 'express';
import type { IdentityConfig } from '../../../shared/config/identity.js';
import { ApiError } from '../../../shared/errors/api-error.js';
import { createBrowserCsrf } from '../../../shared/middleware/browser-csrf.js';
import { parseDto } from '../../../shared/utils/parse-dto.js';
import type { SessionsService } from '../../users/service/sessions.js';
import { emptySocialInput } from '../dto/friends.js';
import { friendsController, socialAccess } from '../controller/friends.js';
import type { FriendsService } from '../service/friends.js';

export function friendsRoutes(
  service: FriendsService,
  sessions: SessionsService,
  config: IdentityConfig,
) {
  const router = express.Router();
  const csrf = createBrowserCsrf(config);
  const controller = friendsController(service, csrf);

  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    next();
  });

  const mutation =
    (requireBody: boolean): express.RequestHandler =>
    async (req, _res, next) => {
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

  const json = express.json({ limit: '4kb' });

  router.get('/', controller.listFriends);
  router.get('/requests', controller.listRequests);
  router.post('/requests', mutation(true), json, controller.sendRequest);
  router.get('/requests/:id', controller.getRequest);
  router.post(
    '/requests/:id/accept',
    mutation(false),
    json,
    controller.acceptRequest,
  );
  router.post(
    '/requests/:id/reject',
    mutation(false),
    json,
    controller.rejectRequest,
  );
  router.post(
    '/requests/:id/cancel',
    mutation(false),
    json,
    controller.cancelRequest,
  );
  router.delete('/:publicId', mutation(false), controller.removeFriend);

  return router;
}
