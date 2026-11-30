import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function validateDevelopmentProfile(
  profile: Record<string, string | undefined>,
) {
  assert.equal(
    profile.NODE_ENV,
    'development',
    'El perfil debe ser exclusivamente local.',
  );
  assert.equal(
    profile.DEVELOPMENT_DATASET_ID,
    'fcmatch-continuity-v1',
    'Perfil de continuidad requerido.',
  );
  assert(
    profile.DATABASE_URL && profile.TEST_DATABASE_URL,
    'Faltan las conexiones separadas.',
  );
  const database = new URL(profile.DATABASE_URL);
  const test = new URL(profile.TEST_DATABASE_URL);
  assert(
    ['127.0.0.1', 'localhost', '[::1]'].includes(database.hostname),
    'BD local requerida.',
  );
  assert(['postgres:', 'postgresql:'].includes(database.protocol));
  assert.equal(
    database.port,
    profile.DEVELOPMENT_DATABASE_PORT,
    'Puerto de desarrollo inesperado.',
  );
  assert(
    database.port !== '5433',
    'El original archivado no se usa desde este comando.',
  );
  assert(
    !/_test$/i.test(database.pathname),
    'Desarrollo no puede usar una BD de pruebas.',
  );
  assert(
    /_test$/i.test(test.pathname),
    'Las pruebas requieren su propia BD _test.',
  );
  assert(
    ['127.0.0.1', 'localhost', '[::1]'].includes(test.hostname),
    'Pruebas locales requeridas.',
  );
  assert(
    database.hostname !== test.hostname || database.port !== test.port,
    'Desarrollo y pruebas deben usar instancias independientes.',
  );
  assert(database.href !== test.href, 'Las conexiones no pueden coincidir.');
  return {
    dataset: profile.DEVELOPMENT_DATASET_ID,
    database: database.pathname.slice(1),
    host: database.hostname,
    port: database.port,
    apiPort: profile.PORT,
  };
}

export function validateDevelopmentTests(
  profile: Record<string, string | undefined>,
  testing: Record<string, string | undefined>,
) {
  assert(
    ['development', 'test'].includes(testing.NODE_ENV ?? ''),
    'Pruebas nunca en producción.',
  );
  assert(
    testing.TEST_DATABASE_URL === profile.TEST_DATABASE_URL,
    'Destino de pruebas inesperado.',
  );
  assert(
    testing.DATABASE_URL && profile.DATABASE_URL,
    'Faltan las referencias de conexión.',
  );
  assert(
    new URL(testing.DATABASE_URL).port !== new URL(profile.DATABASE_URL).port,
  );
  assert(
    testing.S3_ENDPOINT && testing.S3_ENDPOINT !== profile.S3_ENDPOINT,
    'Almacenamiento de pruebas separado requerido.',
  );
}

async function main() {
  const action = process.argv[2] ?? 'check';
  assert(
    ['check', 'serve', 'migrate', 'test'].includes(action),
    'Usa check, serve, migrate o test.',
  );
  assert.notEqual(
    process.env.NODE_ENV,
    'production',
    'No ejecutar en producción.',
  );
  const file = resolve(
    root,
    process.env.DEVELOPMENT_ENV_FILE ?? '.env.development',
  );
  const profile = parseEnv(readFileSync(file, 'utf8'));
  const summary = validateDevelopmentProfile(profile);
  assert(
    profile.DEVELOPMENT_TEST_ENV_FILE,
    'Falta el perfil separado de pruebas.',
  );
  const testing = parseEnv(
    readFileSync(resolve(root, profile.DEVELOPMENT_TEST_ENV_FILE), 'utf8'),
  );
  validateDevelopmentTests(profile, testing);
  if (action === 'check') {
    console.info(JSON.stringify(summary));
    return;
  }
  let environment = profile;
  if (action === 'test') {
    environment = testing;
  }
  // Explicit profile selection; never fall back to .env or create a new dataset.
  // Serving does not apply migrations. Migrating does not start/reset infrastructure.
  const child = spawn(
    process.execPath,
    [
      '--import',
      'tsx',
      ...(action === 'test'
        ? ['--test', 'tests/*.test.ts', 'tests/integration/*.test.ts']
        : [action === 'serve' ? 'src/server.ts' : 'scripts/migrate.ts']),
    ],
    { cwd: root, env: { ...process.env, ...environment }, stdio: 'inherit' },
  );
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.on(signal, () => child.kill(signal));
  await new Promise<void>((done, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => {
      process.exitCode = code ?? 1;
      done();
    });
  });
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch(() => {
    console.error(
      'No se pudo ejecutar el perfil de desarrollo. Revisa su configuración local.',
    );
    process.exitCode = 1;
  });
}
