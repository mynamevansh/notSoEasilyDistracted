import { describe, expect, it, vi } from 'vitest'
import { WebsiteManagementCompatibilityAdapter } from '../src/services/website-management-compatibility-adapter.ts'
import { TargetManagementService } from '../src/services/target-management-service.ts'
import type { DnrOwnershipRegistryRepositoryApi } from '../src/storage/dnr-ownership-registry-repository.ts'
import type { WebsiteManagementRepositoryApi } from '../src/storage/website-management-repository.ts'
import {
  createDefaultCategories,
  type TargetManagementData,
} from '../src/types/website-management.ts'
import type { DnrOwnershipRegistry } from '../src/types/dnr-synchronization.ts'

function createData(overrides: Partial<TargetManagementData> = {}): TargetManagementData {
  return {
    version: 2,
    targets: [],
    categories: createDefaultCategories(1_700_000_000_000),
    categoryAssignments: [],
    ...overrides,
  }
}

function createSetup(options: {
  initialData?: TargetManagementData
} = {}) {
  let storedData = structuredClone(options.initialData ?? createData())
  let storedRegistry: DnrOwnershipRegistry = {
    schemaVersion: 4,
    assignments: [],
    retiredAssignments: [],
    managedRuleIds: [],
    lastConfirmedGenerationId: null,
  }
  let targetWriteFailuresRemaining = 0
  let registryWriteFailuresRemaining = 0

  const repository: WebsiteManagementRepositoryApi = {
    initialize: vi.fn(async () => structuredClone(storedData)),
    getData: vi.fn(async () => structuredClone(storedData)),
    saveData: vi.fn(async (data) => {
      if (targetWriteFailuresRemaining > 0) {
        targetWriteFailuresRemaining -= 1
        throw new Error('target persistence failed')
      }
      if (data.version !== 2) {
        throw new Error('Expected V2 target storage.')
      }
      storedData = structuredClone(data)
    }),
  }
  const dnrRegistry: DnrOwnershipRegistryRepositoryApi = {
    load: vi.fn(async () => structuredClone(storedRegistry)),
    save: vi.fn(async (registry) => {
      if (registryWriteFailuresRemaining > 0) {
        registryWriteFailuresRemaining -= 1
        throw new Error('registry persistence failed')
      }
      const currentOwnership = [
        ...storedRegistry.assignments,
        ...storedRegistry.retiredAssignments,
      ]
      const nextOwnership = [
        ...registry.assignments,
        ...registry.retiredAssignments,
      ]
      if (currentOwnership.some((current) =>
        !nextOwnership.some((next) =>
          next.targetId === current.targetId &&
          next.role === current.role &&
          next.ruleId === current.ruleId,
        ),
      )) {
        throw new Error('retired DNR ownership cannot be discarded')
      }
      storedRegistry = structuredClone(registry)
    }),
  }

  let id = 0
  let now = 1_800_000_000_000
  const service = new TargetManagementService(repository, dnrRegistry, {
    generateId: () => `opaque:legacy-id-${++id}`,
    now: () => ++now,
  })

  return {
    adapter: new WebsiteManagementCompatibilityAdapter(service),
    service,
    createRestartedService: () => new TargetManagementService(repository, dnrRegistry),
    repository,
    dnrRegistry,
    getStoredData: () => structuredClone(storedData),
    getStoredRegistry: () => structuredClone(storedRegistry),
    failNextTargetWrites: (count: number) => {
      targetWriteFailuresRemaining = count
    },
    failNextRegistryWrites: (count: number) => {
      registryWriteFailuresRemaining = count
    },
  }
}

describe('WebsiteManagementCompatibilityAdapter', () => {
  it('supports all V1 CRUD and category operations over V2 storage', async () => {
    const setup = createSetup()
    const created = await setup.adapter.addWebsite({
      domain: 'https://www.example.com/path',
    })

    expect(created).toMatchObject({
      id: 'opaque:legacy-id-1',
      domain: 'example.com',
      hostname: 'www.example.com',
      categoryId: 'default-other',
      isEnabled: true,
    })
    expect(setup.getStoredData().version).toBe(2)
    expect(setup.getStoredData().targets[0].legacyWebsiteHostname).toBe('www.example.com')
    await expect(setup.adapter.getWebsites()).resolves.toEqual([created])
    await expect(setup.adapter.getWebsiteById(created.id)).resolves.toEqual(created)

    const updated = await setup.adapter.updateWebsite(created.id, {
      domain: 'https://m.example.org/path',
      categoryId: 'default-gaming',
    })
    expect(updated).toMatchObject({
      id: created.id,
      domain: 'example.org',
      hostname: 'm.example.org',
      categoryId: 'default-gaming',
      createdAt: created.createdAt,
    })

    const assigned = await setup.adapter.assignCategory(created.id, 'default-shopping')
    expect(assigned.categoryId).toBe('default-shopping')
    expect(assigned.updatedAt).toBeGreaterThan(updated.updatedAt)

    const disabled = await setup.adapter.setWebsiteEnabled(created.id, false)
    expect(disabled.isEnabled).toBe(false)
    const storedAfterDisable = setup.getStoredData().targets[0]
    const noOpDisable = await setup.adapter.setWebsiteEnabled(created.id, false)
    expect(noOpDisable.updatedAt).toBe(disabled.updatedAt)
    expect(setup.getStoredData().targets[0].updatedAt).toBe(storedAfterDisable.updatedAt)
  })

  it('validates runtime inputs and preserves omitted, null, and valid category semantics', async () => {
    const setup = createSetup()

    await expect(setup.adapter.addWebsite(null as never))
      .rejects.toMatchObject({ code: 'invalid-website' })
    await expect(setup.adapter.updateWebsite('website-1', null as never))
      .rejects.toMatchObject({ code: 'invalid-website' })

    const withoutCategory = await setup.adapter.addWebsite({
      domain: 'example.com',
      categoryId: null,
    })
    expect(withoutCategory.categoryId).toBeNull()

    const unchangedCategory = await setup.adapter.updateWebsite(withoutCategory.id, {})
    expect(unchangedCategory.categoryId).toBeNull()

    const assignedCategory = await setup.adapter.updateWebsite(withoutCategory.id, {
      categoryId: 'default-gaming',
    })
    expect(assignedCategory.categoryId).toBe('default-gaming')

    const clearedCategory = await setup.adapter.updateWebsite(withoutCategory.id, {
      categoryId: null,
    })
    expect(clearedCategory.categoryId).toBeNull()
  })

  it('maps invalid and missing category errors to the established V1 codes', async () => {
    const setup = createSetup()
    const website = await setup.adapter.addWebsite({ domain: 'example.com' })

    await expect(setup.adapter.updateWebsite(website.id, {
      categoryId: 42 as never,
    })).rejects.toMatchObject({ code: 'invalid-category' })
    await expect(setup.adapter.updateWebsite(website.id, {
      categoryId: 'missing-category',
    })).rejects.toMatchObject({ code: 'category-not-found' })
  })

  it('rejects V2-native and legacy targets without hostname metadata', async () => {
    const nativeSetup = createSetup()
    const native = await nativeSetup.service.addTarget({
      domains: ['native.example.com'],
      scope: 'hostname',
    })

    await expect(nativeSetup.adapter.getWebsiteById(native.target.id))
      .rejects.toMatchObject({ code: 'unsupported-message' })
    await expect(nativeSetup.adapter.getWebsites())
      .rejects.toMatchObject({ code: 'unsupported-message' })

    const missingHostnameSetup = createSetup({
      initialData: createData({
        targets: [{
          id: 'opaque:old-v2-id',
          name: 'example.com',
          scope: 'registrable-domain',
          domains: ['example.com'],
          isEnabled: true,
          source: 'manual',
          createdAt: 1,
          updatedAt: 1,
        }],
        categoryAssignments: [{ targetId: 'opaque:old-v2-id', categoryId: null }],
      }),
    })

    await expect(missingHostnameSetup.adapter.getWebsiteById('opaque:old-v2-id'))
      .rejects.toMatchObject({ code: 'unsupported-message' })
  })

  it('rejects mixed compatible and V2-only target lists rather than returning a partial list', async () => {
    const setup = createSetup({
      initialData: createData({
        targets: [
          {
            id: 'opaque:legacy-id',
            name: 'example.com',
            scope: 'registrable-domain',
            domains: ['example.com'],
            isEnabled: true,
            source: 'manual',
            legacyWebsiteHostname: 'www.example.com',
            createdAt: 1,
            updatedAt: 1,
          },
          {
            id: 'opaque:native-id',
            name: 'native.example',
            scope: 'hostname',
            domains: ['native.example'],
            isEnabled: true,
            source: 'manual',
            createdAt: 1,
            updatedAt: 1,
          },
        ],
        categoryAssignments: [
          { targetId: 'opaque:legacy-id', categoryId: null },
          { targetId: 'opaque:native-id', categoryId: null },
        ],
      }),
    })

    await expect(setup.adapter.getWebsites())
      .rejects.toMatchObject({ code: 'unsupported-message' })
  })

  it('invalidates V1 compatibility metadata when a V2 update changes target identity fields', async () => {
    const setup = createSetup()
    const website = await setup.adapter.addWebsite({ domain: 'www.example.com' })

    await setup.service.updateTarget(website.id, { domains: ['other.example'] })

    expect(setup.getStoredData().targets[0].legacyWebsiteHostname).toBeUndefined()
    await expect(setup.adapter.getWebsiteById(website.id))
      .rejects.toMatchObject({ code: 'unsupported-message' })
  })

  it('does not restore stale V1 hostname metadata after a concurrent target identity change', async () => {
    const setup = createSetup()
    const website = await setup.adapter.addWebsite({ domain: 'www.example.com' })
    const getCurrentTarget = setup.service.getTargetById.bind(setup.service)
    const getTargetById = vi.spyOn(setup.service, 'getTargetById')
    getTargetById.mockImplementationOnce(async (targetId) => {
      const staleResult = await getCurrentTarget(targetId)
      await setup.service.updateTarget(targetId, { domains: ['other.example'] })
      return staleResult
    })

    await expect(setup.adapter.updateWebsite(website.id, {
      categoryId: 'default-gaming',
    })).rejects.toMatchObject({ code: 'unsupported-message' })

    const updatedTarget = setup.getStoredData().targets[0]
    expect(updatedTarget.domains).toEqual(['other.example'])
    expect(updatedTarget.legacyWebsiteHostname).toBeUndefined()
    expect(setup.getStoredData().categoryAssignments[0].categoryId)
      .toBe('default-other')
  })

  it('permanently deletes V1 websites and retires, rather than drops, DNR ownership', async () => {
    const setup = createSetup()
    const website = await setup.adapter.addWebsite({ domain: 'example.com' })
    const registryBefore = setup.getStoredRegistry()

    await setup.adapter.removeWebsite(website.id)

    expect(setup.getStoredData().targets).toEqual([])
    expect(setup.getStoredData().categoryAssignments).toEqual([])
    expect(setup.getStoredData().categories).toEqual(createDefaultCategories(1_700_000_000_000))
    expect(setup.getStoredRegistry().assignments).toEqual([])
    expect(setup.getStoredRegistry().retiredAssignments).toEqual(registryBefore.assignments)
    expect(setup.getStoredRegistry().managedRuleIds).toEqual(registryBefore.managedRuleIds)
    await expect(setup.adapter.getWebsiteById(website.id))
      .rejects.toMatchObject({ code: 'website-not-found' })
  })

  it('keeps V2 soft removal distinct from V1 permanent deletion', async () => {
    const setup = createSetup()
    const website = await setup.adapter.addWebsite({ domain: 'example.com' })
    const registryBefore = setup.getStoredRegistry()

    const result = await setup.service.removeTarget(website.id)

    expect(result.target.isEnabled).toBe(false)
    expect(setup.getStoredData().targets).toHaveLength(1)
    expect(setup.getStoredData().categoryAssignments).toHaveLength(1)
    expect(setup.getStoredRegistry()).toEqual(registryBefore)
  })

  it('recovers a registry write failure before reporting permanent deletion', async () => {
    const setup = createSetup()
    const website = await setup.adapter.addWebsite({ domain: 'example.com' })
    setup.failNextRegistryWrites(1)

    await setup.adapter.removeWebsite(website.id)

    expect(setup.getStoredData().targets).toEqual([])
    expect(setup.getStoredRegistry().retiredAssignments).toHaveLength(2)
    expect(setup.getStoredRegistry().managedRuleIds).toHaveLength(2)
  })

  it('reports failed bookkeeping and reconciles on the next read after repeated failures', async () => {
    const setup = createSetup()
    const website = await setup.adapter.addWebsite({ domain: 'example.com' })
    setup.failNextRegistryWrites(2)

    await expect(setup.adapter.removeWebsite(website.id))
      .rejects.toThrow('registry persistence failed')
    expect(setup.getStoredData().targets).toEqual([])
    expect(setup.getStoredRegistry().assignments).toHaveLength(2)

    await expect(setup.adapter.getWebsiteById(website.id))
      .rejects.toMatchObject({ code: 'website-not-found' })
    expect(setup.getStoredRegistry().assignments).toEqual([])
    expect(setup.getStoredRegistry().retiredAssignments).toHaveLength(2)
    expect(setup.getStoredRegistry().managedRuleIds).toHaveLength(2)
  })

  it('recovers incomplete permanent deletion through a newly created service instance', async () => {
    const setup = createSetup()
    const website = await setup.adapter.addWebsite({ domain: 'example.com' })
    setup.failNextRegistryWrites(2)

    await expect(setup.adapter.removeWebsite(website.id))
      .rejects.toThrow('registry persistence failed')
    expect(setup.getStoredData().targets).toEqual([])
    expect(setup.getStoredRegistry().assignments).toHaveLength(2)

    const restartedService = setup.createRestartedService()
    await expect(restartedService.getTargets()).resolves.toEqual([])

    expect(setup.getStoredRegistry().assignments).toEqual([])
    expect(setup.getStoredRegistry().retiredAssignments).toHaveLength(2)
    expect(setup.getStoredRegistry().managedRuleIds).toHaveLength(2)

    await expect(restartedService.addTarget({
      domains: ['new.example.com'],
      scope: 'hostname',
    })).resolves.toMatchObject({
      target: { domains: ['new.example.com'] },
    })
  })

  it('leaves the website intact when target persistence fails', async () => {
    const setup = createSetup()
    const website = await setup.adapter.addWebsite({ domain: 'example.com' })
    const registryBefore = setup.getStoredRegistry()
    setup.failNextTargetWrites(1)

    await expect(setup.adapter.removeWebsite(website.id))
      .rejects.toThrow('target persistence failed')

    expect(setup.getStoredData().targets).toHaveLength(1)
    expect(setup.getStoredRegistry()).toEqual(registryBefore)
    await expect(setup.adapter.getWebsiteById(website.id)).resolves.toMatchObject({
      id: website.id,
    })
  })
})
