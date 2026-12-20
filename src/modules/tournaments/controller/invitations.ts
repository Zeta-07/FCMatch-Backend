import type { Request, Response } from 'express';
import { parseDto } from '../../../shared/utils/parse-dto.js';
import type { createBrowserCsrf } from '../../../shared/middleware/browser-csrf.js';
import { tournamentsAccess } from './tournaments.js';
import { tournamentId } from '../dto/tournaments.js';
import {
  eligibleFriendsQuery,
  emptyInvitationInput,
  invitationId,
  invitationsQuery,
  sendInvitationBody,
} from '../dto/invitations.js';
import type { TournamentInvitationsService } from '../service/invitations.js';

export function invitationsController(
  service: TournamentInvitationsService,
  csrf: ReturnType<typeof createBrowserCsrf>,
) {
  const readContext = (req: Request) => ({
    ...csrf.context(req),
    csrfFamily: '',
  });
  return {
    async listReceived(req: Request, res: Response) {
      const query = parseDto(invitationsQuery, req.query);
      res.json(
        await service.listReceived(
          tournamentsAccess(req),
          readContext(req),
          query,
        ),
      );
    },
    async getInvitation(req: Request, res: Response) {
      parseDto(emptyInvitationInput, req.query);
      const id = parseDto(invitationId, req.params['id']);
      res.json(
        await service.getInvitation(
          tournamentsAccess(req),
          readContext(req),
          id,
        ),
      );
    },
    async accept(req: Request, res: Response) {
      const context = csrf.verify(req);
      parseDto(emptyInvitationInput, req.query);
      parseDto(emptyInvitationInput, req.body ?? {});
      const id = parseDto(invitationId, req.params['id']);
      res.json(
        await service.acceptInvitation(tournamentsAccess(req), context, id),
      );
    },
    async reject(req: Request, res: Response) {
      const context = csrf.verify(req);
      parseDto(emptyInvitationInput, req.query);
      parseDto(emptyInvitationInput, req.body ?? {});
      const id = parseDto(invitationId, req.params['id']);
      res.json(
        await service.rejectInvitation(tournamentsAccess(req), context, id),
      );
    },
    async listSentForTournament(req: Request, res: Response) {
      const id = parseDto(tournamentId, req.params['id']);
      const query = parseDto(invitationsQuery, req.query);
      res.json(
        await service.listSentForTournament(
          tournamentsAccess(req),
          readContext(req),
          id,
          query,
        ),
      );
    },
    async listEligibleFriends(req: Request, res: Response) {
      const id = parseDto(tournamentId, req.params['id']);
      const query = parseDto(eligibleFriendsQuery, req.query);
      res.json(
        await service.listEligibleFriends(
          tournamentsAccess(req),
          readContext(req),
          id,
          query,
        ),
      );
    },
    async send(req: Request, res: Response) {
      const context = csrf.verify(req);
      parseDto(emptyInvitationInput, req.query);
      const id = parseDto(tournamentId, req.params['id']);
      const body = parseDto(sendInvitationBody, req.body);
      res
        .status(201)
        .json(
          await service.sendInvitation(
            tournamentsAccess(req),
            context,
            id,
            body.targetPublicId,
          ),
        );
    },
    async revoke(req: Request, res: Response) {
      const context = csrf.verify(req);
      parseDto(emptyInvitationInput, req.query);
      parseDto(emptyInvitationInput, req.body ?? {});
      const id = parseDto(tournamentId, req.params['id']);
      const invId = parseDto(invitationId, req.params['invitationId']);
      res.json(
        await service.revokeInvitation(
          tournamentsAccess(req),
          context,
          id,
          invId,
        ),
      );
    },
  };
}
