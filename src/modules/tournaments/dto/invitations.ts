import { z } from 'zod';
import { publicUserRef } from '../../friends/dto/friends.js';

// eslint-disable-next-line no-control-regex
const controlCharPattern = /[\u0000-\u001f\u007f]/;

export const invitationId = z.uuid();

export const emptyInvitationInput = z.strictObject({});

export const sendInvitationBody = z.strictObject({
  targetPublicId: publicUserRef,
});

const pageParam = z
  .string()
  .regex(/^[1-9][0-9]{0,5}$/)
  .transform(Number)
  .pipe(z.number().int().min(1).max(100_000))
  .default(1);

const limitParam = z
  .string()
  .regex(/^[1-9][0-9]?$/)
  .transform(Number)
  .pipe(z.number().int().min(1).max(50))
  .default(4);

export const invitationsQuery = z.strictObject({
  status: z.enum(['pending', 'history']).default('pending'),
  page: pageParam,
  limit: limitParam,
});

export const eligibleFriendsQuery = z.strictObject({
  query: z
    .string()
    .refine(
      (value) => !controlCharPattern.test(value),
      'La búsqueda contiene caracteres no permitidos.',
    )
    .transform((value) => value.trim())
    .refine(
      (value) => value.length >= 1 && value.length <= 30,
      'La búsqueda debe tener entre 1 y 30 caracteres.',
    )
    .optional(),
  page: pageParam,
  limit: limitParam,
});

export type InvitationsQuery = z.infer<typeof invitationsQuery>;
export type EligibleFriendsQuery = z.infer<typeof eligibleFriendsQuery>;
