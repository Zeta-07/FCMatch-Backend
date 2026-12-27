import type { AdminAuthService } from '../modules/admin/service/admin-auth.js';

export interface AdminCasesReconciler {
  reconcileMissingCases(): Promise<number>;
}

// Idempotent periodic cleanup of expired admin MFA challenges and attempt buckets,
// plus best-effort reconciliation of any post-migration safety reports missing a case.
// Never modifies or deletes admin_audit_events.
export function scheduleAdminAuthCleanup(
  service: AdminAuthService,
  intervalMs = 300_000,
  reconciler?: AdminCasesReconciler,
) {
  let running: Promise<void> | undefined;
  const run = () => {
    if (running) return;
    running = (async () => {
      try {
        await service.cleanupExpiredArtifacts();
      } catch {
        console.error(
          'No se pudo completar la limpieza de artefactos de autenticación administrativa.',
        );
      }
      if (reconciler) {
        try {
          await reconciler.reconcileMissingCases();
        } catch {
          console.error(
            'No se pudo completar la reconciliación periódica de expedientes administrativos.',
          );
        }
      }
    })().finally(() => {
      running = undefined;
    });
  };
  const timer = setInterval(run, intervalMs).unref();
  return async () => {
    clearInterval(timer);
    await running;
  };
}
