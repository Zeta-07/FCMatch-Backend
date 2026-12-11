/* global exports */
exports.up = (pgm) =>
  pgm.sql(`
  ALTER TABLE fcmatch.group_state ADD COLUMN transition_mode text NOT NULL DEFAULT 'manual' CHECK(transition_mode IN ('manual','automatic'));
  DO $$ DECLARE constraint_name text; BEGIN
    SELECT conname INTO STRICT constraint_name FROM pg_catalog.pg_constraint
      WHERE conrelid='fcmatch.group_state'::regclass AND contype='c'
      AND pg_catalog.pg_get_constraintdef(oid) LIKE '%validated_at%'
      AND pg_catalog.pg_get_constraintdef(oid) LIKE '%validated_by%';
    EXECUTE format('ALTER TABLE fcmatch.group_state DROP CONSTRAINT %I',constraint_name);
  END $$;
  ALTER TABLE fcmatch.group_state ADD CONSTRAINT group_state_transition_actor_ck CHECK(
    (validated_at IS NULL AND validated_by IS NULL) OR
    (validated_at IS NOT NULL AND ((transition_mode='manual' AND validated_by IS NOT NULL) OR (transition_mode='automatic' AND validated_by IS NULL)))
  );
  ALTER TABLE fcmatch.competition_job_runs DROP CONSTRAINT competition_job_runs_job_check;
  ALTER TABLE fcmatch.competition_job_runs ADD CONSTRAINT competition_job_runs_job_check CHECK(job IN ('auto_confirm','evidence_cleanup','groups_advancement'));
  CREATE INDEX group_state_pending_transition_idx ON fcmatch.group_state(tournament_id) WHERE closed_at IS NOT NULL AND validated_at IS NULL;
`);
exports.down = () => {
  throw new Error(
    'Las transiciones automáticas y su auditoría se conservan; no se admite Down automático.',
  );
};
