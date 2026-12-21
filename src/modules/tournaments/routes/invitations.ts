import express from 'express';
import type { IdentityConfig } from '../../../shared/config/identity.js';
import { ApiError } from '../../../shared/errors/api-error.js';
import { createBrowserCsrf } from '../../../shared/middleware/browser-csrf.js';
import { parseDto } from '../../../shared/utils/parse-dto.js';
import type { SessionsService } from '../../users/service/sessions.js';
import { emptyInvitationInput } from '../dto/invitations.js';
import { tournamentsAccess } from '../controller/tournaments.js';
import { invitationsController } from '../controller/invitations.js';
import type { TournamentInvitationsService } from '../service/invitations.js';

export function invitationsRoutes(
  service: TournamentInvitationsService,
  sessions: SessionsService,
  config: IdentityConfig,
) {
  const router = express.Router();
  const csrf = createBrowserCsrf(config);
  const controller = invitationsController(service, csrf);

  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    next();
  });

  const mutation: express.RequestHandler = async (req, _res, next) => {
    const context = csrf.verify(req);
    await sessions.authenticate(tournamentsAccess(req), context);
    parseDto(emptyInvitationInput, req.query);
    const hasBody =
      req.headers['transfer-encoding'] !== undefined ||
      Number(req.get('Content-Length') ?? '0') > 0;
    if ((hasBody || req.get('Content-Type')) && !req.is('application/json')) {
      throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Envía JSON.');
    }
    next();
  };

  const json = express.json({ limit: '4kb' });

  router.get('/', controller.listReceived);
  router.get('/:id', controller.getInvitation);
  router.post('/:id/accept', mutation, json, controller.accept);
  router.post('/:id/reject', mutation, json, controller.reject);

  return router;
}
