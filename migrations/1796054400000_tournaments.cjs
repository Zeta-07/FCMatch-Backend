/* global exports */
/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) => {
  pgm.sql(`
    CREATE TABLE fcmatch.tournaments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      name text,
      description text,
      badge text NOT NULL DEFAULT 'generic' CHECK (badge IN ('generic', 'shield', 'trophy')),
      format text CHECK (format IN ('league', 'knockout', 'groups')),
      max_participants integer,
      advance_mode text CHECK (advance_mode IN ('free', 'rounds')),
      start_date timestamptz CHECK (start_date IS NULL OR isfinite(start_date)),
      status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'open', 'in_progress', 'finished', 'cancelled')),
      -- The composite owner-membership FK below already guarantees the user FK.
      -- Avoid a redundant FK lock on another user's row during ownership transfer.
      organizer_id uuid NOT NULL,
      invite_code text NOT NULL CONSTRAINT tournaments_invite_code_uq UNIQUE,
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT tournaments_name_ck CHECK (name IS NULL OR (char_length(name) BETWEEN 1 AND 120 AND name = btrim(name))),
      CONSTRAINT tournaments_description_ck CHECK (description IS NULL OR char_length(description) BETWEEN 1 AND 2000),
      CONSTRAINT tournaments_code_ck CHECK (invite_code ~ '^[A-Za-z0-9_-]{32}$'),
      CONSTRAINT tournaments_capacity_ck CHECK (max_participants IS NULL OR
        (format IS NOT NULL AND max_participants BETWEEN 8 AND CASE format WHEN 'league' THEN 20 WHEN 'groups' THEN 32 ELSE 64 END)),
      CONSTRAINT tournaments_mode_ck CHECK (advance_mode IS NULL OR (format IS NOT NULL AND format IN ('league', 'groups'))),
      CONSTRAINT tournaments_configuration_ck CHECK (status NOT IN ('open', 'in_progress', 'finished') OR
        (name IS NOT NULL AND format IS NOT NULL AND max_participants IS NOT NULL AND
         (format = 'knockout' OR advance_mode IS NOT NULL))),
      CONSTRAINT tournaments_timestamps_ck CHECK (isfinite(created_at) AND isfinite(updated_at) AND updated_at >= created_at)
    );
    CREATE INDEX tournaments_organizer_idx ON fcmatch.tournaments (organizer_id, created_at DESC, id DESC);
    CREATE TABLE fcmatch.tournament_members (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      tournament_id uuid NOT NULL REFERENCES fcmatch.tournaments(id),
      user_id uuid NOT NULL REFERENCES fcmatch.users(id),
      is_participant boolean NOT NULL DEFAULT false,
      is_collaborator boolean NOT NULL DEFAULT false,
      status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'withdrawn', 'expelled', 'disqualified')),
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT tournament_members_user_uq UNIQUE (tournament_id, user_id),
      CONSTRAINT tournament_members_collaborator_ck CHECK (NOT is_collaborator OR status = 'active'),
      CONSTRAINT tournament_members_timestamps_ck CHECK (isfinite(created_at) AND isfinite(updated_at) AND updated_at >= created_at)
    );
    CREATE INDEX tournament_members_user_idx ON fcmatch.tournament_members (user_id, tournament_id);
    CREATE INDEX tournament_members_participants_idx ON fcmatch.tournament_members (tournament_id) WHERE is_participant AND status = 'active';
    -- Deferred FK permits atomic creation of the tournament and its non-playing owner.
    ALTER TABLE fcmatch.tournaments ADD CONSTRAINT tournaments_owner_membership_fk
      FOREIGN KEY (id, organizer_id) REFERENCES fcmatch.tournament_members(tournament_id, user_id)
      DEFERRABLE INITIALLY DEFERRED;
    CREATE FUNCTION fcmatch.tournament_members_guard() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
    DECLARE parent fcmatch.tournaments%ROWTYPE; occupied integer;
    BEGIN
      SELECT * INTO parent FROM fcmatch.tournaments WHERE id = NEW.tournament_id FOR UPDATE;
      IF TG_OP = 'UPDATE' THEN
        IF ROW(NEW.id, NEW.tournament_id, NEW.user_id, NEW.created_at) IS DISTINCT FROM ROW(OLD.id, OLD.tournament_id, OLD.user_id, OLD.created_at) THEN
          RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'La identidad de la membresía es inmutable.';
        END IF;
        IF OLD.status IN ('expelled', 'disqualified') AND (
          NEW.status IS DISTINCT FROM OLD.status OR
          (NEW.is_participant AND NOT OLD.is_participant)
        ) THEN
          RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'No se puede reactivar una membresía expulsada o descalificada.';
        END IF;
        NEW.updated_at := greatest(clock_timestamp(), OLD.updated_at);
      END IF;
      IF NEW.user_id = parent.organizer_id AND NEW.status <> 'active' THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'El organizador debe conservar una membresía activa.';
      END IF;
      IF NEW.is_participant AND NEW.status = 'active' THEN
        SELECT count(*) INTO occupied FROM fcmatch.tournament_members
          WHERE tournament_id = NEW.tournament_id AND is_participant AND status = 'active' AND id <> NEW.id;
        IF parent.max_participants IS NULL OR occupied >= parent.max_participants THEN
          RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'tournament_members_capacity_ck', MESSAGE = 'No hay cupo disponible.';
        END IF;
      END IF;
      RETURN NEW;
    END;
    $function$;
    CREATE TRIGGER tournament_members_guard BEFORE INSERT OR UPDATE ON fcmatch.tournament_members
      FOR EACH ROW EXECUTE FUNCTION fcmatch.tournament_members_guard();
    CREATE FUNCTION fcmatch.tournaments_guard() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog AS $function$
    DECLARE occupied integer;
    BEGIN
      IF ROW(NEW.id, NEW.invite_code, NEW.created_at) IS DISTINCT FROM ROW(OLD.id, OLD.invite_code, OLD.created_at) THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'La identidad del torneo es inmutable.';
      END IF;
      SELECT count(*) INTO occupied FROM fcmatch.tournament_members WHERE tournament_id = NEW.id AND is_participant AND status = 'active';
      IF occupied > COALESCE(NEW.max_participants, 0) THEN
        RAISE EXCEPTION USING ERRCODE = '23514', CONSTRAINT = 'tournament_members_capacity_ck', MESSAGE = 'La capacidad es inferior a las inscripciones.';
      END IF;
      IF NEW.organizer_id IS DISTINCT FROM OLD.organizer_id AND NOT EXISTS (
        SELECT 1 FROM fcmatch.tournament_members WHERE tournament_id = NEW.id AND user_id = NEW.organizer_id AND status = 'active'
      ) THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'El organizador debe ser un miembro activo.';
      END IF;
      NEW.updated_at := greatest(clock_timestamp(), OLD.updated_at);
      RETURN NEW;
    END;
    $function$;
    CREATE TRIGGER tournaments_guard BEFORE UPDATE ON fcmatch.tournaments FOR EACH ROW EXECUTE FUNCTION fcmatch.tournaments_guard();
  `);
};
/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.down = (pgm) => {
  pgm.sql(`
    ALTER TABLE fcmatch.tournaments DROP CONSTRAINT tournaments_owner_membership_fk;
    DROP TABLE fcmatch.tournament_members;
    DROP TABLE fcmatch.tournaments;
    DROP FUNCTION fcmatch.tournament_members_guard();
    DROP FUNCTION fcmatch.tournaments_guard();
  `);
};
