export interface OpfsWorkerCapabilities {
  secureContext: boolean;
  workerAvailable: boolean;
  opfsAvailable: boolean;
  crossOriginIsolated: boolean;
}

export type OpfsCapabilityFailure =
  | 'insecure_context'
  | 'worker_unavailable'
  | 'opfs_unavailable'
  | 'cross_origin_isolation_required';

export function inspectOpfsWorkerCapabilities(
  environment: {
    isSecureContext?: boolean;
    Worker?: unknown;
    crossOriginIsolated?: boolean;
    storage?: { getDirectory?: unknown };
  },
): OpfsWorkerCapabilities {
  return {
    secureContext: environment.isSecureContext === true,
    workerAvailable: typeof environment.Worker === 'function',
    opfsAvailable: typeof environment.storage?.getDirectory === 'function',
    crossOriginIsolated: environment.crossOriginIsolated === true,
  };
}

export function getOpfsCapabilityFailure(
  capabilities: OpfsWorkerCapabilities,
): OpfsCapabilityFailure | null {
  if (!capabilities.secureContext) return 'insecure_context';
  if (!capabilities.workerAvailable) return 'worker_unavailable';
  if (!capabilities.opfsAvailable) return 'opfs_unavailable';
  if (!capabilities.crossOriginIsolated) return 'cross_origin_isolation_required';
  return null;
}

export function assertOpfsWorkerSupported(
  environment: {
    isSecureContext?: boolean;
    Worker?: unknown;
    crossOriginIsolated?: boolean;
    storage?: { getDirectory?: unknown };
  },
): void {
  const failure = getOpfsCapabilityFailure(inspectOpfsWorkerCapabilities(environment));
  if (failure) {
    throw new Error(`Offline SQLite OPFS is unavailable: ${failure}.`);
  }
}

/**
 * Deliberately no in-memory or server fallback: the caller must not claim
 * offline persistence unless a durable OPFS-backed worker has been opened.
 */
export function requireDurableOfflineStorage<T>(
  capabilities: OpfsWorkerCapabilities,
  openDurableStore: () => T,
): T {
  const failure = getOpfsCapabilityFailure(capabilities);
  if (failure) throw new Error(`Durable offline storage is unavailable: ${failure}.`);
  return openDurableStore();
}
