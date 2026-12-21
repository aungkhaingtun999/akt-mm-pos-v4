export interface AtomicDatabasePersistenceOptions<T> {
  candidate: T;
  saveCloud?: (candidate: T) => Promise<unknown>;
  writeLocal: (candidate: T) => void;
  onFailure?: (message: string) => void;
}

/**
 * Persist cloud-first, then update the local mirror. A cloud failure must
 * never publish the candidate locally. If the cloud commit succeeds but the
 * mirror write fails, report that distinct partial outcome for recovery.
 */
export async function persistDatabaseCandidateAtomically<T>(
  options: AtomicDatabasePersistenceOptions<T>,
): Promise<void> {
  if (options.saveCloud) {
    try {
      await options.saveCloud(options.candidate);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown cloud persistence error';
      options.onFailure?.(message);
      throw new Error('Cloud database save failed. The local database was not changed; verify cloud state before retrying.');
    }
    try {
      options.writeLocal(options.candidate);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown local mirror error';
      options.onFailure?.(message);
      throw new Error('Cloud database commit succeeded, but the local mirror could not be updated. Do not retry; restart/reload from the cloud database.');
    }
    return;
  }
  options.writeLocal(options.candidate);
}


let staffSignInMigrationQueue: Promise<void> = Promise.resolve();

/** Serialize legacy identity migrations so each request reads the latest committed database. */
export async function runStaffSignInMigrationExclusive<T>(operation: () => Promise<T>): Promise<T> {
  const previous = staffSignInMigrationQueue;
  let release!: () => void;
  staffSignInMigrationQueue = new Promise<void>((resolve) => { release = resolve; });
  await previous;
  try {
    return await operation();
  } finally {
    release();
  }
}
