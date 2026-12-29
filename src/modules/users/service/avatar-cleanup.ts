import type { ProfilesRepository } from '../repository/profiles.js';
import type { AvatarStorage } from '../../../shared/storage/avatars.js';
import type { DeletionCoordinator } from '../../../shared/types/deletion-coordinator.js';

export async function cleanupAvatarObjects(
  repo: ProfilesRepository,
  storage: AvatarStorage,
  userId: string,
  coordinator?: DeletionCoordinator | null,
) {
  const candidates = await repo.transaction((client) =>
    repo.cleanupCandidates(client, userId),
  );
  for (const row of candidates) {
    let claim: { token: string } | null = null;
    if (coordinator) {
      try {
        claim = await coordinator.claimForDelete(row.object_key);
      } catch {
        console.error(
          'No se pudo persistir la coordinación de borrado de avatar; prevalece el borrado ordinario.',
        );
      }
    }
    await storage.remove(row.object_key);
    if (coordinator && claim) {
      try {
        await coordinator.markDeleted(row.object_key, claim.token);
      } catch {
        console.error(
          'No se pudo confirmar la coordinación de borrado de avatar.',
        );
      }
    }
    await repo.transaction((client) => repo.cleaned(client, row.object_key));
  }
}
