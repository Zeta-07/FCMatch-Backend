import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
} from 'node:crypto';
import * as OTPAuth from 'otpauth';

export const TOTP_ISSUER = 'FCMatch Admin';
export const TOTP_ALGORITHM = 'SHA1' as const;
export const TOTP_DIGITS = 6 as const;
export const TOTP_PERIOD_SECONDS = 30 as const;
export const TOTP_WINDOW = 1 as const;
export const RECOVERY_CODE_COUNT = 10 as const;

// Crockford Base32 without ambiguous I, L, O, U (32 symbols = 5 bits/char; 16 chars = 80 bits).
const RECOVERY_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export interface EncryptedTotpSecret {
  readonly ciphertext: Buffer;
  readonly iv: Buffer;
  readonly tag: Buffer;
  readonly keyVersion: number;
}

function buildAad(adminId: string, factorId: string, keyVersion: number) {
  return Buffer.from(
    `fcmatch-admin-totp:${adminId}:${factorId}:v${keyVersion}`,
  );
}

export function generateTotpSecretBytes(): Buffer {
  return randomBytes(20); // 160 bits per RFC 6238 / RFC 4226 recommendation.
}

export function buildTotpProvisioning(secretBytes: Buffer, email: string) {
  const secret = new OTPAuth.Secret({
    buffer: secretBytes.buffer.slice(
      secretBytes.byteOffset,
      secretBytes.byteOffset + secretBytes.byteLength,
    ),
  });
  const totp = new OTPAuth.TOTP({
    issuer: TOTP_ISSUER,
    label: email,
    algorithm: TOTP_ALGORITHM,
    digits: TOTP_DIGITS,
    period: TOTP_PERIOD_SECONDS,
    secret,
  });
  return {
    manualSecret: secret.base32,
    otpauthUri: totp.toString(),
  };
}

export function encryptTotpSecret(
  secretBytes: Buffer,
  adminId: string,
  factorId: string,
  keyVersion: number,
  keys: ReadonlyMap<number, Buffer>,
): EncryptedTotpSecret {
  const key = keys.get(keyVersion);
  if (!key || key.length !== 32)
    throw new Error('Clave de cifrado TOTP administrativa no disponible.');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(buildAad(adminId, factorId, keyVersion));
  const ciphertext = Buffer.concat([
    cipher.update(secretBytes),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return { ciphertext, iv, tag, keyVersion };
}

export function decryptTotpSecret(
  encrypted: EncryptedTotpSecret,
  adminId: string,
  factorId: string,
  keys: ReadonlyMap<number, Buffer>,
): Buffer {
  const key = keys.get(encrypted.keyVersion);
  if (!key || key.length !== 32)
    throw new Error('Versión de clave de cifrado TOTP no disponible.');
  const decipher = createDecipheriv('aes-256-gcm', key, encrypted.iv);
  decipher.setAAD(buildAad(adminId, factorId, encrypted.keyVersion));
  decipher.setAuthTag(encrypted.tag);
  return Buffer.concat([
    decipher.update(encrypted.ciphertext),
    decipher.final(),
  ]);
}

export function verifyTotpCode(
  secretBytes: Buffer,
  code: string,
  timestampMs: number,
  lastAcceptedStep: number | null,
): number | null {
  if (!/^[0-9]{6}$/.test(code)) return null;
  const secret = new OTPAuth.Secret({
    buffer: secretBytes.buffer.slice(
      secretBytes.byteOffset,
      secretBytes.byteOffset + secretBytes.byteLength,
    ),
  });
  const totp = new OTPAuth.TOTP({
    issuer: TOTP_ISSUER,
    algorithm: TOTP_ALGORITHM,
    digits: TOTP_DIGITS,
    period: TOTP_PERIOD_SECONDS,
    secret,
  });
  const delta = totp.validate({
    token: code,
    window: TOTP_WINDOW,
    timestamp: timestampMs,
  });
  if (delta === null) return null;
  const currentStep = Math.floor(timestampMs / (TOTP_PERIOD_SECONDS * 1000));
  const matchedStep = currentStep + delta;
  if (lastAcceptedStep !== null && matchedStep <= lastAcceptedStep) return null;
  return matchedStep;
}

export function generateTotpCodeForTimestamp(
  secretBytes: Buffer,
  timestampMs: number,
): string {
  const secret = new OTPAuth.Secret({
    buffer: secretBytes.buffer.slice(
      secretBytes.byteOffset,
      secretBytes.byteOffset + secretBytes.byteLength,
    ),
  });
  return new OTPAuth.TOTP({
    issuer: TOTP_ISSUER,
    algorithm: TOTP_ALGORITHM,
    digits: TOTP_DIGITS,
    period: TOTP_PERIOD_SECONDS,
    secret,
  }).generate({ timestamp: timestampMs });
}

export function generateRecoveryCodes(count = RECOVERY_CODE_COUNT): string[] {
  const codes: string[] = [];
  for (let i = 0; i < count; i++) {
    const bytes = randomBytes(16);
    let raw = '';
    for (let j = 0; j < 16; j++) {
      raw += RECOVERY_ALPHABET[bytes[j]! & 31]!;
    }
    codes.push(
      `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}`,
    );
  }
  return codes;
}

export function normalizeRecoveryCode(raw: string): string | null {
  const stripped = raw
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '');
  if (!/^[0-9A-HJKMNP-TV-Z]{16}$/.test(stripped)) return null;
  return stripped;
}

export function recoveryCodeDigest(secret: string, normalized: string): Buffer {
  return createHmac('sha256', secret)
    .update(`admin-recovery-code\0${normalized}`)
    .digest();
}
