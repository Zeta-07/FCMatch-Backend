import process from 'node:process';
import readline from 'node:readline/promises';
import { Writable } from 'node:stream';
import { loadConfig } from '../src/shared/config/env.js';
import { loadIdentityConfig } from '../src/shared/config/identity.js';
import { loadSessionSecret } from '../src/shared/config/sessions.js';
import { loadAdminAuthConfig } from '../src/shared/config/admin-auth.js';
import { createPool } from '../src/shared/db/pool.js';
import { createPasswordCrypto } from '../src/modules/users/service/password.js';
import { AdminAuditRepository } from '../src/modules/admin/repository/admin-audit.js';
import { AdminAuditService } from '../src/modules/admin/service/admin-audit.js';
import { AdminAuthRepository } from '../src/modules/admin/repository/admin-auth.js';
import { AdminAuthService } from '../src/modules/admin/service/admin-auth.js';
import { AdminAccessTokens } from '../src/modules/admin/service/admin-access-token.js';
import { password as passwordSchema } from '../src/modules/users/dto/registration.js';

async function promptLine(label: string): Promise<string> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    return (await rl.question(label)).trim();
  } finally {
    rl.close();
  }
}

async function promptSecret(label: string): Promise<string> {
  if (!process.stdin.isTTY) {
    throw new Error(
      'La entrada de contraseña requiere un terminal interactivo (TTY). No pases contraseñas por argumentos.',
    );
  }
  let muted = false;
  const mutedStdout = new Writable({
    write(chunk, encoding, callback) {
      if (!muted) process.stdout.write(chunk, encoding);
      callback();
    },
  });
  const rl = readline.createInterface({
    input: process.stdin,
    output: mutedStdout,
    terminal: true,
  });
  try {
    process.stdout.write(label);
    muted = true;
    const value = await rl.question('');
    process.stdout.write('\n');
    return value;
  } finally {
    rl.close();
  }
}

function validatePasswordOrThrow(value: string) {
  if (!passwordSchema.safeParse(value).success) {
    throw new Error(
      'La contraseña debe tener entre 12 y 128 caracteres válidos.',
    );
  }
}

async function main() {
  const [command, ...flags] = process.argv.slice(2);
  if (command !== 'provision' && command !== 'recover') {
    console.error(
      'Uso: node --env-file=.env --import tsx scripts/admin-cli.ts <provision|recover> [--reset-password] [--reset-totp] [--enable]',
    );
    process.exitCode = 2;
    return;
  }

  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error(
      'La CLI administrativa exige terminal interactiva (stdin y stdout TTY) para proteger contraseñas, semillas TOTP y códigos de recuperación.',
    );
  }

  const config = loadConfig();
  const identity = loadIdentityConfig(config);
  const userJwt = loadSessionSecret(identity);
  const adminConfig = loadAdminAuthConfig(config, identity, userJwt);
  if (!adminConfig) {
    throw new Error(
      'Falta configurar las variables ADMIN_* en el entorno antes de ejecutar la CLI administrativa.',
    );
  }

  const pool = createPool(config.DATABASE_URL);
  try {
    await pool.query('SELECT 1');
    const passwords = await createPasswordCrypto();
    const service = new AdminAuthService(
      new AdminAuthRepository(pool),
      new AdminAuditService(new AdminAuditRepository(pool)),
      passwords,
      new AdminAccessTokens(adminConfig.jwtSecret, adminConfig.apiOrigin),
      adminConfig,
    );

    if (command === 'provision') {
      const email = await promptLine('Correo del propietario: ');
      const displayName = await promptLine('Nombre visible del propietario: ');
      const pwd = await promptSecret('Contraseña (12–128 caracteres): ');
      const confirm = await promptSecret('Confirmar contraseña: ');
      if (pwd !== confirm) throw new Error('Las contraseñas no coinciden.');
      validatePasswordOrThrow(pwd);

      const created = await service.provisionOwner({
        email,
        displayName,
        password: pwd,
        verifyInitialCode: async (provisioning) => {
          console.info(
            '\nConfigura tu aplicación autenticadora TOTP (RFC 6238):',
          );
          console.info(`  URI otpauth: ${provisioning.otpauthUri}`);
          console.info(`  Clave manual: ${provisioning.manualSecret}\n`);
          return promptLine(
            'Introduce el código TOTP de 6 dígitos para activar: ',
          );
        },
      });

      console.info(
        `\nPropietario aprovisionado y activado: ${created.displayName} (${created.adminId})`,
      );
      console.info(
        '\nGUARDA ESTOS 10 CÓDIGOS DE RECUPERACIÓN (se muestran una única vez):',
      );
      for (const code of created.recoveryCodes) console.info(`  ${code}`);
      return;
    }

    const resetPassword = flags.includes('--reset-password');
    const resetTotp = flags.includes('--reset-totp');
    const enableAccount = flags.includes('--enable');
    if (!resetPassword && !resetTotp && !enableAccount) {
      throw new Error(
        'Especifica al menos una opción: --reset-password, --reset-totp o --enable.',
      );
    }

    const reason = await promptLine(
      'Motivo operativo de la recuperación excepcional (obligatorio, auditado): ',
    );
    let newPassword: string | undefined;
    if (resetPassword) {
      const pwd = await promptSecret('Nueva contraseña (12–128 caracteres): ');
      const confirm = await promptSecret('Confirmar nueva contraseña: ');
      if (pwd !== confirm) throw new Error('Las contraseñas no coinciden.');
      validatePasswordOrThrow(pwd);
      newPassword = pwd;
    }

    const recovered = await service.exceptionalRecoverOwner({
      reason,
      ...(newPassword ? { newPassword } : {}),
      resetTotp,
      enableAccount,
      ...(resetTotp
        ? {
            verifyNewTotp: async (provisioning) => {
              console.info(
                '\nConfigura el NUEVO autenticador TOTP (el anterior será revocado al confirmar):',
              );
              console.info(`  URI otpauth: ${provisioning.otpauthUri}`);
              console.info(`  Clave manual: ${provisioning.manualSecret}\n`);
              return promptLine(
                'Introduce el código TOTP de 6 dígitos del nuevo autenticador: ',
              );
            },
          }
        : {}),
    });

    console.info(
      `\nRecuperación excepcional completada y auditada. Todas las sesiones anteriores fueron revocadas (${recovered.adminId}, estado: ${recovered.status}).`,
    );
    if (recovered.recoveryCodes) {
      console.info(
        '\nNUEVOS 10 CÓDIGOS DE RECUPERACIÓN (los anteriores fueron revocados; se muestran una única vez):',
      );
      for (const code of recovered.recoveryCodes) console.info(`  ${code}`);
    }
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  const message =
    error instanceof Error
      ? error.message
      : 'Error en la operación administrativa.';
  console.error(message);
  process.exitCode = 1;
});
