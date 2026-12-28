import type { Request, Response } from 'express';
import { ApiError } from '../../../shared/errors/api-error.js';
import type { createAdminCsrf } from '../../../shared/middleware/admin-csrf.js';
import { parseDto } from '../../../shared/utils/parse-dto.js';
import { adminUuid } from '../dto/admin-queries.js';
import type { AdminMeasuresService } from '../service/admin-measures.js';
import type { AdminCasesService } from '../service/admin-cases.js';

type AdminCsrf = ReturnType<typeof createAdminCsrf>;

function bearer(req: Request): string {
  const header = req.get('Authorization') ?? '';
  const match = /^Bearer\s+(\S+)$/.exec(header);
  if (!match?.[1]) {
    throw new ApiError(
      401,
      'ADMIN_UNAUTHENTICATED',
      'Se requiere sesión administrativa vigente.',
    );
  }
  return match[1];
}

function requireUuidParam(req: Request, name = 'id'): string {
  return parseDto(adminUuid, req.params[name]);
}

function rejectQuery(req: Request) {
  if (Object.keys(req.query).length > 0) {
    throw new ApiError(
      422,
      'VALIDATION_ERROR',
      'No se admiten parámetros de consulta en este recurso.',
    );
  }
}

export function adminMeasuresController(
  measures: AdminMeasuresService,
  cases: AdminCasesService,
  csrf: AdminCsrf,
) {
  return {
    listUserMeasures: async (req: Request, res: Response) => {
      const context = csrf.readOnlyContext(req);
      const token = bearer(req);
      const userId = requireUuidParam(req, 'id');
      res.json(
        await measures.listUserMeasures(token, context, userId, req.query),
      );
    },

    getUserSuspensionImpact: async (req: Request, res: Response) => {
      const context = csrf.readOnlyContext(req);
      const token = bearer(req);
      rejectQuery(req);
      const userId = requireUuidParam(req, 'id');
      res.json(await measures.getUserSuspensionImpact(token, context, userId));
    },

    applyUserSuspension: async (req: Request, res: Response) => {
      const context = csrf.verify(req);
      const token = bearer(req);
      const userId = requireUuidParam(req, 'id');
      const result = await measures.applySuspension(
        token,
        context,
        userId,
        req.body,
        req.headers['idempotency-key'],
      );
      res.status(result.status).json(result.body);
    },

    liftUserSuspension: async (req: Request, res: Response) => {
      const context = csrf.verify(req);
      const token = bearer(req);
      const userId = requireUuidParam(req, 'id');
      const measureId = requireUuidParam(req, 'measureId');
      const result = await measures.liftSuspension(
        token,
        context,
        userId,
        measureId,
        req.body,
        req.headers['idempotency-key'],
      );
      res.status(result.status).json(result.body);
    },

    listCaseMeasures: async (req: Request, res: Response) => {
      const context = csrf.readOnlyContext(req);
      const token = bearer(req);
      const caseId = requireUuidParam(req, 'id');
      res.json(
        await measures.listCaseMeasures(
          token,
          context,
          caseId,
          req.query,
          (client, id) => cases.verifyCaseExists(client, id),
        ),
      );
    },

    hideCaseContent: async (req: Request, res: Response) => {
      const context = csrf.verify(req);
      const token = bearer(req);
      const caseId = requireUuidParam(req, 'id');
      const result = await measures.hideCaseContent(
        token,
        context,
        caseId,
        req.body,
        req.headers['idempotency-key'],
      );
      res.status(result.status).json(result.body);
    },

    restoreContentAction: async (req: Request, res: Response) => {
      const context = csrf.verify(req);
      const token = bearer(req);
      const measureId = requireUuidParam(req, 'measureId');
      const result = await measures.restoreContent(
        token,
        context,
        measureId,
        req.body,
        req.headers['idempotency-key'],
      );
      res.status(result.status).json(result.body);
    },
  };
}
