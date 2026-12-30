import type { Request, Response } from 'express';
import { ApiError } from '../../../shared/errors/api-error.js';
import type { createAdminCsrf } from '../../../shared/middleware/admin-csrf.js';
import type { AdminEvidenceService } from '../service/admin-evidence.js';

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

function stringParam(req: Request, name: string): string {
  const value = req.params[name];
  return typeof value === 'string' ? value : '';
}

export function adminEvidenceController(
  evidenceService: AdminEvidenceService,
  csrf: AdminCsrf,
) {
  return {
    listEvidences: async (req: Request, res: Response) => {
      const context = csrf.readOnlyContext(req);
      const token = bearer(req);
      res.json(
        await evidenceService.listEvidences(
          token,
          context,
          stringParam(req, 'id'),
          req.query,
        ),
      );
    },

    issueAccess: async (req: Request, res: Response) => {
      const context = csrf.verify(req);
      const token = bearer(req);
      const result = await evidenceService.issueAccess(
        token,
        context,
        stringParam(req, 'id'),
        stringParam(req, 'evidenceId'),
        req.body !== undefined,
      );
      if (result.cspOrigin) {
        res.set(
          'Content-Security-Policy',
          `default-src 'none'; img-src ${result.cspOrigin}; style-src 'none'; script-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`,
        );
      }
      res.set('Cache-Control', 'no-store');
      res.set('Referrer-Policy', 'no-referrer');
      res.json({
        url: result.url,
        expiresAt: result.expiresAt,
        ttlSeconds: result.ttlSeconds,
      });
    },
  };
}
