/* global exports */
exports.up = (pgm) =>
  pgm.sql(`
  ALTER TABLE fcmatch.stages DROP CONSTRAINT stages_tournament_id_key;
  ALTER TABLE fcmatch.stages DROP CONSTRAINT stages_kind_check;
  ALTER TABLE fcmatch.stages ADD CONSTRAINT stages_kind_check CHECK(kind IN ('regular','knockout'));
  ALTER TABLE fcmatch.stages ADD CONSTRAINT stages_tournament_kind_uq UNIQUE(tournament_id,kind);
  ALTER TABLE fcmatch.rounds DROP CONSTRAINT rounds_number_check;
  ALTER TABLE fcmatch.rounds ADD CONSTRAINT rounds_number_check CHECK(number BETWEEN 1 AND 20);
  ALTER TABLE fcmatch.matches ALTER COLUMN tie_id DROP NOT NULL;
  ALTER TABLE fcmatch.matches ADD COLUMN regular_round_id uuid REFERENCES fcmatch.rounds(id);
  ALTER TABLE fcmatch.matches ADD CONSTRAINT match_competition_parent_ck CHECK (
    (tie_id IS NOT NULL AND regular_round_id IS NULL) OR
    (tie_id IS NULL AND regular_round_id IS NOT NULL AND leg=1)
  );
  CREATE UNIQUE INDEX regular_home_round_uq ON fcmatch.matches(regular_round_id,home_id) WHERE regular_round_id IS NOT NULL;
  CREATE UNIQUE INDEX regular_away_round_uq ON fcmatch.matches(regular_round_id,away_id) WHERE regular_round_id IS NOT NULL;
  CREATE UNIQUE INDEX regular_pair_uq ON fcmatch.matches(tournament_id,LEAST(home_id,away_id),GREATEST(home_id,away_id)) WHERE regular_round_id IS NOT NULL;
  CREATE INDEX matches_regular_round_idx ON fcmatch.matches(regular_round_id) WHERE regular_round_id IS NOT NULL;
  CREATE TABLE fcmatch.league_state (
    tournament_id uuid PRIMARY KEY REFERENCES fcmatch.tournaments(id),
    stage_id uuid NOT NULL UNIQUE REFERENCES fcmatch.stages(id),
    initial_count integer NOT NULL CHECK(initial_count BETWEEN 8 AND 20),
    qualification_slots integer NOT NULL CHECK(qualification_slots=CASE WHEN initial_count<=12 THEN 4 ELSE 8 END),
    lot_seed text NOT NULL CHECK(lot_seed ~ '^[a-f0-9]{64}$'),
    lot_order uuid[] NOT NULL CHECK(cardinality(lot_order)=initial_count),
    qualified_ids uuid[], qualified_at timestamptz, final_table jsonb,
    CHECK((qualified_ids IS NULL)=(qualified_at IS NULL)),
    CHECK((final_table IS NULL)=(qualified_at IS NULL)),
    CHECK(qualified_ids IS NULL OR cardinality(qualified_ids)<=qualification_slots)
  );
  CREATE TABLE fcmatch.league_rests (
    round_id uuid NOT NULL REFERENCES fcmatch.rounds(id),
    user_id uuid NOT NULL REFERENCES fcmatch.users(id), PRIMARY KEY(round_id,user_id)
  );
  ALTER TABLE fcmatch.tournaments ADD COLUMN completion_reason text CHECK(completion_reason IN ('no_eligible_players','sole_eligible_player','final_resolved'));
  ALTER TABLE fcmatch.audit_log ALTER COLUMN match_id DROP NOT NULL;
  ALTER TABLE fcmatch.audit_log ADD COLUMN tournament_id uuid REFERENCES fcmatch.tournaments(id);
  ALTER TABLE fcmatch.audit_log ADD CONSTRAINT audit_scope_ck CHECK((match_id IS NULL)<>(tournament_id IS NULL));
  CREATE INDEX audit_tournament_idx ON fcmatch.audit_log(tournament_id,created_at,id) WHERE tournament_id IS NOT NULL;
  CREATE FUNCTION fcmatch.league_state_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
  BEGIN
    IF TG_OP='DELETE' OR ROW(NEW.tournament_id,NEW.stage_id,NEW.initial_count,NEW.qualification_slots,NEW.lot_seed,NEW.lot_order)
      IS DISTINCT FROM ROW(OLD.tournament_id,OLD.stage_id,OLD.initial_count,OLD.qualification_slots,OLD.lot_seed,OLD.lot_order)
      OR OLD.qualified_at IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='La configuración y clasificación de Liga son inmutables.';
    END IF;
    RETURN NEW;
  END $$;
  CREATE TRIGGER league_state_guard BEFORE UPDATE OR DELETE ON fcmatch.league_state FOR EACH ROW EXECUTE FUNCTION fcmatch.league_state_guard();
  CREATE OR REPLACE FUNCTION fcmatch.confirmed_match_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
  BEGIN
    IF OLD.status='confirmed' THEN RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Un resultado confirmado es inmutable.'; END IF;
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
    IF ROW(NEW.id,NEW.tournament_id,NEW.tie_id,NEW.regular_round_id,NEW.leg,NEW.home_id,NEW.away_id,NEW.created_at)
       IS DISTINCT FROM ROW(OLD.id,OLD.tournament_id,OLD.tie_id,OLD.regular_round_id,OLD.leg,OLD.home_id,OLD.away_id,OLD.created_at)
    THEN RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='La identidad del partido es inmutable.'; END IF;
    RETURN NEW;
  END $$;
  CREATE OR REPLACE FUNCTION fcmatch.match_structure_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
  DECLARE parent_tournament uuid; home_player uuid; away_player uuid; stage_kind text;
  BEGIN
    PERFORM 1 FROM fcmatch.tournaments WHERE id=NEW.tournament_id FOR UPDATE;
    IF NEW.regular_round_id IS NOT NULL THEN
      SELECT s.tournament_id,s.kind INTO parent_tournament,stage_kind FROM fcmatch.rounds r JOIN fcmatch.stages s ON s.id=r.stage_id WHERE r.id=NEW.regular_round_id;
      IF parent_tournament IS DISTINCT FROM NEW.tournament_id OR stage_kind IS DISTINCT FROM 'regular' OR NEW.leg<>1 OR NEW.tie_id IS NOT NULL THEN
        RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='El partido no corresponde a su jornada regular.';
      END IF;
      IF EXISTS(SELECT 1 FROM fcmatch.matches m WHERE m.regular_round_id=NEW.regular_round_id AND (m.home_id IN (NEW.home_id,NEW.away_id) OR m.away_id IN (NEW.home_id,NEW.away_id))) THEN
        RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Un jugador no puede disputar dos partidos en una jornada.';
      END IF;
    ELSE
      SELECT s.tournament_id,t.home_id,t.away_id,s.kind INTO parent_tournament,home_player,away_player,stage_kind
        FROM fcmatch.ties t JOIN fcmatch.rounds r ON r.id=t.round_id JOIN fcmatch.stages s ON s.id=r.stage_id WHERE t.id=NEW.tie_id;
      IF parent_tournament IS DISTINCT FROM NEW.tournament_id OR stage_kind IS DISTINCT FROM 'knockout' OR home_player IS NULL OR away_player IS NULL OR
        (NEW.leg=2 AND ROW(NEW.home_id,NEW.away_id) IS DISTINCT FROM ROW(away_player,home_player)) OR
        (NEW.leg<>2 AND ROW(NEW.home_id,NEW.away_id) IS DISTINCT FROM ROW(home_player,away_player)) THEN
        RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='El partido no corresponde a su cruce y torneo.';
      END IF;
    END IF;
    RETURN NEW;
  END $$;
`);
exports.down = () => {
  throw new Error(
    'Liga conserva historia y auditoría: no se permite Down automático.',
  );
};
