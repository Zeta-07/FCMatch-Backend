/* global exports */

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) => {
  pgm.sql(`
    CREATE TABLE fcmatch.notifications (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL REFERENCES fcmatch.users(id) ON DELETE CASCADE,
      type text NOT NULL,
      event_key varchar(200) NOT NULL,
      target jsonb NOT NULL,
      read_at timestamptz,
      deleted_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT notifications_event_uq UNIQUE (user_id, type, event_key),
      CONSTRAINT notifications_type_ck CHECK (type IN (
        'match_created', 'result_reported', 'result_confirmed', 'match_disputed',
        'round_started', 'phase_started', 'friend_request', 'tournament_invitation'
      )),
      CONSTRAINT notifications_event_key_ck CHECK (
        char_length(event_key) BETWEEN 1 AND 200 AND event_key = btrim(event_key)
      ),
      -- Equality to a reconstructed object rejects extra keys and non-string values.
      -- COALESCE rejects missing keys: CHECK alone otherwise accepts SQL NULL.
      CONSTRAINT notifications_target_ck CHECK (COALESCE(
        jsonb_typeof(target) = 'object'
        AND jsonb_typeof(target -> 'id') = 'string'
        AND (target ->> 'id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND (
          (type IN ('match_created', 'result_reported', 'result_confirmed', 'match_disputed')
            AND target = jsonb_build_object('kind', 'match', 'id', target ->> 'id'))
          OR (type IN ('round_started', 'phase_started')
            AND target = jsonb_build_object('kind', 'tournament', 'id', target ->> 'id', 'section', 'matches'))
          OR (type = 'friend_request'
            AND target = jsonb_build_object('kind', 'friend_request', 'id', target ->> 'id'))
          OR (type = 'tournament_invitation'
            AND target = jsonb_build_object('kind', 'tournament_invitation', 'id', target ->> 'id'))
        ), FALSE
      )),
      CONSTRAINT notifications_deleted_read_ck CHECK (deleted_at IS NULL OR read_at IS NOT NULL),
      CONSTRAINT notifications_timestamps_ck CHECK (
        isfinite(created_at) AND isfinite(updated_at) AND updated_at >= created_at
        AND (read_at IS NULL OR (isfinite(read_at) AND read_at >= created_at))
        AND (deleted_at IS NULL OR (isfinite(deleted_at) AND deleted_at >= read_at))
      )
    );

    CREATE INDEX notifications_user_created_idx
      ON fcmatch.notifications (user_id, created_at DESC, id DESC)
      WHERE deleted_at IS NULL;
    CREATE INDEX notifications_user_unread_idx
      ON fcmatch.notifications (user_id, created_at DESC, id DESC)
      WHERE deleted_at IS NULL AND read_at IS NULL;

    -- Keep event identity and tombstones immutable so replay cannot resurrect a deletion.
    CREATE FUNCTION fcmatch.notifications_guard_update() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
    BEGIN
      IF ROW(NEW.id, NEW.user_id, NEW.type, NEW.event_key, NEW.target, NEW.created_at)
        IS DISTINCT FROM ROW(OLD.id, OLD.user_id, OLD.type, OLD.event_key, OLD.target, OLD.created_at)
        OR (OLD.read_at IS NOT NULL AND NEW.read_at IS DISTINCT FROM OLD.read_at)
        OR (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS DISTINCT FROM OLD.deleted_at) THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'La identidad y marcas terminales de la notificación son inmutables.';
      END IF;
      NEW.updated_at := greatest(clock_timestamp(), OLD.updated_at);
      RETURN NEW;
    END;
    $function$;

    CREATE TRIGGER notifications_guard_update BEFORE UPDATE ON fcmatch.notifications
      FOR EACH ROW EXECUTE FUNCTION fcmatch.notifications_guard_update();
  `);
};

/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = (pgm) => {
  pgm.sql(`
    DROP TABLE fcmatch.notifications;
    DROP FUNCTION fcmatch.notifications_guard_update();
  `);
};
