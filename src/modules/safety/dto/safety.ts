import { z } from 'zod';
import { publicUserRef } from '../../friends/dto/friends.js';

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// eslint-disable-next-line no-control-regex
const controlCharPattern = /[\u0000-\u001f\u007f]/;

export const safetyReportTargetType = z.enum([
  'user',
  'profile',
  'avatar',
  'tournament_name',
  'tournament_description',
  'match_evidence',
]);

export const safetyReportCategory = z.enum([
  'harassment_discrimination_threats',
  'sexual_or_child_safety',
  'impersonation_or_privacy',
  'violence_or_offensive',
  'spam_or_other',
]);

export const createSafetyReportBody = z
  .strictObject({
    targetType: safetyReportTargetType,
    targetId: publicUserRef,
    category: safetyReportCategory,
    detail: z
      .string()
      .refine(
        (value) => !controlCharPattern.test(value),
        'El detalle contiene caracteres no permitidos.',
      )
      .transform((value) => {
        const trimmed = value.trim();
        return trimmed.length ? trimmed : null;
      })
      .refine(
        (value) => value === null || value.length <= 500,
        'El detalle no puede superar los 500 caracteres.',
      )
      .nullable()
      .optional(),
  })
  .superRefine((input, ctx) => {
    if (
      (input.targetType === 'tournament_name' ||
        input.targetType === 'tournament_description' ||
        input.targetType === 'match_evidence') &&
      !uuidPattern.test(input.targetId)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['targetId'],
        message: 'Este objetivo requiere un identificador UUID válido.',
      });
    }
  });

export type SafetyReportTargetType = z.infer<typeof safetyReportTargetType>;
export type SafetyReportCategory = z.infer<typeof safetyReportCategory>;
export type CreateSafetyReportInput = z.infer<typeof createSafetyReportBody>;
