import express from 'express';
import type { IdentityConfig } from '../../../shared/config/identity.js';
import { ApiError } from '../../../shared/errors/api-error.js';
import { createBrowserCsrf } from '../../../shared/middleware/browser-csrf.js';
import type { SessionsService } from '../../users/service/sessions.js';
import { parseDto } from '../../../shared/utils/parse-dto.js';
import { emptyNotificationInput } from '../dto/notifications.js';
import {
  notificationsAccess,
  notificationsController,
} from '../controller/notifications.js';
import type { NotificationsService } from '../service/notifications.js';

export function notificationsRoutes(
  service: NotificationsService,
  sessions: SessionsService,
  config: IdentityConfig,
) {
  const router = express.Router();
  const csrf = createBrowserCsrf(config);
  const controller = notificationsController(service, csrf);
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    next();
  });
  const mutation: express.RequestHandler = async (req, _res, next) => {
    const context = csrf.verify(req);
    await sessions.authenticate(notificationsAccess(req), context);
    parseDto(emptyNotificationInput, req.query);
    const hasBody =
      req.headers['transfer-encoding'] !== undefined ||
      Number(req.get('Content-Length') ?? '0') > 0;
    if ((hasBody || req.get('Content-Type')) && !req.is('application/json'))
      throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Envía JSON.');
    next();
  };
  const json = express.json({ limit: '1kb' });
  router.get('/', controller.list);
  router.get('/unread-count', controller.unreadCount);
  router.patch('/:id/read', mutation, json, controller.markRead);
  router.post('/read-all', mutation, json, controller.markAllRead);
  router.delete('/read', mutation, json, controller.deleteRead);
  return router;
}
