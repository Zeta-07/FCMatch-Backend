/* global exports */
exports.up = (pgm) =>
  pgm.sql(`
  CREATE TABLE fcmatch.admin_accounts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    singleton_key smallint NOT NULL DEFAULT 1,
    email text NOT NULL,
    display_name text NOT NULL,
    password_hash text NOT NULL,
    status text NOT NULL,
    password_changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT admin_accounts_singleton_uq UNIQUE (singleton_key),
    CONSTRAINT admin_accounts_singleton_ck CHECK (singleton_key = 1),
    CONSTRAINT admin_accounts_email_uq UNIQUE (email),
    CONSTRAINT admin_accounts_email_ck CHECK (
      char_length(email) BETWEEN 3 AND 254
      AND email = lower(btrim(email))
      AND email ~ '^[^[:space:]@]+@[^[:space:]@]+$'
    ),
    CONSTRAINT admin_accounts_display_name_ck CHECK (
      char_length(display_name) BETWEEN 2 AND 100
      AND display_name = btrim(display_name)
      AND display_name !~ '[[:cntrl:]]'
    ),
    CONSTRAINT admin_accounts_password_hash_ck CHECK (
      char_length(password_hash) BETWEEN 50 AND 512
      AND password_hash ~ '^\\$argon2id\\$v=19\\$m=[1-9][0-9]*,t=[1-9][0-9]*,p=[1-9][0-9]*\\$[A-Za-z0-9+/]{16,}\\$[A-Za-z0-9+/]{32,}$'
    ),
    CONSTRAINT admin_accounts_status_ck CHECK (
      status IN ('pending_setup', 'active', 'disabled')
    ),
    CONSTRAINT admin_accounts_timestamps_ck CHECK (
      isfinite(created_at) AND isfinite(updated_at) AND updated_at >= created_at
      AND isfinite(password_changed_at) AND password_changed_at >= created_at
    )
  );

  CREATE TABLE fcmatch.admin_totp_factors (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    admin_id uuid NOT NULL REFERENCES fcmatch.admin_accounts(id),
    status text NOT NULL,
    secret_ciphertext bytea NOT NULL,
    secret_iv bytea NOT NULL,
    secret_tag bytea NOT NULL,
    key_version smallint NOT NULL,
    algorithm text NOT NULL DEFAULT 'SHA1',
    digits smallint NOT NULL DEFAULT 6,
    period_seconds smallint NOT NULL DEFAULT 30,
    last_accepted_step bigint,
    activated_at timestamptz,
    revoked_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT admin_totp_status_ck CHECK (
      (status = 'pending' AND activated_at IS NULL AND revoked_at IS NULL)
      OR (status = 'active' AND activated_at IS NOT NULL AND revoked_at IS NULL)
      OR (status = 'revoked' AND revoked_at IS NOT NULL)
    ),
    CONSTRAINT admin_totp_cipher_ck CHECK (
      octet_length(secret_ciphertext) BETWEEN 16 AND 128
      AND octet_length(secret_iv) = 12
      AND octet_length(secret_tag) = 16
      AND key_version >= 1
    ),
    CONSTRAINT admin_totp_params_ck CHECK (
      algorithm = 'SHA1' AND digits = 6 AND period_seconds = 30
    ),
    CONSTRAINT admin_totp_step_ck CHECK (
      last_accepted_step IS NULL OR last_accepted_step >= 0
    ),
    CONSTRAINT admin_totp_timestamps_ck CHECK (
      isfinite(created_at) AND isfinite(updated_at) AND updated_at >= created_at
      AND (activated_at IS NULL OR (isfinite(activated_at) AND activated_at >= created_at))
      AND (revoked_at IS NULL OR (isfinite(revoked_at) AND revoked_at >= created_at))
    )
  );

  CREATE UNIQUE INDEX admin_totp_one_active_uq
    ON fcmatch.admin_totp_factors (admin_id)
    WHERE status = 'active';
  CREATE UNIQUE INDEX admin_totp_one_pending_uq
    ON fcmatch.admin_totp_factors (admin_id)
    WHERE status = 'pending';

  CREATE TABLE fcmatch.admin_recovery_codes (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    admin_id uuid NOT NULL REFERENCES fcmatch.admin_accounts(id),
    batch_id uuid NOT NULL,
    code_hash bytea NOT NULL,
    used_at timestamptz,
    revoked_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT admin_recovery_code_hash_uq UNIQUE (code_hash),
    CONSTRAINT admin_recovery_code_hash_ck CHECK (octet_length(code_hash) = 32),
    CONSTRAINT admin_recovery_code_terminal_ck CHECK (
      NOT (used_at IS NOT NULL AND revoked_at IS NOT NULL)
    ),
    CONSTRAINT admin_recovery_code_timestamps_ck CHECK (
      isfinite(created_at)
      AND (used_at IS NULL OR (isfinite(used_at) AND used_at >= created_at))
      AND (revoked_at IS NULL OR (isfinite(revoked_at) AND revoked_at >= created_at))
    )
  );

  CREATE INDEX admin_recovery_codes_unused_idx
    ON fcmatch.admin_recovery_codes (admin_id, created_at)
    WHERE used_at IS NULL AND revoked_at IS NULL;

  CREATE TABLE fcmatch.admin_auth_challenges (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    admin_id uuid NOT NULL REFERENCES fcmatch.admin_accounts(id),
    purpose text NOT NULL,
    token_hash bytea NOT NULL,
    client_origin text NOT NULL,
    csrf_binding text NOT NULL,
    device text NOT NULL,
    failed_totp_attempts smallint NOT NULL DEFAULT 0,
    failed_recovery_attempts smallint NOT NULL DEFAULT 0,
    expires_at timestamptz NOT NULL,
    consumed_at timestamptz,
    revoked_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT admin_challenges_hash_uq UNIQUE (token_hash),
    CONSTRAINT admin_challenges_hash_ck CHECK (octet_length(token_hash) = 32),
    CONSTRAINT admin_challenges_purpose_ck CHECK (
      purpose IN ('login_mfa', 'reauth_mfa')
    ),
    CONSTRAINT admin_challenges_origin_ck CHECK (
      char_length(client_origin) <= 255
      AND client_origin ~ '^(https://[a-z0-9.-]+(:[0-9]{1,5})?|http://(localhost|127[.]0[.]0[.]1|\\[::1\\])(:[0-9]{1,5})?)$'
    ),
    CONSTRAINT admin_challenges_csrf_ck CHECK (
      char_length(csrf_binding) BETWEEN 1 AND 128
    ),
    CONSTRAINT admin_challenges_device_ck CHECK (
      char_length(device) BETWEEN 1 AND 200 AND device = btrim(device)
    ),
    CONSTRAINT admin_challenges_attempts_ck CHECK (
      failed_totp_attempts >= 0 AND failed_recovery_attempts >= 0
    ),
    CONSTRAINT admin_challenges_timestamps_ck CHECK (
      isfinite(created_at) AND isfinite(updated_at) AND updated_at >= created_at
      AND isfinite(expires_at) AND expires_at > created_at
      AND expires_at <= created_at + interval '10 minutes'
      AND (consumed_at IS NULL OR (isfinite(consumed_at) AND consumed_at >= created_at AND consumed_at < expires_at))
      AND (revoked_at IS NULL OR (isfinite(revoked_at) AND revoked_at >= created_at))
    )
  );

  CREATE INDEX admin_challenges_active_idx
    ON fcmatch.admin_auth_challenges (admin_id, purpose, expires_at)
    WHERE consumed_at IS NULL AND revoked_at IS NULL;
  CREATE INDEX admin_challenges_expiry_idx
    ON fcmatch.admin_auth_challenges (expires_at);

  CREATE TABLE fcmatch.admin_sessions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    admin_id uuid NOT NULL REFERENCES fcmatch.admin_accounts(id),
    family_id uuid NOT NULL REFERENCES fcmatch.admin_sessions(id),
    parent_id uuid REFERENCES fcmatch.admin_sessions(id),
    refresh_token_hash bytea NOT NULL,
    client_origin text NOT NULL,
    device text NOT NULL,
    auth_method text NOT NULL,
    expires_at timestamptz NOT NULL,
    idle_expires_at timestamptz NOT NULL,
    last_activity_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    recent_auth_at timestamptz,
    consumed_at timestamptz,
    revoked_at timestamptz,
    revocation_reason text,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT admin_sessions_refresh_hash_uq UNIQUE (refresh_token_hash),
    CONSTRAINT admin_sessions_parent_uq UNIQUE (parent_id),
    CONSTRAINT admin_sessions_hash_ck CHECK (octet_length(refresh_token_hash) = 32),
    CONSTRAINT admin_sessions_root_ck CHECK (
      (parent_id IS NULL AND id = family_id)
      OR (parent_id IS NOT NULL AND id <> family_id AND id <> parent_id)
    ),
    CONSTRAINT admin_sessions_origin_ck CHECK (
      char_length(client_origin) <= 255
      AND client_origin ~ '^(https://[a-z0-9.-]+(:[0-9]{1,5})?|http://(localhost|127[.]0[.]0[.]1|\\[::1\\])(:[0-9]{1,5})?)$'
    ),
    CONSTRAINT admin_sessions_device_ck CHECK (
      char_length(device) BETWEEN 1 AND 200 AND device = btrim(device)
    ),
    CONSTRAINT admin_sessions_auth_method_ck CHECK (
      auth_method IN ('totp', 'recovery_code')
    ),
    CONSTRAINT admin_sessions_revocation_reason_ck CHECK (
      (revoked_at IS NULL AND revocation_reason IS NULL)
      OR (revoked_at IS NOT NULL AND revocation_reason IN (
        'logout',
        'logout_all',
        'replaced_by_new_login',
        'replay_detected',
        'password_changed',
        'totp_rotated',
        'exceptional_recovery',
        'account_disabled',
        'expired'
      ))
    ),
    CONSTRAINT admin_sessions_timestamps_ck CHECK (
      isfinite(created_at) AND isfinite(updated_at) AND updated_at >= created_at
      AND isfinite(expires_at) AND expires_at > created_at
      AND expires_at <= created_at + interval '8 hours'
      AND isfinite(idle_expires_at) AND idle_expires_at > created_at
      AND idle_expires_at <= expires_at
      AND isfinite(last_activity_at) AND (parent_id IS NOT NULL OR last_activity_at >= created_at)
      AND (recent_auth_at IS NULL OR (isfinite(recent_auth_at) AND (parent_id IS NOT NULL OR recent_auth_at >= created_at)))
      AND (consumed_at IS NULL OR (isfinite(consumed_at) AND consumed_at >= created_at AND consumed_at < expires_at))
      AND (revoked_at IS NULL OR (isfinite(revoked_at) AND revoked_at >= created_at))
    )
  );

  CREATE INDEX admin_sessions_admin_idx
    ON fcmatch.admin_sessions (admin_id, expires_at);
  CREATE INDEX admin_sessions_family_idx
    ON fcmatch.admin_sessions (family_id, created_at);
  CREATE INDEX admin_sessions_expiry_idx
    ON fcmatch.admin_sessions (expires_at);
  CREATE UNIQUE INDEX admin_sessions_one_active_family_uq
    ON fcmatch.admin_sessions (admin_id)
    WHERE parent_id IS NULL AND revoked_at IS NULL;
  CREATE UNIQUE INDEX admin_sessions_one_current_per_family_uq
    ON fcmatch.admin_sessions (family_id)
    WHERE consumed_at IS NULL AND revoked_at IS NULL;

  CREATE TABLE fcmatch.admin_auth_attempts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    scope text NOT NULL,
    key_hash bytea NOT NULL,
    attempts integer NOT NULL DEFAULT 0,
    window_started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    locked_until timestamptz,
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT admin_attempts_key_uq UNIQUE (scope, key_hash),
    CONSTRAINT admin_attempts_scope_ck CHECK (
      scope IN (
        'admin_login_ip',
        'admin_login_identity',
        'admin_mfa_ip',
        'admin_mfa_identity',
        'admin_recovery_ip',
        'admin_recovery_identity',
        'admin_reauth_identity',
        'admin_password_change_identity'
      )
    ),
    CONSTRAINT admin_attempts_hash_ck CHECK (octet_length(key_hash) = 32),
    CONSTRAINT admin_attempts_count_ck CHECK (attempts >= 0),
    CONSTRAINT admin_attempts_timestamps_ck CHECK (
      isfinite(created_at) AND isfinite(updated_at) AND updated_at >= created_at
      AND isfinite(window_started_at) AND isfinite(expires_at) AND expires_at > window_started_at
      AND (locked_until IS NULL OR (
        isfinite(locked_until) AND locked_until >= window_started_at AND locked_until <= expires_at
      ))
    )
  );

  CREATE INDEX admin_attempts_expiry_idx
    ON fcmatch.admin_auth_attempts (expires_at);

  CREATE TABLE fcmatch.admin_audit_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    actor_type text NOT NULL,
    actor_admin_id uuid REFERENCES fcmatch.admin_accounts(id),
    action text NOT NULL,
    resource_type text NOT NULL,
    resource_id text,
    case_id uuid,
    outcome text NOT NULL,
    reason text,
    correlation_id uuid NOT NULL,
    metadata jsonb NOT NULL DEFAULT '{}',
    CONSTRAINT admin_audit_actor_type_ck CHECK (
      actor_type IN ('owner', 'operator_cli', 'system')
    ),
    CONSTRAINT admin_audit_outcome_ck CHECK (
      outcome IN ('success', 'failure', 'denied')
    ),
    CONSTRAINT admin_audit_action_ck CHECK (
      char_length(action) BETWEEN 3 AND 80 AND action ~ '^[a-z0-9_]+$'
    ),
    CONSTRAINT admin_audit_resource_type_ck CHECK (
      char_length(resource_type) BETWEEN 2 AND 60 AND resource_type ~ '^[a-z0-9_]+$'
    ),
    CONSTRAINT admin_audit_resource_id_ck CHECK (
      resource_id IS NULL OR (char_length(resource_id) BETWEEN 1 AND 120 AND resource_id !~ '[[:cntrl:]]')
    ),
    CONSTRAINT admin_audit_reason_ck CHECK (
      reason IS NULL OR (char_length(reason) BETWEEN 1 AND 500 AND reason = btrim(reason) AND reason !~ '[[:cntrl:]]')
    ),
    CONSTRAINT admin_audit_metadata_ck CHECK (
      jsonb_typeof(metadata) = 'object'
    )
  );

  CREATE INDEX admin_audit_occurred_idx
    ON fcmatch.admin_audit_events (occurred_at DESC, id DESC);
  CREATE INDEX admin_audit_action_occurred_idx
    ON fcmatch.admin_audit_events (action, occurred_at DESC, id DESC);
  CREATE INDEX admin_audit_resource_idx
    ON fcmatch.admin_audit_events (resource_type, resource_id, occurred_at DESC, id DESC)
    WHERE resource_id IS NOT NULL;

  CREATE FUNCTION fcmatch.admin_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
  BEGIN
    IF NEW.id IS DISTINCT FROM OLD.id OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'La identidad y fecha de creación son inmutables.';
    END IF;
    IF TG_TABLE_NAME = 'admin_accounts' THEN
      IF NEW.singleton_key IS DISTINCT FROM OLD.singleton_key THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'La clave singleton del propietario es inmutable.';
      END IF;
    ELSIF TG_TABLE_NAME = 'admin_totp_factors' THEN
      IF ROW(NEW.admin_id, NEW.algorithm, NEW.digits, NEW.period_seconds)
        IS DISTINCT FROM ROW(OLD.admin_id, OLD.algorithm, OLD.digits, OLD.period_seconds)
        OR (OLD.activated_at IS NOT NULL AND NEW.activated_at IS DISTINCT FROM OLD.activated_at)
        OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at)
        OR (OLD.last_accepted_step IS NOT NULL AND (NEW.last_accepted_step IS NULL OR NEW.last_accepted_step < OLD.last_accepted_step))
        OR (NEW.key_version = OLD.key_version AND ROW(NEW.secret_ciphertext, NEW.secret_iv, NEW.secret_tag)
            IS DISTINCT FROM ROW(OLD.secret_ciphertext, OLD.secret_iv, OLD.secret_tag)) THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'El factor TOTP y sus marcas son inmutables.';
      END IF;
    ELSIF TG_TABLE_NAME = 'admin_auth_challenges' THEN
      IF ROW(NEW.admin_id, NEW.purpose, NEW.token_hash, NEW.client_origin, NEW.csrf_binding, NEW.device, NEW.expires_at)
        IS DISTINCT FROM ROW(OLD.admin_id, OLD.purpose, OLD.token_hash, OLD.client_origin, OLD.csrf_binding, OLD.device, OLD.expires_at)
        OR (OLD.consumed_at IS NOT NULL AND NEW.consumed_at IS DISTINCT FROM OLD.consumed_at)
        OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at) THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'El desafío MFA y sus marcas terminales son inmutables.';
      END IF;
    ELSIF TG_TABLE_NAME = 'admin_sessions' THEN
      IF ROW(NEW.admin_id, NEW.family_id, NEW.parent_id, NEW.refresh_token_hash,
        NEW.client_origin, NEW.device, NEW.auth_method, NEW.expires_at)
        IS DISTINCT FROM ROW(OLD.admin_id, OLD.family_id, OLD.parent_id, OLD.refresh_token_hash,
        OLD.client_origin, OLD.device, OLD.auth_method, OLD.expires_at)
        OR (OLD.consumed_at IS NOT NULL AND NEW.consumed_at IS DISTINCT FROM OLD.consumed_at)
        OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at)
        OR (OLD.revocation_reason IS NOT NULL AND NEW.revocation_reason IS DISTINCT FROM OLD.revocation_reason)
        OR NEW.idle_expires_at < OLD.idle_expires_at
        OR NEW.last_activity_at < OLD.last_activity_at
        OR (OLD.recent_auth_at IS NOT NULL AND (NEW.recent_auth_at IS NULL OR NEW.recent_auth_at < OLD.recent_auth_at)) THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Los metadatos de sesión administrativa y marcas terminales son inmutables.';
      END IF;
    ELSIF TG_TABLE_NAME = 'admin_auth_attempts' THEN
      IF ROW(NEW.scope, NEW.key_hash) IS DISTINCT FROM ROW(OLD.scope, OLD.key_hash) THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'La clave del contador administrativo es inmutable.';
      END IF;
    END IF;
    NEW.updated_at := greatest(clock_timestamp(), OLD.updated_at);
    RETURN NEW;
  END;
  $function$;

  CREATE TRIGGER admin_accounts_guard_update BEFORE UPDATE ON fcmatch.admin_accounts
    FOR EACH ROW EXECUTE FUNCTION fcmatch.admin_guard_update();
  CREATE TRIGGER admin_totp_factors_guard_update BEFORE UPDATE ON fcmatch.admin_totp_factors
    FOR EACH ROW EXECUTE FUNCTION fcmatch.admin_guard_update();
  CREATE TRIGGER admin_auth_challenges_guard_update BEFORE UPDATE ON fcmatch.admin_auth_challenges
    FOR EACH ROW EXECUTE FUNCTION fcmatch.admin_guard_update();
  CREATE TRIGGER admin_sessions_guard_update BEFORE UPDATE ON fcmatch.admin_sessions
    FOR EACH ROW EXECUTE FUNCTION fcmatch.admin_guard_update();
  CREATE TRIGGER admin_auth_attempts_guard_update BEFORE UPDATE ON fcmatch.admin_auth_attempts
    FOR EACH ROW EXECUTE FUNCTION fcmatch.admin_guard_update();

  CREATE FUNCTION fcmatch.admin_recovery_codes_guard_update() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
  BEGIN
    IF ROW(NEW.id, NEW.admin_id, NEW.batch_id, NEW.code_hash, NEW.created_at)
      IS DISTINCT FROM ROW(OLD.id, OLD.admin_id, OLD.batch_id, OLD.code_hash, OLD.created_at)
      OR (OLD.used_at IS NOT NULL AND NEW.used_at IS DISTINCT FROM OLD.used_at)
      OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at) THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'El código de recuperación y sus marcas terminales son inmutables.';
    END IF;
    RETURN NEW;
  END;
  $function$;

  CREATE TRIGGER admin_recovery_codes_guard_update BEFORE UPDATE ON fcmatch.admin_recovery_codes
    FOR EACH ROW EXECUTE FUNCTION fcmatch.admin_recovery_codes_guard_update();

  CREATE FUNCTION fcmatch.admin_sessions_guard_insert() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
  DECLARE
    root_row fcmatch.admin_sessions%ROWTYPE;
    parent_row fcmatch.admin_sessions%ROWTYPE;
  BEGIN
    IF NEW.parent_id IS NULL THEN
      RETURN NEW;
    END IF;
    SELECT * INTO root_row FROM fcmatch.admin_sessions WHERE id = NEW.family_id FOR UPDATE;
    IF NOT FOUND OR root_row.parent_id IS NOT NULL OR root_row.id <> root_row.family_id
      OR root_row.revoked_at IS NOT NULL
      OR ROW(NEW.admin_id, NEW.client_origin, NEW.device, NEW.auth_method, NEW.expires_at)
        IS DISTINCT FROM ROW(root_row.admin_id, root_row.client_origin, root_row.device, root_row.auth_method, root_row.expires_at) THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'La familia de sesión administrativa no es válida.';
    END IF;
    SELECT * INTO parent_row FROM fcmatch.admin_sessions WHERE id = NEW.parent_id FOR KEY SHARE;
    IF NOT FOUND OR parent_row.family_id <> NEW.family_id OR parent_row.consumed_at IS NULL
      OR parent_row.revoked_at IS NOT NULL OR NEW.created_at < parent_row.created_at THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'El predecesor de sesión administrativa no es válido.';
    END IF;
    RETURN NEW;
  END;
  $function$;

  CREATE TRIGGER admin_sessions_guard_insert BEFORE INSERT ON fcmatch.admin_sessions
    FOR EACH ROW EXECUTE FUNCTION fcmatch.admin_sessions_guard_insert();

  CREATE FUNCTION fcmatch.admin_active_mfa_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
  DECLARE
    target_admin_id uuid;
    account_status text;
  BEGIN
    IF TG_TABLE_NAME = 'admin_accounts' THEN
      target_admin_id := NEW.id;
    ELSIF TG_OP = 'DELETE' THEN
      target_admin_id := OLD.admin_id;
    ELSE
      target_admin_id := NEW.admin_id;
    END IF;

    SELECT status INTO account_status FROM fcmatch.admin_accounts WHERE id = target_admin_id;
    IF account_status = 'active' AND NOT EXISTS (
      SELECT 1 FROM fcmatch.admin_totp_factors
      WHERE admin_id = target_admin_id AND status = 'active' AND activated_at IS NOT NULL AND revoked_at IS NULL
    ) THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Una cuenta administrativa activa requiere un factor TOTP verificado.';
    END IF;
    RETURN NULL;
  END;
  $function$;

  CREATE CONSTRAINT TRIGGER admin_accounts_active_mfa_guard
    AFTER INSERT OR UPDATE ON fcmatch.admin_accounts
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION fcmatch.admin_active_mfa_guard();

  CREATE CONSTRAINT TRIGGER admin_totp_active_mfa_guard
    AFTER UPDATE OR DELETE ON fcmatch.admin_totp_factors
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION fcmatch.admin_active_mfa_guard();

  CREATE FUNCTION fcmatch.admin_audit_immutable_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
  BEGIN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'La auditoría administrativa es inmutable.';
  END;
  $function$;

  CREATE TRIGGER admin_audit_immutable_guard
    BEFORE UPDATE OR DELETE ON fcmatch.admin_audit_events
    FOR EACH ROW EXECUTE FUNCTION fcmatch.admin_audit_immutable_guard();
`);

exports.down = () => {
  throw new Error(
    'Migración administrativa con auditoría inmutable: requiere restauración explícita, nunca Down automático.',
  );
};
