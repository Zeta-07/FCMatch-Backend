import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { rateLimit } from 'express-rate-limit';
import type { Pool } from 'pg';
import type { Config } from './shared/config/env.js';
import { ApiError } from './shared/errors/api-error.js';
import { errorHandler } from './shared/middleware/errors.js';
import { registrationRoutes } from './modules/users/routes/registration.js';
import type { RegistrationService } from './modules/users/service/registration.js';
import type { IdentityConfig } from './shared/config/identity.js';
import type { SessionsService } from './modules/users/service/sessions.js';
import type { ProfilesService } from './modules/users/service/profiles.js';
import { profilesRoutes } from './modules/users/routes/profiles.js';
import type { NotificationsService } from './modules/notifications/service/notifications.js';
import { notificationsRoutes } from './modules/notifications/routes/notifications.js';
import type { TournamentsService } from './modules/tournaments/service/tournaments.js';
import type { TournamentInvitationsService } from './modules/tournaments/service/invitations.js';
import { tournamentsRoutes } from './modules/tournaments/routes/tournaments.js';
import { invitationsRoutes } from './modules/tournaments/routes/invitations.js';
import type { MatchesService } from './modules/matches/service/matches.js';
import { matchesRoutes } from './modules/matches/routes/matches.js';
import type { FriendsService } from './modules/friends/service/friends.js';
import { friendsRoutes } from './modules/friends/routes/friends.js';
import type { SafetyService } from './modules/safety/service/safety.js';
import { blocksRoutes, reportsRoutes } from './modules/safety/routes/safety.js';
import type { AdminAuthConfig } from './shared/config/admin-auth.js';
import type { AdminAuthService } from './modules/admin/service/admin-auth.js';
import { adminAuthRoutes } from './modules/admin/routes/admin-auth.js';
import type { AdminCasesService } from './modules/admin/service/admin-cases.js';
import type { AdminConsoleService } from './modules/admin/service/admin-console.js';
import type { AdminNotificationsService } from './modules/admin/service/admin-notifications.js';
import type { AdminMeasuresService } from './modules/admin/service/admin-measures.js';
import type { AdminEvidenceService } from './modules/admin/service/admin-evidence.js';
import { adminConsoleRoutes } from './modules/admin/routes/admin-console.js';

// Una única API; cada módulo se habilita mediante composición explícita.
export function createApp(
  config: Config,
  database: Pick<Pool, 'query'>,
  identity?: {
    service: RegistrationService;
    config: IdentityConfig;
    sessions?: SessionsService;
    profiles?: ProfilesService;
    notifications?: NotificationsService;
    tournaments?: TournamentsService;
    invitations?: TournamentInvitationsService;
    matches?: MatchesService;
    friends?: FriendsService;
    safety?: SafetyService;
    adminAuth?: {
      service: AdminAuthService;
      config: AdminAuthConfig;
      console?: AdminConsoleService;
      cases?: AdminCasesService;
      notifications?: AdminNotificationsService;
      measures?: AdminMeasuresService;
      evidence?: AdminEvidenceService;
    };
  },
) {
  const app = express();
  app.disable('x-powered-by');
  app.use(
    [
      '/api/v1/auth',
      '/api/v1/users',
      '/api/v1/notifications',
      '/api/v1/tournaments',
      '/api/v1/matches',
      '/api/v1/friends',
      '/api/v1/blocks',
      '/api/v1/invitations',
      '/api/v1/reports',
      '/api/v1/admin',
    ],
    (_req, res, next) => {
      res.set('Cache-Control', 'no-store');
      res.set('Referrer-Policy', 'no-referrer');
      next();
    },
  );
  app.use(helmet());
  app.use(
    cors({
      origin(origin, callback) {
        if (!origin || config.CORS_ORIGINS.includes(origin))
          callback(null, true);
        else
          callback(
            new ApiError(403, 'ORIGIN_NOT_ALLOWED', 'Origen no permitido.'),
          );
      },
      credentials: true,
    }),
  );
  app.use(
    rateLimit({
      windowMs: 60_000,
      limit: 120,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      handler: (_req, res) =>
        res.status(429).json({
          error: {
            code: 'RATE_LIMITED',
            message: 'Demasiadas solicitudes. Inténtalo más tarde.',
            details: [],
          },
        }),
    }),
  );
  if (identity)
    app.use(
      '/api/v1/auth',
      registrationRoutes(identity.service, identity.config, identity.sessions),
    );
  if (identity?.profiles && identity.sessions)
    app.use(
      '/api/v1/users',
      profilesRoutes(identity.profiles, identity.sessions, identity.config),
    );
  if (identity?.notifications && identity.sessions)
    app.use(
      '/api/v1/notifications',
      notificationsRoutes(
        identity.notifications,
        identity.sessions,
        identity.config,
      ),
    );
  if (identity?.matches && identity.sessions)
    app.use(
      '/api/v1',
      matchesRoutes(identity.matches, identity.sessions, identity.config),
    );
  if (identity?.tournaments && identity.sessions)
    app.use(
      '/api/v1/tournaments',
      tournamentsRoutes(
        identity.tournaments,
        identity.sessions,
        identity.config,
        identity.invitations,
      ),
    );
  if (identity?.invitations && identity.sessions)
    app.use(
      '/api/v1/invitations',
      invitationsRoutes(
        identity.invitations,
        identity.sessions,
        identity.config,
      ),
    );
  if (identity?.friends && identity.sessions)
    app.use(
      '/api/v1/friends',
      friendsRoutes(identity.friends, identity.sessions, identity.config),
    );
  if (identity?.safety && identity.sessions) {
    app.use(
      '/api/v1/blocks',
      blocksRoutes(identity.safety, identity.sessions, identity.config),
    );
    app.use(
      '/api/v1/reports',
      reportsRoutes(identity.safety, identity.sessions, identity.config),
    );
  }
  if (identity?.adminAuth) {
    app.use(
      '/api/v1/admin/auth',
      adminAuthRoutes(identity.adminAuth.service, identity.adminAuth.config),
    );
    if (
      identity.adminAuth.console &&
      identity.adminAuth.cases &&
      identity.adminAuth.notifications
    ) {
      app.use(
        '/api/v1/admin',
        adminConsoleRoutes(
          identity.adminAuth.service,
          identity.adminAuth.console,
          identity.adminAuth.cases,
          identity.adminAuth.notifications,
          identity.adminAuth.config,
          identity.adminAuth.measures,
          identity.adminAuth.evidence,
        ),
      );
    }
  }
  app.use(express.json({ limit: '64kb' }));
  app.get('/api/v1/health', async (_req, res) => {
    try {
      await database.query('SELECT 1');
      res.json({ status: 'ok', service: 'fcmatch-api', database: 'connected' });
    } catch {
      throw new ApiError(
        503,
        'DATABASE_UNAVAILABLE',
        'La base de datos no está disponible.',
      );
    }
  });
  app.use((_req, _res, next) =>
    next(new ApiError(404, 'NOT_FOUND', 'Recurso no encontrado.')),
  );
  app.use(errorHandler);
  return app;
}
