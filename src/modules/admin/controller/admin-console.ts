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
      rejectQuery(req);
      const context = csrf.readOnlyContext(req);
      res.json(await consoleService.getDashboard(bearer(req), context));
    },

    systemStatus: async (req: Request, res: Response) => {
      rejectQuery(req);
      const context = csrf.readOnlyContext(req);
      res.json(await consoleService.getSystemStatus(bearer(req), context));
    },

    listCases: async (req: Request, res: Response) => {
      const context = csrf.readOnlyContext(req);
      res.json(await casesService.list(bearer(req), context, req.query));
    },

    getCase: async (req: Request, res: Response) => {
      rejectQuery(req);
      const id = requireUuidParam(req);
      const context = csrf.readOnlyContext(req);
      res.json(await casesService.getDetail(bearer(req), context, id));
    },

    listCaseHistory: async (req: Request, res: Response) => {
      const id = requireUuidParam(req);
      const context = csrf.readOnlyContext(req);
      res.json(
        await casesService.listHistory(bearer(req), context, id, req.query),
      );
    },

    startCaseReview: async (req: Request, res: Response) => {
      const id = requireUuidParam(req);
      const context = csrf.verify(req);
      res.json(
        await casesService.startReview(
          bearer(req),
          context,
          id,
          req.body,
          req.get('If-Match'),
        ),
      );
    },

    closeCase: async (req: Request, res: Response) => {
      const id = requireUuidParam(req);
      const context = csrf.verify(req);
      res.json(
        await casesService.closeCase(
          bearer(req),
          context,
          id,
          req.body,
          req.get('If-Match'),
        ),
      );
    },

    reopenCase: async (req: Request, res: Response) => {
      const id = requireUuidParam(req);
      const context = csrf.verify(req);
      res.json(
        await casesService.reopenCase(
          bearer(req),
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
      rejectQuery(req);
      const id = requireUuidParam(req);
      const context = csrf.readOnlyContext(req);
      res.json(await consoleService.getUserDetail(bearer(req), context, id));
    },

    listUserReports: async (req: Request, res: Response) => {
      const id = requireUuidParam(req);
      const context = csrf.readOnlyContext(req);
      res.json(
        await casesService.listForUser(
          bearer(req),
          context,
          id,
          req.query,
          (client, uid) => consoleService.verifyUserExists(client, uid),
        ),
      );
    },

    listUserTournaments: async (req: Request, res: Response) => {
      const id = requireUuidParam(req);
      const context = csrf.readOnlyContext(req);
      res.json(
        await consoleService.listUserTournaments(
          bearer(req),
          context,
          id,
          req.query,
        ),
      );
    },

    listTournaments: async (req: Request, res: Response) => {
      const context = csrf.readOnlyContext(req);
      res.json(
        await consoleService.listTournaments(bearer(req), context, req.query),
      );
    },

    getTournament: async (req: Request, res: Response) => {
      rejectQuery(req);
      const id = requireUuidParam(req);
      const context = csrf.readOnlyContext(req);
      res.json(
        await consoleService.getTournamentDetail(bearer(req), context, id),
      );
    },

    listTournamentMembers: async (req: Request, res: Response) => {
      const id = requireUuidParam(req);
      const context = csrf.readOnlyContext(req);
      res.json(
        await consoleService.listTournamentMembers(
          bearer(req),
          context,
          id,
          req.query,
        ),
      );
    },

    listTournamentMatches: async (req: Request, res: Response) => {
      const id = requireUuidParam(req);
      const context = csrf.readOnlyContext(req);
      res.json(
        await consoleService.listTournamentMatches(
          bearer(req),
          context,
          id,
          req.query,
        ),
      );
    },

    listTournamentReports: async (req: Request, res: Response) => {
      const id = requireUuidParam(req);
      const context = csrf.readOnlyContext(req);
      res.json(
        await casesService.listForTournament(
          bearer(req),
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
      rejectQuery(req);
      const id = requireUuidParam(req);
      const context = csrf.readOnlyContext(req);
      res.json(await consoleService.getMatchDetail(bearer(req), context, id));
    },

    listAudit: async (req: Request, res: Response) => {
      const context = csrf.readOnlyContext(req);
      res.json(
        await consoleService.listAuditEvents(bearer(req), context, req.query),
      );
    },

    getAudit: async (req: Request, res: Response) => {
      rejectQuery(req);
      const id = requireUuidParam(req);
      const context = csrf.readOnlyContext(req);
      res.json(await consoleService.getAuditEvent(bearer(req), context, id));
    },

    listNotifications: async (req: Request, res: Response) => {
      const context = csrf.readOnlyContext(req);
      res.json(
        await notificationsService.list(bearer(req), context, req.query),
      );
    },

    unreadCount: async (req: Request, res: Response) => {
      rejectQuery(req);
      const context = csrf.readOnlyContext(req);
      res.json(await notificationsService.unreadCount(bearer(req), context));
    },

    markNotificationRead: async (req: Request, res: Response) => {
      const id = requireUuidParam(req);
      const context = csrf.verify(req);
      res.json(await notificationsService.markRead(bearer(req), context, id));
    },

    markAllNotificationsRead: async (req: Request, res: Response) => {
      const context = csrf.verify(req);
      res.json(
        await notificationsService.markAllRead(bearer(req), context, req.body),
      );
    },
  };
}
