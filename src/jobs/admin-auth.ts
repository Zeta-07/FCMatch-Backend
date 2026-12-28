import type { AdminAuthService } from '../modules/admin/service/admin-auth.js';

export interface AdminCasesReconciler {
  reconcileMissingCases(): Promise<number>;
}

export interface AdminMeasuresCleaner {
  cleanupExpiredIdempotencyKeys(): Promise<number>;
}

// Idempotent periodic cleanup of expired admin MFA challenges, attempt buckets
// and idempotency keys, plus best-effort reconciliation of missing cases.
// Never modifies or deletes admin_audit_events or measure histories.
export function scheduleAdminAuthCleanup(
  service: AdminAuthService,
  intervalMs = 300_000,
  reconciler?: AdminCasesReconciler,
  measuresCleaner?: AdminMeasuresCleaner,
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
      if (measuresCleaner) {
        try {
          await measuresCleaner.cleanupExpiredIdempotencyKeys();
        } catch {
          console.error(
            'No se pudo completar la limpieza de claves de idempotencia administrativas.',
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
