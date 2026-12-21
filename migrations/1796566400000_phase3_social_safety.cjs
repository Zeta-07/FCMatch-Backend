/* global exports */
/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) => {
  pgm.sql(`
    CREATE TABLE fcmatch.friend_requests (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      sender_id uuid NOT NULL REFERENCES fcmatch.users(id),
      recipient_id uuid NOT NULL REFERENCES fcmatch.users(id),
      pair_low_id uuid NOT NULL,
      pair_high_id uuid NOT NULL,
      status text NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'accepted', 'rejected', 'cancelled', 'invalidated')),
      invalidation_reason text
        CHECK (invalidation_reason IS NULL OR invalidation_reason IN ('blocked', 'account_deleted')),
      responded_at timestamptz CHECK (responded_at IS NULL OR isfinite(responded_at)),
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT friend_requests_distinct_users_ck CHECK (sender_id <> recipient_id),
      CONSTRAINT friend_requests_canonical_pair_ck CHECK (
        pair_low_id = LEAST(sender_id, recipient_id)
        AND pair_high_id = GREATEST(sender_id, recipient_id)
        AND pair_low_id < pair_high_id
      ),
      CONSTRAINT friend_requests_status_fields_ck CHECK (
        (status = 'pending' AND responded_at IS NULL AND invalidation_reason IS NULL)
        OR (status = 'invalidated' AND responded_at IS NOT NULL AND invalidation_reason IS NOT NULL)
        OR (status IN ('accepted', 'rejected', 'cancelled') AND responded_at IS NOT NULL AND invalidation_reason IS NULL)
      ),
      CONSTRAINT friend_requests_timestamps_ck CHECK (
        isfinite(created_at) AND isfinite(updated_at) AND updated_at >= created_at
      )
    );
    CREATE UNIQUE INDEX friend_requests_pending_pair_uq
      ON fcmatch.friend_requests (pair_low_id, pair_high_id)
      WHERE status = 'pending';
    CREATE INDEX friend_requests_recipient_pending_idx
      ON fcmatch.friend_requests (recipient_id, created_at DESC, id DESC)
      WHERE status = 'pending';
    CREATE INDEX friend_requests_sender_pending_idx
      ON fcmatch.friend_requests (sender_id, created_at DESC, id DESC)
      WHERE status = 'pending';
    CREATE INDEX friend_requests_sender_rate_idx
      ON fcmatch.friend_requests (sender_id, created_at DESC);
    CREATE INDEX friend_requests_cooldown_idx
      ON fcmatch.friend_requests (sender_id, recipient_id, status, responded_at DESC)
      WHERE status IN ('rejected', 'cancelled');

    CREATE FUNCTION fcmatch.friend_requests_guard() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
    BEGIN
      IF ROW(NEW.id, NEW.sender_id, NEW.recipient_id, NEW.pair_low_id, NEW.pair_high_id, NEW.created_at)
         IS DISTINCT FROM
         ROW(OLD.id, OLD.sender_id, OLD.recipient_id, OLD.pair_low_id, OLD.pair_high_id, OLD.created_at) THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'La identidad de la solicitud de amistad es inmutable.';
      END IF;
      IF OLD.status <> 'pending' THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Una solicitud de amistad resuelta no puede modificarse.';
      END IF;
      NEW.updated_at := greatest(clock_timestamp(), OLD.updated_at);
      RETURN NEW;
    END;
    $function$;
    CREATE TRIGGER friend_requests_guard BEFORE UPDATE ON fcmatch.friend_requests
      FOR EACH ROW EXECUTE FUNCTION fcmatch.friend_requests_guard();

    CREATE TABLE fcmatch.friendships (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_low_id uuid NOT NULL REFERENCES fcmatch.users(id),
      user_high_id uuid NOT NULL REFERENCES fcmatch.users(id),
      origin_request_id uuid NOT NULL REFERENCES fcmatch.friend_requests(id),
      status text NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'removed')),
      removed_by uuid REFERENCES fcmatch.users(id),
      removed_at timestamptz CHECK (removed_at IS NULL OR isfinite(removed_at)),
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT friendships_canonical_pair_ck CHECK (user_low_id < user_high_id),
      CONSTRAINT friendships_origin_request_uq UNIQUE (origin_request_id),
      CONSTRAINT friendships_status_fields_ck CHECK (
        (status = 'active' AND removed_by IS NULL AND removed_at IS NULL)
        OR (status = 'removed' AND removed_at IS NOT NULL AND (removed_by IS NULL OR removed_by IN (user_low_id, user_high_id)))
      ),
      CONSTRAINT friendships_timestamps_ck CHECK (
        isfinite(created_at) AND isfinite(updated_at) AND updated_at >= created_at
      )
    );
    CREATE UNIQUE INDEX friendships_active_pair_uq
      ON fcmatch.friendships (user_low_id, user_high_id)
      WHERE status = 'active';
    CREATE INDEX friendships_low_active_idx
      ON fcmatch.friendships (user_low_id, created_at DESC, id DESC)
      WHERE status = 'active';
    CREATE INDEX friendships_high_active_idx
      ON fcmatch.friendships (user_high_id, created_at DESC, id DESC)
      WHERE status = 'active';

    CREATE FUNCTION fcmatch.friendships_guard() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
    BEGIN
      IF ROW(NEW.id, NEW.user_low_id, NEW.user_high_id, NEW.origin_request_id, NEW.created_at)
         IS DISTINCT FROM
         ROW(OLD.id, OLD.user_low_id, OLD.user_high_id, OLD.origin_request_id, OLD.created_at) THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'La identidad de la amistad es inmutable.';
      END IF;
      IF OLD.status = 'removed' THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Una amistad eliminada no puede reactivarse.';
      END IF;
      NEW.updated_at := greatest(clock_timestamp(), OLD.updated_at);
      RETURN NEW;
    END;
    $function$;
    CREATE TRIGGER friendships_guard BEFORE UPDATE ON fcmatch.friendships
      FOR EACH ROW EXECUTE FUNCTION fcmatch.friendships_guard();

    CREATE TABLE fcmatch.user_blocks (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      blocker_id uuid NOT NULL REFERENCES fcmatch.users(id),
      blocked_id uuid NOT NULL REFERENCES fcmatch.users(id),
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT user_blocks_distinct_users_ck CHECK (blocker_id <> blocked_id),
      CONSTRAINT user_blocks_pair_uq UNIQUE (blocker_id, blocked_id),
      CONSTRAINT user_blocks_timestamps_ck CHECK (isfinite(created_at))
    );
    CREATE INDEX user_blocks_blocker_idx
      ON fcmatch.user_blocks (blocker_id, created_at DESC, id DESC);
    CREATE INDEX user_blocks_blocked_idx
      ON fcmatch.user_blocks (blocked_id, blocker_id);

    CREATE TABLE fcmatch.tournament_invitations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      tournament_id uuid NOT NULL REFERENCES fcmatch.tournaments(id),
      inviter_user_id uuid NOT NULL REFERENCES fcmatch.users(id),
      invitee_user_id uuid NOT NULL REFERENCES fcmatch.users(id),
      status text NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'accepted', 'rejected', 'revoked', 'invalidated')),
      invalidation_reason text
        CHECK (
          invalidation_reason IS NULL
          OR invalidation_reason IN ('blocked', 'tournament_closed', 'tournament_cancelled', 'member_ineligible', 'account_deleted')
        ),
      responded_at timestamptz CHECK (responded_at IS NULL OR isfinite(responded_at)),
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT tournament_invitations_distinct_users_ck CHECK (inviter_user_id <> invitee_user_id),
      CONSTRAINT tournament_invitations_status_fields_ck CHECK (
        (status = 'pending' AND responded_at IS NULL AND invalidation_reason IS NULL)
        OR (status = 'invalidated' AND responded_at IS NOT NULL AND invalidation_reason IS NOT NULL)
        OR (status IN ('accepted', 'rejected', 'revoked') AND responded_at IS NOT NULL AND invalidation_reason IS NULL)
      ),
      CONSTRAINT tournament_invitations_timestamps_ck CHECK (
        isfinite(created_at) AND isfinite(updated_at) AND updated_at >= created_at
      )
    );
    CREATE UNIQUE INDEX tournament_invitations_pending_uq
      ON fcmatch.tournament_invitations (tournament_id, invitee_user_id)
      WHERE status = 'pending';
    CREATE INDEX tournament_invitations_invitee_idx
      ON fcmatch.tournament_invitations (invitee_user_id, status, created_at DESC, id DESC);
    CREATE INDEX tournament_invitations_tournament_idx
      ON fcmatch.tournament_invitations (tournament_id, status, created_at DESC, id DESC);
    CREATE INDEX tournament_invitations_inviter_rate_idx
      ON fcmatch.tournament_invitations (inviter_user_id, created_at DESC);
    CREATE INDEX tournament_invitations_cooldown_idx
      ON fcmatch.tournament_invitations (tournament_id, invitee_user_id, status, responded_at DESC)
      WHERE status IN ('rejected', 'revoked');

    CREATE FUNCTION fcmatch.tournament_invitations_guard() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
    BEGIN
      IF ROW(NEW.id, NEW.tournament_id, NEW.inviter_user_id, NEW.invitee_user_id, NEW.created_at)
         IS DISTINCT FROM
         ROW(OLD.id, OLD.tournament_id, OLD.inviter_user_id, OLD.invitee_user_id, OLD.created_at) THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'La identidad de la invitación de torneo es inmutable.';
      END IF;
      IF OLD.status <> 'pending' THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Una invitación de torneo resuelta no puede modificarse.';
      END IF;
      NEW.updated_at := greatest(clock_timestamp(), OLD.updated_at);
      RETURN NEW;
    END;
    $function$;
    CREATE TRIGGER tournament_invitations_guard BEFORE UPDATE ON fcmatch.tournament_invitations
      FOR EACH ROW EXECUTE FUNCTION fcmatch.tournament_invitations_guard();

    CREATE TABLE fcmatch.safety_reports (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      reporter_user_id uuid NOT NULL REFERENCES fcmatch.users(id),
      reported_user_id uuid REFERENCES fcmatch.users(id),
      target_type text NOT NULL CHECK (
        target_type IN (
          'user',
          'profile',
          'avatar',
          'tournament_name',
          'tournament_description',
          'match_evidence'
        )
      ),
      target_id uuid NOT NULL,
      tournament_id uuid REFERENCES fcmatch.tournaments(id),
      match_id uuid REFERENCES fcmatch.matches(id),
      content_version text NOT NULL CHECK (content_version ~ '^[a-f0-9]{64}$'),
      category text NOT NULL CHECK (
        category IN (
          'harassment_discrimination_threats',
          'sexual_or_child_safety',
          'impersonation_or_privacy',
          'violence_or_offensive',
          'spam_or_other'
        )
      ),
      detail text CHECK (
        detail IS NULL
        OR (char_length(detail) BETWEEN 1 AND 500 AND detail = btrim(detail) AND detail !~ E'[\\x01-\\x1f\\x7f]')
      ),
      context_snapshot jsonb NOT NULL CHECK (jsonb_typeof(context_snapshot) = 'object'),
      status text NOT NULL DEFAULT 'received' CHECK (status IN ('received')),
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT safety_reports_not_self_ck CHECK (
        reported_user_id IS NULL OR reporter_user_id <> reported_user_id
      ),
      CONSTRAINT safety_reports_dedup_uq UNIQUE (reporter_user_id, target_type, target_id, content_version),
      CONSTRAINT safety_reports_timestamps_ck CHECK (isfinite(created_at))
    );
    CREATE INDEX safety_reports_reporter_rate_idx
      ON fcmatch.safety_reports (reporter_user_id, created_at DESC);
    CREATE INDEX safety_reports_created_idx
      ON fcmatch.safety_reports (created_at DESC, id DESC);

    CREATE FUNCTION fcmatch.safety_reports_guard() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
    BEGIN
      IF ROW(
        NEW.id,
        NEW.reporter_user_id,
        NEW.reported_user_id,
        NEW.target_type,
        NEW.target_id,
        NEW.tournament_id,
        NEW.match_id,
        NEW.content_version,
        NEW.category,
        NEW.detail,
        NEW.context_snapshot,
        NEW.created_at
      ) IS DISTINCT FROM ROW(
        OLD.id,
        OLD.reporter_user_id,
        OLD.reported_user_id,
        OLD.target_type,
        OLD.target_id,
        OLD.tournament_id,
        OLD.match_id,
        OLD.content_version,
        OLD.category,
        OLD.detail,
        OLD.context_snapshot,
        OLD.created_at
      ) THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Los metadatos y el snapshot de una denuncia son inmutables.';
      END IF;
      RETURN NEW;
    END;
    $function$;
    CREATE TRIGGER safety_reports_guard BEFORE UPDATE ON fcmatch.safety_reports
      FOR EACH ROW EXECUTE FUNCTION fcmatch.safety_reports_guard();
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = (pgm) => {
  pgm.sql(`
    DROP TABLE fcmatch.safety_reports;
    DROP FUNCTION fcmatch.safety_reports_guard();
    DROP TABLE fcmatch.tournament_invitations;
    DROP FUNCTION fcmatch.tournament_invitations_guard();
    DROP TABLE fcmatch.user_blocks;
    DROP TABLE fcmatch.friendships;
    DROP FUNCTION fcmatch.friendships_guard();
    DROP TABLE fcmatch.friend_requests;
    DROP FUNCTION fcmatch.friend_requests_guard();
  `);
};
