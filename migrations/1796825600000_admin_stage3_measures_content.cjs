/* global exports */
/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) =>
  pgm.sql(`
  CREATE TABLE fcmatch.admin_measures (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    measure_number bigint NOT NULL UNIQUE GENERATED ALWAYS AS IDENTITY (START WITH 1001),
    kind text NOT NULL,
    target_user_id uuid REFERENCES fcmatch.users(id),
    target_tournament_id uuid REFERENCES fcmatch.tournaments(id),
    primary_case_id uuid REFERENCES fcmatch.admin_safety_cases(id),
    created_by_admin_id uuid NOT NULL REFERENCES fcmatch.admin_accounts(id),
    correlation_id uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT admin_measures_kind_ck CHECK (
      kind IN ('account_restriction', 'account_full_block', 'content_hide')
    ),
    CONSTRAINT admin_measures_target_ck CHECK (
      (
        kind IN ('account_restriction', 'account_full_block')
        AND target_user_id IS NOT NULL
        AND target_tournament_id IS NULL
      )
      OR (
        kind = 'content_hide'
        AND (target_user_id IS NOT NULL OR target_tournament_id IS NOT NULL)
      )
    ),
    CONSTRAINT admin_measures_timestamps_ck CHECK (isfinite(created_at))
  );

  CREATE FUNCTION fcmatch.admin_measures_immutable_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
  BEGIN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'El registro maestro de medidas administrativas es inmutable.';
  END;
  $function$;

  CREATE TRIGGER admin_measures_immutable_guard
    BEFORE UPDATE OR DELETE ON fcmatch.admin_measures
    FOR EACH ROW EXECUTE FUNCTION fcmatch.admin_measures_immutable_guard();

  CREATE TABLE fcmatch.admin_account_measures (
    measure_id uuid PRIMARY KEY REFERENCES fcmatch.admin_measures(id),
    user_id uuid NOT NULL REFERENCES fcmatch.users(id),
    mode text NOT NULL,
    status text NOT NULL DEFAULT 'active',
    duration_preset text NOT NULL,
    duration_minutes integer NOT NULL,
    reason text NOT NULL,
    starts_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    lifted_at timestamptz,
    lifted_by_admin_id uuid REFERENCES fcmatch.admin_accounts(id),
    lift_reason text,
    expired_recorded_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT admin_account_measures_mode_ck CHECK (
      mode IN ('restricted', 'full_block')
    ),
    CONSTRAINT admin_account_measures_status_ck CHECK (
      status IN ('active', 'lifted', 'expired')
    ),
    CONSTRAINT admin_account_measures_duration_preset_ck CHECK (
      duration_preset IN ('24h', '3d', '7d', '14d', '30d', 'custom')
    ),
    CONSTRAINT admin_account_measures_duration_minutes_ck CHECK (
      duration_minutes BETWEEN 60 AND 43200
    ),
    CONSTRAINT admin_account_measures_reason_ck CHECK (
      char_length(reason) BETWEEN 10 AND 500
      AND reason = btrim(reason)
      AND reason !~ '[[:cntrl:]]'
    ),
    CONSTRAINT admin_account_measures_lift_reason_ck CHECK (
      lift_reason IS NULL
      OR (
        char_length(lift_reason) BETWEEN 10 AND 500
        AND lift_reason = btrim(lift_reason)
        AND lift_reason !~ '[[:cntrl:]]'
      )
    ),
    CONSTRAINT admin_account_measures_status_fields_ck CHECK (
      (
        status = 'active'
        AND lifted_at IS NULL
        AND lifted_by_admin_id IS NULL
        AND lift_reason IS NULL
        AND expired_recorded_at IS NULL
      )
      OR (
        status = 'lifted'
        AND lifted_at IS NOT NULL
        AND lifted_by_admin_id IS NOT NULL
        AND lift_reason IS NOT NULL
        AND expired_recorded_at IS NULL
      )
      OR (
        status = 'expired'
        AND lifted_at IS NULL
        AND lifted_by_admin_id IS NULL
        AND lift_reason IS NULL
        AND expired_recorded_at IS NOT NULL
      )
    ),
    CONSTRAINT admin_account_measures_timestamps_ck CHECK (
      isfinite(starts_at)
      AND isfinite(expires_at)
      AND expires_at > starts_at
      AND expires_at <= starts_at + interval '30 days'
      AND isfinite(created_at)
      AND isfinite(updated_at)
      AND updated_at >= created_at
      AND (lifted_at IS NULL OR (isfinite(lifted_at) AND lifted_at >= starts_at))
      AND (expired_recorded_at IS NULL OR (isfinite(expired_recorded_at) AND expired_recorded_at >= expires_at))
    )
  );

  CREATE UNIQUE INDEX admin_account_measures_one_open_uq
    ON fcmatch.admin_account_measures (user_id)
    WHERE status = 'active';
  CREATE INDEX admin_account_measures_active_expires_idx
    ON fcmatch.admin_account_measures (mode, expires_at DESC, measure_id DESC)
    WHERE status = 'active';
  CREATE INDEX admin_account_measures_user_created_idx
    ON fcmatch.admin_account_measures (user_id, created_at DESC, measure_id DESC);

  CREATE FUNCTION fcmatch.admin_account_measures_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
  BEGIN
    IF ROW(
      NEW.measure_id,
      NEW.user_id,
      NEW.mode,
      NEW.duration_preset,
      NEW.duration_minutes,
      NEW.reason,
      NEW.starts_at,
      NEW.expires_at,
      NEW.created_at
    ) IS DISTINCT FROM ROW(
      OLD.measure_id,
      OLD.user_id,
      OLD.mode,
      OLD.duration_preset,
      OLD.duration_minutes,
      OLD.reason,
      OLD.starts_at,
      OLD.expires_at,
      OLD.created_at
    ) THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Los datos base de una medida de cuenta son inmutables.';
    END IF;

    IF OLD.status <> 'active' OR NEW.status NOT IN ('lifted', 'expired') THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Transición de estado de medida de cuenta no permitida.';
    END IF;

    NEW.updated_at := greatest(clock_timestamp(), OLD.updated_at);
    RETURN NEW;
  END;
  $function$;

  CREATE TRIGGER admin_account_measures_guard_update
    BEFORE UPDATE ON fcmatch.admin_account_measures
    FOR EACH ROW EXECUTE FUNCTION fcmatch.admin_account_measures_guard_update();

  CREATE FUNCTION fcmatch.admin_measures_no_delete_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
  BEGIN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'El historial de medidas administrativas no puede eliminarse.';
  END;
  $function$;

  CREATE TRIGGER admin_account_measures_no_delete_guard
    BEFORE DELETE ON fcmatch.admin_account_measures
    FOR EACH ROW EXECUTE FUNCTION fcmatch.admin_measures_no_delete_guard();

  CREATE TABLE fcmatch.admin_content_moderations (
    measure_id uuid PRIMARY KEY REFERENCES fcmatch.admin_measures(id),
    case_id uuid REFERENCES fcmatch.admin_safety_cases(id),
    content_scope text NOT NULL,
    target_id uuid NOT NULL,
    target_user_id uuid REFERENCES fcmatch.users(id),
    target_tournament_id uuid REFERENCES fcmatch.tournaments(id),
    case_content_version text,
    content_version text NOT NULL,
    status text NOT NULL DEFAULT 'hidden',
    reason text NOT NULL,
    restored_at timestamptz,
    restored_by_admin_id uuid REFERENCES fcmatch.admin_accounts(id),
    restore_reason text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT admin_content_moderations_scope_ck CHECK (
      content_scope IN (
        'user_avatar',
        'user_league_name',
        'tournament_name',
        'tournament_description'
      )
    ),
    CONSTRAINT admin_content_moderations_target_ck CHECK (
      (
        content_scope IN ('user_avatar', 'user_league_name')
        AND target_user_id = target_id
        AND target_tournament_id IS NULL
      )
      OR (
        content_scope IN ('tournament_name', 'tournament_description')
        AND target_tournament_id = target_id
        AND target_user_id IS NULL
      )
    ),
    CONSTRAINT admin_content_moderations_version_ck CHECK (
      content_version ~ '^[0-9a-f]{64}$'
      AND (case_content_version IS NULL OR case_content_version ~ '^[0-9a-f]{64}$')
    ),
    CONSTRAINT admin_content_moderations_status_ck CHECK (
      status IN ('hidden', 'restored')
    ),
    CONSTRAINT admin_content_moderations_reason_ck CHECK (
      char_length(reason) BETWEEN 10 AND 500
      AND reason = btrim(reason)
      AND reason !~ '[[:cntrl:]]'
    ),
    CONSTRAINT admin_content_moderations_restore_reason_ck CHECK (
      restore_reason IS NULL
      OR (
        char_length(restore_reason) BETWEEN 10 AND 500
        AND restore_reason = btrim(restore_reason)
        AND restore_reason !~ '[[:cntrl:]]'
      )
    ),
    CONSTRAINT admin_content_moderations_status_fields_ck CHECK (
      (
        status = 'hidden'
        AND restored_at IS NULL
        AND restored_by_admin_id IS NULL
        AND restore_reason IS NULL
      )
      OR (
        status = 'restored'
        AND restored_at IS NOT NULL
        AND restored_by_admin_id IS NOT NULL
        AND restore_reason IS NOT NULL
      )
    ),
    CONSTRAINT admin_content_moderations_timestamps_ck CHECK (
      isfinite(created_at)
      AND isfinite(updated_at)
      AND updated_at >= created_at
      AND (restored_at IS NULL OR (isfinite(restored_at) AND restored_at >= created_at))
    )
  );

  CREATE INDEX admin_content_moderations_active_lookup_idx
    ON fcmatch.admin_content_moderations (content_scope, target_id, content_version)
    WHERE status = 'hidden';
  CREATE UNIQUE INDEX admin_content_moderations_case_version_active_uq
    ON fcmatch.admin_content_moderations (case_id, content_scope, target_id, content_version)
    WHERE status = 'hidden' AND case_id IS NOT NULL;
  CREATE INDEX admin_content_moderations_case_idx
    ON fcmatch.admin_content_moderations (case_id, created_at DESC, measure_id DESC)
    WHERE case_id IS NOT NULL;

  CREATE FUNCTION fcmatch.admin_content_moderations_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
  BEGIN
    IF ROW(
      NEW.measure_id,
      NEW.case_id,
      NEW.content_scope,
      NEW.target_id,
      NEW.target_user_id,
      NEW.target_tournament_id,
      NEW.case_content_version,
      NEW.content_version,
      NEW.reason,
      NEW.created_at
    ) IS DISTINCT FROM ROW(
      OLD.measure_id,
      OLD.case_id,
      OLD.content_scope,
      OLD.target_id,
      OLD.target_user_id,
      OLD.target_tournament_id,
      OLD.case_content_version,
      OLD.content_version,
      OLD.reason,
      OLD.created_at
    ) THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Los metadatos y versión exacta del ocultamiento son inmutables.';
    END IF;

    IF OLD.status <> 'hidden' OR NEW.status <> 'restored' THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Transición de estado de moderación de contenido no permitida.';
    END IF;

    NEW.updated_at := greatest(clock_timestamp(), OLD.updated_at);
    RETURN NEW;
  END;
  $function$;

  CREATE TRIGGER admin_content_moderations_guard_update
    BEFORE UPDATE ON fcmatch.admin_content_moderations
    FOR EACH ROW EXECUTE FUNCTION fcmatch.admin_content_moderations_guard_update();

  CREATE TRIGGER admin_content_moderations_no_delete_guard
    BEFORE DELETE ON fcmatch.admin_content_moderations
    FOR EACH ROW EXECUTE FUNCTION fcmatch.admin_measures_no_delete_guard();

  CREATE TABLE fcmatch.admin_safety_case_measures (
    case_id uuid NOT NULL REFERENCES fcmatch.admin_safety_cases(id),
    measure_id uuid NOT NULL REFERENCES fcmatch.admin_measures(id),
    linked_by_admin_id uuid NOT NULL REFERENCES fcmatch.admin_accounts(id),
    linked_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (case_id, measure_id),
    CONSTRAINT admin_safety_case_measures_timestamps_ck CHECK (isfinite(linked_at))
  );

  CREATE INDEX admin_safety_case_measures_measure_idx
    ON fcmatch.admin_safety_case_measures (measure_id, linked_at DESC);

  CREATE TRIGGER admin_safety_case_measures_immutable_guard
    BEFORE UPDATE OR DELETE ON fcmatch.admin_safety_case_measures
    FOR EACH ROW EXECUTE FUNCTION fcmatch.admin_measures_immutable_guard();

  ALTER TABLE fcmatch.admin_safety_cases
    ADD CONSTRAINT admin_safety_cases_linked_measure_fk
    FOREIGN KEY (linked_measure_id) REFERENCES fcmatch.admin_measures(id);

  ALTER TABLE fcmatch.admin_safety_cases
    ADD CONSTRAINT admin_safety_cases_measure_outcome_ck CHECK (
      resolution_outcome IS DISTINCT FROM 'measure_applied'
      OR linked_measure_id IS NOT NULL
    );

  ALTER TABLE fcmatch.admin_safety_case_events
    ADD CONSTRAINT admin_safety_case_events_linked_measure_fk
    FOREIGN KEY (linked_measure_id) REFERENCES fcmatch.admin_measures(id);

  CREATE TABLE fcmatch.admin_idempotency_keys (
    admin_id uuid NOT NULL REFERENCES fcmatch.admin_accounts(id),
    scope text NOT NULL,
    idempotency_key text NOT NULL,
    request_hash bytea NOT NULL,
    response_status smallint NOT NULL,
    response_body jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    PRIMARY KEY (admin_id, scope, idempotency_key),
    CONSTRAINT admin_idempotency_keys_scope_ck CHECK (
      scope IN (
        'apply_suspension',
        'lift_suspension',
        'hide_content',
        'restore_content'
      )
    ),
    CONSTRAINT admin_idempotency_keys_key_ck CHECK (
      char_length(idempotency_key) BETWEEN 8 AND 128
      AND idempotency_key ~ '^[A-Za-z0-9._:-]+$'
    ),
    CONSTRAINT admin_idempotency_keys_hash_ck CHECK (octet_length(request_hash) = 32),
    CONSTRAINT admin_idempotency_keys_status_ck CHECK (response_status BETWEEN 200 AND 299),
    CONSTRAINT admin_idempotency_keys_body_ck CHECK (jsonb_typeof(response_body) = 'object'),
    CONSTRAINT admin_idempotency_keys_timestamps_ck CHECK (
      isfinite(created_at) AND isfinite(expires_at) AND expires_at > created_at
    )
  );

  CREATE INDEX admin_idempotency_keys_expires_idx
    ON fcmatch.admin_idempotency_keys (expires_at);

  CREATE FUNCTION fcmatch.admin_idempotency_keys_no_update_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
  BEGIN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Las claves de idempotencia registradas son inmutables.';
  END;
  $function$;

  CREATE TRIGGER admin_idempotency_keys_no_update_guard
    BEFORE UPDATE ON fcmatch.admin_idempotency_keys
    FOR EACH ROW EXECUTE FUNCTION fcmatch.admin_idempotency_keys_no_update_guard();

  -- Índices parciales de soporte para evaluación de impacto full_block sin Seq Scan.
  CREATE INDEX tournament_members_user_active_idx
    ON fcmatch.tournament_members (user_id, tournament_id)
    WHERE status = 'active';
  CREATE INDEX tournaments_organizer_active_idx
    ON fcmatch.tournaments (organizer_id, id)
    WHERE status IN ('open', 'in_progress');
  CREATE INDEX matches_open_home_idx
    ON fcmatch.matches (home_id, id)
    WHERE status IN ('blocked', 'pending', 'reported', 'disputed');
  CREATE INDEX matches_open_away_idx
    ON fcmatch.matches (away_id, id)
    WHERE status IN ('blocked', 'pending', 'reported', 'disputed');
  CREATE INDEX moderation_delegations_active_user_idx
    ON fcmatch.moderation_delegations (user_id, dispute_id)
    WHERE ended_at IS NULL;
`);

exports.down = () => {
  throw new Error(
    'Migración administrativa con historial inmutable de medidas: requiere restauración explícita, nunca Down automático.',
  );
};
