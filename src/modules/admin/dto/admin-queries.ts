import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { ApiError } from '../../../shared/errors/api-error.js';

export const ADMIN_MAX_PAGE = 500;
export const ADMIN_DEFAULT_LIMIT = 20;
export const ADMIN_SUBLIST_DEFAULT_LIMIT = 10;
export const ADMIN_MAX_LIMIT = 50;
export const ADMIN_MAX_DATE_RANGE_DAYS = 366;
const MAX_DATE_RANGE_MS = ADMIN_MAX_DATE_RANGE_DAYS * 86_400_000;

export const adminUuid = z.uuid({
  message: 'El identificador proporcionado no es válido.',
});

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

const trimmedQueryString = z
  .string()
  .transform((value) => value.trim())
  .refine(
    (value) => value.length <= 80 && !hasControlChars(value),
    'La búsqueda debe tener como máximo 80 caracteres válidos.',
  )
  .transform((value) => (value.length === 0 ? undefined : value));

const isoDateTimeQuery = z
  .string()
  .datetime({
    offset: true,
    message: 'La fecha debe usar formato ISO 8601 UTC.',
  })
  .transform((value) => new Date(value))
  .refine((date) => !Number.isNaN(date.getTime()), 'Fecha inválida.');

const intParam = (min: number, max: number, label: string) =>
  z
    .union([z.number(), z.string()])
    .transform((value) => {
      if (typeof value === 'number') return value;
      if (!/^\d+$/.test(value.trim())) return Number.NaN;
      return Number.parseInt(value.trim(), 10);
    })
    .refine(
      (value) => Number.isInteger(value) && value >= min && value <= max,
      `${label} debe ser un entero entre ${min} y ${max}.`,
    );

const cursorParam = z
  .string()
  .min(1, 'El cursor no es válido.')
  .max(2048, 'El cursor no es válido.');

function refinePaginationAndDates(
  data: {
    page?: number | undefined;
    cursor?: string | undefined;
    from?: Date | undefined;
    to?: Date | undefined;
  },
  ctx: z.RefinementCtx,
) {
  if (data.page !== undefined && data.cursor !== undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['cursor'],
      message:
        'No se pueden combinar los parámetros page y cursor en la misma consulta.',
    });
  }
  if (data.from && data.to) {
    if (data.from.getTime() >= data.to.getTime()) {
      ctx.addIssue({
        code: 'custom',
        path: ['to'],
        message: 'La fecha final debe ser posterior a la fecha inicial.',
      });
    } else if (data.to.getTime() - data.from.getTime() > MAX_DATE_RANGE_MS) {
      ctx.addIssue({
        code: 'custom',
        path: ['to'],
        message: `El rango máximo permitido es de ${ADMIN_MAX_DATE_RANGE_DAYS} días.`,
      });
    }
  }
}

export const listAdminCasesQuery = z
  .strictObject({
    page: intParam(1, ADMIN_MAX_PAGE, 'La página').optional(),
    limit: intParam(1, ADMIN_MAX_LIMIT, 'El límite').optional(),
    cursor: cursorParam.optional(),
    q: trimmedQueryString.optional(),
    status: z
      .enum(['all', 'open', 'received', 'in_review', 'closed'])
      .default('all'),
    category: z
      .enum([
        'harassment_discrimination_threats',
        'sexual_or_child_safety',
        'impersonation_or_privacy',
        'violence_or_offensive',
        'spam_or_other',
      ])
      .optional(),
    targetType: z
      .enum([
        'user',
        'profile',
        'avatar',
        'tournament_name',
        'tournament_description',
        'match_evidence',
      ])
      .optional(),
    from: isoDateTimeQuery.optional(),
    to: isoDateTimeQuery.optional(),
    sortBy: z.enum(['createdAt', 'lastTransitionAt']).default('createdAt'),
    sortDir: z.enum(['asc', 'desc']).default('desc'),
  })
  .superRefine(refinePaginationAndDates);

export const listAdminCaseHistoryQuery = z.strictObject({
  limit: intParam(1, ADMIN_MAX_LIMIT, 'El límite').optional(),
  cursor: cursorParam.optional(),
});

export const listAdminCaseEvidencesQuery = z
  .strictObject({
    page: intParam(1, ADMIN_MAX_PAGE, 'La página').optional(),
    limit: intParam(1, ADMIN_MAX_LIMIT, 'El límite').optional(),
    cursor: cursorParam.optional(),
    state: z
      .enum([
        'all',
        'pending',
        'available',
        'not_retained',
        'purge_pending',
        'purged',
        'unavailable',
      ])
      .default('all'),
    kind: z.enum(['all', 'avatar', 'match_evidence']).default('all'),
    sortDir: z.enum(['asc', 'desc']).default('desc'),
  })
  .superRefine(refinePaginationAndDates);

const reasonField = z
  .string()
  .transform((value) => value.trim())
  .refine(
    (value) =>
      value.length >= 10 && value.length <= 500 && !hasControlChars(value),
    'El motivo debe tener entre 10 y 500 caracteres válidos.',
  );

export const startAdminCaseReviewBody = z.strictObject({
  expectedVersion: z.number().int().min(1),
});

export const closeAdminCaseBody = z
  .strictObject({
    expectedVersion: z.number().int().min(1),
    outcome: z.enum(['no_action', 'insufficient_evidence', 'measure_applied']),
    reason: reasonField,
    linkedMeasureId: adminUuid.optional(),
  })
  .superRefine((data, ctx) => {
    if (data.outcome === 'measure_applied' && !data.linkedMeasureId) {
      ctx.addIssue({
        code: 'custom',
        path: ['linkedMeasureId'],
        message:
          'Debes indicar la medida registrada vinculada cuando el resultado es Medida aplicada.',
      });
    }
    if (data.outcome !== 'measure_applied' && data.linkedMeasureId) {
      ctx.addIssue({
        code: 'custom',
        path: ['linkedMeasureId'],
        message:
          'Solo puedes vincular una medida al cerrar con resultado Medida aplicada.',
      });
    }
  });

export const reopenAdminCaseBody = z.strictObject({
  expectedVersion: z.number().int().min(1),
  reason: reasonField,
});

export const listAdminUsersQuery = z
  .strictObject({
    page: intParam(1, ADMIN_MAX_PAGE, 'La página').optional(),
    limit: intParam(1, ADMIN_MAX_LIMIT, 'El límite').optional(),
    cursor: cursorParam.optional(),
    q: trimmedQueryString.optional(),
    accountStatus: z
      .enum([
        'all',
        'active',
        'email_unverified',
        'restricted',
        'full_block',
        'suspended',
      ])
      .default('all'),
    sortBy: z.enum(['createdAt', 'username']).default('createdAt'),
    sortDir: z.enum(['asc', 'desc']).default('desc'),
  })
  .superRefine((data, ctx) => {
    refinePaginationAndDates(data, ctx);
    if (data.q && data.q.length < 2) {
      ctx.addIssue({
        code: 'custom',
        path: ['q'],
        message: 'La búsqueda de usuarios requiere al menos 2 caracteres.',
      });
    }
  });

export const listAdminRelatedReportsQuery = z
  .strictObject({
    page: intParam(1, ADMIN_MAX_PAGE, 'La página').optional(),
    limit: intParam(1, ADMIN_MAX_LIMIT, 'El límite').optional(),
    cursor: cursorParam.optional(),
    status: z
      .enum(['all', 'open', 'received', 'in_review', 'closed'])
      .default('all'),
  })
  .superRefine(refinePaginationAndDates);

export const listAdminUserTournamentsQuery = z
  .strictObject({
    page: intParam(1, ADMIN_MAX_PAGE, 'La página').optional(),
    limit: intParam(1, ADMIN_MAX_LIMIT, 'El límite').optional(),
    cursor: cursorParam.optional(),
    status: z
      .enum(['all', 'draft', 'open', 'in_progress', 'finished', 'cancelled'])
      .default('all'),
  })
  .superRefine(refinePaginationAndDates);

export const listAdminTournamentsQuery = z
  .strictObject({
    page: intParam(1, ADMIN_MAX_PAGE, 'La página').optional(),
    limit: intParam(1, ADMIN_MAX_LIMIT, 'El límite').optional(),
    cursor: cursorParam.optional(),
    q: trimmedQueryString.optional(),
    status: z
      .enum(['all', 'draft', 'open', 'in_progress', 'finished', 'cancelled'])
      .default('all'),
    format: z
      .enum(['all', 'league', 'knockout', 'groups', 'unassigned'])
      .default('all'),
    sortBy: z.enum(['updatedAt', 'createdAt', 'name']).default('updatedAt'),
    sortDir: z.enum(['asc', 'desc']).default('desc'),
  })
  .superRefine(refinePaginationAndDates);

export const listAdminTournamentMembersQuery = z
  .strictObject({
    page: intParam(1, ADMIN_MAX_PAGE, 'La página').optional(),
    limit: intParam(1, ADMIN_MAX_LIMIT, 'El límite').optional(),
    cursor: cursorParam.optional(),
    participationStatus: z
      .enum([
        'all',
        'active',
        'withdrawn',
        'expelled',
        'disqualified',
        'none',
        'unknown',
      ])
      .default('all'),
  })
  .superRefine(refinePaginationAndDates);

export const listAdminTournamentMatchesQuery = z
  .strictObject({
    page: intParam(1, ADMIN_MAX_PAGE, 'La página').optional(),
    limit: intParam(1, ADMIN_MAX_LIMIT, 'El límite').optional(),
    cursor: cursorParam.optional(),
    status: z
      .enum([
        'all',
        'blocked',
        'pending',
        'reported',
        'confirmed',
        'disputed',
        'cancelled',
        'wo',
      ])
      .default('all'),
    phase: z.enum(['all', 'regular', 'knockout']).default('all'),
    round: intParam(1, 19, 'La jornada o ronda').optional(),
  })
  .superRefine(refinePaginationAndDates);

export function validateTournamentMatchPhaseRound(
  format: 'league' | 'knockout' | 'groups' | null,
  phase: 'all' | 'regular' | 'knockout',
  round: number | undefined,
): void {
  if (round === undefined) return;
  if (format === 'league' || format === 'groups') {
    if (phase === 'all') {
      throw new ApiError(
        422,
        'VALIDATION_ERROR',
        'Debes seleccionar la fase (regular o eliminatorias) antes de filtrar por jornada o ronda.',
      );
    }
    if (format === 'league') {
      if (phase === 'regular' && round > 19) {
        throw new ApiError(
          422,
          'VALIDATION_ERROR',
          'La fase regular de liga admite jornadas entre 1 y 19.',
        );
      }
      if (phase === 'knockout' && round > 3) {
        throw new ApiError(
          422,
          'VALIDATION_ERROR',
          'Las eliminatorias de liga admiten rondas entre 1 y 3.',
        );
      }
      return;
    }
    if (phase === 'regular' && round > 3) {
      throw new ApiError(
        422,
        'VALIDATION_ERROR',
        'La fase de grupos admite jornadas entre 1 y 3.',
      );
    }
    if (phase === 'knockout' && round > 4) {
      throw new ApiError(
        422,
        'VALIDATION_ERROR',
        'Las eliminatorias de grupos admiten rondas entre 1 y 4.',
      );
    }
    return;
  }
  if (format === 'knockout') {
    if (phase === 'regular') {
      throw new ApiError(
        422,
        'VALIDATION_ERROR',
        'Un torneo de eliminación directa no tiene fase regular.',
      );
    }
    if (round > 6) {
      throw new ApiError(
        422,
        'VALIDATION_ERROR',
        'La eliminación directa admite rondas entre 1 y 6.',
      );
    }
  }
}

export const listAdminMatchesQuery = z
  .strictObject({
    page: intParam(1, ADMIN_MAX_PAGE, 'La página').optional(),
    limit: intParam(1, ADMIN_MAX_LIMIT, 'El límite').optional(),
    cursor: cursorParam.optional(),
    status: z
      .enum([
        'all',
        'blocked',
        'pending',
        'reported',
        'confirmed',
        'disputed',
        'cancelled',
        'wo',
      ])
      .default('disputed'),
    tournamentId: adminUuid.optional(),
    q: trimmedQueryString.optional(),
    sortDir: z.enum(['asc', 'desc']).default('desc'),
  })
  .superRefine(refinePaginationAndDates);

export const listAdminAuditQuery = z
  .strictObject({
    limit: intParam(1, ADMIN_MAX_LIMIT, 'El límite').optional(),
    cursor: cursorParam.optional(),
    q: trimmedQueryString.optional(),
    action: z
      .string()
      .trim()
      .regex(/^[a-z0-9_]{3,80}$/, 'Acción de auditoría no válida.')
      .optional(),
    outcome: z.enum(['all', 'success', 'failure', 'denied']).default('all'),
    resourceType: z
      .string()
      .trim()
      .regex(/^[a-z0-9_]{2,60}$/, 'Tipo de recurso no válido.')
      .optional(),
    from: isoDateTimeQuery.optional(),
    to: isoDateTimeQuery.optional(),
  })
  .superRefine(refinePaginationAndDates);

export const listAdminNotificationsQuery = z.strictObject({
  limit: intParam(1, ADMIN_MAX_LIMIT, 'El límite').optional(),
  cursor: cursorParam.optional(),
  filter: z.enum(['all', 'unread', 'read']).default('all'),
  type: z
    .enum([
      'all',
      'safety_report_received',
      'admin_security_event',
      'system_job_failed',
    ])
    .default('all'),
});

export const markAllAdminNotificationsReadBody = z.strictObject({
  upToSeq: z.number().int().min(0),
});

export function parseIfMatchVersion(header?: string): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (!trimmed) return undefined;
  const match = /^(?:W\/)?"?(?:v)?(\d+)"?$/i.exec(trimmed);
  if (!match) {
    throw new ApiError(
      422,
      'VALIDATION_ERROR',
      'La cabecera If-Match no tiene un formato de versión válido.',
    );
  }
  const parsed = Number.parseInt(match[1]!, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new ApiError(
      422,
      'VALIDATION_ERROR',
      'La versión indicada en If-Match no es válida.',
    );
  }
  return parsed;
}

export function formatCaseRef(caseNumber: number | string): string {
  return `D-${caseNumber}`;
}

export function parseCaseNumberQuery(q: string): number | null {
  const match = /^(?:d-)?(\d{1,12})$/i.exec(q.trim());
  if (!match) return null;
  const num = Number.parseInt(match[1]!, 10);
  return Number.isSafeInteger(num) && num >= 1 ? num : null;
}

export function opaqueReporterRef(
  secret: string,
  reporterUserId: string,
): string {
  const hex = createHmac('sha256', secret)
    .update(`admin_reporter_ref:v1\0${reporterUserId.toLowerCase()}`)
    .digest('hex')
    .slice(0, 12)
    .toUpperCase();
  return `REP-${hex}`;
}

export interface SignedCursorEnvelope<T> {
  readonly scope: string;
  readonly key: T;
}

function cursorMac(secret: string, domain: string, encodedPayload: string) {
  return createHmac('sha256', secret)
    .update(`${domain}\0${encodedPayload}`)
    .digest();
}

export function encodeAdminCursor<T>(
  secret: string,
  domain: string,
  scope: Record<string, unknown>,
  key: T,
): string {
  const scopeDigest = createHmac('sha256', secret)
    .update(`${domain}:scope\0${JSON.stringify(scope)}`)
    .digest('base64url');
  const envelope: SignedCursorEnvelope<T> = { scope: scopeDigest, key };
  const payload = Buffer.from(JSON.stringify(envelope), 'utf8').toString(
    'base64url',
  );
  const sig = cursorMac(secret, domain, payload).toString('base64url');
  return `${payload}.${sig}`;
}

export function decodeAdminCursor<T>(
  secret: string,
  domain: string,
  token: string,
  scope: Record<string, unknown>,
  keySchema: z.ZodType<T>,
): T {
  const invalid = () =>
    new ApiError(
      422,
      'VALIDATION_ERROR',
      'El cursor de paginación no es válido o no corresponde a los filtros activos.',
    );
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) throw invalid();
  const [payload, sigB64] = parts;
  let providedSig: Buffer;
  try {
    providedSig = Buffer.from(sigB64, 'base64url');
  } catch {
    throw invalid();
  }
  const expectedSig = cursorMac(secret, domain, payload);
  if (
    providedSig.length !== expectedSig.length ||
    !timingSafeEqual(providedSig, expectedSig)
  ) {
    throw invalid();
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    throw invalid();
  }
  if (!parsed || typeof parsed !== 'object') throw invalid();
  const env = parsed as Partial<SignedCursorEnvelope<unknown>>;
  const expectedScope = createHmac('sha256', secret)
    .update(`${domain}:scope\0${JSON.stringify(scope)}`)
    .digest('base64url');
  if (typeof env.scope !== 'string' || env.scope !== expectedScope) {
    throw invalid();
  }
  const validated = keySchema.safeParse(env.key);
  if (!validated.success) throw invalid();
  return validated.data;
}

export function escapeLikePrefix(raw: string): string {
  return raw.replace(/[\\%_]/g, '\\$&');
}
