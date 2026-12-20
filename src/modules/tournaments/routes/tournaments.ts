import express from 'express';
import type { IdentityConfig } from '../../../shared/config/identity.js';
import { ApiError } from '../../../shared/errors/api-error.js';
import { createBrowserCsrf } from '../../../shared/middleware/browser-csrf.js';
import { parseDto } from '../../../shared/utils/parse-dto.js';
import type { SessionsService } from '../../users/service/sessions.js';
import type { TournamentsService } from '../service/tournaments.js';
import type { TournamentInvitationsService } from '../service/invitations.js';
import {
  tournamentsAccess,
  tournamentsController,
} from '../controller/tournaments.js';
import { invitationsController } from '../controller/invitations.js';
import { emptyTournamentInput } from '../dto/tournaments.js';

export function tournamentsRoutes(
  service: TournamentsService,
  sessions: SessionsService,
  config: IdentityConfig,
  invitations?: TournamentInvitationsService,
) {
  const router = express.Router();
  const csrf = createBrowserCsrf(config);
  const controller = tournamentsController(service, csrf);
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    next();
  });
  const mutation: express.RequestHandler = async (req, _res, next) => {
    const context = csrf.verify(req);
    await sessions.authenticate(tournamentsAccess(req), context);
    parseDto(emptyTournamentInput, req.query);
    const hasBody =
      req.headers['transfer-encoding'] !== undefined ||
      Number(req.get('Content-Length') ?? '0') > 0;
    if ((hasBody || req.get('Content-Type')) && !req.is('application/json'))
      throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Envía JSON.');
    next();
  };
  const json = express.json({ limit: '8kb' });
  router.get('/', controller.list);
  router.get('/join/:code', controller.preview);
  router.get('/spectate/:code', controller.spectator);
  router.get('/:id', controller.get);
  router.get('/:id/members', controller.members);
  router.get('/:id/removal', controller.selfRemoval);
  router.get('/:id/removal-notices/:notificationId', controller.removalNotice);
  router.get('/:id/members/:memberId/removal', controller.removal);
  router.post('/', mutation, json, controller.create);
  router.patch('/:id', mutation, json, controller.update);
  router.post('/:id/join', mutation, json, controller.join);
  router.put(
    '/:id/members/:memberId/collaborator',
    mutation,
    json,
    controller.collaborator,
  );
  router.post(
    '/:id/members/:memberId/removal',
    mutation,
    json,
    controller.remove,
  );
  router.post('/:id/transfer', mutation, json, controller.transfer);
  router.post('/:id/cancel', mutation, json, controller.cancel);
  router.post('/:id/start', mutation, json, controller.start);
  if (invitations) {
    const invController = invitationsController(invitations, csrf);
    const jsonRequired: express.RequestHandler = async (req, _res, next) => {
      const context = csrf.verify(req);
      await sessions.authenticate(tournamentsAccess(req), context);
      parseDto(emptyTournamentInput, req.query);
      if (!req.is('application/json'))
        throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Envía JSON.');
      next();
    };
    router.get(
      '/:id/invitations/eligible-friends',
      invController.listEligibleFriends,
    );
    router.get('/:id/invitations', invController.listSentForTournament);
    router.post('/:id/invitations', jsonRequired, json, invController.send);
    router.post(
      '/:id/invitations/:invitationId/revoke',
      mutation,
      json,
      invController.revoke,
    );
  }
  return router;
}
