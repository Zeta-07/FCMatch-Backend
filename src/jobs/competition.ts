import type { MatchesService } from '../modules/matches/service/matches.js';

// Every operation is rechecked under its tournament lock; duplicate workers are safe.
// No endpoint can invoke jobs. Shutdown stops scheduling before closing the pool.
export function scheduleCompetitionJobs(service: MatchesService) {
  let running: Promise<void> | undefined;
  const run = () => {
    if (running) return;
    running = (async () => {
      for (const job of [
        'groups_advancement',
        'auto_confirm',
        'evidence_cleanup',
      ] as const) {
        try {
          await service.runJob(job);
        } catch {
          console.error(
            `No se pudo completar la tarea ${job}. Se reintentará.`,
          );
        }
      }
    })().finally(() => {
      running = undefined;
    });
  };
  const timer = setInterval(run, 30000).unref();
  return async () => {
    clearInterval(timer);
    await running;
  };
}
