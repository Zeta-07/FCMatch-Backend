import type { Request, Response } from 'express';
import Busboy from 'busboy';
import { ApiError } from '../../../shared/errors/api-error.js';
import { parseDto } from '../../../shared/utils/parse-dto.js';
import type { createBrowserCsrf } from '../../../shared/middleware/browser-csrf.js';
import { tournamentsAccess } from '../../tournaments/controller/tournaments.js';
import { tournamentCode } from '../../tournaments/dto/tournaments.js';
import type { EvidenceImageInput } from '../../../shared/storage/evidence.js';
import type { MatchesService } from '../service/matches.js';
import {
  editReportFields,
  emptyMatchInput,
  matchDelegation,
  matchDispute,
  matchId,
  matchPage,
  matchQuery,
  matchScore,
  matchSeeding,
  matchVersion,
  reportFields,
  groupVersion,
  groupEdit,
  groupValidation,
} from '../dto/matches.js';

export function readMatchReport(
  req: Request,
): Promise<{ fields: Record<string, string>; images: EvidenceImageInput[] }> {
  if (!req.is('multipart/form-data'))
    throw new ApiError(
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      'Envía multipart/form-data.',
    );
  return new Promise((resolve, reject) => {
    let parser: ReturnType<typeof Busboy>;
    try {
      parser = Busboy({
        headers: req.headers,
        limits: {
          files: 1,
          fields: 3,
          parts: 5,
          fileSize: 5242881,
          fieldSize: 32,
          headerPairs: 20,
        },
      });
    } catch {
      reject(new ApiError(422, 'VALIDATION_ERROR', 'Formulario no válido.'));
      return;
    }
    const fields: Record<string, string> = {},
      images: EvidenceImageInput[] = [];
    let failure: ApiError | undefined,
      total = 0;
    const invalid = () => {
      failure ??= new ApiError(
        422,
        'VALIDATION_ERROR',
        'El formulario no es válido.',
      );
    };
    const large = () => {
      failure = new ApiError(
        413,
        'PAYLOAD_TOO_LARGE',
        'Las imágenes superan el límite permitido.',
      );
    };
    const count = (chunk: Buffer) => {
      total += chunk.length;
      if (total > 5242880 + 16384) {
        large();
        req.unpipe(parser);
        parser.destroy();
        req.resume();
      }
    };
    const aborted = () => {
      invalid();
      parser.destroy();
    };
    req.on('data', count);
    req.once('aborted', aborted);
    parser.on('field', (name, value, info) => {
      if (
        Object.hasOwn(fields, name) ||
        info.valueTruncated ||
        !['homeScore', 'awayScore', 'version'].includes(name)
      )
        invalid();
      fields[name] = value;
    });
    parser.on('file', (name, file, info) => {
      if (name !== 'evidence') invalid();
      const chunks: Buffer[] = [];
      file.on('limit', large);
      file.on('data', (chunk: Buffer) => chunks.push(chunk));
      file.on('error', invalid);
      file.on('end', () => {
        const body = Buffer.concat(chunks);
        if (body.length > 5242880) large();
        images.push({ body, contentType: info.mimeType });
      });
    });
    for (const event of ['filesLimit', 'fieldsLimit', 'partsLimit'] as const)
      parser.on(event, invalid);
    parser.once('error', () => {
      invalid();
    });
    parser.once('close', () => {
      req.removeListener('data', count);
      req.removeListener('aborted', aborted);
      if (failure) reject(failure);
      else if (!images.length) {
        invalid();
        reject(failure);
      } else resolve({ fields, images });
    });
    req.pipe(parser);
  });
}
export function matchesController(
  service: MatchesService,
  csrf: ReturnType<typeof createBrowserCsrf>,
) {
  const id = (req: Request) => parseDto(matchId, req.params['id']);
  const read = (req: Request) => ({ ...csrf.context(req), csrfFamily: '' });
  const noQuery = (req: Request) => parseDto(emptyMatchInput, req.query);
  return {
    async groups(req: Request, res: Response) {
      noQuery(req);
      res.json(
        await service.groups(tournamentsAccess(req), read(req), id(req)),
      );
    },
    async spectatorGroups(req: Request, res: Response) {
      noQuery(req);
      res.json(
        await service.spectatorGroups(
          parseDto(tournamentCode, req.params['code']),
        ),
      );
    },
    async drawGroups(req: Request, res: Response) {
      res.json(
        await service.drawGroups(
          tournamentsAccess(req),
          csrf.verify(req),
          id(req),
          parseDto(groupVersion, req.body).version,
        ),
      );
    },
    async editGroups(req: Request, res: Response) {
      res.json(
        await service.editGroups(
          tournamentsAccess(req),
          csrf.verify(req),
          id(req),
          parseDto(groupEdit, req.body),
        ),
      );
    },
    async validateGroupSeeding(req: Request, res: Response) {
      res.json(
        await service.validateGroupSeeding(
          tournamentsAccess(req),
          csrf.verify(req),
          id(req),
          parseDto(groupValidation, req.body),
        ),
      );
    },
    async standings(req: Request, res: Response) {
      noQuery(req);
      res.json(
        await service.standings(tournamentsAccess(req), read(req), id(req)),
      );
    },
    async schedule(req: Request, res: Response) {
      noQuery(req);
      res.json(
        await service.schedule(tournamentsAccess(req), read(req), id(req)),
      );
    },
    async spectatorStandings(req: Request, res: Response) {
      noQuery(req);
      res.json(
        await service.spectatorLeague(
          parseDto(tournamentCode, req.params['code']),
          'standings',
        ),
      );
    },
    async spectatorSchedule(req: Request, res: Response) {
      noQuery(req);
      res.json(
        await service.spectatorLeague(
          parseDto(tournamentCode, req.params['code']),
          'schedule',
        ),
      );
    },
    async bracket(req: Request, res: Response) {
      noQuery(req);
      res.json(
        await service.bracket(tournamentsAccess(req), read(req), id(req)),
      );
    },
    async list(req: Request, res: Response) {
      res.json(
        await service.list(
          tournamentsAccess(req),
          read(req),
          id(req),
          parseDto(matchQuery, req.query),
        ),
      );
    },
    async spectatorBracket(req: Request, res: Response) {
      noQuery(req);
      res.json(
        await service.spectator(parseDto(tournamentCode, req.params['code'])),
      );
    },
    async spectatorMatches(req: Request, res: Response) {
      res.json(
        await service.spectator(
          parseDto(tournamentCode, req.params['code']),
          parseDto(matchQuery, req.query),
        ),
      );
    },
    async seeding(req: Request, res: Response) {
      res.json(
        await service.seeding(
          tournamentsAccess(req),
          csrf.verify(req),
          id(req),
          parseDto(matchSeeding, req.body),
        ),
      );
    },
    async detail(req: Request, res: Response) {
      noQuery(req);
      res.json(
        await service.detail(tournamentsAccess(req), read(req), id(req)),
      );
    },
    async evidence(req: Request, res: Response) {
      noQuery(req);
      res.json(
        await service.evidence(tournamentsAccess(req), read(req), id(req)),
      );
    },
    async audit(req: Request, res: Response) {
      res.json(
        await service.audit(
          tournamentsAccess(req),
          read(req),
          id(req),
          parseDto(matchPage, req.query),
        ),
      );
    },
    async confirm(req: Request, res: Response) {
      res.json(
        await service.confirm(
          tournamentsAccess(req),
          csrf.verify(req),
          id(req),
          parseDto(matchVersion, req.body).version,
        ),
      );
    },
    async dispute(req: Request, res: Response) {
      const input = parseDto(matchDispute, req.body);
      res.json(
        await service.dispute(
          tournamentsAccess(req),
          csrf.verify(req),
          id(req),
          input.version,
          input.reason,
        ),
      );
    },
    async result(req: Request, res: Response) {
      res.json(
        await service.result(
          tournamentsAccess(req),
          csrf.verify(req),
          id(req),
          parseDto(matchScore, req.body),
        ),
      );
    },
    async resolve(req: Request, res: Response) {
      res.json(
        await service.result(
          tournamentsAccess(req),
          csrf.verify(req),
          id(req),
          parseDto(matchScore, req.body),
          true,
        ),
      );
    },
    async delegation(req: Request, res: Response) {
      res.json(
        await service.delegation(
          tournamentsAccess(req),
          csrf.verify(req),
          id(req),
          parseDto(matchDelegation, req.body).publicId,
        ),
      );
    },
    async report(req: Request, res: Response) {
      const access = tournamentsAccess(req),
        context = csrf.verify(req),
        match = id(req);
      await service.reportAccess(
        access,
        context,
        match,
        req.method === 'PATCH',
      );
      const { fields, images } = await readMatchReport(req);
      if (req.method === 'PATCH') {
        const input = parseDto(editReportFields, fields);
        res.json(
          await service.report(
            access,
            context,
            match,
            input,
            images,
            input.version,
          ),
        );
      } else
        res.json(
          await service.report(
            access,
            context,
            match,
            parseDto(reportFields, fields),
            images,
          ),
        );
    },
  };
}
