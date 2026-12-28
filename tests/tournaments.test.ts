import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { PoolClient } from 'pg';
import { TournamentsService } from '../src/modules/tournaments/service/tournaments.js';
import type { TournamentsRepository } from '../src/modules/tournaments/repository/tournaments.js';
import type {
  MemberRow,
  TournamentConfiguration,
  TournamentInput,
  TournamentRow,
} from '../src/modules/tournaments/types.js';
import type { SessionsService } from '../src/modules/users/service/sessions.js';
import type { BrowserContext } from '../src/modules/users/service/access-token.js';
import {
  emptyTournamentInput,
  tournamentCode,
  tournamentCollaborator,
  tournamentConfiguration,
  tournamentConfirmation,
  tournamentId,
  tournamentJoin,
  tournamentPage,
  tournamentRemoval,
  tournamentTransfer,
  tournamentUpdate,
} from '../src/modules/tournaments/dto/tournaments.js';
import { parseDto } from '../src/shared/utils/parse-dto.js';

const context: BrowserContext = {
  origin: 'http://localhost:4200',
  client: 'web',
  csrfFamily: randomUUID(),
};
const complete = {
  name: 'Copa FC',
  format: 'league',
  maxParticipants: 8,
  advanceMode: 'free',
  startDate: '2099-01-01T00:00:00.000Z',
} as const;

test('torneos DTO: configuración nullable, draft vacío, límites, badges y rechazo de extras', () => {
  assert.deepEqual(parseDto(tournamentConfiguration, {}), {});
  assert.deepEqual(
    parseDto(tournamentConfiguration, {
      name: null,
      format: null,
      maxParticipants: null,
      advanceMode: null,
      startDate: null,
    }),
    {
      name: null,
      format: null,
      maxParticipants: null,
      advanceMode: null,
      startDate: null,
    },
  );
  for (const badge of ['generic', 'shield', 'trophy'])
    assert.equal(parseDto(tournamentConfiguration, { badge }).badge, badge);
  assert.equal(
    parseDto(tournamentConfiguration, { name: '  Copa  ' }).name,
    'Copa',
  );
  assert.equal(
    parseDto(tournamentConfiguration, { name: 'n'.repeat(120) }).name?.length,
    120,
  );
  assert.equal(
    parseDto(tournamentConfiguration, { description: 'd'.repeat(2000) })
      .description?.length,
    2000,
  );
  for (const value of [
    { name: '' },
    { name: '   ' },
    { name: 'n'.repeat(121) },
    { description: 'd'.repeat(2001) },
    { badge: 'uploaded' },
    { format: 'real_football' },
    { advanceMode: 'timed' },
    { maxParticipants: 7 },
    { maxParticipants: 65 },
    { maxParticipants: 8.5 },
    { maxParticipants: '8' },
    { startDate: 'tomorrow' },
    { startDate: '2099-01-01' },
    { status: 'open' },
    { organizerId: randomUUID() },
    { inviteCode: 'chosen' },
    { pointsForWin: 5 },
    { matchDeadline: 24 },
    { seedMode: 'manual' },
    [],
    null,
  ])
    assert.throws(() => parseDto(tournamentConfiguration, value), {
      status: 422,
    });
  assert.throws(() => parseDto(tournamentUpdate, {}), { status: 422 });
  assert.deepEqual(parseDto(tournamentUpdate, { description: null }), {
    description: null,
  });
});

test('torneos DTO: paginación estricta, UUID, códigos y confirmación explícita', () => {
  assert.deepEqual(parseDto(tournamentPage, {}), { page: 1, limit: 20 });
  assert.deepEqual(parseDto(tournamentPage, { page: '2', limit: '50' }), {
    page: 2,
    limit: 50,
  });
  for (const input of [
    { page: 0 },
    { page: 100001 },
    { page: 1.5 },
    { limit: 0 },
    { limit: 51 },
    { page: ['1', '2'] },
    { userId: randomUUID() },
  ])
    assert.throws(() => parseDto(tournamentPage, input), { status: 422 });
  const code = 'A'.repeat(32);
  const memberId = randomUUID();
  assert.equal(parseDto(tournamentCode, code), code);
  assert.equal(parseDto(tournamentId, memberId), memberId);
  assert.deepEqual(parseDto(tournamentJoin, { code }), { code });
  for (const invalid of [
    '',
    'a'.repeat(31),
    'a'.repeat(33),
    'a'.repeat(43),
    'a'.repeat(31) + '!',
  ])
    assert.throws(() => parseDto(tournamentCode, invalid), { status: 422 });
  assert.throws(() => parseDto(tournamentId, 'invalid'), { status: 422 });
  assert.deepEqual(parseDto(tournamentCollaborator, { enabled: false }), {
    enabled: false,
  });
  assert.deepEqual(parseDto(tournamentTransfer, { memberId, confirm: true }), {
    memberId,
    confirm: true,
  });
  assert.deepEqual(parseDto(tournamentConfirmation, { confirm: true }), {
    confirm: true,
  });
  for (const confirm of [undefined, false, 'true', 1]) {
    const input = confirm === undefined ? {} : { confirm };
    assert.throws(() => parseDto(tournamentConfirmation, input), {
      status: 422,
    });
    assert.throws(() => parseDto(tournamentTransfer, { ...input, memberId }), {
      status: 422,
    });
    assert.throws(
      () => parseDto(tournamentRemoval, { ...input, reason: 'withdrawn' }),
      { status: 422 },
    );
  }
  for (const reason of ['withdrawn', 'disqualified'])
    assert.deepEqual(parseDto(tournamentRemoval, { reason, confirm: true }), {
      reason,
      confirm: true,
    });
  assert.deepEqual(
    parseDto(tournamentRemoval, {
      reason: 'expelled',
      confirm: true,
      explanation: '  Incumplimiento de normas  ',
    }),
    {
      reason: 'expelled',
      confirm: true,
      explanation: 'Incumplimiento de normas',
    },
  );
  for (const explanation of [
    undefined,
    '',
    '   ',
    'x'.repeat(501),
    'texto\u0000oculto',
    24,
  ])
    assert.throws(
      () =>
        parseDto(tournamentRemoval, {
          reason: 'expelled',
          confirm: true,
          explanation,
        }),
      { status: 422 },
    );
  for (const input of [
    { reason: 'active', confirm: true },
    { reason: 'withdrawn', confirm: true, userId: memberId },
  ])
    assert.throws(() => parseDto(tournamentRemoval, input), { status: 422 });
  assert.throws(() => parseDto(tournamentCollaborator, { enabled: 'true' }), {
    status: 422,
  });
  assert.throws(() => parseDto(emptyTournamentInput, { confirm: true }), {
    status: 422,
  });
});

function fixture() {
  const owner: string = randomUUID();
  let actor = owner;
  const now = new Date('2026-11-30T00:00:00.000Z');
  let row: TournamentRow = {
    id: randomUUID(),
    name: 'Copa FC',
    description: null,
    badge: 'generic',
    format: 'league',
    max_participants: 8,
    advance_mode: 'free',
    start_date: new Date(complete.startDate),
    status: 'open',
    publication_mode: 'legacy',
    organizer_id: owner,
    invite_code: 'A'.repeat(32),
    created_at: now,
    updated_at: now,
    participant_count: 0,
    completion_reason: null,
  };
  const members: MemberRow[] = [];
  const calls: string[] = [];
  function addMember(
    userId = actor,
    isParticipant = true,
    isCollaborator = false,
  ) {
    const member: MemberRow = {
      id: randomUUID(),
      tournament_id: row.id,
      user_id: userId,
      is_participant: isParticipant,
      is_collaborator: isCollaborator,
      participation_status: isParticipant ? 'active' : 'none',
      status: 'active',
      created_at: now,
      updated_at: now,
      public_id: randomUUID(),
      public_number: '12345678',
      username: `test_${members.length}`,
    };
    members.push(member);
    return member;
  }
  addMember(owner, false);
  const connection = {
    async query(sql: string) {
      calls.push(sql);
      return { rows: [] };
    },
  } as unknown as PoolClient;
  const sessions = {
    async authorized(
      _access: string,
      _context: BrowserContext,
      work: (client: PoolClient, user: { id: string }) => Promise<unknown>,
    ) {
      return work(connection, { id: actor });
    },
    async authorizedWithUsers(
      _access: string,
      _context: BrowserContext,
      _extraUserIds: readonly string[],
      work: (client: PoolClient, user: { id: string }) => Promise<unknown>,
    ) {
      return work(connection, { id: actor });
    },
    async assertActorNotRestricted() {},
    async assertTargetNotRestricted() {},
  } as unknown as SessionsService;
  const repo = {
    async memberUserId(_id: string, memberId: string) {
      return members.find((member) => member.id === memberId)?.user_id;
    },
    async publicRead<T>(work: (client: PoolClient) => Promise<T>) {
      return work(connection);
    },
    async get(_client: PoolClient, id: string, lock = false) {
      assert.equal(_client, connection);
      calls.push(lock ? 'get:lock' : 'get');
      return id === row.id ? row : undefined;
    },
    async byCode(_client: PoolClient, code: string) {
      return code === row.invite_code ? row : undefined;
    },
    async list() {
      return { items: [row], total: 1 };
    },
    async members() {
      return { items: members, total: members.length };
    },
    async member(_client: PoolClient, _id: string, id: string, byUser = false) {
      return members.find(
        (member) => (byUser ? member.user_id : member.id) === id,
      );
    },
    async create(
      _client: PoolClient,
      userId: string,
      code: string,
      input: TournamentConfiguration,
    ) {
      calls.push('create');
      assert.equal(userId, actor);
      row = { ...row, ...input, invite_code: code };
      return row;
    },
    async update(
      _client: PoolClient,
      _id: string,
      input: TournamentConfiguration,
    ) {
      calls.push('update');
      row = { ...row, ...input };
      return row;
    },
    async join(_client: PoolClient, _id: string, userId: string) {
      calls.push('join');
      let member = members.find((member) => member.user_id === userId);
      if (member) member.is_participant = true;
      else member = addMember(userId);
      row.participant_count++;
      return member;
    },
    async collaborator(_client: PoolClient, id: string, enabled: boolean) {
      calls.push('collaborator');
      members.find((member) => member.id === id)!.is_collaborator = enabled;
    },
    async transfer(_client: PoolClient, _id: string, userId: string) {
      calls.push('transfer');
      row.organizer_id = userId;
    },
    async remove(_client: PoolClient, id: string, status: MemberRow['status']) {
      calls.push('remove');
      const member = members.find((member) => member.id === id)!;
      member.status = status;
      member.is_collaborator = false;
    },
    async cancel() {
      calls.push('cancel');
      row.status = 'cancelled';
    },
  } as unknown as TournamentsRepository;
  const service = new TournamentsService(repo, sessions);
  return {
    service,
    calls,
    members,
    owner,
    addMember,
    as(userId: string) {
      actor = userId;
    },
    set(value: Partial<TournamentRow>) {
      row = { ...row, ...value };
    },
    get row() {
      return row;
    },
  };
}

test('A3 servicio: borrador explícito completo persiste hasta publicación y legado sigue compatible', async () => {
  const f = fixture();
  const draft = await f.service.create('synthetic', context, {
    ...complete,
    publication: 'draft',
  });
  assert.equal(draft.status, 'draft');
  assert.equal(f.row.publication_mode, 'explicit');
  assert.equal(
    (
      await f.service.update('synthetic', context, draft.id, {
        name: 'Nueva edición',
      })
    ).status,
    'draft',
  );
  await assert.rejects(f.service.start('synthetic', context, draft.id), {
    status: 409,
  });
  assert.equal(
    (
      await f.service.update('synthetic', context, draft.id, {
        publication: 'open',
      })
    ).status,
    'open',
  );
  await assert.rejects(
    f.service.update('synthetic', context, draft.id, { publication: 'draft' }),
    { status: 409 },
  );
  const legacy = fixture();
  const old = await legacy.service.create('synthetic', context, {});
  assert.equal(
    (await legacy.service.update('synthetic', context, old.id, complete))
      .status,
    'open',
  );
  assert.equal(legacy.row.publication_mode, 'legacy');
});

test('A3 servicio: borrador explícito incompleto no se autopublica al completarse', async () => {
  const f = fixture();
  const t = await f.service.create('synthetic', context, {
    publication: 'draft',
  });
  await assert.rejects(
    f.service.update('synthetic', context, t.id, { publication: 'open' }),
    { status: 422 },
  );
  await assert.rejects(
    f.service.create('synthetic', context, { publication: 'open' }),
    { status: 422 },
  );
  await assert.rejects(
    f.service.create('synthetic', context, {
      ...complete,
      publication: 'cancelled' as 'draft',
    }),
    { status: 422 },
  );
  assert.equal(
    (await f.service.update('synthetic', context, t.id, complete)).status,
    'draft',
  );
  assert.equal(
    (
      await f.service.update('synthetic', context, t.id, {
        publication: 'open',
      })
    ).status,
    'open',
  );
});

test('torneos servicio: incompleto es draft y configuración válida abre sin inscribir owner', async () => {
  const f = fixture();
  const draft = await f.service.create('synthetic', context, {});
  assert.equal(draft.status, 'draft');
  assert.equal(draft.participantCount, 0);
  assert.equal(draft.inviteCode?.length, 32);
  assert.equal(f.members[0]?.is_participant, false);
  const opened = await f.service.update(
    'synthetic',
    context,
    draft.id,
    complete,
  );
  assert.equal(opened.status, 'open');
  assert.equal(opened.startDate, complete.startDate);
  assert.ok(f.calls.includes('get:lock'));
  assert.equal(f.calls.includes('join'), false);
});

test('torneos servicio: rangos por formato y modalidad, no confía solo en DTO', async () => {
  for (const [format, max] of [
    ['league', 20],
    ['knockout', 64],
    ['groups', 32],
  ] as const) {
    for (const maxParticipants of [8, max]) {
      const f = fixture();
      const result = await f.service.create('synthetic', context, {
        ...complete,
        format,
        maxParticipants,
        advanceMode: format === 'knockout' ? null : 'rounds',
      });
      assert.equal(result.status, 'open');
    }
    for (const maxParticipants of [7, max + 1, 8.5]) {
      const f = fixture();
      await assert.rejects(
        f.service.create('synthetic', context, {
          ...complete,
          format,
          maxParticipants,
        }),
        { status: 422 },
      );
      assert.equal(f.calls.includes('create'), false);
    }
  }
  for (const input of [
    { ...complete, format: 'knockout', advanceMode: 'rounds' },
    { ...complete, name: ' ' },
    { ...complete, format: 'football' },
    { ...complete, advanceMode: 'timed' },
    { ...complete, startDate: 'invalid' },
  ]) {
    const f = fixture();
    await assert.rejects(
      f.service.create('synthetic', context, input as TournamentInput),
      { status: 422 },
    );
    assert.equal(f.calls.includes('create'), false);
  }
});

test('torneos servicio: público omite código y PII; draft y códigos desconocidos no se filtran', async () => {
  const f = fixture();
  const preview = await f.service.preview(f.row.invite_code);
  assert.equal(preview.canJoin, true);
  assert.equal(preview.access, 'join');
  assert.equal('inviteCode' in preview, false);
  assert.equal('organizer_id' in preview, false);
  assert.equal('email' in preview, false);
  assert.equal('joinLink' in preview, false);
  assert.deepEqual(await f.service.spectator(f.row.invite_code), preview);
  f.set({ participant_count: 8 });
  assert.equal(
    (await f.service.preview(f.row.invite_code)).access,
    'spectator',
  );
  f.set({ status: 'draft' });
  await assert.rejects(f.service.preview(f.row.invite_code), { status: 404 });
  await assert.rejects(f.service.preview('B'.repeat(32)), { status: 404 });
});

test('torneos servicio: join idempotente, lleno espectador y código incorrecto no modifica', async () => {
  const f = fixture();
  const id = f.row.id;
  const input = { code: f.row.invite_code };
  await assert.rejects(
    f.service.join('synthetic', context, id, { code: 'B'.repeat(32) }),
    { status: 404 },
  );
  const ownerJoin = await f.service.join('synthetic', context, id, input);
  assert.equal(ownerJoin.outcome, 'joined');
  assert.equal(f.members[0]?.is_participant, true);
  await f.service.join('synthetic', context, id, input);
  assert.equal(f.calls.filter((call) => call === 'join').length, 1);
  f.as(randomUUID());
  f.set({ participant_count: 8 });
  const full = await f.service.join('synthetic', context, id, input);
  assert.equal(full.outcome, 'spectator');
  assert.equal('inviteCode' in full.tournament, false);
  assert.equal(f.members.length, 1);
  f.set({ status: 'cancelled' });
  await assert.rejects(f.service.join('synthetic', context, id, input), {
    status: 409,
  });
});

test('torneos servicio: colaborador no configura/cancela/transfiere/inicia y start es 409 sin escrituras', async () => {
  const f = fixture();
  const id = f.row.id;
  const collaborator = f.addMember(randomUUID(), true, true);
  f.as(collaborator.user_id);
  for (const work of [
    () => f.service.update('synthetic', context, id, { name: 'Cambio' }),
    () => f.service.cancel('synthetic', context, id, { confirm: true }),
    () =>
      f.service.collaborator('synthetic', context, id, collaborator.id, {
        enabled: false,
      }),
    () =>
      f.service.transfer('synthetic', context, id, {
        memberId: collaborator.id,
        confirm: true,
      }),
    () => f.service.start('synthetic', context, id),
  ])
    await assert.rejects(work(), { status: 403 });
  f.as(f.owner);
  const before = structuredClone(f.row);
  await assert.rejects(f.service.start('synthetic', context, id), {
    status: 409,
    code: 'COMPETITION_NOT_AVAILABLE',
  });
  assert.deepEqual(f.row, before);
  // Every operation locks the tournament and then re-reads the current cup count.
  // Both are reads; any mutation recorded by the repository fake must still fail.
  assert.deepEqual(
    f.calls,
    Array.from({ length: 6 }, () => ['get:lock', 'get']).flat(),
  );
});

test('torneos servicio: permisos privados, transferencia activa y prev owner sin privilegios heredados', async () => {
  const f = fixture();
  const id = f.row.id;
  const successor = f.addMember(randomUUID());
  f.as(randomUUID());
  await assert.rejects(f.service.get('synthetic', context, id), {
    status: 404,
  });
  await assert.rejects(
    f.service.members('synthetic', context, id, { page: 1, limit: 20 }),
    { status: 404 },
  );
  f.as(f.owner);
  successor.status = 'withdrawn';
  await assert.rejects(
    f.service.transfer('synthetic', context, id, {
      memberId: successor.id,
      confirm: true,
    }),
    { status: 409 },
  );
  assert.equal(f.calls.includes('transfer'), false);
  successor.status = 'active';
  await f.service.transfer('synthetic', context, id, {
    memberId: successor.id,
    confirm: true,
  });
  await assert.rejects(
    f.service.cancel('synthetic', context, id, { confirm: true }),
    { status: 403 },
  );
  await assert.rejects(
    f.service.update('synthetic', context, id, { name: 'Antes' }),
    { status: 403 },
  );
  f.as(successor.user_id);
  await f.service.update('synthetic', context, id, { name: 'Después' });
  assert.equal(f.row.name, 'Después');
  assert.equal(f.members[0]?.is_collaborator, false);
});

test('torneos servicio: no reduce cupo; formato preinicio válido puede cambiar y cerrado no es editable', async () => {
  const f = fixture();
  f.set({ max_participants: 9, participant_count: 9 });
  await assert.rejects(
    f.service.update('synthetic', context, f.row.id, { maxParticipants: 8 }),
    { status: 409 },
  );
  assert.equal(f.calls.includes('update'), false);
  const changed = await f.service.update('synthetic', context, f.row.id, {
    format: 'groups',
  });
  assert.equal(changed.format, 'groups');
  assert.equal(changed.participantCount, 9);
  f.set({ status: 'cancelled' });
  await assert.rejects(
    f.service.update('synthetic', context, f.row.id, { name: 'Cambio' }),
    { status: 409 },
  );
});

test('torneos servicio: rechaza nueva asignación no jugadora y conserva colaborador histórico', async () => {
  const f = fixture();
  const member = f.addMember(randomUUID(), false, false);
  await assert.rejects(
    f.service.collaborator('synthetic', context, f.row.id, member.id, {
      enabled: true,
    }),
    { status: 409 },
  );
  // A pre-existing non-playing collaborator is grandfathered, not revoked.
  member.is_collaborator = true;
  const enabled = await f.service.collaborator(
    'synthetic',
    context,
    f.row.id,
    member.id,
    { enabled: true },
  );
  assert.equal(enabled.isParticipant, false);
  assert.equal(enabled.isCollaborator, true);
  assert.equal(enabled.publicNumber, member.public_number);
  assert.equal(enabled.publicId, member.public_id);
  const disabled = await f.service.collaborator(
    'synthetic',
    context,
    f.row.id,
    member.id,
    { enabled: false },
  );
  assert.equal(disabled.isParticipant, false);
  assert.equal(disabled.isCollaborator, false);
  assert.equal(f.row.participant_count, 0);
});

test('torneos servicio: configuración nullable no provoca 503 ni desabre torneo abierto', async () => {
  const f = fixture();
  const draft = await f.service.create('synthetic', context, {
    name: null,
    description: null,
    format: null,
    maxParticipants: null,
    advanceMode: null,
    startDate: null,
  });
  assert.equal(draft.status, 'draft');
  assert.equal(draft.name, null);
  await f.service.update('synthetic', context, draft.id, complete);
  await assert.rejects(
    f.service.update('synthetic', context, draft.id, { name: null }),
    { status: 409 },
  );
  assert.equal(f.row.status, 'open');
  assert.equal(f.row.name, complete.name);
});
