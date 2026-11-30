import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  validateDevelopmentProfile,
  validateDevelopmentTests,
} from '../scripts/development.js';

const profile = {
  NODE_ENV: 'development',
  DEVELOPMENT_DATASET_ID: 'fcmatch-continuity-v1',
  DEVELOPMENT_DATABASE_PORT: '5550',
  DATABASE_URL: 'postgresql://127.0.0.1:5550/fcmatch',
  TEST_DATABASE_URL: 'postgresql://127.0.0.1:5544/fcmatch_phase2_test',
  PORT: '3004',
  S3_ENDPOINT: 'http://127.0.0.1:31333',
};

test('el perfil de continuidad mantiene pruebas y desarrollo en instancias separadas', () => {
  assert.equal(validateDevelopmentProfile(profile).port, '5550');
});

test('rechaza producción, el original y bases de pruebas como destino de desarrollo', () => {
  for (const override of [
    { NODE_ENV: 'production' },
    { DEVELOPMENT_DATASET_ID: '' },
    {
      DATABASE_URL: 'postgresql://127.0.0.1:5433/fcmatch',
      DEVELOPMENT_DATABASE_PORT: '5433',
    },
    { DATABASE_URL: 'postgresql://127.0.0.1:5550/fcmatch_test' },
    { DATABASE_URL: 'postgresql://external.invalid:5550/fcmatch' },
    { TEST_DATABASE_URL: 'postgresql://127.0.0.1:5550/other_test' },
  ])
    assert.throws(() =>
      validateDevelopmentProfile({ ...profile, ...override }),
    );
});

test('rechaza reutilizar la conexión o el almacenamiento de desarrollo en pruebas', () => {
  const testing = {
    ...profile,
    DATABASE_URL: 'postgresql://127.0.0.1:5544/fcmatch_phase2',
    S3_ENDPOINT: 'http://127.0.0.1:28333',
  };
  validateDevelopmentTests(profile, testing);
  for (const override of [
    { DATABASE_URL: profile.DATABASE_URL },
    { S3_ENDPOINT: profile.S3_ENDPOINT },
    { TEST_DATABASE_URL: profile.DATABASE_URL },
    { NODE_ENV: 'production' },
  ])
    assert.throws(() =>
      validateDevelopmentTests(profile, { ...testing, ...override }),
    );
});
