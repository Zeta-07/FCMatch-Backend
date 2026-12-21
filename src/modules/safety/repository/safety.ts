import type { PoolClient } from 'pg';
import type {
  SafetyReportCategory,
  SafetyReportTargetType,
} from '../dto/safety.js';

export type SafetyReportInsert = {
  reporterUserId: string;
  reportedUserId: string | null;
  targetType: SafetyReportTargetType;
  targetId: string;
  tournamentId: string | null;
  matchId: string | null;
  contentVersion: string;
  category: SafetyReportCategory;
  detail: string | null;
  contextSnapshot: Record<string, unknown>;
};

export type SafetyReportReceiptRow = {
  id: string;
  status: 'received';
  created_at: Date;
};

export class SafetyRepository {
  async findDuplicate(
    client: PoolClient,
    reporterUserId: string,
    targetType: SafetyReportTargetType,
    targetId: string,
    contentVersion: string,
  ): Promise<{ id: string } | undefined> {
    const result = await client.query<{ id: string }>(
      `SELECT id
       FROM fcmatch.safety_reports
       WHERE reporter_user_id = $1
         AND target_type = $2
         AND target_id = $3
         AND content_version = $4`,
      [reporterUserId, targetType, targetId, contentVersion],
    );
    return result.rows[0];
  }

  async countReportsSince(
    client: PoolClient,
    reporterUserId: string,
    minutes: number,
  ): Promise<number> {
    const result = await client.query<{ total: number }>(
      `SELECT count(*)::int AS total
       FROM fcmatch.safety_reports
       WHERE reporter_user_id = $1
         AND created_at >= clock_timestamp() - make_interval(mins => $2)`,
      [reporterUserId, minutes],
    );
    return result.rows[0]?.total ?? 0;
  }

  async insertReport(
    client: PoolClient,
    input: SafetyReportInsert,
  ): Promise<SafetyReportReceiptRow> {
    const result = await client.query<SafetyReportReceiptRow>(
      `INSERT INTO fcmatch.safety_reports (
         reporter_user_id,
         reported_user_id,
         target_type,
         target_id,
         tournament_id,
         match_id,
         content_version,
         category,
         detail,
         context_snapshot
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
       RETURNING id, status, created_at`,
      [
        input.reporterUserId,
        input.reportedUserId,
        input.targetType,
        input.targetId,
        input.tournamentId,
        input.matchId,
        input.contentVersion,
        input.category,
        input.detail,
        JSON.stringify(input.contextSnapshot),
      ],
    );
    return result.rows[0]!;
  }
}
