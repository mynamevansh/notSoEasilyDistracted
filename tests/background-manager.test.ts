import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BackgroundManager } from '../src/background/background-manager.ts'
import { TargetManagementService } from '../src/services/target-management-service.ts'
import type { BlockingPolicyProviderApi, BlockingPolicySnapshot } from '../src/services/blocking-policy-provider.ts'
import type { DnrOwnershipRegistryRepositoryApi } from '../src/storage/dnr-ownership-registry-repository.ts'
import type { UsageDataRepositoryApi } from '../src/storage/usage-data-repository.ts'
import type {
  WebsiteManagementRepositoryApi,
  WebsiteStorageData,
} from '../src/storage/website-management-repository.ts'
import {
  createDefaultCategories,
  type WebsiteManagementData,
} from '../src/types/website-management.ts'
import { createEmptyUsageData } from '../src/types/usage-data.ts'
import type { DnrOwnershipRegistry } from '../src/types/dnr-synchronization.ts'

const mocks = vi.hoisted(() => ({
  coordinator: {
    start: vi.fn(),
    refreshTabInventory: vi.fn(),
  },
}))

vi.mock('../src/background/chrome-event-coordinator.ts', () => ({
  chromeEventCoordinator: mocks.coordinator,
}))

function createData(): WebsiteManagementData {
  return {
    version: 1,
    websites: [{
      id: 'opaque:legacy-website-id',
      domain: 'example.com',
      hostname: 'www.example.com',
      categoryId: 'default-gaming',
      isEnabled: true,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_001,
    }],
    categories: createDefaultCategories(1_700_000_000_000),
  }
}

function createRepository(
  initialize: WebsiteManagementRepositoryApi['initialize'] = async () => createData(),
  events: string[] = [],
): WebsiteManagementRepositoryApi & { getStoredData(): WebsiteStorageData } {
  let storedData: WebsiteStorageData | undefined
  const repository: WebsiteManagementRepositoryApi = {
    initialize: vi.fn(async () => {
      events.push('repository.initialize')
      if (storedData === undefined) {
        storedData = await initialize()
      }
      return structuredClone(storedData)
    }),
    getData: vi.fn(async () => {
      if (storedData === undefined) {
        throw new Error('Storage has not been initialized.')
      }
      return structuredClone(storedData)
    }),
    saveData: vi.fn(async (data) => {
      events.push('repository.saveData')
      storedData = structuredClone(data)
    }),
  }
  return Object.assign(repository, {
    getStoredData: () => {
      if (storedData === undefined) {
        throw new Error('Storage has not been initialized.')
      }
      return structuredClone(storedData)
    },
  })
}

function createRegistryRepository(
  events: string[] = [],
  failFirstSave = false,
): DnrOwnershipRegistryRepositoryApi {
  let storedRegistry: DnrOwnershipRegistry = {
    schemaVersion: 4,
    assignments: [],
    retiredAssignments: [],
    managedRuleIds: [],
    lastConfirmedGenerationId: null,
  }
  let failedSave = false
  return {
    load: vi.fn(async () => {
      events.push('registry.load')
      return structuredClone(storedRegistry)
    }),
    save: vi.fn(async (registry) => {
      events.push('registry.save')
      if (failFirstSave && !failedSave) {
        failedSave = true
        throw new Error('registry persistence failed')
      }
      storedRegistry = structuredClone(registry)
    }),
  }
}

function createUsageRepository(): UsageDataRepositoryApi {
  return {
    initialize: vi.fn(async () => createEmptyUsageData()),
    getData: vi.fn(async () => createEmptyUsageData()),
    saveData: vi.fn(async () => undefined),
    updateData: vi.fn(async () => createEmptyUsageData()),
    pruneHistory: vi.fn(async () => createEmptyUsageData()),
  }
}

function createProvider(): BlockingPolicyProviderApi {
  const snapshot: BlockingPolicySnapshot = {
    targets: [],
    categoryAssignments: [],
    blockingRules: [],
    now: 1,
    ownershipRegistry: {
      schemaVersion: 4,
      assignments: [],
      retiredAssignments: [],
      managedRuleIds: [],
      lastConfirmedGenerationId: null,
    },
    nextEvaluationAtMs: 2,
  }
  return {
    getSnapshot: vi.fn(async () => snapshot),
  }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('BackgroundManager', () => {
  it('constructs the shared V2 service over the repository', () => {
    const repository = createRepository()
    const manager = new BackgroundManager(
      repository,
      createRegistryRepository(),
      createUsageRepository(),
      mocks.coordinator,
      createProvider(),
    )

    expect(manager.repository).toBe(repository)
    expect(manager.service).toBeInstanceOf(TargetManagementService)
  })

  it('migrates V1 storage and reconciles DNR ownership before coordinator startup', async () => {
    const events: string[] = []
    const repository = createRepository(async () => createData(), events)
    const dnrRegistry = createRegistryRepository(events)
    mocks.coordinator.start.mockImplementation(async () => {
      events.push('coordinator.start')
    })
    const manager = new BackgroundManager(
      repository,
      dnrRegistry,
      createUsageRepository(),
      mocks.coordinator,
      createProvider(),
    )

    await expect(manager.initialize()).resolves.toMatchObject({ version: 2 })

    const migrationWriteIndex = events.indexOf('repository.saveData')
    const registrySaveIndex = events.indexOf('registry.save')
    const coordinatorStartIndex = events.indexOf('coordinator.start')
    expect(migrationWriteIndex).toBeGreaterThanOrEqual(0)
    expect(registrySaveIndex).toBeGreaterThanOrEqual(0)
    expect(coordinatorStartIndex).toBeGreaterThanOrEqual(0)
    expect(migrationWriteIndex).toBeLessThan(registrySaveIndex)
    expect(registrySaveIndex).toBeLessThan(coordinatorStartIndex)
    expect(repository.getStoredData()).toMatchObject({
      version: 2,
      targets: [{
        id: 'opaque:legacy-website-id',
        legacyWebsiteHostname: 'www.example.com',
      }],
    })
    expect(mocks.coordinator.start).toHaveBeenCalledOnce()
  })

  it('retries coordinator startup without repeating completed migration or registry work', async () => {
    const events: string[] = []
    const repository = createRepository(async () => createData(), events)
    const registry = createRegistryRepository(events)
    mocks.coordinator.start
      .mockRejectedValueOnce(new Error('coordinator startup failed'))
      .mockImplementation(async () => {
        events.push('coordinator.start')
      })
    const manager = new BackgroundManager(
      repository,
      registry,
      createUsageRepository(),
      mocks.coordinator,
      createProvider(),
    )

    await expect(manager.initialize()).rejects.toThrow('coordinator startup failed')
    expect(repository.getStoredData()).toMatchObject({ version: 2 })
    expect(repository.saveData).toHaveBeenCalledOnce()
    expect(registry.save).toHaveBeenCalledOnce()

    await expect(manager.initialize()).resolves.toMatchObject({ version: 2 })

    expect(repository.saveData).toHaveBeenCalledOnce()
    expect(registry.save).toHaveBeenCalledOnce()
    expect(mocks.coordinator.start).toHaveBeenCalledTimes(2)
    expect(repository.getStoredData()).toMatchObject({
      version: 2,
      targets: [{
        id: 'opaque:legacy-website-id',
        legacyWebsiteHostname: 'www.example.com',
      }],
    })
  })

  it('shares one initialization promise across concurrent callers', async () => {
    let releaseInitialization: ((data: WebsiteStorageData) => void) | undefined
    const initialization = new Promise<WebsiteStorageData>((resolve) => {
      releaseInitialization = resolve
    })
    const repository = createRepository(() => initialization)
    const manager = new BackgroundManager(
      repository,
      createRegistryRepository(),
      createUsageRepository(),
      mocks.coordinator,
      createProvider(),
    )

    const first = manager.initialize()
    const second = manager.initialize()
    expect(first).toBe(second)
    expect(repository.initialize).toHaveBeenCalledOnce()

    releaseInitialization?.(createData())
    await expect(first).resolves.toMatchObject({ version: 2 })
  })

  it('does not start the coordinator after DNR registry persistence fails and permits retry', async () => {
    const repository = createRepository()
    const registry = createRegistryRepository([], true)
    const manager = new BackgroundManager(
      repository,
      registry,
      createUsageRepository(),
      mocks.coordinator,
      createProvider(),
    )

    await expect(manager.initialize()).rejects.toThrow('registry persistence failed')
    expect(mocks.coordinator.start).not.toHaveBeenCalled()

    await expect(manager.initialize()).resolves.toMatchObject({ version: 2 })
    expect(mocks.coordinator.start).toHaveBeenCalledOnce()
  })

  it('gates policy snapshots on successful initialization and coordinator startup', async () => {
    const events: string[] = []
    const repository = createRepository(async () => createData(), events)
    const registry = createRegistryRepository(events)
    mocks.coordinator.start.mockImplementation(async () => {
      events.push('coordinator.start')
    })
    const provider = createProvider()
    vi.mocked(provider.getSnapshot).mockImplementation(async () => {
      events.push('policy.snapshot')
      return {
        targets: [],
        categoryAssignments: [],
        blockingRules: [],
        now: 1,
        ownershipRegistry: {
          schemaVersion: 4,
          assignments: [],
          retiredAssignments: [],
          managedRuleIds: [],
          lastConfirmedGenerationId: null,
        },
        nextEvaluationAtMs: 2,
      }
    })
    const manager = new BackgroundManager(
      repository,
      registry,
      createUsageRepository(),
      mocks.coordinator,
      provider,
    )

    await manager.getBlockingPolicySnapshot()

    expect(events.indexOf('coordinator.start')).toBeLessThan(events.indexOf('policy.snapshot'))
    expect(provider.getSnapshot).toHaveBeenCalledOnce()
  })
})
