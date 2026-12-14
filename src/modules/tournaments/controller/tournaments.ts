import type { Request, Response } from 'express';
import type { createBrowserCsrf } from '../../../shared/middleware/browser-csrf.js';
import { parseDto } from '../../../shared/utils/parse-dto.js';
import { unauthenticated } from '../../users/service/access-token.js';
import type { TournamentsService } from '../service/tournaments.js';
import {
  emptyTournamentInput,
  tournamentCode,
  tournamentCollaborator,
  tournamentConfiguration,
  tournamentConfirmation,
  tournamentId,
  tournamentJoin,
  tournamentPage,
  tournamentRemoval,
  tournamentTransfer,
  tournamentUpdate,
} from '../dto/tournaments.js';

export function tournamentsAccess(req: Request) {
  const value = req.get('Authorization') ?? '';
  if (!/^Bearer [A-Za-z0-9_.-]{1,4096}$/.test(value)) throw unauthenticated();
  return value.slice(7);
}

export function tournamentsController(
  service: TournamentsService,
  csrf: ReturnType<typeof createBrowserCsrf>,
) {
  const id = (req: Request) => parseDto(tournamentId, req.params['id']);
  const member = (req: Request) =>
    parseDto(tournamentId, req.params['memberId']);
  const readContext = (req: Request) => ({
    ...csrf.context(req),
    csrfFamily: '',
  });
  const noQuery = (req: Request) => parseDto(emptyTournamentInput, req.query);
  return {
    async list(req: Request, res: Response) {
      res.json(
        await service.list(
          tournamentsAccess(req),
          readContext(req),
          parseDto(tournamentPage, req.query),
        ),
      );
    },
    async create(req: Request, res: Response) {
      noQuery(req);
      res
        .status(201)
        .json(
          await service.create(
            tournamentsAccess(req),
            csrf.verify(req),
            parseDto(tournamentConfiguration, req.body ?? {}),
          ),
        );
    },
    async preview(req: Request, res: Response) {
      noQuery(req);
      res.json(
        await service.preview(parseDto(tournamentCode, req.params['code'])),
      );
    },
    async spectator(req: Request, res: Response) {
      noQuery(req);
      res.json(
        await service.spectator(parseDto(tournamentCode, req.params['code'])),
      );
    },
    async get(req: Request, res: Response) {
      noQuery(req);
      res.json(
        await service.get(tournamentsAccess(req), readContext(req), id(req)),
      );
    },
    async members(req: Request, res: Response) {
      res.json(
        await service.members(
          tournamentsAccess(req),
          readContext(req),
          id(req),
          parseDto(tournamentPage, req.query),
        ),
      );
    },
    async selfRemoval(req: Request, res: Response) {
      noQuery(req);
      res.json(
        await service.selfRemoval(
          tournamentsAccess(req),
          readContext(req),
          id(req),
        ),
      );
    },
    async removalNotice(req: Request, res: Response) {
      noQuery(req);
      res.json(
        await service.removalNotice(
          tournamentsAccess(req),
          readContext(req),
          id(req),
          parseDto(tournamentId, req.params['notificationId']),
        ),
      );
    },
    async removal(req: Request, res: Response) {
      noQuery(req);
      res.json(
        await service.removal(
          tournamentsAccess(req),
          readContext(req),
          id(req),
          member(req),
        ),
      );
    },
    async update(req: Request, res: Response) {
      noQuery(req);
      res.json(
        await service.update(
          tournamentsAccess(req),
          csrf.verify(req),
          id(req),
          parseDto(tournamentUpdate, req.body),
        ),
      );
    },
    async join(req: Request, res: Response) {
      noQuery(req);
      res.json(
        await service.join(
          tournamentsAccess(req),
          csrf.verify(req),
          id(req),
          parseDto(tournamentJoin, req.body),
        ),
      );
    },
    async collaborator(req: Request, res: Response) {
      noQuery(req);
      res.json(
        await service.collaborator(
          tournamentsAccess(req),
          csrf.verify(req),
          id(req),
          member(req),
          parseDto(tournamentCollaborator, req.body),
        ),
      );
    },
    async remove(req: Request, res: Response) {
      noQuery(req);
      res.json(
        await service.remove(
          tournamentsAccess(req),
          csrf.verify(req),
          id(req),
          member(req),
          parseDto(tournamentRemoval, req.body),
        ),
      );
    },
    async transfer(req: Request, res: Response) {
      noQuery(req);
      res.json(
        await service.transfer(
          tournamentsAccess(req),
          csrf.verify(req),
          id(req),
          parseDto(tournamentTransfer, req.body),
        ),
      );
    },
    async cancel(req: Request, res: Response) {
      noQuery(req);
      res.json(
        await service.cancel(
          tournamentsAccess(req),
          csrf.verify(req),
          id(req),
          parseDto(tournamentConfirmation, req.body),
        ),
      );
    },
    async start(req: Request, res: Response) {
      noQuery(req);
      parseDto(emptyTournamentInput, req.body ?? {});
      res.json(
        await service.start(tournamentsAccess(req), csrf.verify(req), id(req)),
      );
    },
  };
}
