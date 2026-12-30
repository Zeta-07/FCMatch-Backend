/* global exports */
/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) =>
  pgm.sql(`
  ALTER TABLE fcmatch.admin_evidence_storage_attempts
    ADD CONSTRAINT admin_evidence_storage_attempts_id_evidence_uq
    UNIQUE (id, evidence_id);

  ALTER TABLE fcmatch.admin_retained_evidences
    DROP CONSTRAINT admin_retained_evidences_active_attempt_fk;

  ALTER TABLE fcmatch.admin_retained_evidences
    ADD CONSTRAINT admin_retained_evidences_active_attempt_fk
    FOREIGN KEY (active_attempt_id, id)
    REFERENCES fcmatch.admin_evidence_storage_attempts (id, evidence_id)
    ON DELETE RESTRICT;

  DROP INDEX IF EXISTS fcmatch.admin_retained_evidences_case_idx;
  DROP INDEX IF EXISTS fcmatch.admin_evidence_jobs_due_idx;
  DROP INDEX IF EXISTS fcmatch.admin_evidence_jobs_lease_idx;

  CREATE INDEX admin_evidence_jobs_op_due_idx
    ON fcmatch.admin_evidence_jobs (operation, next_attempt_at, id)
    WHERE status IN ('queued', 'retry');

  CREATE INDEX admin_evidence_jobs_op_lease_idx
    ON fcmatch.admin_evidence_jobs (operation, lease_until, id)
    WHERE status = 'running';

  CREATE INDEX admin_retained_evidences_active_attempt_idx
    ON fcmatch.admin_retained_evidences (active_attempt_id)
    WHERE active_attempt_id IS NOT NULL;

  CREATE INDEX admin_evidence_jobs_evidence_idx
    ON fcmatch.admin_evidence_jobs (evidence_id);

  CREATE INDEX admin_evidence_jobs_attempt_idx
    ON fcmatch.admin_evidence_jobs (attempt_id)
    WHERE attempt_id IS NOT NULL;

  CREATE INDEX admin_evidence_purge_marks_attempt_idx
    ON fcmatch.admin_evidence_purge_marks (attempt_id)
    WHERE attempt_id IS NOT NULL;

  CREATE OR REPLACE FUNCTION fcmatch.admin_retained_evidences_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
  BEGIN
    IF ROW(
      NEW.id,
      NEW.case_id,
      NEW.kind,
      NEW.source_id,
      NEW.source_version,
      NEW.source_store,
      NEW.retention_config_version,
      NEW.retention_ttl_seconds,
      NEW.expires_at,
      NEW.created_at
    ) IS DISTINCT FROM ROW(
      OLD.id,
      OLD.case_id,
      OLD.kind,
      OLD.source_id,
      OLD.source_version,
      OLD.source_store,
      OLD.retention_config_version,
      OLD.retention_ttl_seconds,
      OLD.expires_at,
      OLD.created_at
    ) THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'La identidad y vigencia de la evidencia retenida son inmutables.';
    END IF;
    IF NEW.status IS DISTINCT FROM OLD.status THEN
      IF NOT (
        (OLD.status = 'pending' AND NEW.status IN ('available', 'not_retained', 'purge_pending'))
        OR (OLD.status = 'available' AND NEW.status = 'purge_pending')
        OR (OLD.status = 'purge_pending' AND NEW.status = 'purged')
      ) THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Transición de estado de evidencia retenida no permitida.';
      END IF;
      IF NEW.status = 'purged' THEN
        IF EXISTS (
          SELECT 1 FROM fcmatch.admin_evidence_storage_attempts a
          WHERE a.evidence_id = NEW.id AND a.deletion_state <> 'fenced'
        ) THEN
          RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'No se puede finalizar la purga con intentos sin cercar.';
        END IF;
      END IF;
    END IF;
    NEW.updated_at := greatest(clock_timestamp(), OLD.updated_at);
    RETURN NEW;
  END;
  $function$;

  CREATE FUNCTION fcmatch.admin_evidence_storage_attempts_guard_insert() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
  BEGIN
    PERFORM 1
      FROM fcmatch.admin_retained_evidences e
     WHERE e.id = NEW.evidence_id
       AND e.status = 'pending'
     FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'No se pueden crear intentos de almacenamiento fuera del estado pending.';
    END IF;
    RETURN NEW;
  END;
  $function$;

  CREATE TRIGGER admin_evidence_storage_attempts_guard_insert
    BEFORE INSERT ON fcmatch.admin_evidence_storage_attempts
    FOR EACH ROW EXECUTE FUNCTION fcmatch.admin_evidence_storage_attempts_guard_insert();

  CREATE OR REPLACE FUNCTION fcmatch.admin_evidence_storage_attempts_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
  BEGIN
    IF ROW(
      NEW.id,
      NEW.evidence_id,
      NEW.generation,
      NEW.store,
      NEW.object_key,
      NEW.reserved_at,
      NEW.created_at
    ) IS DISTINCT FROM ROW(
      OLD.id,
      OLD.evidence_id,
      OLD.generation,
      OLD.store,
      OLD.object_key,
      OLD.reserved_at,
      OLD.created_at
    ) THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'La identidad del intento de almacenamiento es inmutable.';
    END IF;
    IF OLD.deletion_state = 'fenced' THEN
      IF ROW(
        NEW.deletion_state,
        NEW.deleted_at,
        NEW.send_state,
        NEW.reconcile_state,
        NEW.verified_at
      ) IS DISTINCT FROM ROW(
        OLD.deletion_state,
        OLD.deleted_at,
        OLD.send_state,
        OLD.reconcile_state,
        OLD.verified_at
      ) THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Un intento cercado no puede reactivarse ni modificarse.';
      END IF;
    END IF;
    NEW.updated_at := greatest(clock_timestamp(), OLD.updated_at);
    RETURN NEW;
  END;
  $function$;
  `);

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = (pgm) =>
  pgm.sql(`
  DROP TRIGGER IF EXISTS admin_evidence_storage_attempts_guard_insert ON fcmatch.admin_evidence_storage_attempts;
  DROP FUNCTION IF EXISTS fcmatch.admin_evidence_storage_attempts_guard_insert();

  CREATE OR REPLACE FUNCTION fcmatch.admin_evidence_storage_attempts_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
  BEGIN
    IF ROW(
      NEW.id,
      NEW.evidence_id,
      NEW.generation,
      NEW.store,
      NEW.object_key,
      NEW.reserved_at,
      NEW.created_at
    ) IS DISTINCT FROM ROW(
      OLD.id,
      OLD.evidence_id,
      OLD.generation,
      OLD.store,
      OLD.object_key,
      OLD.reserved_at,
      OLD.created_at
    ) THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'La identidad del intento de almacenamiento es inmutable.';
    END IF;
    NEW.updated_at := greatest(clock_timestamp(), OLD.updated_at);
    RETURN NEW;
  END;
  $function$;

  CREATE OR REPLACE FUNCTION fcmatch.admin_retained_evidences_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
  BEGIN
    IF ROW(
      NEW.id,
      NEW.case_id,
      NEW.kind,
      NEW.source_id,
      NEW.source_version,
      NEW.source_store,
      NEW.retention_config_version,
      NEW.retention_ttl_seconds,
      NEW.created_at
    ) IS DISTINCT FROM ROW(
      OLD.id,
      OLD.case_id,
      OLD.kind,
      OLD.source_id,
      OLD.source_version,
      OLD.source_store,
      OLD.retention_config_version,
      OLD.retention_ttl_seconds,
      OLD.created_at
    ) THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'La identidad de la evidencia retenida es inmutable.';
    END IF;
    IF NEW.status IS DISTINCT FROM OLD.status THEN
      IF NOT (
        (OLD.status = 'pending' AND NEW.status IN ('available', 'not_retained', 'purge_pending'))
        OR (OLD.status = 'available' AND NEW.status = 'purge_pending')
        OR (OLD.status = 'purge_pending' AND NEW.status = 'purged')
      ) THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Transición de estado de evidencia retenida no permitida.';
      END IF;
    END IF;
    NEW.updated_at := greatest(clock_timestamp(), OLD.updated_at);
    RETURN NEW;
  END;
  $function$;

  DROP INDEX IF EXISTS fcmatch.admin_evidence_purge_marks_attempt_idx;
  DROP INDEX IF EXISTS fcmatch.admin_evidence_jobs_attempt_idx;
  DROP INDEX IF EXISTS fcmatch.admin_evidence_jobs_evidence_idx;
  DROP INDEX IF EXISTS fcmatch.admin_retained_evidences_active_attempt_idx;
  DROP INDEX IF EXISTS fcmatch.admin_evidence_jobs_op_lease_idx;
  DROP INDEX IF EXISTS fcmatch.admin_evidence_jobs_op_due_idx;

  CREATE INDEX admin_retained_evidences_case_idx
    ON fcmatch.admin_retained_evidences (case_id, created_at DESC, id DESC);
  CREATE INDEX admin_evidence_jobs_due_idx
    ON fcmatch.admin_evidence_jobs (next_attempt_at, id)
    WHERE status IN ('queued', 'retry');
  CREATE INDEX admin_evidence_jobs_lease_idx
    ON fcmatch.admin_evidence_jobs (lease_until, id)
    WHERE status = 'running';

  ALTER TABLE fcmatch.admin_retained_evidences
    DROP CONSTRAINT admin_retained_evidences_active_attempt_fk;

  ALTER TABLE fcmatch.admin_retained_evidences
    ADD CONSTRAINT admin_retained_evidences_active_attempt_fk
    FOREIGN KEY (active_attempt_id)
    REFERENCES fcmatch.admin_evidence_storage_attempts (id)
    ON DELETE RESTRICT;

  ALTER TABLE fcmatch.admin_evidence_storage_attempts
    DROP CONSTRAINT IF EXISTS admin_evidence_storage_attempts_id_evidence_uq;
  `);
