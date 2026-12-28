/* global exports */
/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) =>
  pgm.sql(`
  ALTER TABLE fcmatch.notifications DROP CONSTRAINT notifications_type_ck;
  ALTER TABLE fcmatch.notifications ADD CONSTRAINT notifications_type_ck CHECK(type IN (
    'match_created','result_reported','result_confirmed','match_disputed','round_started','phase_started',
    'friend_request','friend_request_accepted','tournament_invitation','tournament_invitation_accepted',
    'participation_ended','participation_expelled','participation_withdrawn','participation_disqualified',
    'account_restricted','account_restriction_lifted','content_moderated'
  ));
  ALTER TABLE fcmatch.notifications DROP CONSTRAINT notifications_target_ck;
  ALTER TABLE fcmatch.notifications ADD CONSTRAINT notifications_target_ck CHECK(COALESCE(
    jsonb_typeof(target)='object' AND jsonb_typeof(target->'id')='string'
    AND (target->>'id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    AND (
      (type IN ('match_created','result_reported','result_confirmed','match_disputed') AND target=jsonb_build_object('kind','match','id',target->>'id'))
      OR (type IN ('round_started','phase_started') AND target=jsonb_build_object('kind','tournament','id',target->>'id','section','matches'))
      OR (type IN ('participation_ended','participation_expelled','participation_withdrawn','participation_disqualified')
        AND target=jsonb_build_object('kind','tournament','id',target->>'id','section','overview'))
      OR (type IN ('friend_request','friend_request_accepted') AND target=jsonb_build_object('kind','friend_request','id',target->>'id'))
      OR (type IN ('tournament_invitation','tournament_invitation_accepted') AND target=jsonb_build_object('kind','tournament_invitation','id',target->>'id'))
      OR (type IN ('account_restricted','account_restriction_lifted') AND target=jsonb_build_object('kind','account','id',target->>'id'))
      OR (type = 'content_moderated' AND (
        target=jsonb_build_object('kind','account','id',target->>'id')
        OR target=jsonb_build_object('kind','tournament','id',target->>'id','section','overview')
      ))
    ),false));
`);

exports.down = () => {
  throw new Error(
    'Las notificaciones históricas se conservan; aplica una restauración explícita si necesitas revertir.',
  );
};
