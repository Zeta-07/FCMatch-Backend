import { z } from 'zod';

export const tournamentId = z.uuid();
export const tournamentCode = z.string().regex(/^[A-Za-z0-9_-]{32}$/);
export const emptyTournamentInput = z.strictObject({});
export const tournamentPage = z.strictObject({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export const tournamentConfiguration = z.strictObject({
  publication: z.enum(['draft', 'open']).optional(),
  name: z.string().trim().min(1).max(120).nullable().optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  badge: z.enum(['generic', 'shield', 'trophy']).optional(),
  format: z.enum(['league', 'knockout', 'groups']).nullable().optional(),
  maxParticipants: z.number().int().min(8).max(64).nullable().optional(),
  advanceMode: z.enum(['free', 'rounds']).nullable().optional(),
  startDate: z.iso.datetime({ offset: true }).nullable().optional(),
});
export const tournamentUpdate = tournamentConfiguration.refine(
  (value) => Object.keys(value).length > 0,
  { message: 'Indica al menos un campo.' },
);
export const tournamentJoin = z.strictObject({ code: tournamentCode });
export const tournamentCollaborator = z.strictObject({ enabled: z.boolean() });
export const tournamentConfirmation = z.strictObject({
  confirm: z.literal(true),
});
export const tournamentTransfer = z.strictObject({
  memberId: tournamentId,
  confirm: z.literal(true),
});
export const tournamentRemoval = z
  .strictObject({
    reason: z.enum(['withdrawn', 'expelled', 'disqualified']),
    confirm: z.literal(true),
    explanation: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .refine(
        (value) =>
          !Array.from(value).some((char) => {
            const code = char.codePointAt(0)!;
            return code < 32 || code === 127;
          }),
        {
          message: 'La explicación no admite caracteres de control.',
        },
      )
      .optional(),
  })
  .superRefine((value, context) => {
    if (value.reason === 'expelled' && !value.explanation)
      context.addIssue({
        code: 'custom',
        path: ['explanation'],
        message: 'Debes explicar la expulsión.',
      });
  });
