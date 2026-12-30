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
import type { AdminCasesService } from '../service/admin-cases.js';
import type { AdminConsoleService } from '../service/admin-console.js';
import type { AdminNotificationsService } from '../service/admin-notifications.js';
import type { AdminMeasuresService } from '../service/admin-measures.js';
import type { AdminEvidenceService } from '../service/admin-evidence.js';
import { adminConsoleController } from '../controller/admin-console.js';
import { adminMeasuresController } from '../controller/admin-measures.js';
import { adminEvidenceController } from '../controller/admin-evidence.js';

export function adminConsoleRoutes(
  authService: AdminAuthService,
  consoleService: AdminConsoleService,
  casesService: AdminCasesService,
  notificationsService: AdminNotificationsService,
  config: AdminAuthConfig,
  measuresService?: AdminMeasuresService,
  evidenceService?: AdminEvidenceService,
) {
  const router = express.Router();
  const csrf = createAdminCsrf(config);
  const controller = adminConsoleController(
    consoleService,
    casesService,
    notificationsService,
    csrf,
  );
  const measuresController = measuresService
    ? adminMeasuresController(measuresService, casesService, csrf)
    : undefined;
  const evidenceController = evidenceService
    ? adminEvidenceController(evidenceService, csrf)
    : undefined;

  const mutationGuard =
    (allowEmpty: boolean) =>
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
      const rawRefresh = readBrowserCookie(req, ADMIN_REFRESH_COOKIE);
      if (rawRefresh) {
        const binding = await authService.binding(rawRefresh, context.origin);
        if (binding && binding !== context.csrfFamily) {
          throw new ApiError(
            403,
            'CSRF_INVALID',
            'La protección de la solicitud no es válida.',
          );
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

  const jsonMutation = [mutationGuard(false), express.json({ limit: '16kb' })];
  const emptyMutation = [mutationGuard(true), express.json({ limit: '8kb' })];

  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    next();
  });

  // Tablero y diagnóstico de sistema (solo lectura)
  router.get('/dashboard', controller.dashboard);
  router.get('/system', controller.systemStatus);

  // Expedientes RF-08C (lectura y transiciones controladas)
  router.get('/reports', controller.listCases);
  router.get('/reports/:id', controller.getCase);
  router.get('/reports/:id/history', controller.listCaseHistory);
  router.post(
    '/reports/:id/start-review',
    ...jsonMutation,
    controller.startCaseReview,
  );
  router.post('/reports/:id/close', ...jsonMutation, controller.closeCase);
  router.post('/reports/:id/reopen', ...jsonMutation, controller.reopenCase);

  // Supervisión de usuarios (estrictamente solo lectura, sin correo)
  router.get('/users', controller.listUsers);
  router.get('/users/:id', controller.getUser);
  router.get('/users/:id/reports', controller.listUserReports);
  router.get('/users/:id/tournaments', controller.listUserTournaments);

  // Supervisión de torneos y partidos (estrictamente solo lectura)
  router.get('/tournaments', controller.listTournaments);
  router.get('/tournaments/:id', controller.getTournament);
  router.get('/tournaments/:id/members', controller.listTournamentMembers);
  router.get('/tournaments/:id/matches', controller.listTournamentMatches);
  router.get('/tournaments/:id/reports', controller.listTournamentReports);
  router.get('/matches', controller.listMatches);
  router.get('/matches/:id', controller.getMatch);

  // Auditoría administrativa (solo lectura, cursor HMAC)
  router.get('/audit', controller.listAudit);
  router.get('/audit/:id', controller.getAudit);

  // Avisos administrativos privados
  router.get('/notifications', controller.listNotifications);
  router.get('/notifications/unread-count', controller.unreadCount);
  router.patch(
    '/notifications/:id/read',
    ...emptyMutation,
    controller.markNotificationRead,
  );
  router.post(
    '/notifications/read-all',
    ...jsonMutation,
    controller.markAllNotificationsRead,
  );

  // Etapa 3: medidas de cuenta y moderación de contenido por versión exacta
  if (measuresController) {
    router.get('/users/:id/measures', measuresController.listUserMeasures);
    router.get(
      '/users/:id/suspension-impact',
      measuresController.getUserSuspensionImpact,
    );
    router.post(
      '/users/:id/suspensions',
      ...jsonMutation,
      measuresController.applyUserSuspension,
    );
    router.post(
      '/users/:id/suspensions/:measureId/lift',
      ...jsonMutation,
      measuresController.liftUserSuspension,
    );
    router.get('/reports/:id/measures', measuresController.listCaseMeasures);
    router.post(
      '/reports/:id/content-actions',
      ...jsonMutation,
      measuresController.hideCaseContent,
    );
    router.post(
      '/content-actions/:measureId/restore',
      ...jsonMutation,
      measuresController.restoreContentAction,
    );
  }

  const evidenceAccessLimit = rateLimit({
    windowMs: 60_000,
    limit: 30,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_req, res) =>
      res
        .status(429)
        .set('Retry-After', '60')
        .json({
          error: {
            code: 'RATE_LIMITED',
            message: 'Demasiadas solicitudes. Inténtalo más tarde.',
            details: [],
          },
        }),
  });

  // Etapa 4: evidencia retenida (metadatos y acceso auditado GET de corta duración)
  if (evidenceController) {
    router.get('/reports/:id/evidences', evidenceController.listEvidences);
    router.post(
      '/reports/:id/evidences/:evidenceId/access',
      evidenceAccessLimit,
      ...emptyMutation,
      evidenceController.issueAccess,
    );
  }

  return router;
}
