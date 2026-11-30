import type { Request, Response } from 'express';
import { parseDto } from '../../../shared/utils/parse-dto.js';
import { unauthenticated } from '../../users/service/access-token.js';
import type { createBrowserCsrf } from '../../../shared/middleware/browser-csrf.js';
import {
  emptyNotificationInput,
  notificationId,
  notificationsQuery,
} from '../dto/notifications.js';
import type { NotificationsService } from '../service/notifications.js';

export function notificationsAccess(req: Request) {
  const value = req.get('Authorization') ?? '';
  if (!/^Bearer [A-Za-z0-9_.-]{1,4096}$/.test(value)) throw unauthenticated();
  return value.slice(7);
}
export function notificationsController(
  service: NotificationsService,
  csrf: ReturnType<typeof createBrowserCsrf>,
) {
  const readContext = (req: Request) => ({
    ...csrf.context(req),
    csrfFamily: '',
  });
  const mutationInput = (req: Request) => {
    parseDto(emptyNotificationInput, req.query);
    parseDto(emptyNotificationInput, req.body ?? {});
  };
  return {
    async list(req: Request, res: Response) {
      const input = parseDto(notificationsQuery, req.query);
      res.json(
        await service.list(notificationsAccess(req), readContext(req), input),
      );
    },
    async unreadCount(req: Request, res: Response) {
      parseDto(emptyNotificationInput, req.query);
      res.json(
        await service.unreadCount(notificationsAccess(req), readContext(req)),
      );
    },
    async markRead(req: Request, res: Response) {
      const context = csrf.verify(req);
      mutationInput(req);
      res.json(
        await service.markRead(
          notificationsAccess(req),
          context,
          parseDto(notificationId, req.params['id']),
        ),
      );
    },
    async markAllRead(req: Request, res: Response) {
      const context = csrf.verify(req);
      mutationInput(req);
      res.json(await service.markAllRead(notificationsAccess(req), context));
    },
    async deleteRead(req: Request, res: Response) {
      const context = csrf.verify(req);
      mutationInput(req);
      res.json(await service.deleteRead(notificationsAccess(req), context));
    },
  };
}
