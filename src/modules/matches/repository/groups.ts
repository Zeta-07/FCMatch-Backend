import type { PoolClient } from 'pg';
import type { LeagueStanding } from '../service/league-engine.js';
import type { GroupBracket, GroupQualifier } from '../service/groups-engine.js';

export type GroupTable = { groupId: string; rows: LeagueStanding[] };
export type GroupState = {
  transition_mode: 'manual' | 'automatic';
  tournament_id: string;
  version: number;
  group_count: number;
  stage_id: string | null;
  initial_count: number | null;
  bracket_slots: number | null;
  lot_seed: string | null;
  lot_order: string[] | null;
  final_tables: GroupTable[] | null;
  qualifiers: GroupQualifier[] | null;
  closed_at: Date | null;
  validated_at: Date | null;
  validated_by: string | null;
  bracket_plan: GroupBracket | null;
};
export class GroupsRepository {
  async state(c: PoolClient, id: string) {
    return (
      await c.query<GroupState>(
        'SELECT * FROM fcmatch.group_state WHERE tournament_id=$1',
        [id],
      )
    ).rows[0];
  }
  async groups(c: PoolClient, id: string) {
    return (
      await c.query<{ id: string; number: number; user_ids: string[] }>(
        `SELECT g.id,g.number,COALESCE(array_agg(m.user_id ORDER BY m.position) FILTER(WHERE m.user_id IS NOT NULL),'{}'::uuid[]) AS user_ids FROM fcmatch.groups g LEFT JOIN fcmatch.group_members m ON m.group_id=g.id WHERE g.tournament_id=$1 GROUP BY g.id ORDER BY g.number`,
        [id],
      )
    ).rows;
  }
  async replace(
    c: PoolClient,
    id: string,
    groups: readonly (readonly string[])[],
  ) {
    await c.query('DELETE FROM fcmatch.group_members WHERE tournament_id=$1', [
      id,
    ]);
    await c.query('DELETE FROM fcmatch.groups WHERE tournament_id=$1', [id]);
    for (let i = 0; i < groups.length; i++) {
      const group = (
        await c.query<{ id: string }>(
          'INSERT INTO fcmatch.groups(tournament_id,number) VALUES($1,$2) RETURNING id',
          [id, i + 1],
        )
      ).rows[0]!.id;
      for (let j = 0; j < groups[i]!.length; j++)
        await c.query(
          'INSERT INTO fcmatch.group_members(tournament_id,group_id,user_id,position) VALUES($1,$2,$3,$4)',
          [id, group, groups[i]![j], j + 1],
        );
    }
    await c.query(
      `INSERT INTO fcmatch.group_state(tournament_id,group_count) VALUES($1,$2) ON CONFLICT(tournament_id) DO UPDATE SET group_count=$2,version=group_state.version+1`,
      [id, groups.length],
    );
  }
  async start(
    c: PoolClient,
    id: string,
    stage: string,
    count: number,
    slots: number,
    seed: string,
    order: string[],
  ) {
    await c.query(
      'UPDATE fcmatch.group_state SET version=version+1,stage_id=$2,initial_count=$3,bracket_slots=$4,lot_seed=$5,lot_order=$6 WHERE tournament_id=$1',
      [id, stage, count, slots, seed, order],
    );
  }
  async close(
    c: PoolClient,
    id: string,
    tables: GroupTable[],
    qualifiers: GroupQualifier[],
  ) {
    await c.query(
      'UPDATE fcmatch.group_state SET version=version+1,final_tables=$2,qualifiers=$3,closed_at=clock_timestamp() WHERE tournament_id=$1 AND closed_at IS NULL',
      [id, JSON.stringify(tables), JSON.stringify(qualifiers)],
    );
  }
  async revise(c: PoolClient, id: string) {
    await c.query(
      'UPDATE fcmatch.group_state SET version=version+1 WHERE tournament_id=$1 AND validated_at IS NULL',
      [id],
    );
  }
  async validate(
    c: PoolClient,
    id: string,
    actor: string | null,
    plan: GroupBracket,
  ) {
    await c.query(
      "UPDATE fcmatch.group_state SET version=version+1,validated_at=clock_timestamp(),validated_by=$2,bracket_plan=$3,transition_mode=CASE WHEN $2::uuid IS NULL THEN 'automatic' ELSE 'manual' END WHERE tournament_id=$1 AND validated_at IS NULL",
      [id, actor, JSON.stringify(plan)],
    );
  }
  async pending(c: PoolClient) {
    return (
      await c.query<{ tournament_id: string }>(
        `SELECT g.tournament_id FROM fcmatch.group_state g JOIN fcmatch.tournaments t ON t.id=g.tournament_id WHERE g.closed_at IS NOT NULL AND g.validated_at IS NULL AND t.format='groups' AND t.status='in_progress' ORDER BY g.tournament_id LIMIT 100`,
      )
    ).rows;
  }
}
