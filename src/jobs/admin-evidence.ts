export interface AdminEvidenceWorker {
  processDue(): Promise<unknown>;
}

// Reconciliador y purgador durable de evidencia retenida. No depende de los
// interruptores de captura o concesión: las purgas y reconciliaciones exigibles
// continúan aunque ambos estén apagados.
export function scheduleAdminEvidenceWorker(
  worker: AdminEvidenceWorker,
  intervalMs = 15_000,
) {
  let running: Promise<void> | undefined;
  const run = () => {
    if (running) return;
    running = (async () => {
      try {
        await worker.processDue();
      } catch {
        console.error(
          'No se pudo completar una ejecución del trabajador de evidencia retenida.',
        );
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
