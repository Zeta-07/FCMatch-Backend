/* global exports */
/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) =>
  pgm.sql(`
  ALTER TABLE fcmatch.sessions
    ADD COLUMN revoked_by_measure_id uuid REFERENCES fcmatch.admin_measures(id);

  ALTER TABLE fcmatch.sessions
    ADD CONSTRAINT sessions_revoked_measure_ck CHECK (
      revoked_by_measure_id IS NULL OR revoked_at IS NOT NULL
    );
`);

exports.down = (pgm) =>
  pgm.sql(`
  ALTER TABLE fcmatch.sessions
    DROP CONSTRAINT IF EXISTS sessions_revoked_measure_ck;
  ALTER TABLE fcmatch.sessions
    DROP COLUMN IF EXISTS revoked_by_measure_id;
`);
