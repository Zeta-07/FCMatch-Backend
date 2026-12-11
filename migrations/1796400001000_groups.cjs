/* global exports */
exports.up = (pgm) =>
  pgm.sql(`
  CREATE TABLE fcmatch.groups (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tournament_id uuid NOT NULL REFERENCES fcmatch.tournaments(id),
    number integer NOT NULL CHECK(number BETWEEN 1 AND 8),
    UNIQUE(tournament_id,number), UNIQUE(tournament_id,id)
  );
  CREATE TABLE fcmatch.group_members (
    tournament_id uuid NOT NULL, group_id uuid NOT NULL, user_id uuid NOT NULL,
    position integer NOT NULL CHECK(position BETWEEN 1 AND 4),
    PRIMARY KEY(tournament_id,user_id), UNIQUE(group_id,position),
    FOREIGN KEY(tournament_id,group_id) REFERENCES fcmatch.groups(tournament_id,id),
    FOREIGN KEY(tournament_id,user_id) REFERENCES fcmatch.tournament_members(tournament_id,user_id)
  );
  CREATE TABLE fcmatch.group_state (
    tournament_id uuid PRIMARY KEY REFERENCES fcmatch.tournaments(id),
    version integer NOT NULL DEFAULT 1 CHECK(version>0),
    group_count integer NOT NULL CHECK(group_count BETWEEN 2 AND 8),
    stage_id uuid UNIQUE REFERENCES fcmatch.stages(id),
    initial_count integer CHECK(initial_count BETWEEN 8 AND 32),
    bracket_slots integer CHECK(bracket_slots IN (4,8,16)),
    lot_seed text CHECK(lot_seed ~ '^[a-f0-9]{64}$'), lot_order uuid[],
    final_tables jsonb, qualifiers jsonb, closed_at timestamptz,
    validated_at timestamptz, validated_by uuid REFERENCES fcmatch.users(id), bracket_plan jsonb,
    CHECK((stage_id IS NULL)=(initial_count IS NULL)),
    CHECK((stage_id IS NULL)=(bracket_slots IS NULL)),
    CHECK((stage_id IS NULL)=(lot_seed IS NULL)),
    CHECK((stage_id IS NULL)=(lot_order IS NULL)),
    CHECK(lot_order IS NULL OR cardinality(lot_order)=initial_count),
    CHECK((closed_at IS NULL)=(final_tables IS NULL)),
    CHECK((closed_at IS NULL)=(qualifiers IS NULL)),
    CHECK(closed_at IS NULL OR stage_id IS NOT NULL),
    CHECK(final_tables IS NULL OR jsonb_typeof(final_tables)='array'),
    CHECK(qualifiers IS NULL OR jsonb_typeof(qualifiers)='array'),
    CHECK((validated_at IS NULL)=(validated_by IS NULL)),
    CHECK((validated_at IS NULL)=(bracket_plan IS NULL)),
    CHECK(validated_at IS NULL OR closed_at IS NOT NULL)
  );
  ALTER TABLE fcmatch.matches ADD COLUMN group_id uuid;
  ALTER TABLE fcmatch.matches ADD CONSTRAINT matches_group_fk FOREIGN KEY(tournament_id,group_id) REFERENCES fcmatch.groups(tournament_id,id);
  ALTER TABLE fcmatch.matches ADD CONSTRAINT matches_group_regular_ck CHECK(group_id IS NULL OR regular_round_id IS NOT NULL);
  CREATE INDEX matches_group_idx ON fcmatch.matches(group_id,regular_round_id) WHERE group_id IS NOT NULL;
  CREATE FUNCTION fcmatch.group_assignment_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
  DECLARE parent_status text; parent_format text; tid uuid;
  BEGIN
    tid=COALESCE(NEW.tournament_id,OLD.tournament_id);
    SELECT status,format INTO parent_status,parent_format FROM fcmatch.tournaments WHERE id=tid FOR UPDATE;
    IF parent_status IS DISTINCT FROM 'open' OR parent_format IS DISTINCT FROM 'groups' THEN
      RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Los grupos solo se modifican antes de iniciar.';
    END IF;
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END $$;
  CREATE TRIGGER group_assignment_guard BEFORE INSERT OR UPDATE OR DELETE ON fcmatch.groups FOR EACH ROW EXECUTE FUNCTION fcmatch.group_assignment_guard();
  CREATE TRIGGER group_members_assignment_guard BEFORE INSERT OR UPDATE OR DELETE ON fcmatch.group_members FOR EACH ROW EXECUTE FUNCTION fcmatch.group_assignment_guard();
  CREATE FUNCTION fcmatch.group_state_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
  BEGIN
    IF TG_OP='DELETE' THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='El estado de grupos conserva su historia.'; END IF;
    IF NEW.tournament_id IS DISTINCT FROM OLD.tournament_id OR NEW.version<>OLD.version+1 OR OLD.validated_at IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='El estado o versión de grupos es inmutable.';
    END IF;
    IF OLD.stage_id IS NOT NULL AND ROW(NEW.group_count,NEW.stage_id,NEW.initial_count,NEW.bracket_slots,NEW.lot_seed,NEW.lot_order)
      IS DISTINCT FROM ROW(OLD.group_count,OLD.stage_id,OLD.initial_count,OLD.bracket_slots,OLD.lot_seed,OLD.lot_order) THEN
      RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='La configuración iniciada de grupos es inmutable.';
    END IF;
    IF OLD.closed_at IS NOT NULL AND ROW(NEW.final_tables,NEW.qualifiers,NEW.closed_at) IS DISTINCT FROM ROW(OLD.final_tables,OLD.qualifiers,OLD.closed_at) THEN
      RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='La clasificación de grupos cerrada es inmutable.';
    END IF;
    RETURN NEW;
  END $$;
  CREATE TRIGGER group_state_guard BEFORE UPDATE OR DELETE ON fcmatch.group_state FOR EACH ROW EXECUTE FUNCTION fcmatch.group_state_guard();
  CREATE FUNCTION fcmatch.group_match_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
  DECLARE parent_format text;
  BEGIN
    IF TG_OP='UPDATE' THEN
      IF NEW.group_id IS DISTINCT FROM OLD.group_id THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='El grupo del partido es inmutable.'; END IF;
      RETURN NEW;
    END IF;
    SELECT format INTO parent_format FROM fcmatch.tournaments WHERE id=NEW.tournament_id FOR UPDATE;
    IF parent_format='groups' AND NEW.regular_round_id IS NOT NULL AND NEW.group_id IS NULL THEN
      RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='El partido regular requiere su grupo.';
    END IF;
    IF NEW.group_id IS NOT NULL AND (parent_format IS DISTINCT FROM 'groups' OR
      (SELECT count(*) FROM fcmatch.group_members WHERE tournament_id=NEW.tournament_id AND group_id=NEW.group_id AND user_id IN (NEW.home_id,NEW.away_id))<>2) THEN
      RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Los participantes no corresponden al grupo.';
    END IF;
    RETURN NEW;
  END $$;
  CREATE TRIGGER group_match_guard BEFORE INSERT OR UPDATE OF group_id ON fcmatch.matches FOR EACH ROW EXECUTE FUNCTION fcmatch.group_match_guard();
`);
exports.down = () => {
  throw new Error(
    'Grupos conserva resultados y auditoría: no se permite Down automático.',
  );
};
