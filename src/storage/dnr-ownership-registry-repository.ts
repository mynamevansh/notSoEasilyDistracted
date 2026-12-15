import {
  migrateDnrOwnershipRegistry,
  validateDnrOwnershipRegistry,
  type DnrOwnershipRegistry,
  type DnrOwnershipRegistryErrorCode,
} from '../types/dnr-synchronization.ts'

export const DNR_OWNERSHIP_REGISTRY_STORAGE_KEY = 'dnrOwnershipRegistry' as const

export class DnrOwnershipRegistryError extends Error {
  readonly code: DnrOwnershipRegistryErrorCode

  constructor(code: DnrOwnershipRegistryErrorCode, message: string) {
    super(message)
    this.name = 'DnrOwnershipRegistryError'
    this.code = code
  }
}

function registryError(
  code: DnrOwnershipRegistryErrorCode,
  message: string,
): DnrOwnershipRegistryError {
  return new DnrOwnershipRegistryError(code, message)
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function emptyRegistry(): DnrOwnershipRegistry {
  return {
    schemaVersion: 4,
    assignments: [],
    retiredAssignments: [],
    managedRuleIds: [],
    lastConfirmedGenerationId: null,
  }
}

export interface DnrOwnershipRegistryRepositoryApi {
  load(): Promise<DnrOwnershipRegistry>
  save(registry: DnrOwnershipRegistry): Promise<void>
}

export class DnrOwnershipRegistryRepository
  implements DnrOwnershipRegistryRepositoryApi
{
  private operationQueue: Promise<void> = Promise.resolve()

  private getStorageArea(): chrome.storage.LocalStorageArea {
    if (
      typeof globalThis.chrome === 'undefined' ||
      !globalThis.chrome.storage ||
      !globalThis.chrome.storage.local
    ) {
      throw registryError(
        'storage-unavailable',
        'Chrome local storage is unavailable.',
      )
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

  load(): Promise<DnrOwnershipRegistry> {
    return this.enqueue(() => this.loadInternal())
  }

  private async loadInternal(): Promise<DnrOwnershipRegistry> {
    const storage = this.getStorageArea()

    let storedValue: unknown
    try {
      const result = await storage.get(DNR_OWNERSHIP_REGISTRY_STORAGE_KEY)
      storedValue = result[DNR_OWNERSHIP_REGISTRY_STORAGE_KEY]
    } catch (error) {
      throw registryError(
        'storage-read-failure',
        `Failed to read DNR ownership registry: ${getErrorMessage(error)}`,
      )
    }

    if (storedValue === undefined) {
      return emptyRegistry()
    }

    if (
      typeof storedValue === 'object' &&
      storedValue !== null &&
      !Array.isArray(storedValue) &&
      (storedValue as Record<string, unknown>).schemaVersion === 4
    ) {
      try {
        return validateDnrOwnershipRegistry(storedValue)
      } catch {
        throw registryError(
          'invalid-registry',
          'DNR ownership registry failed validation.',
        )
      }
    }

    let migrated: DnrOwnershipRegistry
    try {
      migrated = migrateDnrOwnershipRegistry(storedValue)
    } catch {
      throw registryError(
        'invalid-registry',
        'DNR ownership registry failed migration validation.',
      )
    }

    await this.writeRegistry(migrated)
    return migrated
  }

  save(registry: DnrOwnershipRegistry): Promise<void> {
    return this.enqueue(async () => {
      let validatedRegistry: DnrOwnershipRegistry
      try {
        validatedRegistry = validateDnrOwnershipRegistry(registry)
      } catch {
        throw registryError(
          'invalid-registry',
          'Cannot save an invalid DNR ownership registry.',
        )
      }

      const currentRegistry = await this.loadInternal()
      const hasOwnershipRecord = ({ targetId, role, ruleId }: DnrOwnershipRegistry['assignments'][number]) =>
        validatedRegistry.retiredAssignments.some((assignment) =>
          assignment.targetId === targetId && assignment.role === role && assignment.ruleId === ruleId,
        ) || validatedRegistry.assignments.some((assignment) =>
          assignment.targetId === targetId && assignment.role === role && assignment.ruleId === ruleId,
        )
      if (!currentRegistry.retiredAssignments.every(hasOwnershipRecord)) {
        throw registryError(
          'invalid-registry',
          'Cannot remove retired assignment ownership before confirmed rule removal.',
        )
      }

      await this.writeRegistry(validatedRegistry)
    })
  }

  private async writeRegistry(registry: DnrOwnershipRegistry): Promise<void> {
    const storage = this.getStorageArea()
    try {
      await storage.set({
        [DNR_OWNERSHIP_REGISTRY_STORAGE_KEY]: registry,
      })
    } catch (error) {
      throw registryError(
        'storage-write-failure',
        `Failed to write DNR ownership registry: ${getErrorMessage(error)}`,
      )
    }
  }
}
