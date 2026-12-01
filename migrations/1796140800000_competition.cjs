/* global exports */
exports.up = (pgm) =>
  pgm.sql(`
  ALTER TABLE fcmatch.tournament_members ADD COLUMN seed integer CHECK (seed BETWEEN 1 AND 64);
  CREATE UNIQUE INDEX tournament_seed_uq ON fcmatch.tournament_members(tournament_id,seed) WHERE seed IS NOT NULL;
  ALTER TABLE fcmatch.tournaments ADD COLUMN champion_id uuid REFERENCES fcmatch.users(id), ADD COLUMN runner_up_id uuid REFERENCES fcmatch.users(id);
  CREATE TABLE fcmatch.stages (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tournament_id uuid NOT NULL UNIQUE REFERENCES fcmatch.tournaments(id),
    kind text NOT NULL CHECK(kind='knockout'), created_at timestamptz NOT NULL DEFAULT clock_timestamp()
  );
  CREATE TABLE fcmatch.rounds (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), stage_id uuid NOT NULL REFERENCES fcmatch.stages(id),
    number integer NOT NULL CHECK(number BETWEEN 1 AND 6), UNIQUE(stage_id,number)
  );
  CREATE TABLE fcmatch.ties (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), round_id uuid NOT NULL REFERENCES fcmatch.rounds(id),
    position integer NOT NULL CHECK(position BETWEEN 1 AND 63),
    home_id uuid REFERENCES fcmatch.users(id), away_id uuid REFERENCES fcmatch.users(id),
    home_source uuid REFERENCES fcmatch.ties(id), away_source uuid REFERENCES fcmatch.ties(id),
    winner_id uuid REFERENCES fcmatch.users(id),
    status text NOT NULL DEFAULT 'waiting' CHECK(status IN ('waiting','playing','resolved','bye','wo','empty')),
    UNIQUE(round_id,position), CHECK(home_id IS NULL OR away_id IS NULL OR home_id<>away_id),
    CHECK(winner_id IS NULL OR winner_id=home_id OR winner_id=away_id),
    CHECK((status IN ('resolved','bye','wo'))=(winner_id IS NOT NULL))
  );
  CREATE INDEX ties_sources_idx ON fcmatch.ties(home_source,away_source);
  CREATE TABLE fcmatch.matches (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tournament_id uuid NOT NULL REFERENCES fcmatch.tournaments(id),
    tie_id uuid NOT NULL REFERENCES fcmatch.ties(id), leg integer NOT NULL CHECK(leg>=1),
    home_id uuid NOT NULL REFERENCES fcmatch.users(id), away_id uuid NOT NULL REFERENCES fcmatch.users(id),
    status text NOT NULL CHECK(status IN ('blocked','pending','reported','confirmed','disputed','cancelled','wo')),
    home_score integer CHECK(home_score>=0), away_score integer CHECK(away_score>=0),
    confirmed_at timestamptz, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE(tie_id,leg), CHECK(home_id<>away_id),
    CHECK((status='confirmed')=(confirmed_at IS NOT NULL)),
    CHECK((status='confirmed')=(home_score IS NOT NULL AND away_score IS NOT NULL))
  );
  CREATE INDEX matches_tournament_idx ON fcmatch.matches(tournament_id,created_at,id);
  CREATE INDEX matches_home_idx ON fcmatch.matches(home_id,tournament_id);
  CREATE INDEX matches_away_idx ON fcmatch.matches(away_id,tournament_id);
  CREATE TABLE fcmatch.match_reports (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), match_id uuid NOT NULL UNIQUE REFERENCES fcmatch.matches(id),
    reporter_id uuid NOT NULL REFERENCES fcmatch.users(id), home_score integer NOT NULL CHECK(home_score>=0),
    away_score integer NOT NULL CHECK(away_score>=0), version integer NOT NULL DEFAULT 1 CHECK(version>0),
    auto_confirm_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
  );
  CREATE INDEX reports_due_idx ON fcmatch.match_reports(auto_confirm_at,match_id);
  CREATE TABLE fcmatch.evidence_files (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), report_id uuid NOT NULL REFERENCES fcmatch.match_reports(id),
    object_key text NOT NULL UNIQUE, content_type text NOT NULL CHECK(content_type IN ('image/jpeg','image/png')),
    size integer NOT NULL CHECK(size BETWEEN 1 AND 5242880), obsolete boolean NOT NULL DEFAULT false,
    deleted_at timestamptz, created_at timestamptz NOT NULL DEFAULT clock_timestamp()
  );
  CREATE INDEX evidence_report_idx ON fcmatch.evidence_files(report_id);
  CREATE INDEX evidence_cleanup_idx ON fcmatch.evidence_files(created_at,id) WHERE deleted_at IS NULL;
  CREATE TABLE fcmatch.evidence_uploads (
    object_key text PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT clock_timestamp()
  );
  CREATE INDEX evidence_uploads_age_idx ON fcmatch.evidence_uploads(created_at);
  CREATE TABLE fcmatch.disputes (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), match_id uuid NOT NULL UNIQUE REFERENCES fcmatch.matches(id),
    opened_by uuid NOT NULL REFERENCES fcmatch.users(id), reason text NOT NULL CHECK(char_length(reason) BETWEEN 1 AND 500),
    resolved_by uuid REFERENCES fcmatch.users(id), resolved_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(), CHECK((resolved_by IS NULL)=(resolved_at IS NULL))
  );
  CREATE TABLE fcmatch.moderation_delegations (
    dispute_id uuid PRIMARY KEY REFERENCES fcmatch.disputes(id), user_id uuid NOT NULL REFERENCES fcmatch.users(id),
    appointed_by uuid NOT NULL REFERENCES fcmatch.users(id), ended_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
  );
  CREATE INDEX delegations_user_idx ON fcmatch.moderation_delegations(user_id) WHERE ended_at IS NULL;
  CREATE TABLE fcmatch.audit_log (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), match_id uuid NOT NULL REFERENCES fcmatch.matches(id),
    actor_id uuid REFERENCES fcmatch.users(id), action text NOT NULL,
    data jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT clock_timestamp()
  );
  CREATE INDEX audit_match_idx ON fcmatch.audit_log(match_id,created_at,id);
  CREATE TABLE fcmatch.competition_job_runs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), job text NOT NULL CHECK(job IN ('auto_confirm','evidence_cleanup')),
    succeeded boolean NOT NULL, processed integer NOT NULL CHECK(processed>=0), created_at timestamptz NOT NULL DEFAULT clock_timestamp()
  );
  CREATE FUNCTION fcmatch.confirmed_match_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
  BEGIN
    IF OLD.status='confirmed' THEN RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Un resultado confirmado es inmutable.'; END IF;
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
    IF ROW(NEW.id,NEW.tournament_id,NEW.tie_id,NEW.leg,NEW.home_id,NEW.away_id,NEW.created_at)
       IS DISTINCT FROM ROW(OLD.id,OLD.tournament_id,OLD.tie_id,OLD.leg,OLD.home_id,OLD.away_id,OLD.created_at)
    THEN RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='La identidad del partido es inmutable.'; END IF;
    RETURN NEW;
  END $$;
  CREATE TRIGGER confirmed_match_guard BEFORE UPDATE OR DELETE ON fcmatch.matches FOR EACH ROW EXECUTE FUNCTION fcmatch.confirmed_match_guard();
  CREATE FUNCTION fcmatch.audit_immutable_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
  BEGIN RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='La auditoría es inmutable.'; END $$;
  CREATE TRIGGER audit_immutable_guard BEFORE UPDATE OR DELETE ON fcmatch.audit_log FOR EACH ROW EXECUTE FUNCTION fcmatch.audit_immutable_guard();
`);
exports.down = () => {
  throw new Error(
    'Migración con resultados y auditoría: requiere restauración explícita, nunca Down automático.',
  );
};
