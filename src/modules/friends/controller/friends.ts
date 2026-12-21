import type { Request, Response } from 'express';
import { parseDto } from '../../../shared/utils/parse-dto.js';
import type { createBrowserCsrf } from '../../../shared/middleware/browser-csrf.js';
import { unauthenticated } from '../../users/service/access-token.js';
import {
  emptySocialInput,
  friendRequestId,
  friendRequestsQuery,
  publicUserRef,
  socialPaginationQuery,
  targetUserBody,
} from '../dto/friends.js';
import type { FriendsService } from '../service/friends.js';

export function socialAccess(req: Request) {
  const value = req.get('Authorization') ?? '';
  if (!/^Bearer [A-Za-z0-9_.-]{1,4096}$/.test(value)) throw unauthenticated();
  return value.slice(7);
}

export function friendsController(
  service: FriendsService,
  csrf: ReturnType<typeof createBrowserCsrf>,
) {
  const readContext = (req: Request) => ({
    ...csrf.context(req),
    csrfFamily: '',
  });
  return {
    async listFriends(req: Request, res: Response) {
      const query = parseDto(socialPaginationQuery, req.query);
      res.json(
        await service.listFriends(socialAccess(req), readContext(req), query),
      );
    },
    async removeFriend(req: Request, res: Response) {
      const context = csrf.verify(req);
      parseDto(emptySocialInput, req.query);
      const targetPublicId = parseDto(publicUserRef, req.params['publicId']);
      await service.removeFriend(socialAccess(req), context, targetPublicId);
      res.status(204).end();
    },
    async listRequests(req: Request, res: Response) {
      const query = parseDto(friendRequestsQuery, req.query);
      res.json(
        await service.listRequests(socialAccess(req), readContext(req), query),
      );
    },
    async sendRequest(req: Request, res: Response) {
      const context = csrf.verify(req);
      parseDto(emptySocialInput, req.query);
      const body = parseDto(targetUserBody, req.body);
      res
        .status(201)
        .json(
          await service.sendRequest(
            socialAccess(req),
            context,
            body.targetPublicId,
          ),
        );
    },
    async getRequest(req: Request, res: Response) {
      parseDto(emptySocialInput, req.query);
      const id = parseDto(friendRequestId, req.params['id']);
      res.json(
        await service.getRequest(socialAccess(req), readContext(req), id),
      );
    },
    async acceptRequest(req: Request, res: Response) {
      const context = csrf.verify(req);
      parseDto(emptySocialInput, req.query);
      parseDto(emptySocialInput, req.body ?? {});
      const id = parseDto(friendRequestId, req.params['id']);
      res.json(await service.acceptRequest(socialAccess(req), context, id));
    },
    async rejectRequest(req: Request, res: Response) {
      const context = csrf.verify(req);
      parseDto(emptySocialInput, req.query);
      parseDto(emptySocialInput, req.body ?? {});
      const id = parseDto(friendRequestId, req.params['id']);
      res.json(await service.rejectRequest(socialAccess(req), context, id));
    },
    async cancelRequest(req: Request, res: Response) {
      const context = csrf.verify(req);
      parseDto(emptySocialInput, req.query);
      parseDto(emptySocialInput, req.body ?? {});
      const id = parseDto(friendRequestId, req.params['id']);
      res.json(await service.cancelRequest(socialAccess(req), context, id));
    },
  };
}
