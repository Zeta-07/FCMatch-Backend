import { SignJWT, jwtVerify } from 'jose';
import { z } from 'zod';
import { ApiError } from '../../../shared/errors/api-error.js';
import type { AdminBrowserContext } from '../../../shared/types/admin-browser-context.js';

export const ADMIN_ACCESS_TTL_SECONDS = 600; // 10 minutes
export const ADMIN_AUDIENCE = 'fcmatch:admin_web';

export const adminUnauthenticated = (
  code:
    | 'ADMIN_UNAUTHENTICATED'
    | 'ADMIN_SESSION_EXPIRED'
    | 'ADMIN_SESSION_REVOKED' = 'ADMIN_UNAUTHENTICATED',
  message = 'No se pudo autenticar la solicitud administrativa.',
) => new ApiError(401, code, message);

const claimsSchema = z.object({
  sub: z.uuid(),
  sid: z.uuid(),
  role: z.literal('platform_owner'),
  mfa: z.literal(true),
  amr: z.array(z.enum(['pwd', 'totp', 'recovery_code'])).min(2),
  origin: z.string().min(1),
  iat: z.number().int(),
  exp: z.number().int(),
});

export class AdminAccessTokens {
  private readonly key: Uint8Array;
  constructor(
    secret: string,
    private readonly issuer: string,
    private readonly now = () => Date.now(),
  ) {
    this.key = Buffer.from(secret, 'hex');
  }

  async issue(
    adminId: string,
    familyId: string,
    effectiveExpiresAt: Date,
    authMethod: 'totp' | 'recovery_code',
    context: AdminBrowserContext,
  ) {
    const issued = Math.floor(this.now() / 1000);
    const expiration = Math.min(
      issued + ADMIN_ACCESS_TTL_SECONDS,
      Math.floor(effectiveExpiresAt.getTime() / 1000),
    );
    if (expiration <= issued)
      throw adminUnauthenticated(
        'ADMIN_SESSION_EXPIRED',
        'La sesión administrativa ha expirado.',
      );

    const accessToken = await new SignJWT({
      sid: familyId,
      role: 'platform_owner',
      mfa: true,
      amr: ['pwd', authMethod],
      origin: context.origin,
    })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setIssuer(this.issuer)
      .setAudience(ADMIN_AUDIENCE)
      .setSubject(adminId)
      .setIssuedAt(issued)
      .setExpirationTime(expiration)
      .sign(this.key);

    return {
      accessToken,
      expiresIn: expiration - issued,
    };
  }

  async verify(token: string, context: AdminBrowserContext) {
    try {
      const verified = await jwtVerify(token, this.key, {
        algorithms: ['HS256'],
        typ: 'JWT',
        issuer: this.issuer,
        audience: ADMIN_AUDIENCE,
        currentDate: new Date(this.now()),
        requiredClaims: [
          'sub',
          'sid',
          'role',
          'mfa',
          'amr',
          'origin',
          'iat',
          'exp',
        ],
        maxTokenAge: `${ADMIN_ACCESS_TTL_SECONDS}s`,
      });
      const parsed = claimsSchema.parse(verified.payload);
      if (
        parsed.exp <= parsed.iat ||
        parsed.exp - parsed.iat > ADMIN_ACCESS_TTL_SECONDS ||
        parsed.iat > Math.floor(this.now() / 1000) ||
        parsed.origin !== context.origin
      ) {
        throw adminUnauthenticated();
      }
      return {
        adminId: parsed.sub,
        familyId: parsed.sid,
        role: parsed.role,
        expiresAtMs: parsed.exp * 1000,
      };
    } catch {
      throw adminUnauthenticated();
    }
  }
}
