import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { Pool, PoolClient } from 'pg';
import { runner } from 'node-pg-migrate';
import { loadConfig } from '../../src/shared/config/env.js';
import { createPool } from '../../src/shared/db/pool.js';
import type { SessionsService } from '../../src/modules/users/service/sessions.js';
import { createPasswordCrypto } from '../../src/modules/users/service/password.js';
import type { BrowserContext } from '../../src/shared/types/browser-context.js';
import { TournamentsRepository } from '../../src/modules/tournaments/repository/tournaments.js';
import { TournamentsService } from '../../src/modules/tournaments/service/tournaments.js';
import { MatchesService } from '../../src/modules/matches/service/matches.js';
import { MatchesRepository } from '../../src/modules/matches/repository/matches.js';
import { NotificationsRepository } from '../../src/modules/notifications/repository/notifications.js';
import { emit } from '../../src/modules/notifications/service/notifications.js';
import { removalNoticeCases } from './removal-notice-cases.js';
import type {
  TournamentFormat,
  RemoveMemberInput,
} from '../../src/modules/tournaments/types.js';

const config = loadConfig();
let pool: Pool, hash: string;
const context: BrowserContext = {
  origin: 'http://localhost:4200',
  client: 'web',
  csrfFamily: randomUUID(),
};
before(async () => {
  assert.ok(config.TEST_DATABASE_URL);
  const url = new URL(config.TEST_DATABASE_URL);
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.port, '5546');
  assert.ok(url.pathname.endsWith('_test'));
  assert.notEqual(url.pathname, new URL(config.DATABASE_URL).pathname);
  await runner({
    databaseUrl: config.TEST_DATABASE_URL,
    dir: 'migrations',
    direction: 'up',
    migrationsTable: 'schema_migrations',
    advisoryLockMode: 'wait',
    singleTransaction: true,
    checkOrder: true,
    log: () => {},
  });
  pool = createPool(config.TEST_DATABASE_URL);
  hash = await (await createPasswordCrypto()).hash('Bajas de prueba aislada');
});
after(async () => {
  if (pool) await pool.end();
});

async function fixture(
  format: TournamentFormat,
  started = false,
  repository?: (pool: Pool) => TournamentsRepository,
) {
  const c = await pool.connect();
  await c.query('BEGIN');
  let sequence = 0;
  async function tx<T>(work: (client: PoolClient) => Promise<T>) {
    const name = `removal_${++sequence}`;
    await c.query(`SAVEPOINT ${name}`);
    try {
      const result = await work(c);
      await c.query(`RELEASE SAVEPOINT ${name}`);
      return result;
    } catch (error) {
      await c.query(`ROLLBACK TO SAVEPOINT ${name}`);
      await c.query(`RELEASE SAVEPOINT ${name}`);
      throw error;
    }
  }
  const sessions = {
    async authorized<T>(
      access: string,
      _context: BrowserContext,
      work: (client: PoolClient, user: { id: string }) => Promise<T>,
    ) {
      return tx(async (client) => {
        assert.equal(
          (
            await client.query('SELECT 1 FROM fcmatch.users WHERE id=$1', [
              access,
            ])
          ).rowCount,
          1,
        );
        return work(client, { id: access });
      });
    },
    async authorizedWithUsers<T>(
      access: string,
      ctx: BrowserContext,
      _targetUserIds: readonly string[],
      work: (client: PoolClient, user: { id: string }) => Promise<T>,
    ) {
      return (this as unknown as SessionsService).authorized(access, ctx, work);
    },
    async assertActorNotRestricted(
      _client: PoolClient,
      _userId: string,
      _message?: string,
    ) {},
    async assertTargetNotRestricted(
      _client: PoolClient,
      _targetUserId: string,
      _message?: string,
    ) {},
  } as unknown as SessionsService;
  const tournaments = new TournamentsService(
    repository?.(pool) ?? new TournamentsRepository(pool),
    sessions,
  );
  const repo = new MatchesRepository(pool);
  const matches = new MatchesService(repo, sessions, tournaments, null);
  tournaments.configureCompetition(matches);
  async function user() {
    const id = randomUUID();
    await c.query(
      'INSERT INTO fcmatch.users(id,email,username,password_hash,email_verified_at) VALUES($1,$2,$3,$4,clock_timestamp())',
      [
        id,
        `${id}@removal.test`,
        `r_${id.replaceAll('-', '').slice(0, 24)}`,
        hash,
      ],
    );
    return id;
  }
  const owner = await user();
  const t = await tournaments.create(owner, context, {
    name: 'Bajas A2',
    format,
    maxParticipants: 8,
    advanceMode: format === 'knockout' ? null : 'free',
  });
  const players: string[] = [],
    memberIds: string[] = [];
  for (let i = 0; i < 8; i++) {
    const uid = await user();
    players.push(uid);
    await tournaments.join(uid, context, t.id, { code: t.inviteCode! });
    memberIds.push(
      (
        await c.query(
          'SELECT id FROM fcmatch.tournament_members WHERE tournament_id=$1 AND user_id=$2',
          [t.id, uid],
        )
      ).rows[0].id,
    );
  }
  if (started) await tournaments.start(owner, context, t.id);
  return {
    c,
    tx,
    owner,
    t,
    players,
    memberIds,
    tournaments,
    matches,
    repo,
    async close() {
      await c.query('ROLLBACK');
      c.release();
    },
  };
}

removalNoticeCases(() => fixture('league'), context);

for (const format of ['league', 'groups', 'knockout'] as const)
  for (const started of [false, true])
    for (const reason of ['withdrawn', 'expelled', 'disqualified'] as const)
      test(`bajas A2 ${format} ${started ? 'en curso' : 'abierto'} ${reason}: auditoría única y notificaciones privadas`, async () => {
        const f = await fixture(format, started);
        try {
          let target = f.players[0]!;
          if (started) {
            const pending = (await f.repo.matches(f.c, f.t.id)).find(
              (m) => m.status === 'pending',
            )!;
            target = pending.home_id;
            await f.matches.result(f.owner, context, pending.id, {
              homeScore: 3,
              awayScore: 1,
            });
          }
          const index = f.players.indexOf(target),
            memberId = f.memberIds[index]!;
          const before = (await f.repo.matches(f.c, f.t.id)).filter(
            (m) => m.home_id === target || m.away_id === target,
          );
          const confirmed = before.filter((m) => m.status === 'confirmed');
          const actor = reason === 'withdrawn' ? target : f.owner;
          const result = await f.tournaments.remove(
            actor,
            context,
            f.t.id,
            memberId,
            {
              reason,
              confirm: true,
              ...(reason === 'expelled'
                ? { explanation: '  Incumplimiento privado A2  ' }
                : {}),
            },
          );
          assert.equal(result.participationStatus, reason);
          const audits = await f.c.query(
            "SELECT * FROM fcmatch.audit_log WHERE tournament_id=$1 AND action='tournament_member_removed'",
            [f.t.id],
          );
          assert.equal(audits.rowCount, 1);
          const audit = audits.rows[0];
          assert.equal(audit.actor_id, actor);
          assert.ok(audit.created_at instanceof Date);
          assert.equal(audit.data.affectedUserId, target);
          assert.equal(audit.data.memberId, memberId);
          assert.equal(audit.data.reason, reason);
          assert.equal(
            audit.data.explanation,
            reason === 'expelled' ? 'Incumplimiento privado A2' : null,
          );
          assert.equal(audit.data.participationStatusBefore, 'active');
          assert.equal(audit.data.participationStatusAfter, reason);
          const effects = audit.data.consequences;
          assert.equal(effects.releasedSlot, true);
          assert.equal(
            effects.regularResultsExcluded,
            started && format !== 'knockout',
          );
          assert.equal(effects.classificationFrozen, false);
          assert.deepEqual(
            effects.confirmedMatchIdsPreserved,
            confirmed.map((m) => m.id),
          );
          for (const match of confirmed)
            assert.deepEqual(await f.repo.match(f.c, match.id), match);
          if (started)
            assert.ok(
              (format === 'knockout'
                ? effects.woMatchIds
                : effects.cancelledMatchIds
              ).length > 0,
            );
          assert.equal(
            (
              await f.c.query(
                "SELECT 1 FROM fcmatch.audit_log WHERE tournament_id=$1 AND action IN ('groups_participant_removed','league_participant_removed')",
                [f.t.id],
              )
            ).rowCount,
            0,
          );
          const expectedType =
            reason === 'withdrawn'
              ? 'participation_withdrawn'
              : reason === 'disqualified'
                ? 'participation_disqualified'
                : 'participation_expelled';
          const notifications = (
            await f.c.query(
              'SELECT * FROM fcmatch.notifications WHERE type=$2 AND event_key=$1',
              [`member-removal:${audit.id}`, expectedType],
            )
          ).rows;
          assert.deepEqual(
            notifications.map((n) => n.user_id).sort(),
            [...new Set<string>(effects.affectedPlayerIds)]
              .filter((uid) => reason !== 'withdrawn' || uid !== actor)
              .sort(),
          );
          assert.equal(
            notifications.some((n) => n.user_id === target),
            reason !== 'withdrawn',
          );
          assert.ok(!notifications.some((n) => n.user_id === f.owner));
          for (const n of notifications) {
            const notice = await f.tournaments.removalNotice(
              n.user_id,
              context,
              f.t.id,
              n.id,
            );
            assert.equal(notice.reason, reason);
            assert.equal(
              notice.audience,
              n.user_id === target ? 'self' : 'opponent',
            );
            if (n.user_id !== target) assert.equal(notice.explanation, null);
            assert.deepEqual(n.target, {
              kind: 'tournament',
              id: f.t.id,
              section: 'overview',
            });
            assert.doesNotMatch(
              JSON.stringify(n),
              /Incumplimiento|explanation|report|dispute/,
            );
          }
          const store = new NotificationsRepository();
          assert.equal(
            (
              await store.list(f.c, f.owner, { limit: 50, filter: 'all' })
            ).filter((n) => n.type === expectedType).length,
            0,
          );
          await assert.rejects(
            f.tournaments.remove(actor, context, f.t.id, memberId, {
              reason,
              confirm: true,
              explanation: 'Intento repetido',
            }),
            { status: 409 },
          );
          await assert.rejects(
            f.tx((c) =>
              c.query('UPDATE fcmatch.audit_log SET data=data WHERE id=$1', [
                audit.id,
              ]),
            ),
            { code: '23514' },
          );
          const own = notifications.find((n) => n.user_id === target);
          if (own) {
            await store.markRead(f.c, target, own.id);
            await store.deleteRead(f.c, target);
          }
          assert.equal(
            await emit(f.c, {
              type: expectedType,
              eventKey: `member-removal:${audit.id}`,
              target: { kind: 'tournament', id: f.t.id, section: 'overview' },
              recipientIds: effects.affectedPlayerIds.filter(
                (uid: string) => reason !== 'withdrawn' || uid !== actor,
              ),
            }),
            0,
          );
          assert.equal(
            (
              await store.list(f.c, target, { limit: 50, filter: 'all' })
            ).filter((n) => n.type === expectedType).length,
            0,
          );
        } finally {
          await f.close();
        }
      });

for (const scenario of ['league', 'groups_automatic', 'groups_ko'] as const)
  test(`bajas A2 ${scenario}: clasificación congelada y consecuencias sin promover terceros`, async () => {
    const format = scenario === 'league' ? 'league' : 'groups';
    const f = await fixture(format, true);
    try {
      for (let n = 0; n < 100; n++) {
        const pending = (await f.repo.matches(f.c, f.t.id)).find(
          (m) => m.regular_round_id && m.status === 'pending',
        );
        if (!pending) break;
        await f.matches.result(f.owner, context, pending.id, {
          homeScore: 3,
          awayScore: 1,
        });
      }
      const state = (
        await f.c.query(
          `SELECT * FROM fcmatch.${format === 'league' ? 'league_state' : 'group_state'} WHERE tournament_id=$1`,
          [f.t.id],
        )
      ).rows[0];
      const target: string =
        format === 'league'
          ? state.qualified_ids[0]
          : state.qualifiers[0].userId;
      const frozen = JSON.stringify(
        format === 'league' ? state.final_table : state.qualifiers,
      );
      if (scenario === 'groups_ko')
        await f.matches.validateGroupSeeding(f.owner, context, f.t.id, {
          version: state.version,
          confirm: true,
        });
      await f.tournaments.remove(
        target,
        context,
        f.t.id,
        f.memberIds[f.players.indexOf(target)]!,
        { reason: 'withdrawn', confirm: true },
      );
      const audit = (
        await f.c.query(
          "SELECT data FROM fcmatch.audit_log WHERE tournament_id=$1 AND action='tournament_member_removed'",
          [f.t.id],
        )
      ).rows[0].data;
      assert.equal(audit.consequences.classificationFrozen, true);
      assert.equal(audit.consequences.regularResultsExcluded, false);
      assert.equal(audit.consequences.cancelledMatchIds.length, 0);
      assert.ok(audit.consequences.woTieIds.length > 0);
      const after = (
        await f.c.query(
          `SELECT * FROM fcmatch.${format === 'league' ? 'league_state' : 'group_state'} WHERE tournament_id=$1`,
          [f.t.id],
        )
      ).rows[0];
      assert.equal(
        JSON.stringify(
          format === 'league' ? after.final_table : after.qualifiers,
        ),
        frozen,
      );
    } finally {
      await f.close();
    }
  });

test('bajas A2: fallo de notificación revierte membresía, competencia, auditoría e historial', async () => {
  const f = await fixture('league', true);
  try {
    const target = f.players[0]!,
      member = f.memberIds[0]!;
    const before = await f.repo.matches(f.c, f.t.id);
    const state = (
      await f.c.query('SELECT * FROM fcmatch.tournament_members WHERE id=$1', [
        member,
      ])
    ).rows;
    const history = (
      await f.c.query(
        'SELECT * FROM fcmatch.member_participation_history WHERE member_id=$1 ORDER BY id',
        [member],
      )
    ).rows;
    const auditCount = (
      await f.c.query(
        'SELECT count(*)::int AS n FROM fcmatch.audit_log WHERE tournament_id=$1 OR match_id IN (SELECT id FROM fcmatch.matches WHERE tournament_id=$1)',
        [f.t.id],
      )
    ).rows[0].n;
    const notifications = (
      await f.c.query(
        'SELECT count(*)::int AS n FROM fcmatch.notifications WHERE user_id IN (SELECT user_id FROM fcmatch.tournament_members WHERE tournament_id=$1)',
        [f.t.id],
      )
    ).rows[0].n;
    await f.c.query(
      `CREATE FUNCTION pg_temp.fail_removal_notification() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.type LIKE 'participation_%' THEN RAISE EXCEPTION 'synthetic_notification_failure'; END IF; RETURN NEW; END $$`,
    );
    await f.c.query(
      'CREATE TRIGGER test_removal_notification_failure BEFORE INSERT ON fcmatch.notifications FOR EACH ROW EXECUTE FUNCTION pg_temp.fail_removal_notification()',
    );
    await assert.rejects(
      f.tournaments.remove(f.owner, context, f.t.id, member, {
        reason: 'expelled',
        confirm: true,
        explanation: 'Prueba de rollback',
      }),
      { status: 503 },
    );
    assert.deepEqual(await f.repo.matches(f.c, f.t.id), before);
    assert.deepEqual(
      (
        await f.c.query(
          'SELECT * FROM fcmatch.tournament_members WHERE id=$1',
          [member],
        )
      ).rows,
      state,
    );
    assert.deepEqual(
      (
        await f.c.query(
          'SELECT * FROM fcmatch.member_participation_history WHERE member_id=$1 ORDER BY id',
          [member],
        )
      ).rows,
      history,
    );
    assert.equal(
      (
        await f.c.query(
          'SELECT count(*)::int AS n FROM fcmatch.audit_log WHERE tournament_id=$1 OR match_id IN (SELECT id FROM fcmatch.matches WHERE tournament_id=$1)',
          [f.t.id],
        )
      ).rows[0].n,
      auditCount,
    );
    assert.equal(
      (
        await f.c.query(
          'SELECT count(*)::int AS n FROM fcmatch.notifications WHERE user_id IN (SELECT user_id FROM fcmatch.tournament_members WHERE tournament_id=$1)',
          [f.t.id],
        )
      ).rows[0].n,
      notifications,
    );
    assert.equal(target, state[0].user_id);
  } finally {
    await f.close();
  }
});

test('bajas A2: reinscripción permite nueva baja sin confundirla con un reintento', async () => {
  const f = await fixture('league');
  try {
    const player = f.players[0]!,
      member = f.memberIds[0]!;
    for (let n = 0; n < 2; n++) {
      if (n)
        await f.tournaments.join(player, context, f.t.id, {
          code: f.t.inviteCode!,
        });
      await f.tournaments.remove(player, context, f.t.id, member, {
        reason: 'withdrawn',
        confirm: true,
      });
    }
    const audits = (
      await f.c.query(
        "SELECT id FROM fcmatch.audit_log WHERE tournament_id=$1 AND action='tournament_member_removed'",
        [f.t.id],
      )
    ).rows;
    assert.equal(audits.length, 2);
    const notices = (
      await f.c.query(
        "SELECT event_key FROM fcmatch.notifications WHERE user_id=$1 AND type IN ('participation_ended','participation_withdrawn')",
        [player],
      )
    ).rows;
    assert.equal(new Set(notices.map((n) => n.event_key)).size, 0);
    assert.deepEqual(
      (
        await f.c.query(
          'SELECT participation_status FROM fcmatch.member_participation_history WHERE member_id=$1 ORDER BY id',
          [member],
        )
      ).rows.map((r) => r.participation_status),
      ['active', 'withdrawn', 'active', 'withdrawn'],
    );
    for (const target of [
      { kind: 'tournament', id: f.t.id, section: 'matches' },
      {
        kind: 'tournament',
        id: f.t.id,
        section: 'overview',
        explanation: 'Privado',
      },
    ])
      await assert.rejects(
        f.tx((c) =>
          c.query(
            "INSERT INTO fcmatch.notifications(user_id,type,event_key,target) VALUES($1,'participation_ended',$2,$3)",
            [player, randomUUID(), target],
          ),
        ),
        { code: '23514' },
      );
  } finally {
    await f.close();
  }
});

test('bajas A2: explicación se exige también al servicio y terminales no producen eventos', async () => {
  const f = await fixture('groups');
  try {
    for (const input of [
      { reason: 'expelled', confirm: true },
      { reason: 'expelled', confirm: true, explanation: ' ' },
      { reason: 'expelled', confirm: false, explanation: 'Motivo' },
    ])
      await assert.rejects(
        f.tournaments.remove(
          f.owner,
          context,
          f.t.id,
          f.memberIds[0]!,
          input as RemoveMemberInput,
        ),
        { status: 422 },
      );
    for (const status of ['finished', 'cancelled']) {
      await f.c.query('UPDATE fcmatch.tournaments SET status=$2 WHERE id=$1', [
        f.t.id,
        status,
      ]);
      await assert.rejects(
        f.tournaments.remove(f.owner, context, f.t.id, f.memberIds[0]!, {
          reason: 'expelled',
          confirm: true,
          explanation: 'Motivo',
        }),
        { status: 409 },
      );
    }
    assert.equal(
      (
        await f.c.query(
          "SELECT 1 FROM fcmatch.audit_log WHERE tournament_id=$1 AND action='tournament_member_removed'",
          [f.t.id],
        )
      ).rowCount,
      0,
    );
    assert.equal(
      (
        await f.c.query(
          "SELECT 1 FROM fcmatch.notifications WHERE type LIKE 'participation_%' AND target->>'id'=$1",
          [f.t.id],
        )
      ).rowCount,
      0,
    );
  } finally {
    await f.close();
  }
});

test('bajas A2: consulta segura de la explicación solo para afectado y responsables', async () => {
  const f = await fixture('league');
  try {
    const player = f.players[0]!;
    const collaborator = f.players[1]!;
    const stranger = f.players[2]!;
    const member = f.memberIds[0]!;
    await f.tournaments.collaborator(
      f.owner,
      context,
      f.t.id,
      f.memberIds[1]!,
      { enabled: true },
    );
    await f.tournaments.remove(f.owner, context, f.t.id, member, {
      reason: 'expelled',
      confirm: true,
      explanation: '  Motivo privado A2  ',
    });
    const own = await f.tournaments.selfRemoval(player, context, f.t.id);
    assert.equal(own.reason, 'expelled');
    assert.equal(own.explanation, 'Motivo privado A2');
    assert.equal(own.memberId, member);
    assert.deepEqual(
      await f.tournaments.removal(f.owner, context, f.t.id, member),
      own,
    );
    assert.deepEqual(
      await f.tournaments.removal(collaborator, context, f.t.id, member),
      own,
    );
    await assert.rejects(
      f.tournaments.removal(stranger, context, f.t.id, member),
      { status: 404 },
    );
    await assert.rejects(f.tournaments.selfRemoval(stranger, context, f.t.id), {
      status: 404,
    });
    const members = await f.tournaments.members(f.owner, context, f.t.id, {
      page: 1,
      limit: 50,
    });
    assert.doesNotMatch(
      JSON.stringify(members),
      /Motivo privado A2|explanation/,
    );
    const notice = (
      await f.c.query(
        "SELECT * FROM fcmatch.notifications WHERE type='participation_expelled' AND target->>'id'=$1",
        [f.t.id],
      )
    ).rows.find((row) => row.user_id === player)!;
    assert.ok(notice);
    assert.deepEqual(notice.target, {
      kind: 'tournament',
      id: f.t.id,
      section: 'overview',
    });
    assert.doesNotMatch(
      JSON.stringify(notice),
      /Motivo privado A2|explanation/,
    );
  } finally {
    await f.close();
  }
});
