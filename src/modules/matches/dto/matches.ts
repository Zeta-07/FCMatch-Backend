import { z } from 'zod';
import { publicId } from '../../users/dto/profiles.js';
export const matchId = z.uuid();
export const emptyMatchInput = z.strictObject({});
export const matchScore = z.strictObject({
  homeScore: z.number().int().min(0).max(999),
  awayScore: z.number().int().min(0).max(999),
});
export const matchVersion = z.strictObject({
  version: z.number().int().min(1).max(2147483647),
});
export const matchDispute = matchVersion.extend({
  reason: z.string().trim().min(1).max(500),
});
export const matchDelegation = z.strictObject({ publicId });
export const matchSeeding = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('random') }),
  z.strictObject({
    mode: z.literal('manual'),
    memberIds: z.array(matchId).min(2).max(64),
  }),
]);
export const matchPage = z.strictObject({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export const matchQuery = matchPage.extend({
  participant: publicId.optional(),
  round: z.coerce.number().int().min(1).max(20).optional(),
  phase: z.enum(['regular', 'knockout']).optional(),
  status: z
    .enum([
      'blocked',
      'pending',
      'reported',
      'confirmed',
      'disputed',
      'cancelled',
      'wo',
    ])
    .optional(),
});
const numeric = z
  .string()
  .regex(/^(0|[1-9][0-9]{0,2})$/)
  .transform(Number);
export const reportFields = z.strictObject({
  homeScore: numeric,
  awayScore: numeric,
});
export const editReportFields = reportFields.extend({
  version: z
    .string()
    .regex(/^[1-9][0-9]{0,9}$/)
    .transform(Number)
    .pipe(z.number().int().max(2147483647)),
});
