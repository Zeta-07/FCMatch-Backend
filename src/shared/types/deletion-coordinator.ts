export interface DeleteClaim {
  readonly token: string;
}

export interface DeletionCoordinator {
  claimForDelete(objectKey: string): Promise<DeleteClaim>;
  markDeleted(objectKey: string, token: string): Promise<void>;
}
