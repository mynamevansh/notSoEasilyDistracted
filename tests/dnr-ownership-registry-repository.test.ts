import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DnrOwnershipRegistryError,
  DnrOwnershipRegistryRepository,
  DNR_OWNERSHIP_REGISTRY_STORAGE_KEY,
  type DnrOwnershipRegistryRepositoryApi,
} from '../src/storage/dnr-ownership-registry-repository.ts'
import type { DnrOwnershipRegistry } from '../src/types/dnr-synchronization.ts'

const STORAGE_KEY = DNR_OWNERSHIP_REGISTRY_STORAGE_KEY

function createStorageMock() {
  let storedValue: unknown
  let readError: Error | undefined
  let writeError: Error | undefined

  const get = vi.fn(async () => {
    if (readError) {
      throw readError
    }
    return storedValue === undefined ? {} : { [STORAGE_KEY]: storedValue }
  })

  const set = vi.fn(async (items: Record<string, unknown>) => {
    if (writeError) {
      throw writeError
    }
    storedValue = items[STORAGE_KEY]
  })

  return {
    get,
    set,
    setStoredValue(value: unknown) {
      storedValue = value
    },
    setReadError(error: Error | undefined) {
      readError = error
    },
    setWriteError(error: Error | undefined) {
      writeError = error
    },
  }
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

function registryWithAssignment(): DnrOwnershipRegistry {
  return {
    schemaVersion: 4,
    assignments: [
      { targetId: 'target-a', role: 'main-frame-redirect', ruleId: 150_000 },
      { targetId: 'target-a', role: 'other-resource-block', ruleId: 150_001 },
    ],
    retiredAssignments: [],
    managedRuleIds: [150_000, 150_001],
    lastConfirmedGenerationId: 'gen-123',
  }
}

const V1_REGISTRY = {
  schemaVersion: 1,
  managedRuleIds: [100, 200, 150_000],
  lastConfirmedGenerationId: 'old-generation-id',
} as const

describe('DnrOwnershipRegistryRepository', () => {
  let storage: ReturnType<typeof createStorageMock>
  let repository: DnrOwnershipRegistryRepositoryApi

  beforeEach(() => {
    storage = createStorageMock()
    vi.stubGlobal('chrome', { storage: { local: storage } })
    repository = new DnrOwnershipRegistryRepository()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  describe('load() — missing entry', () => {
    it('returns a valid empty paired-assignment registry when storage has no entry', async () => {
      const registry = await repository.load()

      expect(registry.schemaVersion).toBe(4)
      expect(registry.assignments).toEqual([])
      expect(registry.managedRuleIds).toEqual([])
      expect(registry.lastConfirmedGenerationId).toBeNull()
    })

    it('returns a fresh registry object on each call for a missing entry', async () => {
      const first = await repository.load()
      const second = await repository.load()

      expect(first).toEqual(second)
      expect(first).not.toBe(second)
    })

    it('does not write to storage for a missing entry', async () => {
      await repository.load()

      expect(storage.set).not.toHaveBeenCalled()
    })
  })

  describe('load() — valid V4 registry', () => {
    it('loads and returns a valid empty V4 registry', async () => {
      const data = emptyRegistry()
      storage.setStoredValue(data)

      await expect(repository.load()).resolves.toEqual(data)
    })

    it('loads and returns a V4 registry with paired assignments', async () => {
      const data = registryWithAssignment()
      storage.setStoredValue(data)

      await expect(repository.load()).resolves.toEqual(data)
    })

    it('does not write to storage when loading a valid V4 registry', async () => {
      storage.setStoredValue(emptyRegistry())
      await repository.load()

      expect(storage.set).not.toHaveBeenCalled()
    })
  })

  describe('load() — V1 registry upgrade', () => {
    it('loads and persists a V4 registry while preserving V1 managed IDs without inferring owners', async () => {
      storage.setStoredValue(V1_REGISTRY)
      const registry = await repository.load()

      expect(registry.schemaVersion).toBe(4)
      expect(registry.assignments).toEqual([])
      expect(registry.retiredAssignments).toEqual([])
      expect(registry.managedRuleIds).toEqual([100, 200, 150_000])
      expect(registry.lastConfirmedGenerationId).toBeNull()
      expect(storage.set).toHaveBeenCalledOnce()
      expect(storage.set).toHaveBeenCalledWith({ [STORAGE_KEY]: registry })
      await repository.load()
      expect(storage.set).toHaveBeenCalledOnce()
    })

    it('migrates a single V2 target assignment to a stable role pair', async () => {
      storage.setStoredValue({
        schemaVersion: 2,
        assignments: [{ targetId: 'target-a', ruleId: 150_000 }],
        managedRuleIds: [100_000, 149_999, 150_000],
        lastConfirmedGenerationId: 'generation-a',
      })

      const first = await repository.load()
      const second = await repository.load()

      expect(first.schemaVersion).toBe(4)
      expect(first.retiredAssignments).toEqual([])
      expect(first.assignments).toHaveLength(2)
      expect(first.assignments).toContainEqual({
        targetId: 'target-a',
        role: 'main-frame-redirect',
        ruleId: 150_000,
      })
      expect(first.assignments).toContainEqual(expect.objectContaining({
        targetId: 'target-a',
        role: 'other-resource-block',
      }))
      expect(first.assignments.find((assignment) => assignment.role === 'other-resource-block')?.ruleId)
        .not.toBe(100_000)
      expect(first.managedRuleIds).toEqual(expect.arrayContaining([100_000, 149_999, 150_000]))
      expect(first.lastConfirmedGenerationId).toBe('generation-a')
      expect(second).toEqual(first)
      expect(storage.set).toHaveBeenCalledOnce()
    })

    it('retries a failed migration write without changing the stable role mapping', async () => {
      const legacyRegistry = {
        schemaVersion: 2,
        assignments: [{ targetId: 'target-a', ruleId: 150_000 }],
        managedRuleIds: [100_000, 150_000],
        lastConfirmedGenerationId: null,
      }
      storage.setStoredValue(legacyRegistry)
      storage.setWriteError(new Error('temporary write failure'))

      await expect(repository.load()).rejects.toMatchObject({ code: 'storage-write-failure' })
      expect(storage.get).toHaveBeenCalledOnce()

      storage.setWriteError(undefined)
      const migrated = await repository.load()
      expect(migrated.assignments).toHaveLength(2)
      expect(migrated.assignments.find((assignment) => assignment.role === 'main-frame-redirect')?.ruleId)
        .toBe(150_000)
      expect(migrated.assignments.find((assignment) => assignment.role === 'other-resource-block')?.ruleId)
        .not.toBe(100_000)
      expect(storage.set).toHaveBeenCalledTimes(2)
    })

    it('rejects a V1 registry with invalid managedRuleIds', async () => {
      storage.setStoredValue({
        schemaVersion: 1,
        managedRuleIds: [0, -1],
        lastConfirmedGenerationId: 'gen',
      })

      await expect(repository.load()).rejects.toMatchObject({
        code: 'invalid-registry',
      })
    })

    it('rejects a V1 registry with invalid lastConfirmedGenerationId', async () => {
      storage.setStoredValue({
        schemaVersion: 1,
        managedRuleIds: [],
        lastConfirmedGenerationId: '',
      })

      await expect(repository.load()).rejects.toMatchObject({
        code: 'invalid-registry',
      })
    })
  })

  it('upgrades V3 without changing assignments or inferring ownership of reserved IDs', async () => {
    const v3Registry = {
      schemaVersion: 3,
      assignments: [
        { targetId: 'target-a', role: 'main-frame-redirect', ruleId: 150_000 },
        { targetId: 'target-a', role: 'other-resource-block', ruleId: 150_001 },
      ],
      managedRuleIds: [101, 150_000, 150_001, 175_000],
      lastConfirmedGenerationId: 'generation-v3',
    }
    storage.setStoredValue(v3Registry)

    const first = await repository.load()
    const second = await repository.load()

    expect(first).toEqual({
      schemaVersion: 4,
      assignments: v3Registry.assignments,
      retiredAssignments: [],
      managedRuleIds: v3Registry.managedRuleIds,
      lastConfirmedGenerationId: v3Registry.lastConfirmedGenerationId,
    })
    expect(second).toEqual(first)
    expect(storage.set).toHaveBeenCalledOnce()
  })

  describe('load() — invalid stored data', () => {
    it('rejects a non-object stored value', async () => {
      storage.setStoredValue('not-an-object')

      await expect(repository.load()).rejects.toMatchObject({
        code: 'invalid-registry',
      })
    })

    it('rejects a stored object with an unknown schemaVersion', async () => {
      storage.setStoredValue({
        schemaVersion: 4,
        assignments: [],
        managedRuleIds: [],
        lastConfirmedGenerationId: null,
      })

      await expect(repository.load()).rejects.toMatchObject({
        code: 'invalid-registry',
      })
    })

    it('rejects a structurally invalid V2 registry (duplicate targetId)', async () => {
      storage.setStoredValue({
        schemaVersion: 2,
        assignments: [
          { targetId: 'target-a', ruleId: 150_000 },
          { targetId: 'target-a', ruleId: 150_001 },
        ],
        managedRuleIds: [150_000, 150_001],
        lastConfirmedGenerationId: null,
      })

      await expect(repository.load()).rejects.toMatchObject({
        code: 'invalid-registry',
      })
    })

    it('rejects a V2 registry where an assignment ruleId is absent from managedRuleIds', async () => {
      storage.setStoredValue({
        schemaVersion: 2,
        assignments: [{ targetId: 'target-a', ruleId: 150_000 }],
        managedRuleIds: [150_001],
        lastConfirmedGenerationId: null,
      })

      await expect(repository.load()).rejects.toMatchObject({
        code: 'invalid-registry',
      })
    })

    it('rejects a V2 registry with sparse assignment arrays', async () => {
      storage.setStoredValue({
        schemaVersion: 2,
        assignments: new Array(1),
        managedRuleIds: [],
        lastConfirmedGenerationId: null,
      })

      await expect(repository.load()).rejects.toMatchObject({
        code: 'invalid-registry',
      })
    })
  })

  describe('load() — storage failures', () => {
    it('throws storage-read-failure when Chrome storage.get rejects', async () => {
      storage.setReadError(new Error('storage quota exceeded'))

      await expect(repository.load()).rejects.toMatchObject({
        code: 'storage-read-failure',
      })
    })

    it('throws storage-unavailable when Chrome storage is not available', async () => {
      vi.stubGlobal('chrome', undefined)

      await expect(repository.load()).rejects.toMatchObject({
        code: 'storage-unavailable',
      })
    })

    it('is retryable after a read failure', async () => {
      storage.setReadError(new Error('temporary failure'))
      await expect(repository.load()).rejects.toMatchObject({
        code: 'storage-read-failure',
      })

      storage.setReadError(undefined)
      await expect(repository.load()).resolves.toEqual(emptyRegistry())
    })
  })

  describe('save() — successful writes', () => {
    it('writes the registry to the correct storage key', async () => {
      const registry = emptyRegistry()
      await repository.save(registry)

      expect(storage.set).toHaveBeenCalledWith({ [STORAGE_KEY]: registry })
    })

    it('saves a registry with assignments correctly', async () => {
      const registry = registryWithAssignment()
      await repository.save(registry)

      expect(storage.set).toHaveBeenCalledOnce()
      expect(storage.set).toHaveBeenCalledWith({ [STORAGE_KEY]: registry })
    })

    it('saves an empty registry correctly', async () => {
      await repository.save(emptyRegistry())

      expect(storage.set).toHaveBeenCalledOnce()
    })

    it('the stored value matches what was passed to save()', async () => {
      const registry = registryWithAssignment()
      await repository.save(registry)

      await expect(repository.load()).resolves.toEqual(registry)
    })
  })

  describe('save() — validation', () => {
    it('rejects an invalid registry object without writing to storage', async () => {
      const invalid = { schemaVersion: 2 } as unknown as DnrOwnershipRegistry
      await expect(repository.save(invalid)).rejects.toMatchObject({
        code: 'invalid-registry',
      })

      expect(storage.set).not.toHaveBeenCalled()
    })

    it('rejects a registry where an assignment ruleId is absent from managedRuleIds without writing', async () => {
      const invalid = {
        schemaVersion: 2,
        assignments: [{ targetId: 'target-a', ruleId: 150_000 }],
        managedRuleIds: [],
        lastConfirmedGenerationId: null,
      } as unknown as DnrOwnershipRegistry
      await expect(repository.save(invalid)).rejects.toMatchObject({
        code: 'invalid-registry',
      })

      expect(storage.set).not.toHaveBeenCalled()
    })

    it('rejects a registry with duplicate targetIds without writing', async () => {
      const invalid = {
        schemaVersion: 2,
        assignments: [
          { targetId: 'target-a', ruleId: 150_000 },
          { targetId: 'target-a', ruleId: 150_001 },
        ],
        managedRuleIds: [150_000, 150_001],
        lastConfirmedGenerationId: null,
      } as unknown as DnrOwnershipRegistry
      await expect(repository.save(invalid)).rejects.toMatchObject({
        code: 'invalid-registry',
      })

      expect(storage.set).not.toHaveBeenCalled()
    })

    it('throws a DnrOwnershipRegistryError with code invalid-registry for invalid save input', async () => {
      const invalid = { schemaVersion: 2 } as unknown as DnrOwnershipRegistry

      let caught: unknown
      try {
        await repository.save(invalid)
      } catch (error) {
        caught = error
      }

      expect(caught).toBeInstanceOf(DnrOwnershipRegistryError)
      expect(caught).toMatchObject({ code: 'invalid-registry' })
    })
  })

  describe('save() — storage failures', () => {
    it('throws storage-write-failure when Chrome storage.set rejects', async () => {
      storage.setWriteError(new Error('write failed'))

      await expect(repository.save(emptyRegistry())).rejects.toMatchObject({
        code: 'storage-write-failure',
      })
    })

    it('throws storage-unavailable when Chrome storage is not available during save', async () => {
      vi.stubGlobal('chrome', undefined)

      await expect(repository.save(emptyRegistry())).rejects.toMatchObject({
        code: 'storage-unavailable',
      })
    })

    it('calls storage.set exactly once even when it rejects', async () => {
      storage.setWriteError(new Error('write failed'))
      await expect(repository.save(emptyRegistry())).rejects.toMatchObject({
        code: 'storage-write-failure',
      })

      expect(storage.set).toHaveBeenCalledOnce()
    })

    it('is retryable after a write failure', async () => {
      storage.setWriteError(new Error('temporary failure'))
      await expect(repository.save(emptyRegistry())).rejects.toMatchObject({
        code: 'storage-write-failure',
      })

      storage.setWriteError(undefined)
      await expect(repository.save(emptyRegistry())).resolves.toBeUndefined()
    })
  })

  describe('load() and save() round-trip', () => {
    it('a registry saved with save() can be loaded back with load()', async () => {
      const registry = registryWithAssignment()
      await repository.save(registry)

      await expect(repository.load()).resolves.toEqual(registry)
    })

    it('an empty registry round-trips correctly', async () => {
      await repository.save(emptyRegistry())

      await expect(repository.load()).resolves.toEqual(emptyRegistry())
    })

    it('a registry with multiple targets and role assignments round-trips correctly', async () => {
      const registry: DnrOwnershipRegistry = {
        schemaVersion: 4,
        assignments: [
          { targetId: 'target-a', role: 'main-frame-redirect', ruleId: 150_000 },
          { targetId: 'target-a', role: 'other-resource-block', ruleId: 150_001 },
          { targetId: 'target-b', role: 'main-frame-redirect', ruleId: 150_002 },
          { targetId: 'target-b', role: 'other-resource-block', ruleId: 150_003 },
        ],
        retiredAssignments: [],
        managedRuleIds: [150_000, 150_001, 150_002, 150_003],
        lastConfirmedGenerationId: 'gen-456',
      }
      await repository.save(registry)

      await expect(repository.load()).resolves.toEqual(registry)
    })
  })

  describe('retired assignment preservation', () => {
    it('exposes no premature acknowledgement API and retains tombstones across persistence', async () => {
      const before: DnrOwnershipRegistry = {
        schemaVersion: 4,
        assignments: [
          { targetId: 'active-target', role: 'main-frame-redirect', ruleId: 150_000 },
          { targetId: 'active-target', role: 'other-resource-block', ruleId: 150_001 },
        ],
        retiredAssignments: [
          { targetId: 'removed-target', role: 'main-frame-redirect', ruleId: 150_010 },
          { targetId: 'removed-target', role: 'other-resource-block', ruleId: 150_011 },
        ],
        managedRuleIds: [101, 150_000, 150_001, 150_010, 150_011],
        lastConfirmedGenerationId: null,
      }
      await repository.save(before)

      expect(repository).not.toHaveProperty('acknowledgeRetiredAssignments')
      await expect(repository.load()).resolves.toEqual(before)
      expect((await repository.load()).managedRuleIds).toEqual(before.managedRuleIds)
      expect(storage.set).toHaveBeenCalledOnce()
    })

    it('rejects saving a registry that forgets retired ownership', async () => {
      const before: DnrOwnershipRegistry = {
        schemaVersion: 4,
        assignments: [],
        retiredAssignments: [
          { targetId: 'removed-target', role: 'main-frame-redirect', ruleId: 150_010 },
          { targetId: 'removed-target', role: 'other-resource-block', ruleId: 150_011 },
        ],
        managedRuleIds: [150_010, 150_011],
        lastConfirmedGenerationId: null,
      }
      await repository.save(before)
      storage.set.mockClear()

      await expect(repository.save({ ...before, retiredAssignments: [] }))
        .rejects.toMatchObject({ code: 'invalid-registry' })

      expect(storage.set).not.toHaveBeenCalled()
      await expect(repository.load()).resolves.toEqual(before)
    })

    it('allows a returned target to reactivate the same retired ownership pair', async () => {
      const retired: DnrOwnershipRegistry = {
        schemaVersion: 4,
        assignments: [],
        retiredAssignments: [
          { targetId: 'returned-target', role: 'main-frame-redirect', ruleId: 150_010 },
          { targetId: 'returned-target', role: 'other-resource-block', ruleId: 150_011 },
        ],
        managedRuleIds: [150_010, 150_011],
        lastConfirmedGenerationId: null,
      }
      await repository.save(retired)

      const active: DnrOwnershipRegistry = {
        ...retired,
        assignments: retired.retiredAssignments,
        retiredAssignments: [],
      }
      await repository.save(active)

      await expect(repository.load()).resolves.toEqual(active)
    })
  })

  describe('error types', () => {
    it('load() throws DnrOwnershipRegistryError instances with the correct code', async () => {
      storage.setReadError(new Error('storage failure'))

      let caught: unknown
      try {
        await repository.load()
      } catch (error) {
        caught = error
      }

      expect(caught).toBeInstanceOf(DnrOwnershipRegistryError)
      expect(caught).toMatchObject({ code: 'storage-read-failure' })
    })
  })
})
