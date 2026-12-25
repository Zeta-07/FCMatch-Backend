import { z } from 'zod';
import type { Config } from './env.js';
import type { IdentityConfig } from './identity.js';

const originSchema = z.url().refine((value) => {
  const url = new URL(value);
  return (
    url.origin === value &&
    (url.protocol === 'https:' ||
      (url.protocol === 'http:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
  );
});

const hexSecret = z.string().regex(/^(?:[a-f0-9]{2}){32,64}$/);

const schema = z.object({
  ADMIN_ORIGIN: originSchema,
  ADMIN_JWT_SECRET: hexSecret,
  ADMIN_CSRF_SECRET: hexSecret,
  ADMIN_ABUSE_SECRET: hexSecret,
  ADMIN_RECOVERY_SECRET: hexSecret,
  ADMIN_TOTP_ENCRYPTION_KEYS: z.string().min(1),
  ADMIN_TOTP_ACTIVE_KEY_VERSION: z.coerce.number().int().min(1).max(32767),
});

const ENV_KEYS = [
  'ADMIN_ORIGIN',
  'ADMIN_JWT_SECRET',
  'ADMIN_CSRF_SECRET',
  'ADMIN_ABUSE_SECRET',
  'ADMIN_RECOVERY_SECRET',
  'ADMIN_TOTP_ENCRYPTION_KEYS',
  'ADMIN_TOTP_ACTIVE_KEY_VERSION',
] as const;

function parseEncryptionKeys(raw: string): Map<number, Buffer> {
  const keys = new Map<number, Buffer>();
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    const match = /^v([1-9][0-9]{0,4}):([a-f0-9]{64})$/.exec(trimmed);
    if (!match)
      throw new Error('Configuración de claves TOTP administrativas inválida.');
    const version = Number(match[1]);
    if (version > 32767 || keys.has(version))
      throw new Error('Versiones de clave TOTP administrativas duplicadas.');
    keys.set(version, Buffer.from(match[2]!, 'hex'));
  }
  if (keys.size === 0)
    throw new Error('Faltan claves de cifrado TOTP administrativas.');
  return keys;
}

// Multi-label public suffixes (ccTLD second-level zones & shared PaaS domains)
// where browsers apply the Public Suffix List and treat sibling subdomains as cross-site.
const MULTI_LABEL_PUBLIC_SUFFIXES = new Set([
  'co.uk',
  'org.uk',
  'gov.uk',
  'ac.uk',
  'com.au',
  'net.au',
  'org.au',
  'com.br',
  'com.mx',
  'com.ar',
  'com.co',
  'com.pe',
  'com.es',
  'com.ec',
  'com.ve',
  'com.uy',
  'com.py',
  'com.bo',
  'com.do',
  'com.gt',
  'com.sv',
  'com.hn',
  'com.ni',
  'com.pa',
  'com.cr',
  'com.pr',
  'co.jp',
  'ne.jp',
  'or.jp',
  'co.nz',
  'co.za',
  'co.in',
  'com.cn',
  'com.tw',
  'com.hk',
  'com.sg',
  'com.tr',
  'com.pl',
  'com.ua',
  'onrender.com',
  'vercel.app',
  'pages.dev',
  'workers.dev',
  'netlify.app',
  'herokuapp.com',
  'fly.dev',
  'railway.app',
  'up.railway.app',
  'github.io',
  'gitlab.io',
  'web.app',
  'firebaseapp.com',
  'azurewebsites.net',
  'cloudfront.net',
  'amazonaws.com',
  'run.app',
  'appspot.com',
  'deno.dev',
  'koyeb.app',
  'replit.dev',
  'ngrok-free.app',
]);

function registrableSite(host: string): string | null {
  const normalized = host.toLowerCase();
  if (
    !normalized ||
    normalized.endsWith('.') ||
    /^[0-9.]+$/.test(normalized) ||
    normalized.includes(':')
  ) {
    return null;
  }
  const parts = normalized.split('.');
  if (parts.length < 2 || parts.some((part) => part.length === 0)) return null;
  if (parts.at(-1)!.length < 2) return null;

  for (const suffixLen of [3, 2] as const) {
    if (parts.length >= suffixLen) {
      const candidate = parts.slice(-suffixLen).join('.');
      if (MULTI_LABEL_PUBLIC_SUFFIXES.has(candidate)) {
        if (parts.length <= suffixLen) return null;
        return parts.slice(-(suffixLen + 1)).join('.');
      }
    }
  }
  return parts.slice(-2).join('.');
}

export function sameSiteCompatible(
  adminHost: string,
  apiHost: string,
): boolean {
  if (adminHost.toLowerCase() === apiHost.toLowerCase()) return true;
  const adminSite = registrableSite(adminHost);
  const apiSite = registrableSite(apiHost);
  return adminSite !== null && adminSite === apiSite;
}

export interface AdminAuthConfig {
  readonly adminOrigin: string;
  readonly apiOrigin: string;
  readonly jwtSecret: string;
  readonly csrfSecret: string;
  readonly abuseSecret: string;
  readonly recoverySecret: string;
  readonly totpKeys: ReadonlyMap<number, Buffer>;
  readonly totpActiveKeyVersion: number;
  readonly secureCookies: boolean;
}

export function loadAdminAuthConfig(
  config: Config,
  identity: IdentityConfig,
  userJwtSecret: string,
  source: NodeJS.ProcessEnv = process.env,
): AdminAuthConfig | undefined {
  const anyPresent = ENV_KEYS.some((key) => {
    const val = source[key];
    return typeof val === 'string' && val.trim().length > 0;
  });
  if (!anyPresent) return undefined;

  const parsed = schema.safeParse(source);
  if (!parsed.success)
    throw new Error('Configuración de autenticación administrativa inválida.');

  const value = parsed.data;
  const totpKeys = parseEncryptionKeys(value.ADMIN_TOTP_ENCRYPTION_KEYS);
  if (!totpKeys.has(value.ADMIN_TOTP_ACTIVE_KEY_VERSION))
    throw new Error('Versión activa de clave TOTP no registrada.');

  const allSecrets = [
    value.ADMIN_JWT_SECRET,
    value.ADMIN_CSRF_SECRET,
    value.ADMIN_ABUSE_SECRET,
    value.ADMIN_RECOVERY_SECRET,
    identity.csrfSecret,
    identity.abuseSecret,
    userJwtSecret,
    ...[...totpKeys.values()].map((buf) => buf.toString('hex')),
  ];
  if (new Set(allSecrets).size !== allSecrets.length)
    throw new Error(
      'Los secretos administrativos deben ser independientes y distintos entre sí.',
    );

  if (
    value.ADMIN_ORIGIN === identity.webOrigin ||
    value.ADMIN_ORIGIN === identity.mobileOrigin ||
    !config.CORS_ORIGINS.includes(value.ADMIN_ORIGIN)
  ) {
    throw new Error(
      'ADMIN_ORIGIN debe estar en CORS_ORIGINS y ser independiente de Web y móvil.',
    );
  }

  if (config.NODE_ENV === 'production') {
    if (
      !value.ADMIN_ORIGIN.startsWith('https:') ||
      !identity.apiOrigin.startsWith('https:') ||
      !sameSiteCompatible(
        new URL(value.ADMIN_ORIGIN).hostname,
        new URL(identity.apiOrigin).hostname,
      )
    ) {
      throw new Error(
        'En producción ADMIN_ORIGIN exige HTTPS y topología same-site compatible con la API.',
      );
    }
  }

  return {
    adminOrigin: value.ADMIN_ORIGIN,
    apiOrigin: identity.apiOrigin,
    jwtSecret: value.ADMIN_JWT_SECRET,
    csrfSecret: value.ADMIN_CSRF_SECRET,
    abuseSecret: value.ADMIN_ABUSE_SECRET,
    recoverySecret: value.ADMIN_RECOVERY_SECRET,
    totpKeys,
    totpActiveKeyVersion: value.ADMIN_TOTP_ACTIVE_KEY_VERSION,
    secureCookies: identity.secureCookies,
  };
}
