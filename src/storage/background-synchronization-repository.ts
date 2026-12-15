export const BACKGROUND_SYNCHRONIZATION_STORAGE_KEY = 'backgroundSynchronization' as const

export interface BackgroundSynchronizationState {
  readonly version: 1
  readonly policyPending: boolean
  readonly tabInventoryPending: boolean
}

export type BackgroundSynchronizationRepositoryErrorCode =
  | 'storage-unavailable'
  | 'storage-read-failure'
  | 'storage-write-failure'
  | 'invalid-synchronization-state'

export class BackgroundSynchronizationRepositoryError extends Error {
  readonly code: BackgroundSynchronizationRepositoryErrorCode

  constructor(code: BackgroundSynchronizationRepositoryErrorCode, message: string) {
    super(message)
    this.name = 'BackgroundSynchronizationRepositoryError'
    this.code = code
  }
}

export interface BackgroundSynchronizationRepositoryApi {
  getState(): Promise<BackgroundSynchronizationState>
  updateState(
    updater: (state: BackgroundSynchronizationState) => BackgroundSynchronizationState,
  ): Promise<BackgroundSynchronizationState>
}

function emptyState(): BackgroundSynchronizationState {
  return {
    version: 1,
    policyPending: false,
    tabInventoryPending: false,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validateState(value: unknown): BackgroundSynchronizationState {
  if (
    !isRecord(value) ||
    value.version !== 1 ||
    typeof value.policyPending !== 'boolean' ||
    typeof value.tabInventoryPending !== 'boolean'
  ) {
    throw new BackgroundSynchronizationRepositoryError(
      'invalid-synchronization-state',
      'Persisted background synchronization state is invalid.',
    )
  }

  return {
    version: 1,
    policyPending: value.policyPending,
    tabInventoryPending: value.tabInventoryPending,
  }
}

export class BackgroundSynchronizationRepository implements BackgroundSynchronizationRepositoryApi {
  private operationQueue: Promise<void> = Promise.resolve()

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.operationQueue.then(operation)
    this.operationQueue = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  private getStorageArea(): chrome.storage.LocalStorageArea {
    if (
      typeof globalThis.chrome === 'undefined' ||
      !globalThis.chrome.storage ||
      !globalThis.chrome.storage.local
    ) {
      throw new BackgroundSynchronizationRepositoryError(
        'storage-unavailable',
        'Chrome local storage is unavailable.',
      )
    }

    return globalThis.chrome.storage.local
  }

  private async readState(): Promise<BackgroundSynchronizationState> {
    let storedValue: unknown
    try {
      const result = await this.getStorageArea().get(BACKGROUND_SYNCHRONIZATION_STORAGE_KEY)
      storedValue = result[BACKGROUND_SYNCHRONIZATION_STORAGE_KEY]
    } catch (error) {
      throw new BackgroundSynchronizationRepositoryError(
        'storage-read-failure',
        `Failed to read background synchronization state: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    return storedValue === undefined ? emptyState() : validateState(storedValue)
  }

  private async writeState(state: BackgroundSynchronizationState): Promise<void> {
    const validatedState = validateState(state)
    try {
      await this.getStorageArea().set({
        [BACKGROUND_SYNCHRONIZATION_STORAGE_KEY]: validatedState,
      })
    } catch (error) {
      throw new BackgroundSynchronizationRepositoryError(
        'storage-write-failure',
        `Failed to persist background synchronization state: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  getState(): Promise<BackgroundSynchronizationState> {
    return this.enqueue(() => this.readState())
  }

  updateState(
    updater: (state: BackgroundSynchronizationState) => BackgroundSynchronizationState,
  ): Promise<BackgroundSynchronizationState> {
    return this.enqueue(async () => {
      const current = await this.readState()
      const next = validateState(updater(current))
      await this.writeState(next)
      return next
    })
  }
}

export const backgroundSynchronizationRepository =
  new BackgroundSynchronizationRepository()
