import { describe, expect, it, vi } from 'vitest'
import {
  TargetManagementService,
} from '../src/services/target-management-service.ts'
import {
  createDefaultCategories,
  type TargetManagementData,
} from '../src/types/website-management.ts'
import type { WebsiteManagementRepositoryApi } from '../src/storage/website-management-repository.ts'
import type { DnrOwnershipRegistryRepositoryApi } from '../src/storage/dnr-ownership-registry-repository.ts'

type DnrOwnershipRegistry = {
  schemaVersion: 4
  assignments: Array<{ targetId: string; role: 'main-frame-redirect' | 'other-resource-block'; ruleId: number }>
  retiredAssignments: Array<{ targetId: string; role: 'main-frame-redirect' | 'other-resource-block'; ruleId: number }>
  managedRuleIds: number[]
  lastConfirmedGenerationId: string | null
}

type LegacyWebsiteStorageData = {
  version: 1
  websites: unknown[]
  categories: TargetManagementData['categories']
}

function createTargetData(overrides: Partial<TargetManagementData> = {}): TargetManagementData {
  const categories = createDefaultCategories(1_700_000_000_000)
  return {
    version: 2,
    targets: [],
    categories,
    categoryAssignments: [],
    ...overrides,
  }
}

function createDnrRegistry(initialData?: DnrOwnershipRegistry): {
  registry: DnrOwnershipRegistryRepositoryApi
  getStoredData: () => DnrOwnershipRegistry
} {
  const defaultRegistry: DnrOwnershipRegistry = {
    schemaVersion: 4,
    assignments: [],
    retiredAssignments: [],
    managedRuleIds: [],
    lastConfirmedGenerationId: null,
  }
  let storedData = structuredClone(initialData ?? defaultRegistry)

  const registry: DnrOwnershipRegistryRepositoryApi = {
    load: vi.fn(async () => structuredClone(storedData)),
    save: vi.fn(async (data) => {
      storedData = structuredClone(data)
    }),
  }

  return { registry, getStoredData: () => structuredClone(storedData) }
}

function createRepository(initialData?: TargetManagementData): {
  repository: WebsiteManagementRepositoryApi
  getStoredData: () => TargetManagementData
} {
  let storedData = structuredClone(initialData ?? createTargetData())

  const repository: WebsiteManagementRepositoryApi = {
    initialize: vi.fn(async () => structuredClone(storedData)),
    getData: vi.fn(async () => structuredClone(storedData)),
    saveData: vi.fn(async (data) => {
      if (data.version !== 2) {
        throw new Error('Expected V2 target-management storage data.')
      }
      storedData = structuredClone(data)
    }),
  }

  return { repository, getStoredData: () => structuredClone(storedData) }
}

function createService(initialData?: TargetManagementData, dnrRegistryData?: DnrOwnershipRegistry) {
  const repository = createRepository(initialData)
  const dnr = createDnrRegistry(dnrRegistryData)
  let id = 0
  let timestamp = 1_800_000_000_000
  return {
    repository,
    dnr,
    service: new TargetManagementService(repository.repository, dnr.registry, {
      generateId: () => `target-${++id}`,
      now: () => ++timestamp,
    }),
  }
}

function createDelayedSaveService() {
  const initialData = createTargetData({
    targets: [createTarget('target-a')],
    categoryAssignments: [{ targetId: 'target-a', categoryId: null }],
  })
  const repository = createRepository(initialData)
  const dnr = createDnrRegistry()
  let releaseSave: () => void = () => undefined
  let notifySaveStarted: () => void = () => undefined
  const saveStarted = new Promise<void>((resolve) => {
    notifySaveStarted = resolve
  })
  const saveRelease = new Promise<void>((resolve) => {
    releaseSave = resolve
  })
  let delayedId = 0
  const delayedRepository: WebsiteManagementRepositoryApi = {
    ...repository.repository,
    saveData: vi.fn(async (data) => {
      notifySaveStarted()
      await saveRelease
      await repository.repository.saveData(data)
    }),
  }

  return {
    repository,
    dnr,
    saveStarted,
    releaseSave,
    service: new TargetManagementService(delayedRepository, dnr.registry, {
      generateId: () => `target-delayed-${++delayedId}`,
      now: () => 1_800_000_000_001,
    }),
  }
}

function createTarget(
  id: string,
  overrides: Partial<{
    name: string
    scope: 'hostname' | 'registrable-domain' | 'service'
    domains: string[]
    isEnabled: boolean
    source: 'manual' | 'catalogue'
    catalogueId: string
    createdAt: number
    updatedAt: number
  }> = {},
) {
  return {
    id,
    name: overrides.name ?? 'example.com',
    scope: overrides.scope ?? 'registrable-domain',
    domains: overrides.domains ?? ['example.com'],
    isEnabled: overrides.isEnabled ?? true,
    source: overrides.source ?? 'manual',
    catalogueId: overrides.catalogueId,
    createdAt: overrides.createdAt ?? 1_700_000_000_000,
    updatedAt: overrides.updatedAt ?? 1_700_000_000_000,
  }
}

describe('TargetManagementService', () => {
  it('rejects v1 website storage', async () => {
    const v1Data: LegacyWebsiteStorageData = {
      version: 1,
      websites: [],
      categories: createDefaultCategories(1_700_000_000_000),
    }
    const repository: WebsiteManagementRepositoryApi = {
      initialize: vi.fn(async () => v1Data as unknown as TargetManagementData),
      getData: vi.fn(async () => v1Data as unknown as TargetManagementData),
      saveData: vi.fn(async () => undefined),
    }
    const dnrRegistry: DnrOwnershipRegistryRepositoryApi = {
      load: vi.fn(async () => ({
        schemaVersion: 4,
        assignments: [],
        retiredAssignments: [],
        managedRuleIds: [],
        lastConfirmedGenerationId: null,
      } as DnrOwnershipRegistry)),
      save: vi.fn(async () => undefined),
    }
    const service = new TargetManagementService(repository, dnrRegistry)

    await expect(service.getTargets()).rejects.toMatchObject({
      code: 'unsupported-schema-version',
    })
  })

  it('returns empty array when no targets exist', async () => {
    const { service } = createService()

    await expect(service.getTargets()).resolves.toEqual([])
  })

  it('returns targets with joined category assignments', async () => {
    const initialData = createTargetData({
      targets: [
        createTarget('target-a', { name: 'example.com', isEnabled: true }),
        createTarget('target-b', { name: 'other.com', isEnabled: false }),
      ],
      categoryAssignments: [
        { targetId: 'target-a', categoryId: 'default-gaming' },
        { targetId: 'target-b', categoryId: null },
      ],
    })
    const { service } = createService(initialData)

    const targets = await service.getTargets()

    expect(targets).toHaveLength(2)
    expect(targets[0]).toMatchObject({
      target: expect.objectContaining({ id: 'target-a', name: 'example.com', isEnabled: true }),
      categoryId: 'default-gaming',
    })
    expect(targets[1]).toMatchObject({
      target: expect.objectContaining({ id: 'target-b', name: 'other.com', isEnabled: false }),
      categoryId: null,
    })
  })

  it('gets a target by ID with its category', async () => {
    const initialData = createTargetData({
      targets: [createTarget('target-a', { name: 'example.com' })],
      categoryAssignments: [{ targetId: 'target-a', categoryId: 'default-shopping' }],
    })
    const { service } = createService(initialData)

    const result = await service.getTargetById('target-a')

    expect(result).toMatchObject({
      target: expect.objectContaining({ id: 'target-a', name: 'example.com' }),
      categoryId: 'default-shopping',
    })
  })

  it('throws target-not-found for missing target', async () => {
    const { service } = createService()

    await expect(service.getTargetById('missing')).rejects.toMatchObject({
      code: 'target-not-found',
    })
  })

  it('throws invalid-target-id for empty or whitespace target ID', async () => {
    const { service } = createService()

    await expect(service.getTargetById('')).rejects.toMatchObject({ code: 'invalid-target-id' })
    await expect(service.getTargetById('   ')).rejects.toMatchObject({ code: 'invalid-target-id' })
  })

  it('assigns a category to a target', async () => {
    const initialData = createTargetData({
      targets: [createTarget('target-a', { name: 'example.com' })],
      categoryAssignments: [{ targetId: 'target-a', categoryId: null }],
    })
    const { service, repository: { getStoredData } } = createService(initialData)

    const result = await service.assignCategory('target-a', 'default-gaming')

    expect(result).toMatchObject({
      target: expect.objectContaining({ id: 'target-a' }),
      categoryId: 'default-gaming',
    })
    expect(getStoredData().categoryAssignments).toEqual([
      { targetId: 'target-a', categoryId: 'default-gaming' },
    ])
  })

  it('clears a category assignment', async () => {
    const initialData = createTargetData({
      targets: [createTarget('target-a', { name: 'example.com' })],
      categoryAssignments: [{ targetId: 'target-a', categoryId: 'default-gaming' }],
    })
    const { service, repository: { getStoredData } } = createService(initialData)

    const result = await service.assignCategory('target-a', null)

    expect(result.categoryId).toBeNull()
    expect(getStoredData().categoryAssignments).toEqual([
      { targetId: 'target-a', categoryId: null },
    ])
  })

  it('throws category-not-found for invalid category ID', async () => {
    const initialData = createTargetData({
      targets: [createTarget('target-a')],
      categoryAssignments: [{ targetId: 'target-a', categoryId: null }],
    })
    const { service } = createService(initialData)

    await expect(service.assignCategory('target-a', 'missing-category')).rejects.toMatchObject({
      code: 'category-not-found',
    })
  })

  it('throws invalid-category-id for empty or whitespace category ID', async () => {
    const initialData = createTargetData({
      targets: [createTarget('target-a')],
      categoryAssignments: [{ targetId: 'target-a', categoryId: null }],
    })
    const { service } = createService(initialData)

    await expect(service.assignCategory('target-a', '')).rejects.toMatchObject({
      code: 'invalid-category-id',
    })
    await expect(service.assignCategory('target-a', '   ')).rejects.toMatchObject({
      code: 'invalid-category-id',
    })
  })

  it('throws target-not-found when assigning to missing target', async () => {
    const { service } = createService()

    await expect(service.assignCategory('missing', 'default-gaming')).rejects.toMatchObject({
      code: 'target-not-found',
    })
  })

  it('throws invalid-storage-data when target missing category assignment', async () => {
    const initialData = createTargetData({
      targets: [createTarget('target-a')],
      categoryAssignments: [],
    })
    const { service } = createService(initialData)

    await expect(service.assignCategory('target-a', 'default-gaming')).rejects.toMatchObject({
      code: 'invalid-storage-data',
    })
  })

  it('serializes concurrent category assignments', async () => {
    const initialData = createTargetData({
      targets: [
        createTarget('target-a'),
        createTarget('target-b'),
      ],
      categoryAssignments: [
        { targetId: 'target-a', categoryId: null },
        { targetId: 'target-b', categoryId: null },
      ],
    })
    const { service, repository: { getStoredData } } = createService(initialData)

    await Promise.all([
      service.assignCategory('target-a', 'default-gaming'),
      service.assignCategory('target-b', 'default-shopping'),
    ])

    const assignments = getStoredData().categoryAssignments
    expect(assignments.find((a) => a.targetId === 'target-a')?.categoryId).toBe('default-gaming')
    expect(assignments.find((a) => a.targetId === 'target-b')?.categoryId).toBe('default-shopping')
  })

  it('waits for pending mutation before reading', async () => {
    const { service, repository: { getStoredData }, saveStarted, releaseSave } = createDelayedSaveService()
    const assignPromise = service.assignCategory('target-a', 'default-gaming')
    await saveStarted

    let readCompleted = false
    const readPromise = service.getTargets().then((targets) => {
      readCompleted = true
      return targets
    })
    await Promise.resolve()
    expect(readCompleted).toBe(false)

    releaseSave()
    await expect(readPromise).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ target: expect.objectContaining({ id: 'target-a' }) }),
      ]),
    )
    await assignPromise
    expect(getStoredData().categoryAssignments).toEqual([
      { targetId: 'target-a', categoryId: 'default-gaming' },
    ])
  })

  it('continues processing mutations after a failed mutation', async () => {
    const initialData = createTargetData({
      targets: [createTarget('target-a')],
      categoryAssignments: [{ targetId: 'target-a', categoryId: null }],
    })
    const { service, repository: { getStoredData } } = createService(initialData)

    await expect(service.assignCategory('missing', 'default-gaming')).rejects.toMatchObject({
      code: 'target-not-found',
    })

    const result = await service.assignCategory('target-a', 'default-gaming')

    expect(result.categoryId).toBe('default-gaming')
    expect(getStoredData().categoryAssignments).toEqual([
      { targetId: 'target-a', categoryId: 'default-gaming' },
    ])
  })

  it('recovers after a target repository read failure before a mutation', async () => {
    const repoSetup = createRepository()
    const originalInitialize = repoSetup.repository.initialize.bind(repoSetup.repository)
    let failOnce = true
    const initialize = vi.fn(async () => {
      if (failOnce) {
        failOnce = false
        throw new Error('target repository read failed')
      }
      return originalInitialize()
    })
    const repository: WebsiteManagementRepositoryApi = {
      ...repoSetup.repository,
      initialize,
    }
    const saveData = vi.spyOn(repoSetup.repository, 'saveData')
    const dnrSetup = createDnrRegistry()
    const service = new TargetManagementService(repository, dnrSetup.registry)

    await expect(service.addTarget({ domains: ['read-failure.com'] })).rejects.toThrow('target repository read failed')
    expect(saveData).not.toHaveBeenCalled()
    expect(dnrSetup.registry.save).not.toHaveBeenCalled()

    await service.addTarget({ domains: ['recovered.com'] })
    await expect(service.getTargets()).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ target: expect.objectContaining({ domains: ['recovered.com'] }) }),
      ]),
    )
    expect(initialize).toHaveBeenCalledTimes(3)
  })

  it('returns cloned objects that cannot mutate repository data', async () => {
    const initialData = createTargetData({
      targets: [createTarget('target-a')],
      categoryAssignments: [{ targetId: 'target-a', categoryId: null }],
    })
    const repoSetup = createRepository(initialData)
    const dnrSetup = createDnrRegistry()
    const service = new TargetManagementService(repoSetup.repository, dnrSetup.registry)

    const targets = await service.getTargets()
    Object.assign(targets[0].target, { name: 'changed.com' })
    Object.assign(targets[0], { categoryId: 'default-gaming' })

    const fresh = await service.getTargetById('target-a')
    expect(fresh.target.name).toBe('example.com')
    expect(fresh.categoryId).toBeNull()
    expect(repoSetup.getStoredData().targets[0].name).toBe('example.com')
    expect(repoSetup.getStoredData().categoryAssignments[0].categoryId).toBeNull()
  })

  it('does not mutate input parameters', async () => {
    const initialData = createTargetData({
      targets: [createTarget('target-a')],
      categoryAssignments: [{ targetId: 'target-a', categoryId: null }],
    })
    const repoSetup = createRepository(initialData)
    const dnrSetup = createDnrRegistry()
    const service = new TargetManagementService(repoSetup.repository, dnrSetup.registry)

    const targetId = 'target-a'
    const categoryId = 'default-gaming'
    await service.assignCategory(targetId, categoryId)

    expect(targetId).toBe('target-a')
    expect(categoryId).toBe('default-gaming')
  })

  describe('updateTarget()', () => {
    it('updates the name and trims surrounding whitespace', async () => {
      const initialData = createTargetData({
        targets: [createTarget('target-a')],
        categoryAssignments: [{ targetId: 'target-a', categoryId: null }],
      })
      const { service } = createService(initialData)

      const result = await service.updateTarget('target-a', { name: '  New name  ' })

      expect(result.target.name).toBe('New name')
    })

    it('updates domains and scope after normalization', async () => {
      const initialData = createTargetData({
        targets: [createTarget('target-a')],
        categoryAssignments: [{ targetId: 'target-a', categoryId: null }],
      })
      const { service } = createService(initialData)

      const result = await service.updateTarget('target-a', {
        domains: ['https://www.NewExample.com/path'],
        scope: 'hostname',
      })

      expect(result.target.scope).toBe('hostname')
      expect(result.target.domains).toEqual(['www.newexample.com'])
    })

    it('updates or clears category assignment atomically with the target', async () => {
      const initialData = createTargetData({
        targets: [createTarget('target-a')],
        categoryAssignments: [{ targetId: 'target-a', categoryId: null }],
      })
      const repositorySetup = createRepository(initialData)
      const saveData = vi.spyOn(repositorySetup.repository, 'saveData')
      const dnrSetup = createDnrRegistry()
      const service = new TargetManagementService(repositorySetup.repository, dnrSetup.registry)

      const assigned = await service.updateTarget('target-a', {
        name: 'Updated',
        categoryId: 'default-gaming',
      })
      expect(assigned.categoryId).toBe('default-gaming')
      expect(saveData).toHaveBeenCalledTimes(1)
      expect(repositorySetup.getStoredData()).toMatchObject({
        targets: [expect.objectContaining({ id: 'target-a', name: 'Updated' })],
        categoryAssignments: [{ targetId: 'target-a', categoryId: 'default-gaming' }],
      })

      const cleared = await service.updateTarget('target-a', { categoryId: null })
      expect(cleared.categoryId).toBeNull()
      expect(saveData).toHaveBeenCalledTimes(2)
    })

    it('preserves omitted fields including catalogue metadata', async () => {
      const initialData = createTargetData({
        targets: [createTarget('target-a', {
          name: 'Original',
          scope: 'hostname',
          domains: ['www.example.com'],
          source: 'catalogue',
          catalogueId: 'catalogue-a',
        })],
        categoryAssignments: [{ targetId: 'target-a', categoryId: 'default-shopping' }],
      })
      const { service } = createService(initialData)

      const result = await service.updateTarget('target-a', { name: 'Renamed' })

      expect(result).toMatchObject({
        target: {
          name: 'Renamed',
          scope: 'hostname',
          domains: ['www.example.com'],
          source: 'catalogue',
          catalogueId: 'catalogue-a',
        },
        categoryId: 'default-shopping',
      })
    })

    it('updates source and catalogue ID while preserving omitted metadata', async () => {
      const initialData = createTargetData({
        targets: [createTarget('target-a')],
        categoryAssignments: [{ targetId: 'target-a', categoryId: null }],
      })
      const { service } = createService(initialData)

      const result = await service.updateTarget('target-a', {
        source: 'catalogue',
        catalogueId: 'catalogue-b',
      })

      expect(result.target.source).toBe('catalogue')
      expect(result.target.catalogueId).toBe('catalogue-b')
    })

    it('rejects malformed input and invalid updates without modifying storage', async () => {
      const initialData = createTargetData({
        targets: [createTarget('target-a')],
        categoryAssignments: [{ targetId: 'target-a', categoryId: null }],
      })
      const { service, repository: { getStoredData }, dnr: { getStoredData: getDnrData } } = createService(initialData)
      const originalData = getStoredData()
      const invalidInputs: unknown[] = [null, undefined, [], 'invalid']

      for (const input of invalidInputs) {
        await expect(service.updateTarget('target-a', input as never)).rejects.toMatchObject({ code: 'invalid-target' })
      }
      const invalidUpdates: unknown[] = [
        { name: '' }, { name: '   ' }, { name: 7 }, { name: null },
        { domains: [] }, { domains: ['not a domain'] }, { domains: ['a.com', 'b.com'] },
        { scope: 'unsupported' }, { scope: undefined },
        { categoryId: 'missing' }, { categoryId: undefined },
        { source: 'unsupported' }, { source: null }, { source: undefined },
        { source: 'catalogue' }, { source: 'catalogue', catalogueId: '' },
        { catalogueId: '   ' }, { catalogueId: null },
      ]
      for (const update of invalidUpdates) {
        await expect(service.updateTarget('target-a', update as never)).rejects.toBeInstanceOf(Error)
      }

      expect(getStoredData()).toEqual(originalData)
      expect(getDnrData().assignments).toEqual([])
      expect(getDnrData().managedRuleIds).toEqual([])
    })

    it('rejects duplicates against other targets but permits retaining its own domains', async () => {
      const initialData = createTargetData({
        targets: [
          createTarget('target-a'),
          createTarget('target-b', { domains: ['other.com'] }),
        ],
        categoryAssignments: [
          { targetId: 'target-a', categoryId: null },
          { targetId: 'target-b', categoryId: null },
        ],
      })
      const { service, repository: { getStoredData } } = createService(initialData)

      await expect(service.updateTarget('target-a', { domains: ['other.com'] })).rejects.toMatchObject({
        code: 'duplicate-target',
      })
      const result = await service.updateTarget('target-a', { domains: ['example.com'] })
      expect(result.target.domains).toEqual(['example.com'])
      expect(getStoredData().targets).toHaveLength(2)
    })

    it('rejects an update that introduces an equal-specificity overlap without writing storage', async () => {
      const initialData = createTargetData({
        targets: [
          createTarget('target-a', { scope: 'service', domains: ['old.example.net'] }),
          createTarget('target-b', { scope: 'service', domains: ['api.example.com'] }),
        ],
        categoryAssignments: [
          { targetId: 'target-a', categoryId: null },
          { targetId: 'target-b', categoryId: null },
        ],
      })
      const repositorySetup = createRepository(initialData)
      const saveData = vi.spyOn(repositorySetup.repository, 'saveData')
      const dnrSetup = createDnrRegistry()
      const dnrSave = vi.spyOn(dnrSetup.registry, 'save')
      const service = new TargetManagementService(repositorySetup.repository, dnrSetup.registry)

      await expect(service.updateTarget('target-a', {
        scope: 'service',
        domains: ['api.example.com'],
      })).rejects.toMatchObject({ code: 'duplicate-target' })

      expect(saveData).not.toHaveBeenCalled()
      expect(repositorySetup.getStoredData()).toEqual(initialData)
      expect(dnrSave).not.toHaveBeenCalled()
    })

    it('excludes the target being updated and preserves an unchanged existing conflict', async () => {
      const initialData = createTargetData({
        targets: [createTarget('target-a', { scope: 'service', domains: ['api.example.com'] })],
        categoryAssignments: [{ targetId: 'target-a', categoryId: null }],
      })
      const { service } = createService(initialData)

      await expect(service.updateTarget('target-a', { name: 'Renamed' })).resolves.toMatchObject({
        target: { name: 'Renamed', domains: ['api.example.com'] },
      })
    })

    it('allows broader and more-specific overlaps during update', async () => {
      const initialData = createTargetData({
        targets: [
          createTarget('target-a', { scope: 'service', domains: ['old.example.net'] }),
          createTarget('target-b', { scope: 'service', domains: ['api.example.com'] }),
        ],
        categoryAssignments: [
          { targetId: 'target-a', categoryId: null },
          { targetId: 'target-b', categoryId: null },
        ],
      })
      const { service } = createService(initialData)

      const moreSpecific = await service.updateTarget('target-a', {
        scope: 'service',
        domains: ['v2.api.example.com'],
      })
      const broader = await service.updateTarget('target-a', {
        scope: 'registrable-domain',
        domains: ['example.com'],
      })

      expect(moreSpecific.target.domains).toEqual(['v2.api.example.com'])
      expect(broader.target.domains).toEqual(['example.com'])
    })

    it('does not let an existing conflict block an unrelated update', async () => {
      const initialData = createTargetData({
        targets: [
          createTarget('conflict-a', { scope: 'service', domains: ['app.example.com'] }),
          createTarget('conflict-b', { scope: 'service', domains: ['app.example.com'] }),
          createTarget('unrelated', { scope: 'hostname', domains: ['other.example.net'] }),
        ],
        categoryAssignments: [
          { targetId: 'conflict-a', categoryId: null },
          { targetId: 'conflict-b', categoryId: null },
          { targetId: 'unrelated', categoryId: null },
        ],
      })
      const { service } = createService(initialData)

      await expect(service.updateTarget('unrelated', { name: 'Still unrelated' })).resolves.toMatchObject({
        target: { name: 'Still unrelated' },
      })
    })

    it('returns a clone and serializes concurrent updates', async () => {
      const initialData = createTargetData({
        targets: [createTarget('target-a')],
        categoryAssignments: [{ targetId: 'target-a', categoryId: null }],
      })
      const { service, repository: { getStoredData } } = createService(initialData)

      const [renamed, categorized] = await Promise.all([
        service.updateTarget('target-a', { name: 'Concurrent name' }),
        service.updateTarget('target-a', { categoryId: 'default-gaming' }),
      ])
      Object.assign(renamed.target, { name: 'mutated' })
      expect(categorized.target.name).toBe('Concurrent name')
      const stored = getStoredData()
      expect(stored.targets[0].name).toBe('Concurrent name')
      expect(stored.categoryAssignments[0].categoryId).toBe('default-gaming')
    })

    it('continues the mutation queue after an invalid update and makes reads wait', async () => {
      const { service, repository: { getStoredData }, saveStarted, releaseSave } = createDelayedSaveService()
      await expect(service.updateTarget('target-a', { name: '' })).rejects.toMatchObject({ code: 'invalid-target' })

      const updatePromise = service.updateTarget('target-a', { name: 'Delayed update' })
      await saveStarted
      let readCompleted = false
      const readPromise = service.getTargetById('target-a').then((target) => {
        readCompleted = true
        return target
      })
      await Promise.resolve()
      expect(readCompleted).toBe(false)

      releaseSave()
      await expect(readPromise).resolves.toMatchObject({ target: { name: 'Delayed update' } })
      await updatePromise
      expect(getStoredData().targets[0].name).toBe('Delayed update')
    })

    it('propagates a target save failure and recovers for a later mutation and read', async () => {
      const initialData = createTargetData({
        targets: [createTarget('target-a')],
        categoryAssignments: [{ targetId: 'target-a', categoryId: null }],
      })
      const repoSetup = createRepository(initialData)
      let failOnce = true
      const saveData = vi.fn(async (data: TargetManagementData) => {
        await repoSetup.repository.saveData(data)
        if (failOnce) {
          failOnce = false
          // Commit, then reject to model an ambiguous storage-write outcome.
          throw new Error('update storage write failed')
        }
      })
      const repository: WebsiteManagementRepositoryApi = {
        ...repoSetup.repository,
        saveData,
      }
      const dnrSetup = createDnrRegistry()
      const service = new TargetManagementService(repository, dnrSetup.registry)

      await expect(service.updateTarget('target-a', { name: 'Failed name' })).rejects.toThrow('update storage write failed')
      expect(repoSetup.getStoredData().targets[0].name).toBe('Failed name')

      await service.updateTarget('target-a', { name: 'Recovered name' })
      await expect(service.getTargetById('target-a')).resolves.toMatchObject({
        target: { name: 'Recovered name' },
      })
      expect(saveData).toHaveBeenCalledTimes(2)
    })
  })

  describe('setTargetEnabled()', () => {
    it('enables and disables a target while preserving unrelated fields and DNR ownership', async () => {
      const initialData = createTargetData({
        targets: [createTarget('target-a', {
          name: 'Original',
          isEnabled: false,
          scope: 'hostname',
          domains: ['www.example.com'],
          source: 'catalogue',
          catalogueId: 'catalogue-a',
        })],
        categoryAssignments: [{ targetId: 'target-a', categoryId: 'default-shopping' }],
      })
      const dnrRegistry: DnrOwnershipRegistry = {
        schemaVersion: 4,
        assignments: [
          { targetId: 'target-a', role: 'main-frame-redirect', ruleId: 150_000 },
          { targetId: 'target-a', role: 'other-resource-block', ruleId: 150_001 },
        ],
        retiredAssignments: [],
        managedRuleIds: [149_999, 150_000, 150_001],
        lastConfirmedGenerationId: 'generation-a',
      }
      const { service, repository: { getStoredData }, dnr: { getStoredData: getDnrData } } = createService(initialData, dnrRegistry)
      const beforeDnr = getDnrData()

      const enabled = await service.setTargetEnabled('target-a', true)
      expect(enabled.target.isEnabled).toBe(true)
      const disabled = await service.setTargetEnabled('target-a', false)
      expect(disabled.target.isEnabled).toBe(false)
      expect(disabled.categoryId).toBe('default-shopping')
      expect(getStoredData().targets[0]).toMatchObject({
        id: 'target-a', name: 'Original', scope: 'hostname', domains: ['www.example.com'],
        source: 'catalogue', catalogueId: 'catalogue-a', isEnabled: false,
      })
      expect(getDnrData()).toEqual(beforeDnr)
    })

    it('rejects enabling a disabled target when it creates an equal-specificity conflict', async () => {
      const initialData = createTargetData({
        targets: [
          createTarget('enabled', { scope: 'service', domains: ['app.example.com'] }),
          createTarget('disabled', { scope: 'service', domains: ['app.example.com'], isEnabled: false }),
        ],
        categoryAssignments: [
          { targetId: 'enabled', categoryId: null },
          { targetId: 'disabled', categoryId: null },
        ],
      })
      const repositorySetup = createRepository(initialData)
      const saveData = vi.spyOn(repositorySetup.repository, 'saveData')
      const dnrSetup = createDnrRegistry()
      const dnrSave = vi.spyOn(dnrSetup.registry, 'save')
      const service = new TargetManagementService(repositorySetup.repository, dnrSetup.registry)

      await expect(service.setTargetEnabled('disabled', true)).rejects.toMatchObject({
        code: 'duplicate-target',
      })

      expect(saveData).not.toHaveBeenCalled()
      expect(repositorySetup.getStoredData()).toEqual(initialData)
      expect(dnrSave).not.toHaveBeenCalled()
    })

    it('allows disabling a target that is already part of a stored conflict', async () => {
      const initialData = createTargetData({
        targets: [
          createTarget('conflict-a', { scope: 'service', domains: ['app.example.com'] }),
          createTarget('conflict-b', { scope: 'service', domains: ['app.example.com'] }),
        ],
        categoryAssignments: [
          { targetId: 'conflict-a', categoryId: null },
          { targetId: 'conflict-b', categoryId: null },
        ],
      })
      const { service, repository: { getStoredData } } = createService(initialData)

      await expect(service.setTargetEnabled('conflict-a', false)).resolves.toMatchObject({
        target: { isEnabled: false },
      })
      expect(getStoredData().targets.find(({ id }) => id === 'conflict-b')?.isEnabled).toBe(true)
    })

    it('rejects invalid IDs, non-boolean values, and missing targets without writes', async () => {
      const initialData = createTargetData({
        targets: [createTarget('target-a')],
        categoryAssignments: [{ targetId: 'target-a', categoryId: null }],
      })
      const repositorySetup = createRepository(initialData)
      const saveData = vi.spyOn(repositorySetup.repository, 'saveData')
      const dnrSetup = createDnrRegistry()
      const service = new TargetManagementService(repositorySetup.repository, dnrSetup.registry)

      await expect(service.setTargetEnabled('', true)).rejects.toMatchObject({ code: 'invalid-target-id' })
      await expect(service.setTargetEnabled('missing', true)).rejects.toMatchObject({ code: 'target-not-found' })
      for (const value of [undefined, null, 1, 'true']) {
        await expect(service.setTargetEnabled('target-a', value as never)).rejects.toMatchObject({ code: 'invalid-target' })
      }

      expect(saveData).not.toHaveBeenCalled()
      expect(repositorySetup.getStoredData()).toEqual(initialData)
      expect(dnrSetup.getStoredData().assignments).toEqual([])
    })

    it('serializes concurrent enable and disable operations', async () => {
      const initialData = createTargetData({
        targets: [createTarget('target-a', { isEnabled: false })],
        categoryAssignments: [{ targetId: 'target-a', categoryId: null }],
      })
      const { service, repository: { getStoredData } } = createService(initialData)

      await Promise.all([
        service.setTargetEnabled('target-a', true),
        service.setTargetEnabled('target-a', false),
      ])

      expect(getStoredData().targets[0].isEnabled).toBe(false)
    })

    it('continues the mutation queue after an invalid enable operation', async () => {
      const initialData = createTargetData({
        targets: [createTarget('target-a', { isEnabled: false })],
        categoryAssignments: [{ targetId: 'target-a', categoryId: null }],
      })
      const { service, repository: { getStoredData } } = createService(initialData)

      await expect(service.setTargetEnabled('target-a', 'true' as never)).rejects.toMatchObject({ code: 'invalid-target' })
      await service.setTargetEnabled('target-a', true)

      expect(getStoredData().targets[0].isEnabled).toBe(true)
    })

    it('propagates a target save rejection and recovers for a later mutation and read', async () => {
      const initialData = createTargetData({
        targets: [createTarget('target-a', { isEnabled: false })],
        categoryAssignments: [{ targetId: 'target-a', categoryId: null }],
      })
      const repoSetup = createRepository(initialData)
      let failOnce = true
      const saveData = vi.fn(async (data: TargetManagementData) => {
        await repoSetup.repository.saveData(data)
        if (failOnce) {
          failOnce = false
          // Commit, then reject to model an ambiguous storage-write outcome.
          throw new Error('enable storage write failed')
        }
      })
      const repository: WebsiteManagementRepositoryApi = {
        ...repoSetup.repository,
        saveData,
      }
      const dnrSetup = createDnrRegistry()
      const service = new TargetManagementService(repository, dnrSetup.registry)

      await expect(service.setTargetEnabled('target-a', true)).rejects.toThrow('enable storage write failed')
      expect(repoSetup.getStoredData().targets[0].isEnabled).toBe(true)

      await service.updateTarget('target-a', { name: 'Recovered target' })
      await expect(service.getTargetById('target-a')).resolves.toMatchObject({
        target: { name: 'Recovered target', isEnabled: true },
      })
      expect(saveData).toHaveBeenCalledTimes(2)
    })

    it('continues later queued mutations after one write fails', async () => {
      const initialData = createTargetData({
        targets: [createTarget('target-a', { isEnabled: true })],
        categoryAssignments: [{ targetId: 'target-a', categoryId: null }],
      })
      const repoSetup = createRepository(initialData)
      let saveNumber = 0
      const attemptedNames: string[] = []
      const saveData = vi.fn(async (data: TargetManagementData) => {
        saveNumber += 1
        attemptedNames.push(data.targets[0].name)
        await repoSetup.repository.saveData(data)
        if (saveNumber === 2) {
          // The write commits before the mock reports failure.
          throw new Error('middle mutation write failed')
        }
      })
      const repository: WebsiteManagementRepositoryApi = {
        ...repoSetup.repository,
        saveData,
      }
      const dnrSetup = createDnrRegistry()
      const service = new TargetManagementService(repository, dnrSetup.registry)

      const outcomes = await Promise.allSettled([
        service.updateTarget('target-a', { name: 'First mutation' }),
        service.setTargetEnabled('target-a', false),
        service.updateTarget('target-a', { name: 'Last mutation' }),
      ])

      expect(outcomes.map((outcome) => outcome.status)).toEqual(['fulfilled', 'rejected', 'fulfilled'])
      expect(attemptedNames).toEqual(['First mutation', 'First mutation', 'Last mutation'])
      expect(saveData).toHaveBeenCalledTimes(3)
      expect(repoSetup.getStoredData().targets[0]).toMatchObject({
        name: 'Last mutation',
        isEnabled: false,
      })
    })
  })

  describe('removeTarget()', () => {
    it('soft-removes an enabled target while preserving its ID, category, and DNR metadata', async () => {
      const originalTarget = createTarget('target-a', {
        name: 'Original target',
        isEnabled: true,
        scope: 'hostname',
        domains: ['www.example.com'],
        source: 'catalogue',
        catalogueId: 'catalogue-a',
      })
      const initialData = createTargetData({
        targets: [originalTarget],
        categoryAssignments: [{ targetId: 'target-a', categoryId: 'default-shopping' }],
      })
      const registry: DnrOwnershipRegistry = {
        schemaVersion: 4,
        assignments: [
          { targetId: 'target-a', role: 'main-frame-redirect', ruleId: 150_000 },
          { targetId: 'target-a', role: 'other-resource-block', ruleId: 150_001 },
        ],
        retiredAssignments: [],
        managedRuleIds: [149_999, 150_000, 150_001],
        lastConfirmedGenerationId: 'generation-a',
      }
      const repositorySetup = createRepository(initialData)
      const saveData = vi.spyOn(repositorySetup.repository, 'saveData')
      const dnrSetup = createDnrRegistry(registry)
      const dnrLoad = vi.spyOn(dnrSetup.registry, 'load')
      const dnrSave = vi.spyOn(dnrSetup.registry, 'save')
      const service = new TargetManagementService(repositorySetup.repository, dnrSetup.registry, {
        now: () => 1_800_000_000_001,
      })
      const beforeDnr = dnrSetup.getStoredData()

      const result = await service.removeTarget('target-a')

      expect(result.target).toMatchObject({
        id: 'target-a',
        name: 'Original target',
        isEnabled: false,
        scope: 'hostname',
        domains: ['www.example.com'],
        source: 'catalogue',
        catalogueId: 'catalogue-a',
      })
      expect(result.categoryId).toBe('default-shopping')
      expect(repositorySetup.getStoredData().targets).toHaveLength(1)
      expect(repositorySetup.getStoredData().targets[0].id).toBe('target-a')
      expect(repositorySetup.getStoredData().categoryAssignments).toEqual([
        { targetId: 'target-a', categoryId: 'default-shopping' },
      ])
      expect(saveData).toHaveBeenCalledTimes(1)
      expect(dnrLoad).not.toHaveBeenCalled()
      expect(dnrSave).not.toHaveBeenCalled()
      expect(dnrSetup.getStoredData()).toEqual(beforeDnr)
    })

    it('repeatedly removes an already-disabled target and updates updatedAt each time', async () => {
      const initialData = createTargetData({
        targets: [createTarget('target-a', { isEnabled: false })],
        categoryAssignments: [{ targetId: 'target-a', categoryId: null }],
      })
      const { service, repository: { getStoredData } } = createService(initialData)
      const previousUpdatedAt = initialData.targets[0].updatedAt

      const first = await service.removeTarget('target-a')
      const second = await service.removeTarget('target-a')

      expect(first.target.isEnabled).toBe(false)
      expect(second.target.isEnabled).toBe(false)
      expect(first.target.updatedAt).toBeGreaterThan(previousUpdatedAt)
      expect(second.target.updatedAt).toBe(first.target.updatedAt + 1)
      expect(getStoredData().targets).toHaveLength(1)
    })

    it('rejects an invalid ID without storage writes', async () => {
      const initialData = createTargetData({
        targets: [createTarget('target-a')],
        categoryAssignments: [{ targetId: 'target-a', categoryId: null }],
      })
      const repositorySetup = createRepository(initialData)
      const saveData = vi.spyOn(repositorySetup.repository, 'saveData')
      const dnrSetup = createDnrRegistry()
      const dnrLoad = vi.spyOn(dnrSetup.registry, 'load')
      const dnrSave = vi.spyOn(dnrSetup.registry, 'save')
      const service = new TargetManagementService(repositorySetup.repository, dnrSetup.registry)

      await expect(service.removeTarget('   ')).rejects.toMatchObject({ code: 'invalid-target-id' })

      expect(saveData).not.toHaveBeenCalled()
      expect(repositorySetup.getStoredData()).toEqual(initialData)
      expect(dnrLoad).not.toHaveBeenCalled()
      expect(dnrSave).not.toHaveBeenCalled()
    })

    it('rejects a missing target without storage writes', async () => {
      const repositorySetup = createRepository()
      const saveData = vi.spyOn(repositorySetup.repository, 'saveData')
      const dnrSetup = createDnrRegistry()
      const dnrLoad = vi.spyOn(dnrSetup.registry, 'load')
      const dnrSave = vi.spyOn(dnrSetup.registry, 'save')
      const service = new TargetManagementService(repositorySetup.repository, dnrSetup.registry)
      const initialData = repositorySetup.getStoredData()

      await expect(service.removeTarget('missing')).rejects.toMatchObject({ code: 'target-not-found' })

      expect(saveData).not.toHaveBeenCalled()
      expect(repositorySetup.getStoredData()).toEqual(initialData)
      expect(dnrLoad).not.toHaveBeenCalled()
      expect(dnrSave).not.toHaveBeenCalled()
    })

    it('serializes removal with concurrent mutations', async () => {
      const initialData = createTargetData({
        targets: [createTarget('target-a', { isEnabled: true })],
        categoryAssignments: [{ targetId: 'target-a', categoryId: null }],
      })
      const { service, repository: { getStoredData } } = createService(initialData)

      const [removed] = await Promise.all([
        service.removeTarget('target-a'),
        service.setTargetEnabled('target-a', true),
      ])

      expect(removed.target.isEnabled).toBe(false)
      expect(getStoredData().targets[0].isEnabled).toBe(true)
    })

    it('continues the mutation queue after a failed removal', async () => {
      const initialData = createTargetData({
        targets: [createTarget('target-a', { isEnabled: true })],
        categoryAssignments: [{ targetId: 'target-a', categoryId: null }],
      })
      const { service, repository: { getStoredData } } = createService(initialData)

      await expect(service.removeTarget('missing')).rejects.toMatchObject({ code: 'target-not-found' })
      const result = await service.removeTarget('target-a')

      expect(result.target.isEnabled).toBe(false)
      expect(getStoredData().targets[0].isEnabled).toBe(false)
    })

    it('propagates a target save rejection and recovers for a later mutation and read', async () => {
      const initialData = createTargetData({
        targets: [createTarget('target-a', { isEnabled: true })],
        categoryAssignments: [{ targetId: 'target-a', categoryId: null }],
      })
      const repoSetup = createRepository(initialData)
      let failOnce = true
      const saveData = vi.fn(async (data: TargetManagementData) => {
        await repoSetup.repository.saveData(data)
        if (failOnce) {
          failOnce = false
          // Commit, then reject to model an ambiguous storage-write outcome.
          throw new Error('removal storage write failed')
        }
      })
      const repository: WebsiteManagementRepositoryApi = {
        ...repoSetup.repository,
        saveData,
      }
      const dnrSetup = createDnrRegistry()
      const service = new TargetManagementService(repository, dnrSetup.registry)

      await expect(service.removeTarget('target-a')).rejects.toThrow('removal storage write failed')
      expect(repoSetup.getStoredData().targets[0].isEnabled).toBe(false)

      await service.setTargetEnabled('target-a', true)
      await expect(service.getTargetById('target-a')).resolves.toMatchObject({
        target: { id: 'target-a', isEnabled: true },
      })
      expect(saveData).toHaveBeenCalledTimes(2)
    })

    it('makes reads wait for a pending removal', async () => {
      const { service, repository: { getStoredData }, saveStarted, releaseSave } = createDelayedSaveService()

      const removePromise = service.removeTarget('target-a')
      await saveStarted
      let readCompleted = false
      const readPromise = service.getTargetById('target-a').then((target) => {
        readCompleted = true
        return target
      })
      await Promise.resolve()
      expect(readCompleted).toBe(false)

      releaseSave()
      await expect(readPromise).resolves.toMatchObject({
        target: { id: 'target-a', isEnabled: false },
      })
      await removePromise
      expect(getStoredData().targets[0].isEnabled).toBe(false)
    })
  })

  // ===== addTarget tests =====

  describe('addTarget()', () => {
    it('rejects malformed top-level inputs without modifying target or DNR storage', async () => {
      const { service, repository: { getStoredData }, dnr: { getStoredData: getDnrData } } = createService()
      const invalidInputs: unknown[] = [null, undefined, [], 'example.com', 7]

      for (const input of invalidInputs) {
        await expect(service.addTarget(input as never)).rejects.toMatchObject({
          name: 'TargetManagementServiceError',
          code: 'invalid-target',
        })
      }

      expect(getStoredData().targets).toEqual([])
      expect(getDnrData()).toEqual({
        schemaVersion: 4,
        assignments: [],
        retiredAssignments: [],
        managedRuleIds: [],
        lastConfirmedGenerationId: null,
      })
    })

    it('creates a valid registrable-domain target with default scope', async () => {
      const { service, repository: { getStoredData }, dnr: { getStoredData: getDnrData } } = createService()

      const result = await service.addTarget({ domains: ['example.com'] })

      expect(result.target).toMatchObject({
        id: expect.any(String),
        name: 'example.com',
        scope: 'registrable-domain',
        domains: ['example.com'],
        isEnabled: true,
        source: 'manual',
      })
      expect(result.categoryId).toBeNull()
      expect(getStoredData().targets).toHaveLength(1)
      expect(getDnrData().assignments).toHaveLength(2)
      expect(getDnrData().assignments[0].targetId).toBe(result.target.id)
    })

    it('uses the default target name when name is omitted', async () => {
      const { service } = createService()

      const result = await service.addTarget({ domains: ['example.com'] })

      expect(result.target.name).toBe('example.com')
    })

    it('trims surrounding whitespace from an explicit target name', async () => {
      const { service } = createService()

      const result = await service.addTarget({ domains: ['example.com'], name: '  My target  ' })

      expect(result.target.name).toBe('My target')
    })

    it('rejects malformed target names without modifying target or DNR storage', async () => {
      const { service, repository: { getStoredData }, dnr: { getStoredData: getDnrData } } = createService()
      const invalidNames: unknown[] = [undefined, null, 7, '', '   ']

      for (const name of invalidNames) {
        await expect(service.addTarget({ domains: ['example.com'], name } as never)).rejects.toMatchObject({
          name: 'TargetManagementServiceError',
          code: 'invalid-target',
        })
      }

      expect(getStoredData().targets).toEqual([])
      expect(getDnrData().assignments).toEqual([])
      expect(getDnrData().managedRuleIds).toEqual([])
    })

    it('rejects malformed target sources without modifying target or DNR storage', async () => {
      const { service, repository: { getStoredData }, dnr: { getStoredData: getDnrData } } = createService()
      const invalidSources: unknown[] = ['imported', 7, null, undefined]

      for (const source of invalidSources) {
        await expect(service.addTarget({ domains: ['example.com'], source } as never)).rejects.toMatchObject({
          name: 'TargetManagementServiceError',
          code: 'invalid-target',
        })
      }

      expect(getStoredData().targets).toEqual([])
      expect(getDnrData().assignments).toEqual([])
      expect(getDnrData().managedRuleIds).toEqual([])
    })

    it('creates a valid hostname target', async () => {
      const { service } = createService()

      const result = await service.addTarget({ domains: ['www.example.com'], scope: 'hostname' })

      expect(result.target.scope).toBe('hostname')
      expect(result.target.domains).toEqual(['www.example.com'])
    })

    it('creates a valid multi-domain service target', async () => {
      const { service } = createService()

      const result = await service.addTarget({ domains: ['api.example.com', 'cdn.example.com'], scope: 'service' })

      expect(result.target.scope).toBe('service')
      expect(result.target.domains).toEqual(['api.example.com', 'cdn.example.com'])
    })

    it('normalizes domains (URLs and bare domains)', async () => {
      const { service } = createService()

      const result = await service.addTarget({ domains: ['https://www.Example.COM/path'] })

      expect(result.target.domains).toEqual(['example.com'])
      expect(result.target.name).toBe('example.com')
    })

    it('rejects invalid domain (IP address)', async () => {
      const { service } = createService()

      await expect(service.addTarget({ domains: ['192.168.1.1'] })).rejects.toMatchObject({
        code: 'invalid-target',
      })
    })

    it('rejects invalid domain (localhost)', async () => {
      const { service } = createService()

      await expect(service.addTarget({ domains: ['localhost'] })).rejects.toMatchObject({
        code: 'invalid-target',
      })
    })

    it('rejects invalid domain (public suffix)', async () => {
      const { service } = createService()

      await expect(service.addTarget({ domains: ['com'] })).rejects.toMatchObject({
        code: 'invalid-target',
      })
    })

    it('rejects registrable-domain with multiple domains', async () => {
      const { service } = createService()

      await expect(service.addTarget({ domains: ['a.com', 'b.com'], scope: 'registrable-domain' })).rejects.toMatchObject({
        code: 'invalid-target',
      })
    })

    it('rejects hostname with multiple domains', async () => {
      const { service } = createService()

      await expect(service.addTarget({ domains: ['a.com', 'b.com'], scope: 'hostname' })).rejects.toMatchObject({
        code: 'invalid-target',
      })
    })

    it('rejects an unsupported scope value', async () => {
      const { service } = createService()

      await expect(service.addTarget({ domains: ['example.com'], scope: 'invalid' as never })).rejects.toMatchObject({
        code: 'invalid-target',
      })
    })

    it('rejects duplicate domains within input', async () => {
      const { service } = createService()

      await expect(service.addTarget({ domains: ['example.com', 'example.com'] })).rejects.toMatchObject({
        code: 'invalid-target',
      })
    })

    it('rejects duplicate domain within same scope (registrable-domain)', async () => {
      const initialData = createTargetData({
        targets: [createTarget('existing', { domains: ['example.com'], scope: 'registrable-domain' })],
        categoryAssignments: [{ targetId: 'existing', categoryId: null }],
      })
      const { service } = createService(initialData)

      await expect(service.addTarget({ domains: ['example.com'] })).rejects.toMatchObject({
        code: 'duplicate-target',
      })
    })

    it('rejects duplicate domain within same scope (hostname)', async () => {
      const initialData = createTargetData({
        targets: [createTarget('existing', { domains: ['www.example.com'], scope: 'hostname' })],
        categoryAssignments: [{ targetId: 'existing', categoryId: null }],
      })
      const { service } = createService(initialData)

      await expect(service.addTarget({ domains: ['www.example.com'], scope: 'hostname' })).rejects.toMatchObject({
        code: 'duplicate-target',
      })
    })

    it('rejects overlapping domains within same scope (service)', async () => {
      const initialData = createTargetData({
        targets: [createTarget('existing', { domains: ['api.example.com', 'cdn.example.com'], scope: 'service' })],
        categoryAssignments: [{ targetId: 'existing', categoryId: null }],
      })
      const { service } = createService(initialData)

      await expect(service.addTarget({ domains: ['api.example.com'], scope: 'service' })).rejects.toMatchObject({
        code: 'duplicate-target',
      })
    })

    it('rejects equal-specificity service and cross-scope overlaps before either storage is written', async () => {
      const initialData = createTargetData({
        targets: [
          createTarget('service-a', { scope: 'service', domains: ['api.example.com'] }),
          createTarget('registrable', { scope: 'registrable-domain', domains: ['example.net'] }),
        ],
        categoryAssignments: [
          { targetId: 'service-a', categoryId: null },
          { targetId: 'registrable', categoryId: null },
        ],
      })
      const repositorySetup = createRepository(initialData)
      const saveData = vi.spyOn(repositorySetup.repository, 'saveData')
      const dnrSetup = createDnrRegistry()
      const dnrSave = vi.spyOn(dnrSetup.registry, 'save')
      const service = new TargetManagementService(repositorySetup.repository, dnrSetup.registry)

      await expect(service.addTarget({
        scope: 'service',
        domains: ['api.example.com', 'cdn.example.org'],
      })).rejects.toMatchObject({ code: 'duplicate-target' })
      await expect(service.addTarget({
        scope: 'service',
        domains: ['example.net'],
      })).rejects.toMatchObject({ code: 'duplicate-target' })

      expect(saveData).not.toHaveBeenCalled()
      expect(repositorySetup.getStoredData()).toEqual(initialData)
      expect(dnrSave).not.toHaveBeenCalled()
    })

    it('allows deterministic broader and more-specific overlaps', async () => {
      const initialData = createTargetData({
        targets: [createTarget('existing', { scope: 'service', domains: ['api.example.com'] })],
        categoryAssignments: [{ targetId: 'existing', categoryId: null }],
      })
      const { service, repository: { getStoredData } } = createService(initialData)

      const broader = await service.addTarget({
        scope: 'registrable-domain',
        domains: ['example.com'],
      })
      const moreSpecific = await service.addTarget({
        scope: 'service',
        domains: ['v2.api.example.com', 'cdn.example.org'],
      })

      expect(broader.target.domains).toEqual(['example.com'])
      expect(moreSpecific.target.domains).toEqual(['v2.api.example.com', 'cdn.example.org'])
      expect(getStoredData().targets).toHaveLength(3)
    })

    it('allows unrelated mutations when other targets already conflict', async () => {
      const initialData = createTargetData({
        targets: [
          createTarget('conflict-a', { scope: 'service', domains: ['app.example.com'] }),
          createTarget('conflict-b', { scope: 'service', domains: ['app.example.com'] }),
        ],
        categoryAssignments: [
          { targetId: 'conflict-a', categoryId: null },
          { targetId: 'conflict-b', categoryId: null },
        ],
      })
      const { service } = createService(initialData)

      await expect(service.addTarget({ scope: 'hostname', domains: ['shop.other.net'] })).resolves.toMatchObject({
        target: { domains: ['shop.other.net'] },
      })
    })

    it('accepts cross-scope overlap (same domain, different scope)', async () => {
      const initialData = createTargetData({
        targets: [createTarget('existing', { domains: ['example.com'], scope: 'registrable-domain' })],
        categoryAssignments: [{ targetId: 'existing', categoryId: null }],
      })
      const { service, repository: { getStoredData } } = createService(initialData)

      const result = await service.addTarget({ domains: ['example.com'], scope: 'hostname' })

      expect(result.target.scope).toBe('hostname')
      expect(getStoredData().targets).toHaveLength(2)
    })

    it('assigns category at creation time', async () => {
      const { service, repository: { getStoredData } } = createService()

      const result = await service.addTarget({ domains: ['example.com'], categoryId: 'default-gaming' })

      expect(result.categoryId).toBe('default-gaming')
      expect(getStoredData().categoryAssignments).toEqual([
        { targetId: result.target.id, categoryId: 'default-gaming' },
      ])
    })

    it('rejects invalid category ID', async () => {
      const { service } = createService()

      await expect(service.addTarget({ domains: ['example.com'], categoryId: 'missing' })).rejects.toMatchObject({
        code: 'category-not-found',
      })
    })

    it('rejects empty category ID', async () => {
      const { service } = createService()

      await expect(service.addTarget({ domains: ['example.com'], categoryId: '' })).rejects.toMatchObject({
        code: 'invalid-category-id',
      })
    })

    it('accepts catalogue source with catalogueId', async () => {
      const { service, repository: { getStoredData } } = createService()

      const result = await service.addTarget({ domains: ['example.com'], source: 'catalogue', catalogueId: 'cat-123' })

      expect(result.target.source).toBe('catalogue')
      expect(result.target.catalogueId).toBe('cat-123')
      expect(getStoredData().targets[0].source).toBe('catalogue')
    })

    it('rejects catalogue source without catalogueId', async () => {
      const { service } = createService()

      await expect(service.addTarget({ domains: ['example.com'], source: 'catalogue' })).rejects.toMatchObject({
        code: 'invalid-catalogue-id',
      })
    })

    it('rejects empty catalogueId', async () => {
      const { service } = createService()

      await expect(service.addTarget({ domains: ['example.com'], source: 'catalogue', catalogueId: '' })).rejects.toMatchObject({
        code: 'invalid-catalogue-id',
      })
    })

    it('rejects malformed catalogue IDs', async () => {
      const { service, repository: { getStoredData }, dnr: { getStoredData: getDnrData } } = createService()
      const invalidCatalogueIds: unknown[] = [null, undefined, 7, '', '   ']

      for (const catalogueId of invalidCatalogueIds) {
        await expect(service.addTarget({ domains: ['example.com'], source: 'catalogue', catalogueId } as never)).rejects.toMatchObject({
          name: 'TargetManagementServiceError',
          code: 'invalid-catalogue-id',
        })
      }

      expect(getStoredData().targets).toEqual([])
      expect(getDnrData().assignments).toEqual([])
      expect(getDnrData().managedRuleIds).toEqual([])
    })

    it('persists DNR allocation in registry', async () => {
      const { service, dnr: { getStoredData: getDnrData } } = createService()

      const result = await service.addTarget({ domains: ['example.com'] })

      const dnrData = getDnrData()
      expect(dnrData.assignments).toHaveLength(2)
      expect(dnrData.assignments.every((assignment) => assignment.targetId === result.target.id)).toBe(true)
      expect(dnrData.assignments.map((assignment) => assignment.role).sort()).toEqual([
        'main-frame-redirect',
        'other-resource-block',
      ])
      expect(dnrData.assignments.every((assignment) => dnrData.managedRuleIds.includes(assignment.ruleId))).toBe(true)
    })

    it('reconciles multiple missing DNR assignments before allocating', async () => {
      const initialData = createTargetData({
        targets: [
          createTarget('target-a'),
          createTarget('target-b'),
        ],
        categoryAssignments: [
          { targetId: 'target-a', categoryId: null },
          { targetId: 'target-b', categoryId: null },
        ],
      })
      // DNR registry has no assignments (simulating recovery scenario)
      const dnrRegistry: DnrOwnershipRegistry = {
        schemaVersion: 4,
        assignments: [],
        retiredAssignments: [],
        managedRuleIds: [],
        lastConfirmedGenerationId: null,
      }
      const { service, dnr: { getStoredData: getDnrData } } = createService(initialData, dnrRegistry)

      await service.addTarget({ domains: ['new.com'] })

      const dnrData = getDnrData()
      // Should have assignments for target-a, target-b, and new target
      expect(dnrData.assignments).toHaveLength(6)
      expect(dnrData.managedRuleIds).toHaveLength(6)
    })

    it('preserves existing DNR assignments during reconciliation', async () => {
      const initialData = createTargetData({
        targets: [createTarget('target-a')],
        categoryAssignments: [{ targetId: 'target-a', categoryId: null }],
      })
      const dnrRegistry: DnrOwnershipRegistry = {
        schemaVersion: 4,
        assignments: [
          { targetId: 'target-a', role: 'main-frame-redirect', ruleId: 150_000 },
          { targetId: 'target-a', role: 'other-resource-block', ruleId: 150_001 },
        ],
        retiredAssignments: [],
        managedRuleIds: [150_000, 150_001],
        lastConfirmedGenerationId: 'gen-1',
      }
      const { service, dnr: { getStoredData: getDnrData } } = createService(initialData, dnrRegistry)

      await service.addTarget({ domains: ['new.com'] })

      const dnrData = getDnrData()
      expect(dnrData.assignments).toHaveLength(4)
      expect(dnrData.assignments.find((a: typeof dnrData.assignments[number]) =>
        a.targetId === 'target-a' && a.role === 'main-frame-redirect')?.ruleId).toBe(150_000)
      expect(dnrData.managedRuleIds).toContain(150_000)
    })

    it('preserves managed rule IDs reserved outside target assignments', async () => {
      const initialData = createTargetData({
        targets: [createTarget('target-a')],
        categoryAssignments: [{ targetId: 'target-a', categoryId: null }],
      })
      const dnrRegistry: DnrOwnershipRegistry = {
        schemaVersion: 4,
        assignments: [
          { targetId: 'target-a', role: 'main-frame-redirect', ruleId: 150_000 },
          { targetId: 'target-a', role: 'other-resource-block', ruleId: 150_001 },
        ],
        retiredAssignments: [],
        managedRuleIds: [149_999, 150_000, 150_001],
        lastConfirmedGenerationId: 'gen-1',
      }
      const { service, dnr: { getStoredData: getDnrData } } = createService(initialData, dnrRegistry)

      await service.addTarget({ domains: ['new.com'] })

      expect(getDnrData().managedRuleIds).toContain(149_999)
      expect(getDnrData().assignments.find((assignment) => assignment.targetId === 'target-a')?.ruleId).toBe(150_000)
    })

    it('propagates a target save rejection without attempting registry save and recovers', async () => {
      const repoSetup = createRepository()
      const dnrSetup = createDnrRegistry()
      let failOnce = true
      const repository: WebsiteManagementRepositoryApi = {
        ...repoSetup.repository,
        saveData: vi.fn(async (data) => {
          // Commit, then reject to model an ambiguous storage-write outcome.
          await repoSetup.repository.saveData(data)
          if (failOnce) {
            failOnce = false
            throw new Error('storage write failed')
          }
        }),
      }
      const dnrSave = vi.spyOn(dnrSetup.registry, 'save')
      const service = new TargetManagementService(repository, dnrSetup.registry)

      await expect(service.addTarget({ domains: ['example.com'] })).rejects.toThrow('storage write failed')
      expect(dnrSave).not.toHaveBeenCalled()
      expect(repoSetup.getStoredData().targets).toHaveLength(1)

      await service.addTarget({ domains: ['example2.com'] })
      expect(repoSetup.getStoredData().targets).toHaveLength(2)
      expect(dnrSetup.getStoredData().assignments).toHaveLength(4)
      expect(dnrSave).toHaveBeenCalledTimes(1)
    })

    it('does not save target data when DNR registry loading fails, then recovers', async () => {
      const repoSetup = createRepository()
      const targetSave = vi.spyOn(repoSetup.repository, 'saveData')
      const dnrSetup = createDnrRegistry()
      const beforeDnr = dnrSetup.getStoredData()
      let failOnce = true
      const dnrRegistry: DnrOwnershipRegistryRepositoryApi = {
        ...dnrSetup.registry,
        load: vi.fn(async () => {
          if (failOnce) {
            failOnce = false
            throw new Error('DNR registry read failed')
          }
          return dnrSetup.registry.load()
        }),
      }
      const dnrSave = vi.spyOn(dnrSetup.registry, 'save')
      const service = new TargetManagementService(repoSetup.repository, dnrRegistry)

      await expect(service.addTarget({ domains: ['load-failure.com'] })).rejects.toThrow('DNR registry read failed')
      expect(targetSave).not.toHaveBeenCalled()
      expect(repoSetup.getStoredData().targets).toEqual([])
      expect(dnrSetup.getStoredData()).toEqual(beforeDnr)
      expect(dnrSave).not.toHaveBeenCalled()

      await service.addTarget({ domains: ['recovered.com'] })
      expect(repoSetup.getStoredData().targets).toHaveLength(1)
      expect(dnrSetup.getStoredData().assignments).toHaveLength(2)
    })

    it('propagates a DNR registry save failure after target data was saved', async () => {
      const repoSetup = createRepository()
      const dnrSetup = createDnrRegistry()
      const dnrRegistry: DnrOwnershipRegistryRepositoryApi = {
        ...dnrSetup.registry,
        save: vi.fn(async () => {
          throw new Error('dnr registry write failed')
        }),
      }
      const service = new TargetManagementService(repoSetup.repository, dnrRegistry)

      await expect(service.addTarget({ domains: ['example.com'] })).rejects.toThrow('dnr registry write failed')

      // Target should still be in storage
      const stored = repoSetup.getStoredData()
      expect(stored.targets).toHaveLength(1)
    })

    it('a later successful non-conflicting add reconciles after DNR registry save failure', async () => {
      const repoSetup = createRepository()
      const dnrSetup = createDnrRegistry()
      let failOnce = true
      const dnrRegistry: DnrOwnershipRegistryRepositoryApi = {
        ...dnrSetup.registry,
        save: vi.fn(async (data) => {
          if (failOnce) {
            failOnce = false
            throw new Error('dnr registry write failed')
          }
          await dnrSetup.registry.save(data)
        }),
      }
      const service = new TargetManagementService(repoSetup.repository, dnrRegistry)

      // First attempt fails
      await expect(service.addTarget({ domains: ['example.com'] })).rejects.toThrow('dnr registry write failed')

      // A later add with a different domain succeeds and reconciles the first saved target.
      const result = await service.addTarget({ domains: ['example2.com'] })

      expect(result.target.domains).toEqual(['example2.com'])
      const dnrData = dnrSetup.getStoredData()
      expect(dnrData.assignments).toHaveLength(4) // Both targets now have assignments
    })

    it('serializes concurrent addTarget calls', async () => {
      const { service, repository: { getStoredData }, dnr: { getStoredData: getDnrData } } = createService()

      await Promise.all([
        service.addTarget({ domains: ['first.com'] }),
        service.addTarget({ domains: ['second.com'] }),
      ])

      expect(getStoredData().targets).toHaveLength(2)
      expect(getDnrData().assignments).toHaveLength(4)
      const domains = getStoredData().targets.map(t => t.domains[0]).sort()
      expect(domains).toEqual(['first.com', 'second.com'])
    })

    it('mutation queue continues after failed addTarget', async () => {
      const { service, repository: { getStoredData } } = createService()

      await expect(service.addTarget({ domains: ['invalid'] })).rejects.toMatchObject({
        code: 'invalid-target',
      })

      const result = await service.addTarget({ domains: ['valid.com'] })

      expect(result.target.domains).toEqual(['valid.com'])
      expect(getStoredData().targets).toHaveLength(1)
    })

    it('reads wait for pending addTarget', async () => {
      const { service, repository: { getStoredData }, saveStarted, releaseSave } = createDelayedSaveService()
      const addPromise = service.addTarget({ domains: ['delayed.com'] })
      await saveStarted

      let readCompleted = false
      const readPromise = service.getTargets().then((targets) => {
        readCompleted = true
        return targets
      })
      await Promise.resolve()
      expect(readCompleted).toBe(false)

      releaseSave()
      await expect(readPromise).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ target: expect.objectContaining({ domains: ['delayed.com'] }) }),
        ]),
      )
      await addPromise
      expect(getStoredData().targets).toHaveLength(2) // target-a + delayed.com
    })

    it('returns cloned target that cannot mutate repository data', async () => {
      const { service, repository: { getStoredData } } = createService()

      const result = await service.addTarget({ domains: ['example.com'] })
      Object.assign(result.target, { name: 'changed.com' })
      Object.assign(result, { categoryId: 'default-gaming' })

      const fresh = await service.getTargetById(result.target.id)
      expect(fresh.target.name).toBe('example.com')
      expect(fresh.categoryId).toBeNull()
      expect(getStoredData().targets[0].name).toBe('example.com')
    })

    it('does not mutate input parameters', async () => {
      const { service } = createService()
      const input = { domains: ['EXAMPLE.COM'], scope: 'registrable-domain' as const, categoryId: 'default-gaming' }

      await service.addTarget(input)

      expect(input.domains).toEqual(['EXAMPLE.COM'])
      expect(input.scope).toBe('registrable-domain')
      expect(input.categoryId).toBe('default-gaming')
    })
  })
})
