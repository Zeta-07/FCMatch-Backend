/* global exports */
/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) =>
  pgm.sql(`
  CREATE TABLE fcmatch.admin_retained_evidences (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    case_id uuid NOT NULL UNIQUE REFERENCES fcmatch.admin_safety_cases(id) ON DELETE RESTRICT,
    kind text NOT NULL,
    source_id text NOT NULL,
    source_version text NOT NULL,
    source_store text NOT NULL DEFAULT 'primary',
    source_key text,
    status text NOT NULL DEFAULT 'pending',
    reason text,
    content_type text,
    size_bytes bigint,
    retention_config_version text NOT NULL,
    retention_ttl_seconds integer NOT NULL,
    active_attempt_id uuid,
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    available_at timestamptz,
    purge_requested_at timestamptz,
    purged_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT admin_retained_evidences_kind_ck CHECK (kind IN ('avatar', 'match_evidence')),
    CONSTRAINT admin_retained_evidences_source_id_ck CHECK (
      char_length(source_id) BETWEEN 1 AND 200
      AND source_id = btrim(source_id)
      AND source_id !~ '[[:cntrl:]]'
    ),
    CONSTRAINT admin_retained_evidences_source_version_ck CHECK (
      char_length(source_version) BETWEEN 16 AND 128
      AND source_version !~ '[[:cntrl:]]'
    ),
    CONSTRAINT admin_retained_evidences_store_ck CHECK (source_store = 'primary'),
    CONSTRAINT admin_retained_evidences_status_ck CHECK (
      status IN ('pending', 'available', 'not_retained', 'purge_pending', 'purged')
    ),
    CONSTRAINT admin_retained_evidences_reason_ck CHECK (
      reason IS NULL
      OR reason IN (
        'capture_disabled',
        'copy_failed',
        'source_missing',
        'source_changed',
        'source_unverifiable',
        'identity_unverifiable',
        'retention_expired',
        'copy_missing_outside',
        'restored_backup',
        'legacy_no_copy'
      )
    ),
    CONSTRAINT admin_retained_evidences_status_fields_ck CHECK (
      (
        status = 'pending'
        AND available_at IS NULL
        AND purge_requested_at IS NULL
        AND purged_at IS NULL
        AND active_attempt_id IS NULL
        AND source_key IS NOT NULL
        AND reason IS NULL
      )
      OR (
        status = 'available'
        AND available_at IS NOT NULL
        AND purge_requested_at IS NULL
        AND purged_at IS NULL
        AND active_attempt_id IS NOT NULL
        AND source_key IS NOT NULL
        AND reason IS NULL
        AND content_type IS NOT NULL
        AND size_bytes IS NOT NULL
      )
      OR (
        status = 'not_retained'
        AND available_at IS NULL
        AND purge_requested_at IS NULL
        AND purged_at IS NULL
        AND active_attempt_id IS NULL
        AND source_key IS NULL
        AND reason IS NOT NULL
      )
      OR (
        status = 'purge_pending'
        AND purge_requested_at IS NOT NULL
        AND purged_at IS NULL
        AND active_attempt_id IS NULL
        AND source_key IS NOT NULL
        AND reason IS NOT NULL
      )
      OR (
        status = 'purged'
        AND purge_requested_at IS NOT NULL
        AND purged_at IS NOT NULL
        AND active_attempt_id IS NULL
        AND source_key IS NULL
        AND reason IS NOT NULL
      )
    ),
    CONSTRAINT admin_retained_evidences_content_ck CHECK (
      (content_type IS NULL OR content_type IN ('image/webp', 'image/jpeg', 'image/png'))
      AND (size_bytes IS NULL OR size_bytes > 0)
    ),
    CONSTRAINT admin_retained_evidences_config_ck CHECK (
      retention_ttl_seconds > 0
      AND retention_ttl_seconds <= 2592000
      AND char_length(retention_config_version) BETWEEN 1 AND 64
      AND retention_config_version ~ '^[a-z0-9][a-z0-9._-]*$'
    ),
    CONSTRAINT admin_retained_evidences_timestamps_ck CHECK (
      isfinite(expires_at)
      AND isfinite(created_at)
      AND isfinite(updated_at)
      AND expires_at > created_at
      AND updated_at >= created_at
      AND (available_at IS NULL OR (isfinite(available_at) AND available_at >= created_at))
      AND (purge_requested_at IS NULL OR (isfinite(purge_requested_at) AND purge_requested_at >= created_at))
      AND (purged_at IS NULL OR (isfinite(purged_at) AND purged_at >= coalesce(purge_requested_at, created_at)))
    )
  );

  CREATE INDEX admin_retained_evidences_case_idx
    ON fcmatch.admin_retained_evidences (case_id, created_at DESC, id DESC);
  CREATE INDEX admin_retained_evidences_expiry_idx
    ON fcmatch.admin_retained_evidences (expires_at, id)
    WHERE status IN ('pending', 'available', 'purge_pending');

  CREATE TABLE fcmatch.admin_evidence_storage_attempts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    evidence_id uuid NOT NULL REFERENCES fcmatch.admin_retained_evidences(id) ON DELETE RESTRICT,
    generation integer NOT NULL,
    store text NOT NULL DEFAULT 'retention',
    object_key text NOT NULL UNIQUE,
    reserved_at timestamptz NOT NULL DEFAULT now(),
    send_state text NOT NULL DEFAULT 'reserved',
    reconcile_state text NOT NULL DEFAULT 'pending',
    deletion_state text NOT NULL DEFAULT 'not_required',
    source_sha256 text,
    content_type text,
    size_bytes bigint,
    verified_at timestamptz,
    deleted_at timestamptz,
    last_checked_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT admin_evidence_storage_attempts_generation_ck CHECK (generation > 0),
    CONSTRAINT admin_evidence_storage_attempts_store_ck CHECK (store = 'retention'),
    CONSTRAINT admin_evidence_storage_attempts_key_ck CHECK (object_key ~ '^admin-retained/[a-f0-9]{64}$'),
    CONSTRAINT admin_evidence_storage_attempts_send_ck CHECK (
      send_state IN ('reserved', 'sending', 'sent', 'ambiguous', 'failed')
    ),
    CONSTRAINT admin_evidence_storage_attempts_reconcile_ck CHECK (
      reconcile_state IN ('pending', 'verified', 'missing', 'deleted', 'uncertain')
    ),
    CONSTRAINT admin_evidence_storage_attempts_deletion_ck CHECK (
      deletion_state IN ('not_required', 'pending', 'fenced')
    ),
    CONSTRAINT admin_evidence_storage_attempts_sha_ck CHECK (
      source_sha256 IS NULL OR source_sha256 ~ '^[a-f0-9]{64}$'
    ),
    CONSTRAINT admin_evidence_storage_attempts_content_ck CHECK (
      (content_type IS NULL OR content_type IN ('image/webp', 'image/jpeg', 'image/png'))
      AND (size_bytes IS NULL OR size_bytes > 0)
    ),
    CONSTRAINT admin_evidence_storage_attempts_state_fields_ck CHECK (
      (reconcile_state = 'verified') = (verified_at IS NOT NULL)
      AND (deletion_state = 'fenced') = (deleted_at IS NOT NULL)
    ),
    CONSTRAINT admin_evidence_storage_attempts_timestamps_ck CHECK (
      isfinite(reserved_at)
      AND isfinite(created_at)
      AND isfinite(updated_at)
      AND updated_at >= created_at
      AND (verified_at IS NULL OR isfinite(verified_at))
      AND (deleted_at IS NULL OR isfinite(deleted_at))
      AND (last_checked_at IS NULL OR isfinite(last_checked_at))
    )
  );

  CREATE INDEX admin_evidence_storage_attempts_evidence_idx
    ON fcmatch.admin_evidence_storage_attempts (evidence_id, generation, reserved_at, id);

  ALTER TABLE fcmatch.admin_retained_evidences
    ADD CONSTRAINT admin_retained_evidences_active_attempt_fk
    FOREIGN KEY (active_attempt_id) REFERENCES fcmatch.admin_evidence_storage_attempts(id) ON DELETE RESTRICT;

  CREATE TABLE fcmatch.admin_evidence_jobs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    operation text NOT NULL,
    evidence_id uuid NOT NULL REFERENCES fcmatch.admin_retained_evidences(id) ON DELETE RESTRICT,
    target_key text NOT NULL,
    attempt_id uuid REFERENCES fcmatch.admin_evidence_storage_attempts(id) ON DELETE RESTRICT,
    status text NOT NULL DEFAULT 'queued',
    generation integer NOT NULL DEFAULT 0,
    next_attempt_at timestamptz NOT NULL DEFAULT now(),
    lease_until timestamptz,
    attempts integer NOT NULL DEFAULT 0,
    last_error text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT admin_evidence_jobs_operation_ck CHECK (operation IN ('copy', 'purge')),
    CONSTRAINT admin_evidence_jobs_target_ck CHECK (char_length(target_key) BETWEEN 1 AND 32),
    CONSTRAINT admin_evidence_jobs_status_ck CHECK (
      status IN ('queued', 'retry', 'running', 'succeeded', 'dead')
    ),
    CONSTRAINT admin_evidence_jobs_generation_ck CHECK (generation >= 0),
    CONSTRAINT admin_evidence_jobs_attempts_ck CHECK (attempts >= 0),
    CONSTRAINT admin_evidence_jobs_lease_ck CHECK (
      (status = 'running') = (lease_until IS NOT NULL)
    ),
    CONSTRAINT admin_evidence_jobs_last_error_ck CHECK (
      last_error IS NULL OR (char_length(last_error) BETWEEN 1 AND 200 AND last_error = btrim(last_error) AND last_error !~ '[[:cntrl:]]')
    ),
    CONSTRAINT admin_evidence_jobs_timestamps_ck CHECK (
      isfinite(next_attempt_at)
      AND isfinite(created_at)
      AND isfinite(updated_at)
      AND updated_at >= created_at
      AND (lease_until IS NULL OR isfinite(lease_until))
    ),
    CONSTRAINT admin_evidence_jobs_target_uq UNIQUE (operation, evidence_id, target_key)
  );

  CREATE INDEX admin_evidence_jobs_due_idx
    ON fcmatch.admin_evidence_jobs (next_attempt_at, id)
    WHERE status IN ('queued', 'retry');
  CREATE INDEX admin_evidence_jobs_lease_idx
    ON fcmatch.admin_evidence_jobs (lease_until, id)
    WHERE status = 'running';

  CREATE TABLE fcmatch.admin_storage_delete_claims (
    store text NOT NULL,
    object_key text NOT NULL,
    claim_token uuid NOT NULL,
    claimed_at timestamptz NOT NULL DEFAULT now(),
    claim_expires_at timestamptz NOT NULL,
    deleted_at timestamptz,
    PRIMARY KEY (store, object_key),
    CONSTRAINT admin_storage_delete_claims_store_ck CHECK (store = 'primary'),
    CONSTRAINT admin_storage_delete_claims_key_ck CHECK (char_length(object_key) BETWEEN 1 AND 200),
    CONSTRAINT admin_storage_delete_claims_timestamps_ck CHECK (
      isfinite(claimed_at)
      AND isfinite(claim_expires_at)
      AND claim_expires_at > claimed_at
      AND (deleted_at IS NULL OR (isfinite(deleted_at) AND deleted_at >= claimed_at))
    )
  );

  CREATE INDEX admin_storage_delete_claims_expiry_idx
    ON fcmatch.admin_storage_delete_claims (claim_expires_at);

  CREATE TABLE fcmatch.admin_evidence_purge_marks (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    evidence_id uuid NOT NULL REFERENCES fcmatch.admin_retained_evidences(id) ON DELETE RESTRICT,
    attempt_id uuid REFERENCES fcmatch.admin_evidence_storage_attempts(id) ON DELETE RESTRICT,
    store text NOT NULL,
    mark_type text NOT NULL,
    object_key text NOT NULL,
    purged_at timestamptz NOT NULL DEFAULT now(),
    reason text NOT NULL,
    CONSTRAINT admin_evidence_purge_marks_type_ck CHECK (mark_type IN ('evidence', 'attempt')),
    CONSTRAINT admin_evidence_purge_marks_store_ck CHECK (store IN ('retention', 'primary')),
    CONSTRAINT admin_evidence_purge_marks_reason_ck CHECK (
      reason IN (
        'capture_disabled',
        'copy_failed',
        'source_missing',
        'source_changed',
        'source_unverifiable',
        'identity_unverifiable',
        'retention_expired',
        'copy_missing_outside',
        'restored_backup',
        'legacy_no_copy'
      )
    ),
    CONSTRAINT admin_evidence_purge_marks_timestamps_ck CHECK (isfinite(purged_at)),
    CONSTRAINT admin_evidence_purge_marks_key_uq UNIQUE (store, mark_type, object_key)
  );

  CREATE INDEX admin_evidence_purge_marks_evidence_idx
    ON fcmatch.admin_evidence_purge_marks (evidence_id, purged_at, id);

  CREATE FUNCTION fcmatch.admin_retained_evidences_guard_update() RETURNS trigger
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

  CREATE TRIGGER admin_retained_evidences_guard_update
    BEFORE UPDATE ON fcmatch.admin_retained_evidences
    FOR EACH ROW EXECUTE FUNCTION fcmatch.admin_retained_evidences_guard_update();

  CREATE FUNCTION fcmatch.admin_evidence_storage_attempts_guard_update() RETURNS trigger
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

  CREATE TRIGGER admin_evidence_storage_attempts_guard_update
    BEFORE UPDATE ON fcmatch.admin_evidence_storage_attempts
    FOR EACH ROW EXECUTE FUNCTION fcmatch.admin_evidence_storage_attempts_guard_update();

  CREATE FUNCTION fcmatch.admin_evidence_jobs_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
  BEGIN
    IF ROW(NEW.id, NEW.operation, NEW.evidence_id, NEW.target_key, NEW.created_at)
       IS DISTINCT FROM ROW(OLD.id, OLD.operation, OLD.evidence_id, OLD.target_key, OLD.created_at) THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'La identidad del trabajo de evidencia es inmutable.';
    END IF;
    NEW.updated_at := greatest(clock_timestamp(), OLD.updated_at);
    RETURN NEW;
  END;
  $function$;

  CREATE TRIGGER admin_evidence_jobs_guard_update
    BEFORE UPDATE ON fcmatch.admin_evidence_jobs
    FOR EACH ROW EXECUTE FUNCTION fcmatch.admin_evidence_jobs_guard_update();

  CREATE FUNCTION fcmatch.admin_evidence_purge_marks_immutable_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
  BEGIN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Las marcas de purga son inmutables.';
  END;
  $function$;

  CREATE TRIGGER admin_evidence_purge_marks_immutable_guard
    BEFORE UPDATE OR DELETE ON fcmatch.admin_evidence_purge_marks
    FOR EACH ROW EXECUTE FUNCTION fcmatch.admin_evidence_purge_marks_immutable_guard();
  `);

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = (pgm) =>
  pgm.sql(`
  DROP TRIGGER IF EXISTS admin_evidence_purge_marks_immutable_guard ON fcmatch.admin_evidence_purge_marks;
  DROP FUNCTION IF EXISTS fcmatch.admin_evidence_purge_marks_immutable_guard();
  DROP TRIGGER IF EXISTS admin_evidence_jobs_guard_update ON fcmatch.admin_evidence_jobs;
  DROP FUNCTION IF EXISTS fcmatch.admin_evidence_jobs_guard_update();
  DROP TRIGGER IF EXISTS admin_evidence_storage_attempts_guard_update ON fcmatch.admin_evidence_storage_attempts;
  DROP FUNCTION IF EXISTS fcmatch.admin_evidence_storage_attempts_guard_update();
  DROP TRIGGER IF EXISTS admin_retained_evidences_guard_update ON fcmatch.admin_retained_evidences;
  DROP FUNCTION IF EXISTS fcmatch.admin_retained_evidences_guard_update();
  DROP TABLE IF EXISTS fcmatch.admin_evidence_purge_marks;
  DROP TABLE IF EXISTS fcmatch.admin_storage_delete_claims;
  DROP TABLE IF EXISTS fcmatch.admin_evidence_jobs;
  ALTER TABLE IF EXISTS fcmatch.admin_retained_evidences DROP CONSTRAINT IF EXISTS admin_retained_evidences_active_attempt_fk;
  DROP TABLE IF EXISTS fcmatch.admin_evidence_storage_attempts;
  DROP TABLE IF EXISTS fcmatch.admin_retained_evidences;
  `);
