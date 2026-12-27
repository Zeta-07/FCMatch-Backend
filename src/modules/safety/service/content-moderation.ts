import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';

export type ContentModerationScope =
  | 'user_avatar'
  | 'user_league_name'
  | 'tournament_name'
  | 'tournament_description';

export const MODERATED_TOURNAMENT_NAME = 'Nombre oculto por moderación';
export const MODERATED_TOURNAMENT_DESCRIPTION =
  'Descripción oculta por moderación';
export const MODERATED_LEAGUE_NAME = 'Liga oculta por moderación';

export function contentVersionHash(payload: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export function computeUserAvatarVersion(
  userId: string,
  avatarKey: string | null,
): string {
  return contentVersionHash({
    v: 1,
    targetType: 'avatar',
    targetId: userId,
    avatarKey,
  });
}

export function computeUserLeagueNameVersion(
  userId: string,
  leagueName: string | null,
): string {
  return contentVersionHash({
    v: 1,
    targetType: 'profile_league_name',
    targetId: userId,
    leagueName,
  });
}

export function computeTournamentFieldVersion(
  scope: 'tournament_name' | 'tournament_description',
  tournamentId: string,
  value: string | null,
): string {
  return contentVersionHash({
    v: 1,
    targetType: scope,
    tournamentId,
    value,
  });
}

export interface UserContentModerationFlags {
  readonly avatarHidden: boolean;
  readonly leagueNameHidden: boolean;
}

export interface TournamentContentModerationFlags {
  readonly nameHidden: boolean;
  readonly descriptionHidden: boolean;
}

export interface ContentModerationReadPort {
  getHiddenUserFields(
    client: PoolClient,
    users: readonly {
      readonly id: string;
      readonly avatarKey: string | null;
      readonly leagueName: string | null;
    }[],
  ): Promise<ReadonlyMap<string, UserContentModerationFlags>>;
  getHiddenTournamentFields(
    client: PoolClient,
    tournaments: readonly {
      readonly id: string;
      readonly name: string | null;
      readonly description: string | null;
    }[],
  ): Promise<ReadonlyMap<string, TournamentContentModerationFlags>>;
}

export const defaultContentModerationReadPort: ContentModerationReadPort = {
  async getHiddenUserFields() {
    return new Map();
  },
  async getHiddenTournamentFields() {
    return new Map();
  },
};

export class ContentModerationService implements ContentModerationReadPort {
  async getHiddenUserFields(
    client: PoolClient,
    users: readonly {
      readonly id: string;
      readonly avatarKey: string | null;
      readonly leagueName: string | null;
    }[],
  ): Promise<ReadonlyMap<string, UserContentModerationFlags>> {
    const result = new Map<string, UserContentModerationFlags>();
    if (users.length === 0) return result;
    const ids = [...new Set(users.map((u) => u.id))];
    const res = await client.query<{
      content_scope: 'user_avatar' | 'user_league_name';
      target_id: string;
      content_version: string;
    }>(
      `SELECT content_scope, target_id, content_version
       FROM fcmatch.admin_content_moderations
       WHERE status = 'hidden'
         AND content_scope IN ('user_avatar', 'user_league_name')
         AND target_id = ANY($1::uuid[])`,
      [ids],
    );
    if (res.rows.length === 0) return result;

    const hiddenKeys = new Set(
      res.rows.map(
        (r) => `${r.content_scope}:${r.target_id}:${r.content_version}`,
      ),
    );
    for (const user of users) {
      const avatarHidden =
        user.avatarKey !== null &&
        hiddenKeys.has(
          `user_avatar:${user.id}:${computeUserAvatarVersion(user.id, user.avatarKey)}`,
        );
      const leagueNameHidden =
        user.leagueName !== null &&
        hiddenKeys.has(
          `user_league_name:${user.id}:${computeUserLeagueNameVersion(user.id, user.leagueName)}`,
        );
      if (avatarHidden || leagueNameHidden) {
        result.set(user.id, { avatarHidden, leagueNameHidden });
      }
    }
    return result;
  }

  async getHiddenTournamentFields(
    client: PoolClient,
    tournaments: readonly {
      readonly id: string;
      readonly name: string | null;
      readonly description: string | null;
    }[],
  ): Promise<ReadonlyMap<string, TournamentContentModerationFlags>> {
    const result = new Map<string, TournamentContentModerationFlags>();
    if (tournaments.length === 0) return result;
    const ids = [...new Set(tournaments.map((t) => t.id))];
    const res = await client.query<{
      content_scope: 'tournament_name' | 'tournament_description';
      target_id: string;
      content_version: string;
    }>(
      `SELECT content_scope, target_id, content_version
       FROM fcmatch.admin_content_moderations
       WHERE status = 'hidden'
         AND content_scope IN ('tournament_name', 'tournament_description')
         AND target_id = ANY($1::uuid[])`,
      [ids],
    );
    if (res.rows.length === 0) return result;

    const hiddenKeys = new Set(
      res.rows.map(
        (r) => `${r.content_scope}:${r.target_id}:${r.content_version}`,
      ),
    );
    for (const tournament of tournaments) {
      const nameHidden =
        tournament.name !== null &&
        hiddenKeys.has(
          `tournament_name:${tournament.id}:${computeTournamentFieldVersion('tournament_name', tournament.id, tournament.name)}`,
        );
      const descriptionHidden =
        tournament.description !== null &&
        hiddenKeys.has(
          `tournament_description:${tournament.id}:${computeTournamentFieldVersion('tournament_description', tournament.id, tournament.description)}`,
        );
      if (nameHidden || descriptionHidden) {
        result.set(tournament.id, { nameHidden, descriptionHidden });
      }
    }
    return result;
  }
}
