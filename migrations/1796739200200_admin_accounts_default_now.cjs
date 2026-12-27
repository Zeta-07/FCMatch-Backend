/* global exports */
/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) =>
  pgm.sql(`
  -- Sustituye DEFAULT clock_timestamp() (volátil por columna) por DEFAULT now()
  -- (estable por transacción) en fcmatch.admin_accounts para garantizar que los
  -- valores predeterminados siempre satisfagan admin_accounts_timestamps_ck
  -- (password_changed_at >= created_at y updated_at >= created_at) sin alterar datos.
  ALTER TABLE fcmatch.admin_accounts
    ALTER COLUMN password_changed_at SET DEFAULT now(),
    ALTER COLUMN created_at SET DEFAULT now(),
    ALTER COLUMN updated_at SET DEFAULT now();
`);

exports.down = () => {
  throw new Error(
    'Migración aditiva de defaults de admin_accounts: requiere gestión explícita hacia delante.',
  );
};
