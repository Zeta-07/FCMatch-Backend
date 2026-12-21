import type { Request, Response } from 'express';
import { parseDto } from '../../../shared/utils/parse-dto.js';
import type { createBrowserCsrf } from '../../../shared/middleware/browser-csrf.js';
import {
  emptySocialInput,
  publicUserRef,
  socialPaginationQuery,
  targetUserBody,
} from '../../friends/dto/friends.js';
import { socialAccess } from '../../friends/controller/friends.js';
import { createSafetyReportBody } from '../dto/safety.js';
import type { SafetyService } from '../service/safety.js';

export function safetyController(
  service: SafetyService,
  csrf: ReturnType<typeof createBrowserCsrf>,
) {
  const readContext = (req: Request) => ({
    ...csrf.context(req),
    csrfFamily: '',
  });
  return {
    async listBlocks(req: Request, res: Response) {
      const query = parseDto(socialPaginationQuery, req.query);
      res.json(
        await service.listBlocks(socialAccess(req), readContext(req), query),
      );
    },
    async blockUser(req: Request, res: Response) {
      const context = csrf.verify(req);
      parseDto(emptySocialInput, req.query);
      const body = parseDto(targetUserBody, req.body);
      res
        .status(201)
        .json(
          await service.blockUser(
            socialAccess(req),
            context,
            body.targetPublicId,
          ),
        );
    },
    async unblockUser(req: Request, res: Response) {
      const context = csrf.verify(req);
      parseDto(emptySocialInput, req.query);
      const targetPublicId = parseDto(publicUserRef, req.params['publicId']);
      await service.unblockUser(socialAccess(req), context, targetPublicId);
      res.status(204).end();
    },
    async createReport(req: Request, res: Response) {
      const context = csrf.verify(req);
      parseDto(emptySocialInput, req.query);
      const body = parseDto(createSafetyReportBody, req.body);
      res
        .status(201)
        .json(await service.createReport(socialAccess(req), context, body));
    },
  };
}
