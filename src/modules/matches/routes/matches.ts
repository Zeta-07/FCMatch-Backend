import express from 'express';
import { rateLimit } from 'express-rate-limit';
import type { IdentityConfig } from '../../../shared/config/identity.js';
import { ApiError } from '../../../shared/errors/api-error.js';
import { createBrowserCsrf } from '../../../shared/middleware/browser-csrf.js';
import { parseDto } from '../../../shared/utils/parse-dto.js';
import { tournamentsAccess } from '../../tournaments/controller/tournaments.js';
import type { SessionsService } from '../../users/service/sessions.js';
import { matchesController } from '../controller/matches.js';
import { emptyMatchInput } from '../dto/matches.js';
import type { MatchesService } from '../service/matches.js';

export function matchesRoutes(
  service: MatchesService,
  sessions: SessionsService,
  config: IdentityConfig,
) {
  const router = express.Router(),
    csrf = createBrowserCsrf(config),
    controller = matchesController(service, csrf);
  const mutation: express.RequestHandler = async (req, _res, next) => {
    const context = csrf.verify(req);
    await sessions.authenticate(tournamentsAccess(req), context);
    parseDto(emptyMatchInput, req.query);
    next();
  };
  const json: express.RequestHandler = (req, res, next) => {
    if (!req.is('application/json'))
      throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Envía JSON.');
    express.json({ limit: '8kb' })(req, res, next);
  };
  let uploads = 0;
  const upload: express.RequestHandler = async (req, res) => {
    if (uploads >= 4)
      throw new ApiError(503, 'UPLOAD_BUSY', 'Inténtalo más tarde.');
    uploads++;
    // Desconectar el socket no termina el trabajo ni devuelve su cupo.
    try {
      await controller.report(req, res);
    } finally {
      uploads--;
    }
  };
  const limited = rateLimit({
    windowMs: 900000,
    limit: 30,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_req, res) =>
      res
        .status(429)
        .set('Retry-After', '900')
        .json({
          error: {
            code: 'RATE_LIMITED',
            message: 'Demasiadas solicitudes. Inténtalo más tarde.',
            details: [],
          },
        }),
  });
  router.get(
    '/tournaments/spectate/:code/bracket',
    controller.spectatorBracket,
  );
  router.get(
    '/tournaments/spectate/:code/matches',
    controller.spectatorMatches,
  );
  router.get('/tournaments/:id/bracket', controller.bracket);
  router.get('/tournaments/:id/groups', controller.groups);
  router.get('/tournaments/spectate/:code/groups', controller.spectatorGroups);
  router.post(
    '/tournaments/:id/groups/draw',
    mutation,
    json,
    controller.drawGroups,
  );
  router.put('/tournaments/:id/groups', mutation, json, controller.editGroups);
  router.post(
    '/tournaments/:id/groups/validate-seeding',
    mutation,
    json,
    controller.validateGroupSeeding,
  );
  router.get('/tournaments/:id/standings', controller.standings);
  router.get('/tournaments/:id/schedule', controller.schedule);
  router.get(
    '/tournaments/spectate/:code/standings',
    controller.spectatorStandings,
  );
  router.get(
    '/tournaments/spectate/:code/schedule',
    controller.spectatorSchedule,
  );
  router.get('/tournaments/:id/matches', controller.list);
  router.put('/tournaments/:id/seeding', mutation, json, controller.seeding);
  router.get('/matches/:id', controller.detail);
  router.get('/matches/:id/evidence', controller.evidence);
  router.get('/matches/:id/audit', controller.audit);
  router.post('/matches/:id/report', limited, mutation, upload);
  router.patch('/matches/:id/report', limited, mutation, upload);
  router.post('/matches/:id/confirm', mutation, json, controller.confirm);
  router.post('/matches/:id/dispute', mutation, json, controller.dispute);
  router.post('/matches/:id/resolve', mutation, json, controller.resolve);
  router.put('/matches/:id/result', mutation, json, controller.result);
  router.post('/matches/:id/delegation', mutation, json, controller.delegation);
  return router;
}
