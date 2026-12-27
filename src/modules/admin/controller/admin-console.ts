import type { Request, Response } from 'express';
import { ApiError } from '../../../shared/errors/api-error.js';
import type { createAdminCsrf } from '../../../shared/middleware/admin-csrf.js';
import { parseDto } from '../../../shared/utils/parse-dto.js';
import { adminUuid } from '../dto/admin-queries.js';
import type { AdminCasesService } from '../service/admin-cases.js';
import type { AdminConsoleService } from '../service/admin-console.js';
import type { AdminNotificationsService } from '../service/admin-notifications.js';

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

export function adminConsoleController(
  consoleService: AdminConsoleService,
  casesService: AdminCasesService,
  notificationsService: AdminNotificationsService,
  csrf: AdminCsrf,
) {
  return {
    dashboard: async (req: Request, res: Response) => {
      const context = csrf.readOnlyContext(req);
      const token = bearer(req);
      rejectQuery(req);
      res.json(await consoleService.getDashboard(token, context));
    },

    systemStatus: async (req: Request, res: Response) => {
      const context = csrf.readOnlyContext(req);
      const token = bearer(req);
      rejectQuery(req);
      res.json(await consoleService.getSystemStatus(token, context));
    },

    listCases: async (req: Request, res: Response) => {
      const context = csrf.readOnlyContext(req);
      res.json(await casesService.list(bearer(req), context, req.query));
    },

    getCase: async (req: Request, res: Response) => {
      const context = csrf.readOnlyContext(req);
      const token = bearer(req);
      rejectQuery(req);
      const id = requireUuidParam(req);
      res.json(await casesService.getDetail(token, context, id));
    },

    listCaseHistory: async (req: Request, res: Response) => {
      const context = csrf.readOnlyContext(req);
      const token = bearer(req);
      const id = requireUuidParam(req);
      res.json(await casesService.listHistory(token, context, id, req.query));
    },

    startCaseReview: async (req: Request, res: Response) => {
      const context = csrf.verify(req);
      const token = bearer(req);
      const id = requireUuidParam(req);
      res.json(
        await casesService.startReview(
          token,
          context,
          id,
          req.body,
          req.get('If-Match'),
        ),
      );
    },

    closeCase: async (req: Request, res: Response) => {
      const context = csrf.verify(req);
      const token = bearer(req);
      const id = requireUuidParam(req);
      res.json(
        await casesService.closeCase(
          token,
          context,
          id,
          req.body,
          req.get('If-Match'),
        ),
      );
    },

    reopenCase: async (req: Request, res: Response) => {
      const context = csrf.verify(req);
      const token = bearer(req);
      const id = requireUuidParam(req);
      res.json(
        await casesService.reopenCase(
          token,
          context,
          id,
          req.body,
          req.get('If-Match'),
        ),
      );
    },

    listUsers: async (req: Request, res: Response) => {
      const context = csrf.readOnlyContext(req);
      res.json(await consoleService.listUsers(bearer(req), context, req.query));
    },

    getUser: async (req: Request, res: Response) => {
      const context = csrf.readOnlyContext(req);
      const token = bearer(req);
      rejectQuery(req);
      const id = requireUuidParam(req);
      res.json(await consoleService.getUserDetail(token, context, id));
    },

    listUserReports: async (req: Request, res: Response) => {
      const context = csrf.readOnlyContext(req);
      const token = bearer(req);
      const id = requireUuidParam(req);
      res.json(
        await casesService.listForUser(
          token,
          context,
          id,
          req.query,
          (client, uid) => consoleService.verifyUserExists(client, uid),
        ),
      );
    },

    listUserTournaments: async (req: Request, res: Response) => {
      const context = csrf.readOnlyContext(req);
      const token = bearer(req);
      const id = requireUuidParam(req);
      res.json(
        await consoleService.listUserTournaments(token, context, id, req.query),
      );
    },

    listTournaments: async (req: Request, res: Response) => {
      const context = csrf.readOnlyContext(req);
      res.json(
        await consoleService.listTournaments(bearer(req), context, req.query),
      );
    },

    getTournament: async (req: Request, res: Response) => {
      const context = csrf.readOnlyContext(req);
      const token = bearer(req);
      rejectQuery(req);
      const id = requireUuidParam(req);
      res.json(await consoleService.getTournamentDetail(token, context, id));
    },

    listTournamentMembers: async (req: Request, res: Response) => {
      const context = csrf.readOnlyContext(req);
      const token = bearer(req);
      const id = requireUuidParam(req);
      res.json(
        await consoleService.listTournamentMembers(
          token,
          context,
          id,
          req.query,
        ),
      );
    },

    listTournamentMatches: async (req: Request, res: Response) => {
      const context = csrf.readOnlyContext(req);
      const token = bearer(req);
      const id = requireUuidParam(req);
      res.json(
        await consoleService.listTournamentMatches(
          token,
          context,
          id,
          req.query,
        ),
      );
    },

    listTournamentReports: async (req: Request, res: Response) => {
      const context = csrf.readOnlyContext(req);
      const token = bearer(req);
      const id = requireUuidParam(req);
      res.json(
        await casesService.listForTournament(
          token,
          context,
          id,
          req.query,
          (client, tid) => consoleService.verifyTournamentExists(client, tid),
        ),
      );
    },

    listMatches: async (req: Request, res: Response) => {
      const context = csrf.readOnlyContext(req);
      res.json(
        await consoleService.listMatches(bearer(req), context, req.query),
      );
    },

    getMatch: async (req: Request, res: Response) => {
      const context = csrf.readOnlyContext(req);
      const token = bearer(req);
      rejectQuery(req);
      const id = requireUuidParam(req);
      res.json(await consoleService.getMatchDetail(token, context, id));
    },

    listAudit: async (req: Request, res: Response) => {
      const context = csrf.readOnlyContext(req);
      res.json(
        await consoleService.listAuditEvents(bearer(req), context, req.query),
      );
    },

    getAudit: async (req: Request, res: Response) => {
      const context = csrf.readOnlyContext(req);
      const token = bearer(req);
      rejectQuery(req);
      const id = requireUuidParam(req);
      res.json(await consoleService.getAuditEvent(token, context, id));
    },

    listNotifications: async (req: Request, res: Response) => {
      const context = csrf.readOnlyContext(req);
      res.json(
        await notificationsService.list(bearer(req), context, req.query),
      );
    },

    unreadCount: async (req: Request, res: Response) => {
      const context = csrf.readOnlyContext(req);
      const token = bearer(req);
      rejectQuery(req);
      res.json(await notificationsService.unreadCount(token, context));
    },

    markNotificationRead: async (req: Request, res: Response) => {
      const context = csrf.verify(req);
      const token = bearer(req);
      const id = requireUuidParam(req);
      res.json(await notificationsService.markRead(token, context, id));
    },

    markAllNotificationsRead: async (req: Request, res: Response) => {
      const context = csrf.verify(req);
      res.json(
        await notificationsService.markAllRead(bearer(req), context, req.body),
      );
    },
  };
}
