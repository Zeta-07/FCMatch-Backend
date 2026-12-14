// These scenarios are registered by removals.test.ts against its isolated,
// rollback-only fixture. No demo database or production credentials are used.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { PoolClient } from 'pg';
import type { TournamentsService } from '../../src/modules/tournaments/service/tournaments.js';
import type { BrowserContext } from '../../src/shared/types/browser-context.js';
import { emit } from '../../src/modules/notifications/service/notifications.js';

type Fixture = {
  c: PoolClient;
  owner: string;
  t: { id: string; inviteCode?: string | null };
  players: string[];
  memberIds: string[];
  tournaments: TournamentsService;
  close(): Promise<void>;
};
export function removalNoticeCases(
  fixture: () => Promise<Fixture>,
  context: BrowserContext,
) {
  for (const retained of ['organizer', 'collaborator', 'player'] as const) {
    test(`R1 bajas: ${retained} retirado conserva consulta privada y no recibe autoaviso`, async () => {
      const f = await fixture();
      try {
        const target = f.players[0]!;
        const memberId = f.memberIds[0]!;
        await assert.rejects(
          f.tournaments.selfRemoval(f.owner, context, f.t.id),
          { status: 404 },
        );
        if (retained === 'organizer')
          await f.tournaments.transfer(f.owner, context, f.t.id, {
            memberId,
            confirm: true,
          });
        if (retained === 'collaborator')
          await f.tournaments.collaborator(f.owner, context, f.t.id, memberId, {
            enabled: true,
          });
        await f.tournaments.remove(target, context, f.t.id, memberId, {
          reason: 'withdrawn',
          confirm: true,
        });
        const detail = await f.tournaments.selfRemoval(target, context, f.t.id);
        assert.equal(detail.reason, 'withdrawn');
        assert.equal(detail.explanation, null);
        const state = (
          await f.c.query(
            'SELECT status, participation_status FROM fcmatch.tournament_members WHERE id=$1',
            [memberId],
          )
        ).rows[0];
        assert.equal(state.participation_status, 'withdrawn');
        assert.equal(
          state.status,
          retained === 'player' ? 'withdrawn' : 'active',
        );
        assert.equal(
          (
            await f.c.query(
              "SELECT 1 FROM fcmatch.notifications WHERE user_id=$1 AND type='participation_withdrawn'",
              [target],
            )
          ).rowCount,
          0,
        );
        const audit = (
          await f.c.query(
            "SELECT id FROM fcmatch.audit_log WHERE tournament_id=$1 AND action='tournament_member_removed'",
            [f.t.id],
          )
        ).rows[0];
        assert.ok(audit);
        // A historical self-notification stays readable; it is not retroactively deleted.
        await emit(f.c, {
          type: 'participation_withdrawn',
          eventKey: `member-removal:${audit.id}`,
          recipientIds: [target],
          target: { kind: 'tournament', id: f.t.id, section: 'overview' },
        });
        const notice = (
          await f.c.query(
            'SELECT id FROM fcmatch.notifications WHERE user_id=$1',
            [target],
          )
        ).rows[0];
        assert.deepEqual(
          await f.tournaments.removalNotice(target, context, f.t.id, notice.id),
          {
            reason: 'withdrawn',
            audience: 'self',
            explanation: null,
            createdAt: detail.createdAt,
          },
        );
        await f.tournaments.join(target, context, f.t.id, {
          code: f.t.inviteCode!,
        });
        await assert.rejects(
          f.tournaments.selfRemoval(target, context, f.t.id),
          { status: 404 },
        );
        assert.equal(
          (
            await f.tournaments.removalNotice(
              target,
              context,
              f.t.id,
              notice.id,
            )
          ).reason,
          'withdrawn',
        );
        await f.tournaments.remove(target, context, f.t.id, memberId, {
          reason: 'withdrawn',
          confirm: true,
          explanation: 'Segundo retiro',
        });
        assert.equal(
          (await f.tournaments.selfRemoval(target, context, f.t.id))
            .explanation,
          'Segundo retiro',
        );
        assert.equal(
          (
            await f.tournaments.removalNotice(
              target,
              context,
              f.t.id,
              notice.id,
            )
          ).explanation,
          null,
        );
      } finally {
        await f.close();
      }
    });
  }
  for (const reason of ['expelled', 'disqualified'] as const) {
    test(`R1 bajas: ${reason} distingue destinatario, privacidad y evento histórico exacto`, async () => {
      const f = await fixture();
      try {
        const target = f.players[0]!,
          opponent = f.players[1]!;
        const memberId = f.memberIds[0]!;
        const explanation = 'Explicación privada del evento original';
        await f.tournaments.remove(f.owner, context, f.t.id, memberId, {
          reason,
          confirm: true,
          explanation,
        });
        const original = (
          await f.c.query(
            'SELECT id, event_key FROM fcmatch.notifications WHERE user_id=$1',
            [target],
          )
        ).rows[0];
        const own = await f.tournaments.removalNotice(
          target,
          context,
          f.t.id,
          original.id,
        );
        assert.equal(own.reason, reason);
        assert.equal(own.audience, 'self');
        assert.equal(own.explanation, explanation);
        await assert.rejects(
          f.tournaments.removalNotice(opponent, context, f.t.id, original.id),
          { status: 404 },
        );
        await assert.rejects(
          f.tournaments.removalNotice(
            target,
            context,
            randomUUID(),
            original.id,
          ),
          { status: 404 },
        );
        // Equivalent notification for another affected rival: category only, never reason text.
        await emit(f.c, {
          type: `participation_${reason}`,
          eventKey: original.event_key,
          recipientIds: [opponent, f.owner],
          target: { kind: 'tournament', id: f.t.id, section: 'overview' },
        });
        const other = (
          await f.c.query(
            'SELECT id FROM fcmatch.notifications WHERE user_id=$1 AND event_key=$2',
            [opponent, original.event_key],
          )
        ).rows[0];
        const summary = await f.tournaments.removalNotice(
          opponent,
          context,
          f.t.id,
          other.id,
        );
        assert.equal(summary.audience, 'opponent');
        assert.equal(summary.explanation, null);
        assert.equal(summary.reason, reason);
        assert.equal(Object.keys(summary).length, 4);
        await f.tournaments.collaborator(
          f.owner,
          context,
          f.t.id,
          f.memberIds[1]!,
          { enabled: true },
        );
        assert.equal(
          (
            await f.tournaments.removalNotice(
              opponent,
              context,
              f.t.id,
              other.id,
            )
          ).explanation,
          explanation,
        );
        await f.tournaments.collaborator(
          f.owner,
          context,
          f.t.id,
          f.memberIds[1]!,
          { enabled: false },
        );
        assert.equal(
          (
            await f.tournaments.removalNotice(
              opponent,
              context,
              f.t.id,
              other.id,
            )
          ).explanation,
          null,
        );
        const admin = (
          await f.c.query(
            'SELECT id FROM fcmatch.notifications WHERE user_id=$1 AND event_key=$2',
            [f.owner, original.event_key],
          )
        ).rows[0];
        assert.equal(
          (
            await f.tournaments.removalNotice(
              f.owner,
              context,
              f.t.id,
              admin.id,
            )
          ).explanation,
          explanation,
        );
        assert.equal(
          (
            await f.tournaments.removalNotice(
              f.owner,
              context,
              f.t.id,
              admin.id,
            )
          ).audience,
          'organization',
        );
        await f.c.query(
          'UPDATE fcmatch.notifications SET read_at=clock_timestamp(), deleted_at=clock_timestamp() WHERE id=$1',
          [other.id],
        );
        await assert.rejects(
          f.tournaments.removalNotice(opponent, context, f.t.id, other.id),
          { status: 404 },
        );
        await assert.rejects(
          f.tournaments.selfRemoval(opponent, context, f.t.id),
          { status: 404 },
        );
      } finally {
        await f.close();
      }
    });
  }
}
