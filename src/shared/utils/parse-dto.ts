import type { z } from 'zod';
import { ApiError } from '../errors/api-error.js';

// Shared validation boundary: never include rejected values or schema internals.
export function parseDto<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success)
    throw new ApiError(
      422,
      'VALIDATION_ERROR',
      'Revisa los datos de la solicitud.',
    );
  return result.data;
}
