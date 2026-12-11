/* global exports */
exports.up = (pgm) =>
  pgm.sql(`
  ALTER TABLE fcmatch.tournament_members ADD COLUMN participation_status text NOT NULL DEFAULT 'none'
    CHECK(participation_status IN ('none','unknown','active','withdrawn','expelled','disqualified'));
  -- Earlier administrative withdrawals erased participation. Do not manufacture
  -- a history (or a date) for existing non-playing memberships.
  UPDATE fcmatch.tournament_members SET participation_status=CASE
    WHEN is_participant THEN status
    WHEN status<>'active' THEN status
    ELSE 'unknown' END;
  CREATE TABLE fcmatch.member_participation_history (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    member_id uuid NOT NULL REFERENCES fcmatch.tournament_members(id) ON DELETE CASCADE,
    participation_status text NOT NULL CHECK(participation_status IN ('none','unknown','active','withdrawn','expelled','disqualified')),
    source text NOT NULL CHECK(source IN ('migration','transition')),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
  );
  CREATE INDEX member_participation_history_member_idx ON fcmatch.member_participation_history(member_id,id);
  INSERT INTO fcmatch.member_participation_history(member_id,participation_status,source)
    SELECT id,participation_status,'migration' FROM fcmatch.tournament_members;
  CREATE FUNCTION fcmatch.member_participation_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
  BEGIN
    -- The existing membership guard takes the parent tournament lock first.
    IF TG_OP='INSERT' THEN
      NEW.participation_status=CASE WHEN NEW.is_participant THEN NEW.status ELSE 'none' END;
      IF NEW.is_collaborator AND NOT (NEW.is_participant AND NEW.status='active') THEN
        RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Los nuevos colaboradores deben ser jugadores activos.';
      END IF;
    ELSE
      IF NEW.is_collaborator AND NOT OLD.is_collaborator AND NOT (NEW.is_participant AND NEW.status='active') THEN
        RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Los nuevos colaboradores deben ser jugadores activos.';
      END IF;
      NEW.participation_status=CASE
        WHEN NEW.is_participant AND NEW.status='active' THEN 'active'
        WHEN NEW.status<>'active' THEN NEW.status
        WHEN OLD.participation_status='active' AND NOT NEW.is_participant THEN 'withdrawn'
        ELSE OLD.participation_status END;
    END IF;
    RETURN NEW;
  END $$;
  CREATE TRIGGER zz_member_participation_guard BEFORE INSERT OR UPDATE ON fcmatch.tournament_members
    FOR EACH ROW EXECUTE FUNCTION fcmatch.member_participation_guard();
  CREATE FUNCTION fcmatch.member_participation_record() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
  BEGIN
    IF TG_OP='INSERT' THEN
      INSERT INTO fcmatch.member_participation_history(member_id,participation_status,source) VALUES(NEW.id,NEW.participation_status,'transition');
    ELSIF NEW.participation_status IS DISTINCT FROM OLD.participation_status THEN
      INSERT INTO fcmatch.member_participation_history(member_id,participation_status,source) VALUES(NEW.id,NEW.participation_status,'transition');
    END IF;
    RETURN NEW;
  END $$;
  CREATE TRIGGER member_participation_record AFTER INSERT OR UPDATE ON fcmatch.tournament_members
    FOR EACH ROW EXECUTE FUNCTION fcmatch.member_participation_record();
`);
exports.down = () => {
  throw new Error(
    'El historial de participación requiere conservación; no se admite Down automático.',
  );
};
