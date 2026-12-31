import { createApp } from './app.js';
import { loadConfig } from './shared/config/env.js';
import { createPool } from './shared/db/pool.js';
import { loadIdentityConfig } from './shared/config/identity.js';
import { IdentityRepository } from './modules/users/repository/identity.js';
import { RegistrationService } from './modules/users/service/registration.js';
import { createPasswordCrypto } from './modules/users/service/password.js';
import { loadSessionSecret } from './shared/config/sessions.js';
import { AccessTokens } from './modules/users/service/access-token.js';
import { SessionsRepository } from './modules/users/repository/sessions.js';
import { SessionsService } from './modules/users/service/sessions.js';
import { AccountPolicyRepository } from './modules/users/repository/account-policy.js';
import { AccountPolicyService } from './modules/users/service/account-policy.js';
import { ContentModerationService } from './modules/safety/service/content-moderation.js';
import { createMailTransport } from './shared/mail/transport.js';
import { createVerificationDelivery } from './modules/users/service/verification-mail.js';
import { ProfilesRepository } from './modules/users/repository/profiles.js';
import { ProfilesService } from './modules/users/service/profiles.js';
import { createAvatarStorage } from './shared/storage/avatars.js';
import { NotificationsRepository } from './modules/notifications/repository/notifications.js';
import { NotificationsService } from './modules/notifications/service/notifications.js';
import { TournamentsRepository } from './modules/tournaments/repository/tournaments.js';
import { TournamentsService } from './modules/tournaments/service/tournaments.js';
import { TournamentInvitationsRepository } from './modules/tournaments/repository/invitations.js';
import { TournamentInvitationsService } from './modules/tournaments/service/invitations.js';
import { MatchesRepository } from './modules/matches/repository/matches.js';
import { MatchesService } from './modules/matches/service/matches.js';
import { S3EvidenceStorage } from './shared/storage/evidence.js';
import { loadSocialLimitsConfig } from './shared/config/social.js';
import { FriendsRepository } from './modules/friends/repository/friends.js';
import { FriendsService } from './modules/friends/service/friends.js';
import { SafetyRepository } from './modules/safety/repository/safety.js';
import { SafetyService } from './modules/safety/service/safety.js';
import { scheduleCompetitionJobs } from './jobs/competition.js';
import { loadAdminAuthConfig } from './shared/config/admin-auth.js';
import { AdminAuditRepository } from './modules/admin/repository/admin-audit.js';
import { AdminAuditService } from './modules/admin/service/admin-audit.js';
import { AdminAuthRepository } from './modules/admin/repository/admin-auth.js';
import { AdminAuthService } from './modules/admin/service/admin-auth.js';
import { AdminAccessTokens } from './modules/admin/service/admin-access-token.js';
import { AdminNotificationsRepository } from './modules/admin/repository/admin-notifications.js';
import { AdminNotificationsService } from './modules/admin/service/admin-notifications.js';
import { AdminCasesRepository } from './modules/admin/repository/admin-cases.js';
import { AdminCasesService } from './modules/admin/service/admin-cases.js';
import { AdminReadRepository } from './modules/admin/repository/admin-read.js';
import { AdminConsoleService } from './modules/admin/service/admin-console.js';
import { AdminMeasuresRepository } from './modules/admin/repository/admin-measures.js';
import { AdminMeasuresService } from './modules/admin/service/admin-measures.js';
import { AdminEvidenceRepository } from './modules/admin/repository/admin-evidence.js';
import { AdminEvidenceService } from './modules/admin/service/admin-evidence.js';
import {
  FilePurgeJournal,
  derivePurgeJournalSecret,
} from './modules/admin/service/evidence-purge-journal.js';
import { loadEvidenceRetentionConfig } from './shared/config/evidence-retention.js';
import { createRetainedEvidenceStorage } from './shared/storage/retained-evidence.js';
import { scheduleAdminAuthCleanup } from './jobs/admin-auth.js';
import { scheduleAdminEvidenceWorker } from './jobs/admin-evidence.js';

const config = loadConfig();
const identityConfig = loadIdentityConfig(config);
const jwtSecret = loadSessionSecret(identityConfig);
const adminAuthConfig = loadAdminAuthConfig(config, identityConfig, jwtSecret);
const retentionConfig = loadEvidenceRetentionConfig(config);
const retainedStorage = createRetainedEvidenceStorage(
  config,
  retentionConfig.retentionBucket,
);
const retainedJournal =
  retentionConfig.purgeJournalPath && adminAuthConfig
    ? new FilePurgeJournal(retentionConfig.purgeJournalPath, {
        checkpointSecret: derivePurgeJournalSecret(
          adminAuthConfig.recoverySecret,
        ),
        checkpointPath: retentionConfig.purgeCheckpointPath,
      })
    : null;
const passwords = await createPasswordCrypto();
const mail = createMailTransport(config);
const database = createPool(config.DATABASE_URL);
database.on('error', () => console.error('Error de conexión con PostgreSQL.'));
await database.query('SELECT 1');
const service = new RegistrationService(
  new IdentityRepository(database),
  passwords.hash,
  createVerificationDelivery(
    (message) => mail.sendMail(message),
    config.SMTP_FROM,
    identityConfig.webOrigin,
  ),
  identityConfig.abuseSecret,
);
const sessionsRepo = new SessionsRepository(database);
const sessions = new SessionsService(
  sessionsRepo,
  passwords,
  new AccessTokens(jwtSecret, identityConfig.apiOrigin),
  identityConfig.abuseSecret,
  service,
  createVerificationDelivery(
    (message) => mail.sendMail(message),
    config.SMTP_FROM,
    identityConfig.webOrigin,
    undefined,
    'reset',
  ),
);
const accountPolicy = new AccountPolicyService(
  new AccountPolicyRepository(),
  sessionsRepo,
  config.SUPPORT_CONTACT_EMAIL || null,
);
sessions.setAccountPolicy(accountPolicy);
const contentModeration = new ContentModerationService();
const storage = createAvatarStorage(config);
if (storage) await storage.verify();
const profiles = new ProfilesService(
  new ProfilesRepository(database),
  sessions,
  service,
  storage,
  identityConfig.csrfSecret,
  createVerificationDelivery(
    (message) => mail.sendMail(message),
    config.SMTP_FROM,
    identityConfig.webOrigin,
    undefined,
    'email-change',
  ),
);
const tournamentsRepo = new TournamentsRepository(database);
const tournaments = new TournamentsService(tournamentsRepo, sessions);
const evidenceStorage =
  config.STORAGE_PROVIDER === 'disabled' ? null : new S3EvidenceStorage(config);
const matches = new MatchesService(
  new MatchesRepository(database),
  sessions,
  tournaments,
  evidenceStorage,
);
tournaments.configureCompetition(matches);
const socialLimits = loadSocialLimitsConfig();
const friends = new FriendsService(
  new FriendsRepository(database),
  sessions,
  storage,
  socialLimits,
);
const visibilityPolicy = friends.visibilityPolicy();
profiles.setVisibilityPolicy(visibilityPolicy);
profiles.setContentModeration(contentModeration);
tournaments.setVisibilityPolicy(visibilityPolicy);
tournaments.setContentModeration(contentModeration);
friends.setContentModeration(contentModeration);
const invitations = new TournamentInvitationsService(
  new TournamentInvitationsRepository(database),
  tournamentsRepo,
  sessions,
  friends,
  storage,
  socialLimits,
);
invitations.setContentModeration(contentModeration);
const adminAuditService = new AdminAuditService(
  new AdminAuditRepository(database),
);
const adminNotificationsRepo = new AdminNotificationsRepository();
const adminCasesRepo = new AdminCasesRepository(
  database,
  adminNotificationsRepo,
);
const adminAuth = adminAuthConfig
  ? (() => {
      const authService = new AdminAuthService(
        new AdminAuthRepository(database),
        adminAuditService,
        passwords,
        new AdminAccessTokens(
          adminAuthConfig.jwtSecret,
          adminAuthConfig.apiOrigin,
        ),
        adminAuthConfig,
      );
      const measures = new AdminMeasuresService(
        new AdminMeasuresRepository(database),
        authService,
        adminAuditService,
        accountPolicy,
        adminAuthConfig,
      );
      const cases = new AdminCasesService(
        adminCasesRepo,
        authService,
        adminAuditService,
        adminAuthConfig,
        storage,
        measures,
      );
      const evidence = new AdminEvidenceService(
        new AdminEvidenceRepository(database),
        authService,
        adminAuditService,
        adminAuthConfig,
        retentionConfig,
        retainedStorage,
        retainedJournal,
      );
      cases.setEvidenceService(evidence);
      const notifications = new AdminNotificationsService(
        adminNotificationsRepo,
        authService,
        adminAuthConfig,
      );
      const consoleService = new AdminConsoleService(
        new AdminReadRepository(),
        authService,
        adminAuthConfig,
        config,
        storage,
      );
      return {
        config: adminAuthConfig,
        service: authService,
        cases,
        notifications,
        console: consoleService,
        measures,
        evidence,
      };
    })()
  : undefined;
profiles.setDeletionCoordinator(adminAuth?.evidence ?? null);
matches.setDeletionCoordinator(adminAuth?.evidence ?? null);
const safety = new SafetyService(
  new SafetyRepository(),
  sessions,
  friends,
  profiles,
  socialLimits,
  tournaments,
  matches,
  adminAuth?.cases,
);
const stopCompetitionJobs = scheduleCompetitionJobs(matches);
const stopAdminAuthCleanup = adminAuth
  ? scheduleAdminAuthCleanup(
      adminAuth.service,
      300_000,
      adminAuth.cases,
      adminAuth.measures,
    )
  : undefined;
const stopAdminEvidenceWorker = adminAuth?.evidence
  ? scheduleAdminEvidenceWorker(adminAuth.evidence, 15_000)
  : undefined;
const server = createApp(config, database, {
  service,
  config: identityConfig,
  sessions,
  profiles,
  tournaments,
  invitations,
  matches,
  friends,
  safety,
  ...(adminAuth ? { adminAuth } : {}),
  notifications: new NotificationsService(
    new NotificationsRepository(),
    sessions,
    identityConfig.csrfSecret,
  ),
}).listen(config.PORT, config.HOST, () => {
  console.info(
    `FCMatch API disponible en http://${config.HOST}:${config.PORT}/api/v1/health`,
  );
});
let closing = false;
server.requestTimeout = 30_000;
function shutdown() {
  if (closing) return;
  closing = true;
  const timeout = setTimeout(() => process.exit(1), 10_000).unref();
  server.close(() => {
    void Promise.all([
      stopCompetitionJobs(),
      stopAdminAuthCleanup ? stopAdminAuthCleanup() : Promise.resolve(),
      stopAdminEvidenceWorker ? stopAdminEvidenceWorker() : Promise.resolve(),
    ]).then(() => {
      mail.close();
      storage?.close();
      evidenceStorage?.close();
      retainedStorage?.close();
      void database.end().then(() => {
        clearTimeout(timeout);
        process.exit(0);
      });
    });
  });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
