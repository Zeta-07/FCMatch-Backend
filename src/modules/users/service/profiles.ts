import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { ProfilesRepository, type ProfileRow } from '../repository/profiles.js';
import type { SessionsService } from './sessions.js';
import {
  tokenDigest,
  type RegistrationService,
  type VerificationDelivery,
} from './registration.js';
import type { BrowserContext } from '../../../shared/types/browser-context.js';
import type { AvatarStorage } from '../../../shared/storage/avatars.js';
import type { DeletionCoordinator } from '../../../shared/types/deletion-coordinator.js';
import { ApiError } from '../../../shared/errors/api-error.js';
import { unauthenticated } from './access-token.js';
import { validateAvatar } from './avatar-image.js';
import type { AvatarCrop } from '../../../shared/storage/image-processing.js';
import { cleanupAvatarObjects } from './avatar-cleanup.js';
import {
  defaultVisibilityPolicy,
  type ViewerRelationship,
  type VisibilityPolicy,
} from './visibility.js';
import type { AccountRestrictionNotice } from './account-policy.js';
import {
  defaultContentModerationReadPort,
  MODERATED_LEAGUE_NAME,
  type ContentModerationReadPort,
  type UserContentModerationFlags,
} from '../../safety/service/content-moderation.js';

const unavailable = () =>
  new ApiError(
    503,
    'SERVICE_UNAVAILABLE',
    'El servicio no está disponible. Inténtalo más tarde.',
  );
const invalidToken = () =>
  new ApiError(
    400,
    'ACTION_TOKEN_INVALID',
    'El enlace no es válido o ha vencido.',
  );
const cursorData = z.strictObject({
  search: z.string(),
  username: z.string().regex(/^[a-z0-9_]{3,30}$/),
  publicId: z.uuid(),
  mode: z.literal('unified').optional(),
});
export class ProfilesService {
  private contentModeration: ContentModerationReadPort =
    defaultContentModerationReadPort;
  private deletionCoordinator: DeletionCoordinator | null = null;
  constructor(
    private readonly repo: ProfilesRepository,
    private readonly sessions: SessionsService,
    private readonly registration: RegistrationService,
    private readonly storage: AvatarStorage | null,
    private readonly cursorSecret: string,
    private readonly deliver: (message: VerificationDelivery) => Promise<void>,
    private visibility: VisibilityPolicy = defaultVisibilityPolicy,
  ) {}
  setVisibilityPolicy(policy: VisibilityPolicy) {
    this.visibility = policy;
  }
  setContentModeration(port: ContentModerationReadPort) {
    this.contentModeration = port;
  }
  setDeletionCoordinator(coordinator: DeletionCoordinator | null) {
    this.deletionCoordinator = coordinator;
  }
  private async safe<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof ApiError) throw error;
      const db = error as { code?: string; constraint?: string };
      if (db.code === '23505' && db.constraint === 'users_username_ci_uq')
        throw new ApiError(
          409,
          'USERNAME_UNAVAILABLE',
          'El nombre de usuario no está disponible.',
        );
      throw unavailable();
    }
  }
  private async view(
    row: ProfileRow,
    own = false,
    numeric = false,
    relationship?: ViewerRelationship,
    moderation?: UserContentModerationFlags,
    accountRestriction?: AccountRestrictionNotice | null,
  ) {
    const avatarSuppressed = Boolean(moderation?.avatarHidden);
    const leagueNameModerated = Boolean(moderation?.leagueNameHidden);
    const profile = {
      publicId: row.public_id,
      ...(numeric ? { publicNumber: String(row.public_number) } : {}),
      username: row.username,
      leagueName: leagueNameModerated ? MODERATED_LEAGUE_NAME : row.league_name,
      avatar:
        !avatarSuppressed && row.avatar_key
          ? await this.requiredStorage().sign(row.avatar_key)
          : null,
      ...(avatarSuppressed ? { avatarSuppressed: true } : {}),
      ...(leagueNameModerated ? { leagueNameModerated: true } : {}),
      statistics: null,
      history: [],
      ...(relationship ? { relationship } : {}),
    };
    return own
      ? {
          profile,
          email: row.email,
          emailVerifiedAt: row.email_verified_at!.toISOString(),
          ...(accountRestriction !== undefined ? { accountRestriction } : {}),
        }
      : profile;
  }
  private requiredStorage() {
    if (!this.storage) throw unavailable();
    return this.storage;
  }
  async own(access: string, context: BrowserContext, numeric = false) {
    return this.safe(async () => {
      const result = await this.sessions.authorized(
        access,
        context,
        async (client, user) => {
          const row = await this.repo.own(client, user.id);
          if (!row) return undefined;
          const hidden = await this.contentModeration.getHiddenUserFields(
            client,
            [
              {
                id: row.id,
                avatarKey: row.avatar_key,
                leagueName: row.league_name,
              },
            ],
          );
          const restriction = await this.sessions.ownRestrictionNotice(
            client,
            user.id,
          );
          return {
            row,
            moderation: hidden.get(row.id),
            restriction,
          };
        },
        true,
      );
      if (!result) throw unauthenticated();
      return this.view(
        result.row,
        true,
        numeric,
        undefined,
        result.moderation,
        result.restriction,
      );
    });
  }
  async publicProfile(
    id: string,
    numeric = false,
    viewer?: { access: string; context: BrowserContext },
  ) {
    return this.safe(async () => {
      if (!viewer) {
        const result = await this.repo.transaction(async (client) => {
          const row = /^[1-9][0-9]{7}$/.test(id)
            ? await this.repo.byPublicNumber(client, id)
            : await this.repo.publicProfile(client, id);
          if (!row) return undefined;
          const hidden = await this.contentModeration.getHiddenUserFields(
            client,
            [
              {
                id: row.id,
                avatarKey: row.avatar_key,
                leagueName: row.league_name,
              },
            ],
          );
          return { row, moderation: hidden.get(row.id) };
        });
        if (!result)
          throw new ApiError(404, 'NOT_FOUND', 'Perfil no encontrado.');
        return this.view(
          result.row,
          false,
          numeric,
          undefined,
          result.moderation,
        );
      }
      const result = await this.sessions.authorized(
        viewer.access,
        viewer.context,
        async (client, user) => {
          const row = /^[1-9][0-9]{7}$/.test(id)
            ? await this.repo.byPublicNumber(client, id)
            : await this.repo.publicProfile(client, id);
          if (!row)
            throw new ApiError(404, 'NOT_FOUND', 'Perfil no encontrado.');
          if (
            row.id !== user.id &&
            (await this.visibility.isBlockedBetween(client, user.id, row.id))
          ) {
            throw new ApiError(
              403,
              'PROFILE_UNAVAILABLE',
              'Este perfil no está disponible.',
            );
          }
          const relationships = await this.visibility.relationships(
            client,
            user.id,
            [row.id],
          );
          const hidden = await this.contentModeration.getHiddenUserFields(
            client,
            [
              {
                id: row.id,
                avatarKey: row.avatar_key,
                leagueName: row.league_name,
              },
            ],
          );
          return {
            row,
            relationship: relationships.get(row.id),
            moderation: hidden.get(row.id),
          };
        },
        true,
      );
      return this.view(
        result.row,
        false,
        numeric,
        result.relationship,
        result.moderation,
      );
    });
  }
  async patch(
    access: string,
    context: BrowserContext,
    input: {
      username?: string | undefined;
      leagueName?: string | null | undefined;
    },
    numeric = false,
  ) {
    return this.safe(async () => {
      const result = await this.sessions.authorized(
        access,
        context,
        async (client, user) => {
          const row = await this.safe(() =>
            this.repo.patch(client, user.id, input),
          );
          const hidden = await this.contentModeration.getHiddenUserFields(
            client,
            [
              {
                id: row.id,
                avatarKey: row.avatar_key,
                leagueName: row.league_name,
              },
            ],
          );
          const restriction = await this.sessions.ownRestrictionNotice(
            client,
            user.id,
          );
          return { row, moderation: hidden.get(row.id), restriction };
        },
      );
      return this.view(
        result.row,
        true,
        numeric,
        undefined,
        result.moderation,
        result.restriction,
      );
    });
  }
  private mac(value: string) {
    return createHmac('sha256', this.cursorSecret)
      .update('profiles-cursor\0' + value)
      .digest('base64url');
  }
  async search(
    access: string,
    context: BrowserContext,
    search: string,
    limit: number,
    cursor?: string,
    numeric = false,
    unified = false,
  ) {
    return this.safe(async () => {
      let after: z.infer<typeof cursorData> | undefined;
      if (cursor) {
        try {
          const parts = cursor.split('.');
          if (parts.length !== 2) throw new Error();
          const [value, signature] = parts;
          const expected = this.mac(value!);
          if (
            !signature ||
            signature.length !== expected.length ||
            !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
          )
            throw new Error();
          after = cursorData.parse(
            JSON.parse(Buffer.from(value!, 'base64url').toString()),
          );
          if (after.search !== search || (after.mode === 'unified') !== unified)
            throw new Error();
        } catch {
          throw new ApiError(
            422,
            'VALIDATION_ERROR',
            'El cursor no es válido para esta búsqueda.',
          );
        }
      }
      const { rows, relationships, hidden } = await this.sessions.authorized(
        access,
        context,
        async (client, user) => {
          const blocked = await this.visibility.blockedUserIds(client, user.id);
          const found = await this.repo.search(
            client,
            search,
            limit,
            after,
            unified && /^[1-9][0-9]{7}$/.test(search) ? Number(search) : null,
            blocked,
          );
          const visible = found.slice(0, limit);
          const rels = await this.visibility.relationships(
            client,
            user.id,
            visible.map((row) => row.id),
          );
          const moderated = await this.contentModeration.getHiddenUserFields(
            client,
            visible.map((row) => ({
              id: row.id,
              avatarKey: row.avatar_key,
              leagueName: row.league_name,
            })),
          );
          return { rows: found, relationships: rels, hidden: moderated };
        },
        true,
      );
      const more = rows.length > limit;
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      let nextCursor: string | null = null;
      if (more && last) {
        const value = Buffer.from(
          JSON.stringify({
            search,
            username: last.username.toLowerCase(),
            publicId: last.public_id,
            ...(unified ? { mode: 'unified' } : {}),
          }),
        ).toString('base64url');
        nextCursor = `${value}.${this.mac(value)}`;
      }
      return {
        items: await Promise.all(
          page.map((row) =>
            this.view(
              row,
              false,
              numeric,
              relationships.get(row.id),
              hidden.get(row.id),
            ),
          ),
        ),
        nextCursor,
      };
    });
  }
  async searchNumber(
    access: string,
    context: BrowserContext,
    number: string,
    numeric = false,
  ) {
    return this.safe(async () => {
      const found = await this.sessions.authorized(
        access,
        context,
        async (client, user) => {
          const row = await this.repo.byPublicNumber(client, number);
          if (!row) return null;
          if (
            row.id !== user.id &&
            (await this.visibility.isBlockedBetween(client, user.id, row.id))
          ) {
            return null;
          }
          const rels = await this.visibility.relationships(client, user.id, [
            row.id,
          ]);
          const moderated = await this.contentModeration.getHiddenUserFields(
            client,
            [
              {
                id: row.id,
                avatarKey: row.avatar_key,
                leagueName: row.league_name,
              },
            ],
          );
          return {
            row,
            relationship: rels.get(row.id),
            moderation: moderated.get(row.id),
          };
        },
        true,
      );
      return {
        items: found
          ? [
              await this.view(
                found.row,
                false,
                numeric,
                found.relationship,
                found.moderation,
              ),
            ]
          : [],
        nextCursor: null,
      };
    });
  }
  async cleanup(userId: string) {
    await cleanupAvatarObjects(
      this.repo,
      this.requiredStorage(),
      userId,
      this.deletionCoordinator,
    );
  }
  async replace(
    access: string,
    context: BrowserContext,
    bytes: Buffer,
    mime: string,
    crop?: AvatarCrop,
  ) {
    return this.safe(async () => {
      const storage = this.requiredStorage();
      const snapshot = await this.sessions.authenticate(access, context);
      const image = await validateAvatar(bytes, mime, crop);
      const key = `avatars/${randomBytes(16).toString('hex')}.${image.extension}`;
      await this.sessions.authorized(access, context, (client, user) =>
        this.repo.reserve(client, user.id, key),
      );
      try {
        await storage.put(key, image.body, image.contentType);
        // Firma antes del commit: un fallo al firmar no sustituye la foto anterior.
        const signed = await storage.sign(key);
        await this.sessions.authorized(access, context, (client, user) =>
          this.repo.activate(client, user.id, key),
        );
        await this.cleanup(snapshot.user.id);
        return signed;
      } catch (error) {
        // Si COMMIT fue ambiguo, nunca borrar una foto activa: solo retirar reservas.
        await this.repo
          .transaction((client) =>
            this.repo.retireReservation(client, key, snapshot.user.id),
          )
          .catch(() => {});
        await this.cleanup(snapshot.user.id).catch(() => {});
        throw error;
      }
    });
  }
  async remove(access: string, context: BrowserContext) {
    return this.safe(async () => {
      const user = await this.sessions.authorized(
        access,
        context,
        async (client, user) => {
          await this.repo.detach(client, user.id);
          return user.id;
        },
      );
      await this.cleanup(user);
    });
  }
  async requestEmail(
    access: string,
    context: BrowserContext,
    destination: string,
    currentPassword: string,
    ip: string,
  ) {
    return this.safe(async () => {
      const snapshot = await this.sessions.verifyCurrentPassword(
        access,
        currentPassword,
        context,
      );
      if (!(await this.registration.admitMail(destination, ip))) return;
      const token = randomBytes(32).toString('base64url');
      const send = await this.sessions.authorized(
        access,
        context,
        async (client, user) => {
          if (
            user.password_hash !== snapshot.user.password_hash ||
            user.email !== snapshot.user.email
          )
            throw unauthenticated();
          // Revocar destinos anteriores incluso si el nuevo destino ya está ocupado, sin enumerarlo.
          return this.repo.emailRequest(
            client,
            user.id,
            destination,
            tokenDigest(token),
          );
        },
      );
      if (send) await this.deliver({ email: destination, token });
    });
  }
  async confirmEmail(
    access: string,
    context: BrowserContext,
    token: string,
    numeric = false,
  ) {
    return this.safe(async () => {
      const row = await this.sessions.authorized(
        access,
        context,
        async (client, user) => {
          const action = await this.repo.emailAction(
            client,
            user.id,
            tokenDigest(token),
          );
          if (!action || action.new_email === user.email) throw invalidToken();
          try {
            await this.repo.applyEmail(client, user.id, action);
          } catch (error) {
            const db = error as { code?: string; constraint?: string };
            if (db.code === '23505' && db.constraint === 'users_email_uq')
              throw invalidToken();
            throw error;
          }
          return (await this.repo.own(client, user.id))!;
        },
      );
      const meta = await this.sessions.authorized(
        access,
        context,
        async (client, user) => ({
          moderation: (
            await this.contentModeration.getHiddenUserFields(client, [
              {
                id: row.id,
                avatarKey: row.avatar_key,
                leagueName: row.league_name,
              },
            ])
          ).get(row.id),
          restriction: await this.sessions.ownRestrictionNotice(
            client,
            user.id,
          ),
        }),
        true,
      );
      return this.view(
        row,
        true,
        numeric,
        undefined,
        meta.moderation,
        meta.restriction,
      );
    });
  }

  // Frontera de servicio para que el módulo safety inspeccione objetivos de usuario/perfil/avatar
  // dentro de la transacción del llamador sin acceder al repositorio de users.
  async inspectForSafetyReport(
    client: import('pg').PoolClient,
    targetRef: string,
  ) {
    const row = await this.repo.publicProfileByRef(client, targetRef);
    if (!row) return undefined;
    return {
      id: row.id,
      publicId: row.public_id,
      publicNumber: String(row.public_number),
      username: row.username,
      leagueName: row.league_name,
      avatarKey: row.avatar_key,
    };
  }
}
