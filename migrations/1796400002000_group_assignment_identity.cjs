/* global exports */
exports.up = (pgm) =>
  pgm.sql(`
  CREATE OR REPLACE FUNCTION fcmatch.group_assignment_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
  DECLARE parent_status text; parent_format text; tid uuid;
  BEGIN
    IF TG_OP='UPDATE' THEN
      IF NEW.tournament_id IS DISTINCT FROM OLD.tournament_id THEN
        RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='La identidad de la asignación es inmutable.';
      END IF;
      IF TG_TABLE_NAME='groups' THEN
        IF NEW.id IS DISTINCT FROM OLD.id THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='La identidad del grupo es inmutable.'; END IF;
      ELSE
        IF NEW.user_id IS DISTINCT FROM OLD.user_id THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='La identidad del integrante del grupo es inmutable.'; END IF;
      END IF;
    END IF;
    tid=COALESCE(NEW.tournament_id,OLD.tournament_id);
    SELECT status,format INTO parent_status,parent_format FROM fcmatch.tournaments WHERE id=tid FOR UPDATE;
    IF parent_status IS DISTINCT FROM 'open' OR parent_format IS DISTINCT FROM 'groups' THEN
      RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Los grupos solo se modifican antes de iniciar.';
    END IF;
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END $$;
`);
exports.down = () => {
  throw new Error('La integridad de asignaciones no admite Down automático.');
};
