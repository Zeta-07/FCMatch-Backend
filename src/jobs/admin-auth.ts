import type { AdminAuthService } from '../modules/admin/service/admin-auth.js';

// Idempotent periodic cleanup of expired admin MFA challenges and attempt buckets.
// Never modifies or deletes admin_audit_events.
export function scheduleAdminAuthCleanup(
  service: AdminAuthService,
  intervalMs = 300_000,
) {
  let running: Promise<void> | undefined;
  const run = () => {
    if (running) return;
    running = service
      .cleanupExpiredArtifacts()
      .then(() => undefined)
      .catch(() => {
        console.error(
          'No se pudo completar la limpieza de artefactos de autenticación administrativa.',
        );
      })
      .finally(() => {
        running = undefined;
      });
  };
  const timer = setInterval(run, intervalMs).unref();
  return async () => {
    clearInterval(timer);
    await running;
  };
}
