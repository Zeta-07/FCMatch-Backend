import { z } from 'zod';

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const publicNumberPattern = /^[1-9][0-9]{7}$/;

export const publicUserRef = z
  .string()
  .refine(
    (value) => uuidPattern.test(value) || publicNumberPattern.test(value),
    'Identificador de usuario no válido.',
  );

export const friendRequestId = z.uuid();

export const emptySocialInput = z.strictObject({});

export const targetUserBody = z.strictObject({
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

export const socialPaginationQuery = z.strictObject({
  page: pageParam,
  limit: limitParam,
});

export const friendRequestsQuery = z.strictObject({
  direction: z.enum(['received', 'sent']).default('received'),
  status: z.enum(['pending', 'resolved']).default('pending'),
  page: pageParam,
  limit: limitParam,
});

export type SocialPagination = z.infer<typeof socialPaginationQuery>;
export type FriendRequestsQuery = z.infer<typeof friendRequestsQuery>;
