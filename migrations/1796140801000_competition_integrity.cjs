/* global exports */
exports.up = (pgm) =>
  pgm.sql(`
  ALTER TABLE fcmatch.matches ADD CONSTRAINT match_score_pair_ck CHECK (
    (status='confirmed' AND home_score IS NOT NULL AND away_score IS NOT NULL) OR
    (status<>'confirmed' AND home_score IS NULL AND away_score IS NULL)
  );
  ALTER TABLE fcmatch.ties ADD CONSTRAINT tie_winner_participant_ck CHECK (
    winner_id IS NULL OR (home_id IS NOT NULL AND winner_id=home_id) OR (away_id IS NOT NULL AND winner_id=away_id)
  );
  CREATE FUNCTION fcmatch.match_structure_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
  DECLARE parent_tournament uuid; home_player uuid; away_player uuid;
  BEGIN
    SELECT s.tournament_id,t.home_id,t.away_id INTO parent_tournament,home_player,away_player
      FROM fcmatch.ties t JOIN fcmatch.rounds r ON r.id=t.round_id JOIN fcmatch.stages s ON s.id=r.stage_id WHERE t.id=NEW.tie_id;
    IF parent_tournament IS DISTINCT FROM NEW.tournament_id OR home_player IS NULL OR away_player IS NULL OR
      (NEW.leg=2 AND ROW(NEW.home_id,NEW.away_id) IS DISTINCT FROM ROW(away_player,home_player)) OR
      (NEW.leg<>2 AND ROW(NEW.home_id,NEW.away_id) IS DISTINCT FROM ROW(home_player,away_player)) THEN
      RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='El partido no corresponde a su cruce y torneo.';
    END IF;
    RETURN NEW;
  END $$;
  CREATE TRIGGER match_structure_guard BEFORE INSERT ON fcmatch.matches FOR EACH ROW EXECUTE FUNCTION fcmatch.match_structure_guard();
  CREATE FUNCTION fcmatch.report_integrity_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
  DECLARE game fcmatch.matches%ROWTYPE;
  BEGIN
    SELECT * INTO game FROM fcmatch.matches WHERE id=NEW.match_id;
    IF game.status NOT IN ('pending','reported') OR NEW.reporter_id NOT IN (game.home_id,game.away_id) THEN
      RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='No se permite alterar el reporte de este partido.';
    END IF;
    IF TG_OP='UPDATE' AND ROW(NEW.id,NEW.match_id,NEW.reporter_id,NEW.created_at) IS DISTINCT FROM ROW(OLD.id,OLD.match_id,OLD.reporter_id,OLD.created_at) THEN
      RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='La identidad del reporte es inmutable.';
    END IF;
    RETURN NEW;
  END $$;
  CREATE TRIGGER report_integrity_guard BEFORE INSERT OR UPDATE ON fcmatch.match_reports FOR EACH ROW EXECUTE FUNCTION fcmatch.report_integrity_guard();
`);
exports.down = () => {
  throw new Error('Integridad de resultados: no se permite Down automático.');
};
