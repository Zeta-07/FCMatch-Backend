import { createHash } from 'node:crypto';
import { z } from 'zod';
import { ApiError } from '../../../shared/errors/api-error.js';
import {
  ADMIN_MAX_LIMIT,
  ADMIN_MAX_PAGE,
  ADMIN_SUBLIST_DEFAULT_LIMIT,
} from './admin-queries.js';

export const ADMIN_DURATION_PRESET_MINUTES = {
  '24h': 1_440,
  '3d': 4_320,
  '7d': 10_080,
  '14d': 20_160,
  '30d': 43_200,
} as const;

export const ADMIN_MIN_CUSTOM_DURATION_MINUTES = 60;
export const ADMIN_MAX_CUSTOM_DURATION_MINUTES = 43_200;

export type AdminDurationPreset =
  keyof typeof ADMIN_DURATION_PRESET_MINUTES | 'custom';

export function formatMeasureRef(measureNumber: string | number): string {
  return `M-${measureNumber}`;
}

export function resolveDurationMinutes(
  preset: AdminDurationPreset,
  customDurationMinutes?: number,
): number {
  if (preset === 'custom') {
    if (
      customDurationMinutes === undefined ||
      !Number.isInteger(customDurationMinutes) ||
      customDurationMinutes < ADMIN_MIN_CUSTOM_DURATION_MINUTES ||
      customDurationMinutes > ADMIN_MAX_CUSTOM_DURATION_MINUTES
    ) {
      throw new ApiError(
        422,
        'VALIDATION_ERROR',
        'La duración personalizada debe estar entre 60 y 43 200 minutos (1 hora a 30 días).',
      );
    }
    return customDurationMinutes;
  }
  if (customDurationMinutes !== undefined) {
    throw new ApiError(
      422,
      'VALIDATION_ERROR',
      'Solo debes enviar customDurationMinutes cuando elijas duración personalizada.',
    );
  }
  return ADMIN_DURATION_PRESET_MINUTES[preset];
}

const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._:-]{8,128}$/;

export function parseRequiredIdempotencyKey(
  rawHeader: string | string[] | undefined,
): string {
  const value = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  const trimmed = value?.trim() ?? '';
  if (!trimmed || !IDEMPOTENCY_KEY_RE.test(trimmed)) {
    throw new ApiError(
      422,
      'VALIDATION_ERROR',
      'La cabecera Idempotency-Key es obligatoria y debe tener entre 8 y 128 caracteres válidos.',
    );
  }
  return trimmed;
}

export function computeIdempotencyRequestHash(
  payload: Record<string, unknown>,
): Buffer {
  return createHash('sha256').update(JSON.stringify(payload)).digest();
}

// eslint-disable-next-line no-control-regex
const NO_CTRL_RE = /^[^\u0000-\u001F\u007F]+$/;

const measureReasonField = z
  .string()
  .transform((v) => v.trim())
  .pipe(
    z
      .string()
      .min(10, 'El motivo debe tener al menos 10 caracteres.')
      .max(500, 'El motivo no puede superar los 500 caracteres.')
      .regex(NO_CTRL_RE, 'El motivo contiene caracteres de control inválidos.'),
  );

export const applyAdminSuspensionBody = z
  .strictObject({
    mode: z.enum(['restricted', 'full_block']),
    durationPreset: z.enum(['24h', '3d', '7d', '14d', '30d', 'custom']),
    customDurationMinutes: z
      .number()
      .int()
      .min(ADMIN_MIN_CUSTOM_DURATION_MINUTES)
      .max(ADMIN_MAX_CUSTOM_DURATION_MINUTES)
      .optional(),
    reason: measureReasonField,
    caseId: z.uuid().optional(),
    confirm: z.literal(true),
  })
  .superRefine((data, ctx) => {
    if (
      data.durationPreset === 'custom' &&
      data.customDurationMinutes === undefined
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['customDurationMinutes'],
        message: 'Debes indicar la duración personalizada en minutos.',
      });
    }
    if (
      data.durationPreset !== 'custom' &&
      data.customDurationMinutes !== undefined
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['customDurationMinutes'],
        message:
          'No envíes customDurationMinutes cuando elijas una duración predefinida.',
      });
    }
  });

export const liftAdminSuspensionBody = z.strictObject({
  reason: measureReasonField,
  confirm: z.literal(true),
});

export const hideAdminCaseContentBody = z.strictObject({
  action: z.literal('hide'),
  contentScope: z.enum([
    'user_avatar',
    'user_league_name',
    'tournament_name',
    'tournament_description',
  ]),
  expectedContentVersion: z
    .string()
    .regex(/^[0-9a-f]{64}$/, 'Huella de versión esperada inválida.'),
  reason: measureReasonField,
  confirm: z.literal(true),
});

export const restoreAdminContentBody = z.strictObject({
  reason: measureReasonField,
  confirm: z.literal(true),
});

const queryInt = (min: number, max: number) =>
  z
    .string()
    .regex(/^[1-9][0-9]*$/)
    .transform((v) => Number.parseInt(v, 10))
    .pipe(z.number().int().min(min).max(max));

export const listAdminSublistMeasuresQuery = z
  .strictObject({
    page: queryInt(1, ADMIN_MAX_PAGE).optional(),
    limit: queryInt(1, ADMIN_MAX_LIMIT).optional(),
    cursor: z.string().min(1).max(2048).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.page !== undefined && data.cursor !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['cursor'],
        message: 'No puedes combinar page y cursor en la misma consulta.',
      });
    }
  })
  .transform((data) => ({
    ...data,
    limit: data.limit ?? ADMIN_SUBLIST_DEFAULT_LIMIT,
  }));
