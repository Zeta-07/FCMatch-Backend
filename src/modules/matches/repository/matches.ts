import type { Pool, PoolClient } from 'pg';
import type {
  EvidenceRow,
  MatchRow,
  ReportRow,
  Score,
  TieRow,
} from '../types.js';

export type LeagueState = {
  tournament_id: string;
  stage_id: string;
  initial_count: number;
  qualification_slots: number;
  lot_seed: string;
  lot_order: string[];
  qualified_ids: string[] | null;
  final_table: import('../service/league-engine.js').LeagueStanding[] | null;
};
const matchProjection = `SELECT m.*,r.number AS round_number,s.kind AS stage_kind FROM fcmatch.matches m
  LEFT JOIN fcmatch.ties t ON t.id=m.tie_id JOIN fcmatch.rounds r ON r.id=COALESCE(m.regular_round_id,t.round_id)
  JOIN fcmatch.stages s ON s.id=r.stage_id`;

export class MatchesRepository {
  async endDelegation(c: PoolClient, match: string) {
    await c.query(
      `UPDATE fcmatch.moderation_delegations SET ended_at=clock_timestamp() WHERE dispute_id=(SELECT id FROM fcmatch.disputes WHERE match_id=$1) AND ended_at IS NULL`,
      [match],
    );
  }
  constructor(readonly pool: Pool) {}
  async transaction<T>(work: (client: PoolClient) => Promise<T>) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
  async match(c: PoolClient, id: string) {
    return (await c.query<MatchRow>(`${matchProjection} WHERE m.id=$1`, [id]))
      .rows[0];
  }
  async ties(c: PoolClient, tournament: string) {
    return (
      await c.query<TieRow>(
        `SELECT t.*, r.number FROM fcmatch.ties t JOIN fcmatch.rounds r ON r.id=t.round_id JOIN fcmatch.stages s ON s.id=r.stage_id WHERE s.tournament_id=$1 ORDER BY r.number,t.position`,
        [tournament],
      )
    ).rows;
  }
  async matches(c: PoolClient, tournament: string) {
    return (
      await c.query<MatchRow>(
        `${matchProjection} WHERE m.tournament_id=$1 ORDER BY s.created_at,r.number,m.created_at,m.id`,
        [tournament],
      )
    ).rows;
  }
  async report(c: PoolClient, match: string) {
    return (
      await c.query<ReportRow>(
        'SELECT * FROM fcmatch.match_reports WHERE match_id=$1',
        [match],
      )
    ).rows[0];
  }
  async stage(
    c: PoolClient,
    tournament: string,
    kind: 'regular' | 'knockout' = 'knockout',
  ) {
    return (
      await c.query<{ id: string }>(
        `INSERT INTO fcmatch.stages(tournament_id,kind) VALUES($1,$2) RETURNING id`,
        [tournament, kind],
      )
    ).rows[0]!.id;
  }
  async round(c: PoolClient, stage: string, number: number) {
    return (
      await c.query<{ id: string }>(
        'INSERT INTO fcmatch.rounds(stage_id,number) VALUES($1,$2) RETURNING id',
        [stage, number],
      )
    ).rows[0]!.id;
  }
  async tie(
    c: PoolClient,
    round: string,
    position: number,
    home: string | null,
    away: string | null,
    homeSource: string | null,
    awaySource: string | null,
  ) {
    return (
      await c.query<{ id: string }>(
        `INSERT INTO fcmatch.ties(round_id,position,home_id,away_id,home_source,away_source) VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,
        [round, position, home, away, homeSource, awaySource],
      )
    ).rows[0]!.id;
  }
  async setTie(
    c: PoolClient,
    id: string,
    home: string | null,
    away: string | null,
    status: TieRow['status'],
    winner: string | null,
  ) {
    await c.query(
      'UPDATE fcmatch.ties SET home_id=$2,away_id=$3,status=$4,winner_id=$5 WHERE id=$1',
      [id, home, away, status, winner],
    );
  }
  async createMatch(
    c: PoolClient,
    tournament: string,
    tie: string,
    leg: number,
    home: string,
    away: string,
    status: MatchRow['status'],
  ) {
    return (
      await c.query<MatchRow>(
        `INSERT INTO fcmatch.matches(tournament_id,tie_id,leg,home_id,away_id,status) VALUES($1,$2,$3,$4,$5,$6)
         RETURNING *, (SELECT r.number FROM fcmatch.ties t JOIN fcmatch.rounds r ON r.id=t.round_id WHERE t.id=$2) AS round_number, 'knockout'::text AS stage_kind`,
        [tournament, tie, leg, home, away, status],
      )
    ).rows[0]!;
  }
  async status(c: PoolClient, id: string, status: MatchRow['status']) {
    await c.query('UPDATE fcmatch.matches SET status=$2 WHERE id=$1', [
      id,
      status,
    ]);
  }
  async confirm(c: PoolClient, id: string, score: Score) {
    await c.query(
      `UPDATE fcmatch.matches SET status='confirmed',home_score=$2,away_score=$3,confirmed_at=clock_timestamp() WHERE id=$1`,
      [id, score.homeScore, score.awayScore],
    );
  }
  async saveReport(c: PoolClient, match: string, actor: string, score: Score) {
    return (
      await c.query<ReportRow>(
        `INSERT INTO fcmatch.match_reports(match_id,reporter_id,home_score,away_score,auto_confirm_at) VALUES($1,$2,$3,$4,clock_timestamp()+interval '24 hours') ON CONFLICT(match_id) DO UPDATE SET home_score=$3,away_score=$4,version=match_reports.version+1,updated_at=clock_timestamp(),auto_confirm_at=clock_timestamp()+interval '24 hours' RETURNING *`,
        [match, actor, score.homeScore, score.awayScore],
      )
    ).rows[0]!;
  }
  async addEvidence(
    c: PoolClient,
    report: string,
    key: string,
    contentType: string,
    size: number,
  ) {
    await c.query(
      'INSERT INTO fcmatch.evidence_files(report_id,object_key,content_type,size) VALUES($1,$2,$3,$4)',
      [report, key, contentType, size],
    );
  }
  async obsolete(c: PoolClient, report: string) {
    await c.query(
      'UPDATE fcmatch.evidence_files SET obsolete=true WHERE report_id=$1',
      [report],
    );
  }
  async evidence(c: PoolClient, match: string) {
    return (
      await c.query<EvidenceRow>(
        `SELECT e.* FROM fcmatch.evidence_files e JOIN fcmatch.match_reports r ON r.id=e.report_id WHERE r.match_id=$1 AND NOT e.obsolete AND e.deleted_at IS NULL ORDER BY e.created_at,e.id`,
        [match],
      )
    ).rows;
  }
  async evidenceById(c: PoolClient, evidenceId: string) {
    return (
      await c.query<{
        id: string;
        object_key: string;
        content_type: string;
        size: number;
        created_at: Date;
        match_id: string;
        reporter_id: string;
      }>(
        `SELECT e.id, e.object_key, e.content_type, e.size, e.created_at, r.match_id, r.reporter_id
         FROM fcmatch.evidence_files e
         JOIN fcmatch.match_reports r ON r.id = e.report_id
         WHERE e.id = $1 AND NOT e.obsolete AND e.deleted_at IS NULL`,
        [evidenceId],
      )
    ).rows[0];
  }
  async dispute(c: PoolClient, match: string) {
    return (
      await c.query<{ id: string; resolved_at: Date | null }>(
        `SELECT id,resolved_at FROM fcmatch.disputes WHERE match_id=$1`,
        [match],
      )
    ).rows[0];
  }
  async openDispute(
    c: PoolClient,
    match: string,
    actor: string,
    reason: string,
  ) {
    return (
      await c.query<{ id: string }>(
        'INSERT INTO fcmatch.disputes(match_id,opened_by,reason) VALUES($1,$2,$3) RETURNING id',
        [match, actor, reason],
      )
    ).rows[0]!.id;
  }
  async resolve(c: PoolClient, match: string, actor: string) {
    await c.query(
      'UPDATE fcmatch.disputes SET resolved_by=$2,resolved_at=clock_timestamp() WHERE match_id=$1',
      [match, actor],
    );
    await c.query(
      `UPDATE fcmatch.moderation_delegations SET ended_at=clock_timestamp() WHERE dispute_id=(SELECT id FROM fcmatch.disputes WHERE match_id=$1) AND ended_at IS NULL`,
      [match],
    );
  }
  async delegated(c: PoolClient, match: string, actor: string) {
    return (
      (
        await c.query(
          `SELECT 1 FROM fcmatch.moderation_delegations d JOIN fcmatch.disputes s ON s.id=d.dispute_id JOIN fcmatch.matches m ON m.id=s.match_id JOIN fcmatch.tournaments t ON t.id=m.tournament_id WHERE s.match_id=$1 AND d.user_id=$2 AND s.resolved_at IS NULL AND d.ended_at IS NULL AND m.status='disputed' AND t.status='in_progress'`,
          [match, actor],
        )
      ).rowCount === 1
    );
  }
  async delegate(
    c: PoolClient,
    dispute: string,
    actor: string,
    target: string,
  ) {
    await c.query(
      'INSERT INTO fcmatch.moderation_delegations(dispute_id,user_id,appointed_by) VALUES($1,$2,$3) ON CONFLICT(dispute_id) DO UPDATE SET user_id=$2,appointed_by=$3,ended_at=NULL',
      [dispute, target, actor],
    );
  }
  async audit(
    c: PoolClient,
    match: string,
    actor: string | null,
    action: string,
    data: object = {},
  ) {
    await c.query(
      'INSERT INTO fcmatch.audit_log(match_id,actor_id,action,data) VALUES($1,$2,$3,$4)',
      [match, actor, action, JSON.stringify(data)],
    );
  }
  async audits(c: PoolClient, match: string, limit: number, offset: number) {
    return (
      await c.query<{
        id: string;
        action: string;
        data: object;
        created_at: Date;
        actor_public_id: string | null;
      }>(
        `SELECT a.id,a.action,a.data,a.created_at,u.public_id AS actor_public_id FROM fcmatch.audit_log a LEFT JOIN fcmatch.users u ON u.id=a.actor_id WHERE a.match_id=$1 ORDER BY a.created_at,a.id LIMIT $2 OFFSET $3`,
        [match, limit, offset],
      )
    ).rows;
  }
  async participants(c: PoolClient, tournament: string) {
    return (
      await c.query<{
        user_id: string;
        id: string;
        public_id: string;
        seed: number | null;
        username: string;
        is_participant: boolean;
        is_collaborator: boolean;
        status: string;
      }>(
        `SELECT m.*,u.public_id,u.username FROM fcmatch.tournament_members m JOIN fcmatch.users u ON u.id=m.user_id WHERE m.tournament_id=$1 ORDER BY m.seed NULLS LAST,m.created_at,m.id`,
        [tournament],
      )
    ).rows;
  }
  async seed(c: PoolClient, tournament: string, ids: string[]) {
    await c.query(
      'UPDATE fcmatch.tournament_members SET seed=NULL WHERE tournament_id=$1',
      [tournament],
    );
    for (let i = 0; i < ids.length; i++)
      await c.query(
        'UPDATE fcmatch.tournament_members SET seed=$3 WHERE tournament_id=$1 AND user_id=$2',
        [tournament, ids[i], i + 1],
      );
  }
  async start(c: PoolClient, tournament: string) {
    await c.query(
      `UPDATE fcmatch.tournaments SET status='in_progress' WHERE id=$1`,
      [tournament],
    );
  }
  async finish(
    c: PoolClient,
    tournament: string,
    champion: string | null,
    runnerUp: string | null,
    reason = 'final_resolved',
  ) {
    await c.query(
      `UPDATE fcmatch.tournaments SET status='finished',champion_id=$2,runner_up_id=$3,completion_reason=$4 WHERE id=$1`,
      [tournament, champion, runnerUp, reason],
    );
  }
  async league(c: PoolClient, tournament: string) {
    return (
      await c.query<LeagueState>(
        'SELECT * FROM fcmatch.league_state WHERE tournament_id=$1',
        [tournament],
      )
    ).rows[0];
  }
  async createLeague(
    c: PoolClient,
    tournament: string,
    stage: string,
    ids: string[],
    slots: number,
    seed: string,
    order: string[],
  ) {
    await c.query(
      `INSERT INTO fcmatch.league_state(tournament_id,stage_id,initial_count,qualification_slots,lot_seed,lot_order) VALUES($1,$2,$3,$4,$5,$6)`,
      [tournament, stage, ids.length, slots, seed, order],
    );
  }
  async qualifyLeague(
    c: PoolClient,
    tournament: string,
    ids: string[],
    table: NonNullable<LeagueState['final_table']>,
  ) {
    await c.query(
      'UPDATE fcmatch.league_state SET qualified_ids=$2,qualified_at=clock_timestamp(),final_table=$3 WHERE tournament_id=$1 AND qualified_at IS NULL',
      [tournament, ids, JSON.stringify(table)],
    );
  }
  async regularMatch(
    c: PoolClient,
    tournament: string,
    round: string,
    home: string,
    away: string,
    group: string | null = null,
  ) {
    await c.query(
      `INSERT INTO fcmatch.matches(tournament_id,regular_round_id,leg,home_id,away_id,status,group_id) VALUES($1,$2,1,$3,$4,'blocked',$5)`,
      [tournament, round, home, away, group],
    );
  }
  async rest(c: PoolClient, round: string, user: string) {
    await c.query(
      'INSERT INTO fcmatch.league_rests(round_id,user_id) VALUES($1,$2)',
      [round, user],
    );
  }
  async regularRounds(c: PoolClient, tournament: string) {
    return (
      await c.query<{ id: string; number: number; resting_ids: string[] }>(
        `SELECT r.id,r.number,COALESCE(array_agg(l.user_id) FILTER(WHERE l.user_id IS NOT NULL),'{}'::uuid[]) AS resting_ids FROM fcmatch.rounds r JOIN fcmatch.stages s ON s.id=r.stage_id LEFT JOIN fcmatch.league_rests l ON l.round_id=r.id WHERE s.tournament_id=$1 AND s.kind='regular' GROUP BY r.id ORDER BY r.number`,
        [tournament],
      )
    ).rows;
  }
  async tournamentAudit(
    c: PoolClient,
    tournament: string,
    actor: string | null,
    action: string,
    data: object,
  ) {
    await c.query(
      'INSERT INTO fcmatch.audit_log(tournament_id,actor_id,action,data) VALUES($1,$2,$3,$4)',
      [tournament, actor, action, JSON.stringify(data)],
    );
  }
  async userByPublicId(c: PoolClient, publicId: string) {
    return (
      await c.query<{ id: string }>(
        `SELECT id FROM fcmatch.users WHERE public_id=$1 AND email_verified_at IS NOT NULL`,
        [publicId],
      )
    ).rows[0]?.id;
  }
  async due(c: PoolClient) {
    return (
      await c.query<{ id: string }>(
        `SELECT m.id FROM fcmatch.matches m JOIN fcmatch.match_reports r ON r.match_id=m.id JOIN fcmatch.tournaments t ON t.id=m.tournament_id WHERE m.status='reported' AND t.status='in_progress' AND r.auto_confirm_at<=clock_timestamp() ORDER BY r.auto_confirm_at,m.id LIMIT 100`,
      )
    ).rows;
  }
  async expired(c: PoolClient, match: string) {
    return (
      (
        await c.query(
          'SELECT 1 FROM fcmatch.match_reports WHERE match_id=$1 AND auto_confirm_at<=clock_timestamp()',
          [match],
        )
      ).rowCount === 1
    );
  }
  async garbage(c: PoolClient) {
    return (
      await c.query<EvidenceRow>(
        `SELECT e.* FROM fcmatch.evidence_files e JOIN fcmatch.match_reports r ON r.id=e.report_id JOIN fcmatch.matches m ON m.id=r.match_id JOIN fcmatch.tournaments t ON t.id=m.tournament_id WHERE e.deleted_at IS NULL AND t.status='finished' ORDER BY e.created_at,e.id LIMIT 100 FOR UPDATE OF e SKIP LOCKED`,
      )
    ).rows;
  }
  async deleted(c: PoolClient, id: string) {
    await c.query(
      'UPDATE fcmatch.evidence_files SET deleted_at=clock_timestamp() WHERE id=$1',
      [id],
    );
  }
  async reserveUploads(keys: string[]) {
    await this.transaction(async (c) => {
      for (const key of keys)
        await c.query(
          'INSERT INTO fcmatch.evidence_uploads(object_key) VALUES($1)',
          [key],
        );
    });
  }
  async consumeUploads(c: PoolClient, keys: string[]) {
    await c.query(
      'DELETE FROM fcmatch.evidence_uploads WHERE object_key=ANY($1::text[])',
      [keys],
    );
  }
  async orphanUploads(c: PoolClient) {
    return (
      await c.query<{ object_key: string }>(
        `SELECT object_key FROM fcmatch.evidence_uploads WHERE created_at<clock_timestamp()-interval '1 hour' ORDER BY created_at LIMIT 100 FOR UPDATE SKIP LOCKED`,
      )
    ).rows.map((r) => r.object_key);
  }
  async disputeReason(c: PoolClient, id: string) {
    return (
      await c.query<{ reason: string }>(
        'SELECT reason FROM fcmatch.disputes WHERE match_id=$1',
        [id],
      )
    ).rows[0]?.reason;
  }
  async jobRun(
    job: 'auto_confirm' | 'evidence_cleanup' | 'groups_advancement',
    succeeded: boolean,
    processed: number,
  ) {
    await this.transaction(async (c) => {
      await c.query(
        'INSERT INTO fcmatch.competition_job_runs(job,succeeded,processed) VALUES($1,$2,$3)',
        [job, succeeded, processed],
      );
    });
  }
}
