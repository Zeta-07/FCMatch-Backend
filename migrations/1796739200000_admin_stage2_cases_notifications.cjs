/* global exports */
/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) =>
  pgm.sql(`
  CREATE TABLE fcmatch.admin_projection_state (
    singleton_key smallint PRIMARY KEY DEFAULT 1,
    legacy_cutoff_at timestamptz NOT NULL,
    legacy_backfilled_count integer NOT NULL DEFAULT 0,
    last_reconciled_at timestamptz,
    last_reconciled_count integer NOT NULL DEFAULT 0,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT admin_projection_state_singleton_ck CHECK (singleton_key = 1),
    CONSTRAINT admin_projection_state_counts_ck CHECK (
      legacy_backfilled_count >= 0 AND last_reconciled_count >= 0
    ),
    CONSTRAINT admin_projection_state_timestamps_ck CHECK (
      isfinite(legacy_cutoff_at)
      AND isfinite(updated_at)
      AND (last_reconciled_at IS NULL OR isfinite(last_reconciled_at))
    )
  );

  CREATE TABLE fcmatch.admin_safety_cases (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    safety_report_id uuid NOT NULL UNIQUE REFERENCES fcmatch.safety_reports(id),
    case_number bigint NOT NULL UNIQUE GENERATED ALWAYS AS IDENTITY (START WITH 1001),
    projection_source text NOT NULL DEFAULT 'live',
    target_type text NOT NULL,
    category text NOT NULL,
    reported_user_id uuid REFERENCES fcmatch.users(id),
    tournament_id uuid REFERENCES fcmatch.tournaments(id),
    match_id uuid REFERENCES fcmatch.matches(id),
    report_created_at timestamptz NOT NULL,
    status text NOT NULL DEFAULT 'received',
    version integer NOT NULL DEFAULT 1,
    resolution_outcome text,
    resolution_reason text,
    linked_measure_id uuid,
    reopened_count integer NOT NULL DEFAULT 0,
    closed_at timestamptz,
    closed_by_admin_id uuid REFERENCES fcmatch.admin_accounts(id),
    last_transition_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT admin_safety_cases_projection_source_ck CHECK (
      projection_source IN ('live', 'reconciled', 'legacy_backfill')
    ),
    CONSTRAINT admin_safety_cases_target_type_ck CHECK (
      target_type IN (
        'user',
        'profile',
        'avatar',
        'tournament_name',
        'tournament_description',
        'match_evidence'
      )
    ),
    CONSTRAINT admin_safety_cases_category_ck CHECK (
      category IN (
        'harassment_discrimination_threats',
        'sexual_or_child_safety',
        'impersonation_or_privacy',
        'violence_or_offensive',
        'spam_or_other'
      )
    ),
    CONSTRAINT admin_safety_cases_status_ck CHECK (
      status IN ('received', 'in_review', 'closed')
    ),
    CONSTRAINT admin_safety_cases_version_ck CHECK (version >= 1),
    CONSTRAINT admin_safety_cases_reopened_count_ck CHECK (reopened_count >= 0),
    CONSTRAINT admin_safety_cases_outcome_ck CHECK (
      resolution_outcome IS NULL
      OR resolution_outcome IN ('no_action', 'insufficient_evidence', 'measure_applied')
    ),
    CONSTRAINT admin_safety_cases_reason_ck CHECK (
      resolution_reason IS NULL
      OR (
        char_length(resolution_reason) BETWEEN 1 AND 500
        AND resolution_reason = btrim(resolution_reason)
        AND resolution_reason !~ '[[:cntrl:]]'
      )
    ),
    CONSTRAINT admin_safety_cases_status_fields_ck CHECK (
      (
        status = 'closed'
        AND resolution_outcome IS NOT NULL
        AND resolution_reason IS NOT NULL
        AND closed_at IS NOT NULL
        AND closed_by_admin_id IS NOT NULL
      )
      OR (
        status <> 'closed'
        AND resolution_outcome IS NULL
        AND resolution_reason IS NULL
        AND linked_measure_id IS NULL
        AND closed_at IS NULL
        AND closed_by_admin_id IS NULL
      )
    ),
    CONSTRAINT admin_safety_cases_timestamps_ck CHECK (
      isfinite(report_created_at)
      AND isfinite(last_transition_at)
      AND isfinite(created_at)
      AND isfinite(updated_at)
      AND updated_at >= created_at
      AND (closed_at IS NULL OR isfinite(closed_at))
    )
  );

  CREATE INDEX admin_safety_cases_created_idx
    ON fcmatch.admin_safety_cases (report_created_at DESC, id DESC);
  CREATE INDEX admin_safety_cases_status_created_idx
    ON fcmatch.admin_safety_cases (status, report_created_at DESC, id DESC);
  CREATE INDEX admin_safety_cases_transition_idx
    ON fcmatch.admin_safety_cases (last_transition_at DESC, id DESC);
  CREATE INDEX admin_safety_cases_category_status_idx
    ON fcmatch.admin_safety_cases (category, status, report_created_at DESC, id DESC);
  CREATE INDEX admin_safety_cases_reported_user_idx
    ON fcmatch.admin_safety_cases (reported_user_id, report_created_at DESC, id DESC)
    WHERE reported_user_id IS NOT NULL;
  CREATE INDEX admin_safety_cases_tournament_idx
    ON fcmatch.admin_safety_cases (tournament_id, report_created_at DESC, id DESC)
    WHERE tournament_id IS NOT NULL;

  CREATE FUNCTION fcmatch.admin_safety_cases_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
  BEGIN
    IF ROW(
      NEW.id,
      NEW.safety_report_id,
      NEW.case_number,
      NEW.projection_source,
      NEW.target_type,
      NEW.category,
      NEW.reported_user_id,
      NEW.tournament_id,
      NEW.match_id,
      NEW.report_created_at,
      NEW.created_at
    ) IS DISTINCT FROM ROW(
      OLD.id,
      OLD.safety_report_id,
      OLD.case_number,
      OLD.projection_source,
      OLD.target_type,
      OLD.category,
      OLD.reported_user_id,
      OLD.tournament_id,
      OLD.match_id,
      OLD.report_created_at,
      OLD.created_at
    ) THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Los metadatos proyectados del expediente son inmutables.';
    END IF;

    IF NEW.version <> OLD.version + 1 THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'La versión del expediente debe incrementarse de uno en uno.';
    END IF;

    IF NOT (
      (OLD.status = 'received' AND NEW.status = 'in_review')
      OR (OLD.status = 'in_review' AND NEW.status = 'closed')
      OR (OLD.status = 'closed' AND NEW.status = 'in_review')
    ) THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Transición de estado de expediente no permitida.';
    END IF;

    IF OLD.status = 'closed' AND NEW.status = 'in_review' THEN
      IF NEW.reopened_count <> OLD.reopened_count + 1 THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'El contador de reaperturas debe incrementarse al reabrir.';
      END IF;
    ELSIF NEW.reopened_count <> OLD.reopened_count THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'El contador de reaperturas solo cambia al reabrir un expediente cerrado.';
    END IF;

    NEW.updated_at := greatest(clock_timestamp(), OLD.updated_at);
    NEW.last_transition_at := greatest(NEW.last_transition_at, OLD.last_transition_at);
    RETURN NEW;
  END;
  $function$;

  CREATE TRIGGER admin_safety_cases_guard_update
    BEFORE UPDATE ON fcmatch.admin_safety_cases
    FOR EACH ROW EXECUTE FUNCTION fcmatch.admin_safety_cases_guard_update();

  CREATE TABLE fcmatch.admin_safety_case_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    case_id uuid NOT NULL REFERENCES fcmatch.admin_safety_cases(id),
    event_type text NOT NULL,
    from_status text,
    to_status text NOT NULL,
    version_after integer NOT NULL,
    resolution_outcome text,
    reason text,
    linked_measure_id uuid,
    actor_type text NOT NULL,
    actor_admin_id uuid REFERENCES fcmatch.admin_accounts(id),
    correlation_id uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT admin_safety_case_events_case_version_uq UNIQUE (case_id, version_after),
    CONSTRAINT admin_safety_case_events_type_ck CHECK (
      event_type IN ('created', 'review_started', 'closed', 'reopened')
    ),
    CONSTRAINT admin_safety_case_events_from_status_ck CHECK (
      from_status IS NULL OR from_status IN ('received', 'in_review', 'closed')
    ),
    CONSTRAINT admin_safety_case_events_to_status_ck CHECK (
      to_status IN ('received', 'in_review', 'closed')
    ),
    CONSTRAINT admin_safety_case_events_version_ck CHECK (version_after >= 1),
    CONSTRAINT admin_safety_case_events_outcome_ck CHECK (
      resolution_outcome IS NULL
      OR resolution_outcome IN ('no_action', 'insufficient_evidence', 'measure_applied')
    ),
    CONSTRAINT admin_safety_case_events_reason_ck CHECK (
      reason IS NULL
      OR (
        char_length(reason) BETWEEN 1 AND 500
        AND reason = btrim(reason)
        AND reason !~ '[[:cntrl:]]'
      )
    ),
    CONSTRAINT admin_safety_case_events_actor_type_ck CHECK (
      actor_type IN ('owner', 'system')
    ),
    CONSTRAINT admin_safety_case_events_timestamps_ck CHECK (isfinite(created_at))
  );

  CREATE INDEX admin_safety_case_events_case_idx
    ON fcmatch.admin_safety_case_events (case_id, created_at DESC, id DESC);

  CREATE FUNCTION fcmatch.admin_safety_case_events_immutable_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
  BEGIN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'El historial de expedientes es inmutable.';
  END;
  $function$;

  CREATE TRIGGER admin_safety_case_events_immutable_guard
    BEFORE UPDATE OR DELETE ON fcmatch.admin_safety_case_events
    FOR EACH ROW EXECUTE FUNCTION fcmatch.admin_safety_case_events_immutable_guard();

  ALTER TABLE fcmatch.admin_audit_events
    ADD CONSTRAINT admin_audit_events_case_id_fk
    FOREIGN KEY (case_id) REFERENCES fcmatch.admin_safety_cases(id);

  CREATE INDEX admin_audit_case_occurred_idx
    ON fcmatch.admin_audit_events (case_id, occurred_at DESC, id DESC)
    WHERE case_id IS NOT NULL;

  CREATE TABLE fcmatch.admin_notification_counters (
    admin_id uuid PRIMARY KEY REFERENCES fcmatch.admin_accounts(id),
    last_seq bigint NOT NULL DEFAULT 0,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT admin_notification_counters_seq_ck CHECK (last_seq >= 0),
    CONSTRAINT admin_notification_counters_timestamps_ck CHECK (isfinite(updated_at))
  );

  CREATE FUNCTION fcmatch.admin_notification_counters_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
  BEGIN
    IF NEW.admin_id IS DISTINCT FROM OLD.admin_id THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'La identidad del contador de avisos es inmutable.';
    END IF;
    IF NEW.last_seq < OLD.last_seq THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'La secuencia de avisos administrativos no puede retroceder.';
    END IF;
    NEW.updated_at := greatest(clock_timestamp(), OLD.updated_at);
    RETURN NEW;
  END;
  $function$;

  CREATE TRIGGER admin_notification_counters_guard_update
    BEFORE UPDATE ON fcmatch.admin_notification_counters
    FOR EACH ROW EXECUTE FUNCTION fcmatch.admin_notification_counters_guard_update();

  CREATE TABLE fcmatch.admin_notifications (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    admin_id uuid NOT NULL REFERENCES fcmatch.admin_accounts(id),
    seq bigint NOT NULL,
    type text NOT NULL,
    event_key varchar(200) NOT NULL,
    target jsonb NOT NULL,
    read_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT admin_notifications_seq_ck CHECK (seq >= 1),
    CONSTRAINT admin_notifications_seq_uq UNIQUE (admin_id, seq),
    CONSTRAINT admin_notifications_event_uq UNIQUE (admin_id, type, event_key),
    CONSTRAINT admin_notifications_type_ck CHECK (
      type IN ('safety_report_received', 'admin_security_event', 'system_job_failed')
    ),
    CONSTRAINT admin_notifications_event_key_ck CHECK (
      char_length(event_key) BETWEEN 1 AND 200 AND event_key = btrim(event_key)
    ),
    CONSTRAINT admin_notifications_target_ck CHECK (COALESCE(
      jsonb_typeof(target) = 'object'
      AND (
        (
          type = 'safety_report_received'
          AND jsonb_typeof(target -> 'id') = 'string'
          AND (target ->> 'id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          AND target = jsonb_build_object('kind', 'safety_case', 'id', target ->> 'id')
        )
        OR (
          type = 'admin_security_event'
          AND target = jsonb_build_object('kind', 'security')
        )
        OR (
          type = 'system_job_failed'
          AND target = jsonb_build_object('kind', 'system')
        )
      ), FALSE
    )),
    CONSTRAINT admin_notifications_timestamps_ck CHECK (
      isfinite(created_at)
      AND isfinite(updated_at)
      AND updated_at >= created_at
      AND (read_at IS NULL OR (isfinite(read_at) AND read_at >= created_at))
    )
  );

  CREATE INDEX admin_notifications_admin_seq_idx
    ON fcmatch.admin_notifications (admin_id, seq DESC);
  CREATE INDEX admin_notifications_admin_unread_idx
    ON fcmatch.admin_notifications (admin_id, seq DESC)
    WHERE read_at IS NULL;

  CREATE FUNCTION fcmatch.admin_notifications_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
  BEGIN
    IF ROW(NEW.id, NEW.admin_id, NEW.seq, NEW.type, NEW.event_key, NEW.target, NEW.created_at)
      IS DISTINCT FROM ROW(OLD.id, OLD.admin_id, OLD.seq, OLD.type, OLD.event_key, OLD.target, OLD.created_at)
      OR (OLD.read_at IS NOT NULL AND NEW.read_at IS DISTINCT FROM OLD.read_at) THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'La identidad y el estado leído del aviso administrativo son inmutables.';
    END IF;
    NEW.updated_at := greatest(clock_timestamp(), OLD.updated_at);
    RETURN NEW;
  END;
  $function$;

  CREATE TRIGGER admin_notifications_guard_update
    BEFORE UPDATE ON fcmatch.admin_notifications
    FOR EACH ROW EXECUTE FUNCTION fcmatch.admin_notifications_guard_update();

  -- Índices de consulta de solo lectura para supervisión administrativa y Sistema.
  CREATE INDEX users_created_idx
    ON fcmatch.users (created_at DESC, id DESC);
  CREATE INDEX tournaments_updated_idx
    ON fcmatch.tournaments (updated_at DESC, id DESC);
  CREATE INDEX tournaments_status_updated_idx
    ON fcmatch.tournaments (status, updated_at DESC, id DESC);
  CREATE INDEX matches_disputed_created_idx
    ON fcmatch.matches (created_at DESC, id DESC)
    WHERE status = 'disputed';
  CREATE INDEX competition_job_runs_job_created_idx
    ON fcmatch.competition_job_runs (job, created_at DESC, id DESC);

  -- Sembrar contador de notificaciones para cualquier cuenta administrativa ya aprovisionada.
  INSERT INTO fcmatch.admin_notification_counters (admin_id, last_seq)
  SELECT id, 0 FROM fcmatch.admin_accounts
  ON CONFLICT (admin_id) DO NOTHING;

  -- Backfill atómico e idempotente de denuncias históricas sin emitir avisos retrospectivos.
  -- El bloqueo SHARE sobre safety_reports garantiza que ninguna denuncia concurrente
  -- cruce el umbral entre denuncias históricas (legacy_backfill) y nuevas (live/reconciled).
  LOCK TABLE fcmatch.safety_reports IN SHARE MODE;

  INSERT INTO fcmatch.admin_safety_cases (
    safety_report_id,
    projection_source,
    target_type,
    category,
    reported_user_id,
    tournament_id,
    match_id,
    report_created_at,
    status,
    version,
    last_transition_at,
    created_at,
    updated_at
  )
  SELECT
    sr.id,
    'legacy_backfill',
    sr.target_type,
    sr.category,
    sr.reported_user_id,
    sr.tournament_id,
    sr.match_id,
    sr.created_at,
    'received',
    1,
    sr.created_at,
    sr.created_at,
    sr.created_at
  FROM fcmatch.safety_reports sr
  LEFT JOIN fcmatch.admin_safety_cases ac ON ac.safety_report_id = sr.id
  WHERE ac.id IS NULL
  ORDER BY sr.created_at ASC, sr.id ASC
  ON CONFLICT (safety_report_id) DO NOTHING;

  INSERT INTO fcmatch.admin_safety_case_events (
    case_id,
    event_type,
    from_status,
    to_status,
    version_after,
    actor_type,
    actor_admin_id,
    correlation_id,
    created_at
  )
  SELECT
    ac.id,
    'created',
    NULL,
    'received',
    1,
    'system',
    NULL,
    gen_random_uuid(),
    ac.report_created_at
  FROM fcmatch.admin_safety_cases ac
  LEFT JOIN fcmatch.admin_safety_case_events ace
    ON ace.case_id = ac.id AND ace.version_after = 1
  WHERE ace.id IS NULL
  ON CONFLICT (case_id, version_after) DO NOTHING;

  INSERT INTO fcmatch.admin_projection_state (
    singleton_key,
    legacy_cutoff_at,
    legacy_backfilled_count
  )
  VALUES (
    1,
    clock_timestamp(),
    (SELECT count(*)::integer FROM fcmatch.admin_safety_cases WHERE projection_source = 'legacy_backfill')
  )
  ON CONFLICT (singleton_key) DO NOTHING;
`);

exports.down = () => {
  throw new Error(
    'Migración administrativa con historial inmutable: requiere restauración explícita, nunca Down automático.',
  );
};
