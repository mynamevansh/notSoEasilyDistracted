import {
  createEmptyUsageData,
  USAGE_HISTORY_DAYS,
  UsageDataValidationError,
  validateUsageData,
  type UsageData,
} from '../types/usage-data.ts'

export const USAGE_DATA_STORAGE_KEY = 'targetUsage' as const

export type UsageDataRepositoryErrorCode =
  | 'storage-unavailable'
  | 'storage-read-failure'
  | 'storage-write-failure'
  | 'storage-not-initialized'
  | 'invalid-usage-data'

export class UsageDataRepositoryError extends Error {
  readonly code: UsageDataRepositoryErrorCode

  constructor(code: UsageDataRepositoryErrorCode, message: string) {
    super(message)
    this.name = 'UsageDataRepositoryError'
    this.code = code
  }
}

function repositoryError(
  code: UsageDataRepositoryErrorCode,
  message: string,
): UsageDataRepositoryError {
  return new UsageDataRepositoryError(code, message)
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function localCalendarDate(timestampMs: number): string {
  const date = new Date(timestampMs)
  const year = String(date.getFullYear()).padStart(4, '0')
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function historyCutoffDate(nowMs: number): string {
  const now = new Date(nowMs)
  const cutoff = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  cutoff.setDate(cutoff.getDate() - (USAGE_HISTORY_DAYS - 1))
  return localCalendarDate(cutoff.getTime())
}

export interface UsageDataRepositoryApi {
  /** Creates and persists an empty paused state only when the key is genuinely missing. */
  initialize(): Promise<UsageData>
  /** Reads existing state; missing storage is an error until initialize() is called. */
  getData(): Promise<UsageData>
  /** Replaces trusted existing state after validating both existing and proposed data. */
  saveData(data: UsageData): Promise<void>
  /** Serializes a read/transform/validate/write operation on this repository instance. */
  updateData(updater: (current: UsageData) => UsageData): Promise<UsageData>
  /** Prunes expired history while retaining all active sessions and current-day state. */
  pruneHistory(nowMs?: number): Promise<UsageData>
}

export class UsageDataRepository implements UsageDataRepositoryApi {
  private operationQueue: Promise<void> = Promise.resolve()

  private getStorageArea(): chrome.storage.LocalStorageArea {
    if (
      typeof globalThis.chrome === 'undefined' ||
      !globalThis.chrome.storage ||
      !globalThis.chrome.storage.local
    ) {
      throw repositoryError('storage-unavailable', 'Chrome local storage is unavailable.')
    }
    return globalThis.chrome.storage.local
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.operationQueue.then(operation)
    this.operationQueue = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  private async readStoredValue(): Promise<unknown> {
    const storage = this.getStorageArea()
    try {
      const result = await storage.get(USAGE_DATA_STORAGE_KEY)
      return result[USAGE_DATA_STORAGE_KEY]
    } catch (error) {
      throw repositoryError(
        'storage-read-failure',
        `Failed to read usage data: ${getErrorMessage(error)}`,
      )
    }
  }

  private validateStoredValue(value: unknown): UsageData {
    try {
      return validateUsageData(value)
    } catch (error) {
      if (error instanceof UsageDataValidationError) {
        throw repositoryError('invalid-usage-data', error.message)
      }
      throw repositoryError('invalid-usage-data', 'Persisted usage data failed validation.')
    }
  }

  private async readTrustedData(): Promise<UsageData> {
    const storedValue = await this.readStoredValue()
    if (storedValue === undefined) {
      throw repositoryError(
        'storage-not-initialized',
        'Usage storage is missing; initialize it before reading or saving usage data.',
      )
    }
    return this.validateStoredValue(storedValue)
  }

  private async writeData(data: UsageData): Promise<void> {
    const validatedData = this.validateStoredValue(data)
    const storage = this.getStorageArea()
    try {
      await storage.set({ [USAGE_DATA_STORAGE_KEY]: validatedData })
    } catch (error) {
      // A rejected set can have an ambiguous outcome. Propagate the failure; a
      // caller can inspect getData() before deciding whether to retry.
      throw repositoryError(
        'storage-write-failure',
        `Failed to write usage data: ${getErrorMessage(error)}`,
      )
    }
  }

  initialize(): Promise<UsageData> {
    return this.enqueue(async () => {
      const storedValue = await this.readStoredValue()
      if (storedValue !== undefined) {
        return this.validateStoredValue(storedValue)
      }

      const initialData = createEmptyUsageData()
      await this.writeData(initialData)
      return validateUsageData(initialData)
    })
  }

  getData(): Promise<UsageData> {
    return this.enqueue(() => this.readTrustedData())
  }

  saveData(data: UsageData): Promise<void> {
    return this.enqueue(async () => {
      // Refuse to overwrite missing or malformed persisted data as if it were
      // an empty state. This keeps confirmed usage from being reset silently.
      await this.readTrustedData()
      await this.writeData(data)
    })
  }

  updateData(updater: (current: UsageData) => UsageData): Promise<UsageData> {
    return this.enqueue(async () => {
      const current = await this.readTrustedData()
      const proposed = updater(current)
      const validated = this.validateStoredValue(proposed)
      await this.writeData(validated)
      return validated
    })
  }

  pruneHistory(nowMs = Date.now()): Promise<UsageData> {
    return this.enqueue(async () => {
      if (!Number.isSafeInteger(nowMs) || nowMs < 0 || !Number.isFinite(new Date(nowMs).getTime())) {
        throw repositoryError('invalid-usage-data', 'Pruning timestamp must be a valid non-negative timestamp.')
      }

      const current = await this.readTrustedData()
      const today = localCalendarDate(nowMs)
      const cutoff = historyCutoffDate(nowMs)
      const dailyUsage = current.dailyUsage.filter((record) =>
        record.localDate >= cutoff || record.localDate === today
      )
      const sessions = current.sessions.filter((session) =>
        session.completedAtMs === null ||
        localCalendarDate(session.completedAtMs) >= cutoff
      )
      const pruned = this.validateStoredValue({
        ...current,
        dailyUsage,
        sessions,
      })
      await this.writeData(pruned)
      return pruned
    })
  }
}
