import { z } from 'zod';
import { email, password } from '../../users/dto/registration.js';

const currentPassword = z
  .string()
  .refine(
    (value) =>
      [...value].length >= 1 &&
      [...value].length <= 128 &&
      !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(
        value,
      ),
  );

export const totpCodeSchema = z
  .string()
  .trim()
  .regex(/^[0-9]{6}$/);

export const recoveryCodeSchema = z
  .string()
  .trim()
  .min(16)
  .max(32)
  .regex(/^[0-9A-Za-z\s-]+$/);

export const adminLoginSchema = z.strictObject({
  email,
  password: currentPassword,
});

export const adminVerifyTotpSchema = z.strictObject({
  code: totpCodeSchema,
});

export const adminRecoveryCodeSchema = z.strictObject({
  code: recoveryCodeSchema,
});

export const adminReauthenticateSchema = z.strictObject({
  password: currentPassword,
  totpCode: totpCodeSchema,
});

export const adminChangePasswordSchema = z.strictObject({
  currentPassword,
  newPassword: password,
});

export const adminTotpConfirmSchema = z.strictObject({
  code: totpCodeSchema,
});

export const adminEmptySchema = z.strictObject({});
