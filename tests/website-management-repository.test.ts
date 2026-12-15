import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  WebsiteManagementRepository,
  type WebsiteManagementRepositoryApi,
  type WebsiteStorageData,
  validateTargetManagementData,
} from '../src/storage/website-management-repository.ts'
import {
  createDefaultCategories,
  DEFAULT_CATEGORY_DEFINITIONS,
  type Category,
  type TargetManagementData,
  type Website,
  type WebsiteManagementData,
} from '../src/types/website-management.ts'

const migrationMock = vi.hoisted(() => ({
  convert: vi.fn(),
}))

vi.mock('../src/migrations/website-management-migration.ts', async () => {
  const actual =
    await vi.importActual<typeof import('../src/migrations/website-management-migration.ts')>(
      '../src/migrations/website-management-migration.ts',
    )
  migrationMock.convert.mockImplementation(
    actual.convertWebsiteManagementDataToTargetManagementData,
  )
  return {
    convertWebsiteManagementDataToTargetManagementData:
      migrationMock.convert,
  }
})

const STORAGE_KEY = 'websiteManagement'

function createStorageMock() {
  let storedValue: unknown
  let readError: Error | undefined
  let writeError: Error | undefined
  let releaseGet: (() => void) | undefined
  let getBlocked = false

  const get = vi.fn(async () => {
    if (getBlocked) {
      await new Promise<void>((resolve) => {
        releaseGet = resolve
      })
      getBlocked = false
      releaseGet = undefined
    }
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
    blockNextGet() {
      getBlocked = true
    },
    releaseGet() {
      releaseGet?.()
    },
  }
}

function validData(): WebsiteManagementData {
  const categories = createDefaultCategories(1_700_000_000_000)
  return {
    version: 1,
    websites: [
      {
        id: 'website-1',
        domain: 'example.com',
        hostname: 'www.example.com',
        categoryId: categories[0].id,
        isEnabled: true,
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000,
      },
    ],
    categories,
  }
}

function cloneData(): WebsiteManagementData {
  return structuredClone(validData())
}

function validTargetData(): TargetManagementData {
  return {
    version: 2,
    targets: [],
    categories: createDefaultCategories(1_700_000_000_000),
    categoryAssignments: [],
  }
}

function expectedV2Data(data: WebsiteManagementData): TargetManagementData {
  return {
    version: 2,
    targets: data.websites.map((website) => ({
      id: website.id,
      name: website.domain,
      scope: 'registrable-domain',
      domains: [website.domain],
      isEnabled: website.isEnabled,
      source: 'manual',
      legacyWebsiteHostname: website.hostname,
      createdAt: website.createdAt,
      updatedAt: website.updatedAt,
    })),
    categories: data.categories.map((category) => ({ ...category })),
    categoryAssignments: data.websites.map((website) => ({
      targetId: website.id,
      categoryId: website.categoryId,
    })),
  }
}

interface LegacyWebsiteManagementFixture {
  version: 1
  websites: Array<Omit<Website, 'isEnabled'> & { isEnabled?: boolean }>
  categories: Category[]
}

function requireV1Data(
  data: WebsiteStorageData,
): WebsiteManagementData {
  if (data.version !== 1) {
    throw new Error('Expected V1 website-management storage data.')
  }
  return data
}

function requireV2Data(
  data: WebsiteStorageData,
): TargetManagementData {
  if (data.version !== 2) {
    throw new Error('Expected V2 target-management storage data.')
  }
  return data
}

describe('WebsiteManagementRepository', () => {
  let storage: ReturnType<typeof createStorageMock>
  let repository: WebsiteManagementRepositoryApi

  beforeEach(() => {
    storage = createStorageMock()
    vi.stubGlobal('chrome', { storage: { local: storage } })
    repository = new WebsiteManagementRepository()
    migrationMock.convert.mockClear()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('initializes empty storage with six defaults and no websites', async () => {
    const data = requireV1Data(await repository.initialize())

    expect(data.version).toBe(1)
    expect(data.websites).toEqual([])
    expect(data.categories).toHaveLength(6)
    expect(data.categories.every((category) => category.isDefault)).toBe(true)
    expect(storage.set).toHaveBeenCalledOnce()
  })

  it('shares one initialization operation across concurrent calls', async () => {
    const firstCall = repository.initialize()
    const secondCall = repository.initialize()

    expect(firstCall).toBe(secondCall)

    const [first, second] = await Promise.all([firstCall, secondCall])
    const firstV1 = requireV1Data(first)
    const secondV1 = requireV1Data(second)
    expect(second).toEqual(first)
    expect(firstV1.categories).toHaveLength(6)
    expect(secondV1.categories).toHaveLength(6)
    expect(storage.set).toHaveBeenCalledOnce()
  })

  it('does not duplicate or reset data on repeated initialization', async () => {
    const first = requireV1Data(await repository.initialize())
    const updated: WebsiteManagementData = {
      ...first,
      websites: [
        {
          id: 'website-1',
          domain: 'example.com',
          hostname: 'example.com',
          categoryId: first.categories[0].id,
          isEnabled: true,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    }
    await repository.saveData(updated)

    const second = requireV2Data(await repository.initialize())

    expect(second).toEqual(expectedV2Data(updated))
    expect(second.categories).toHaveLength(6)
    expect(storage.set).toHaveBeenCalledTimes(3)
  })

  it('does not recreate defaults after successful initialization', async () => {
    const first = requireV1Data(await repository.initialize())
    const updated: WebsiteManagementData = {
      ...first,
      websites: [
        {
          id: 'website-1',
          domain: 'example.com',
          hostname: 'example.com',
          categoryId: first.categories[0].id,
          isEnabled: true,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    }
    await repository.saveData(updated)

    await repository.initialize()

    expect(storage.set).toHaveBeenCalledTimes(3)
    expect(storage.set).toHaveBeenLastCalledWith({
      [STORAGE_KEY]: expectedV2Data(updated),
    })
  })

  describe('validateTargetManagementData', () => {
    it('accepts valid empty v2 data', () => {
      const input = validTargetData()
      expect(validateTargetManagementData(input)).toEqual(input)
    })

    it('accepts valid targets and category assignments', () => {
      const input = {
        ...validTargetData(),
        targets: [{
          id: 'target-a',
          name: 'example.com',
          scope: 'registrable-domain' as const,
          domains: ['example.com'],
          isEnabled: true,
          source: 'manual' as const,
          createdAt: 1_700_000_000_000,
          updatedAt: 1_700_000_000_001,
        }],
        categoryAssignments: [{
          targetId: 'target-a',
          categoryId: 'default-gaming',
        }],
      }

      expect(validateTargetManagementData(input)).toEqual(input)
    })

    it('accepts multiple targets and null category assignments', () => {
      const input = {
        ...validTargetData(),
        targets: [
          {
          id: 'target-a',
          name: 'a.example',
          scope: 'registrable-domain' as const,
          domains: ['a.example'],
          isEnabled: true,
          source: 'manual' as const,
          createdAt: 1,
          updatedAt: 1,
          },
          {
          id: 'target-b',
          name: 'b.example',
          scope: 'registrable-domain' as const,
          domains: ['b.example'],
          isEnabled: false,
          source: 'manual' as const,
          createdAt: 1,
          updatedAt: 2,
          },
        ],
        categoryAssignments: [
          { targetId: 'target-a', categoryId: null },
          { targetId: 'target-b', categoryId: 'default-shopping' },
        ],
      }

      expect(validateTargetManagementData(input)).toEqual(input)
    })

    it('rejects unsupported schema versions and missing arrays', () => {
      for (const input of [
        { ...validTargetData(), version: 1 },
        { version: 2, targets: [], categories: [] },
        { version: 2, targets: [], categoryAssignments: [] },
        { version: 2, categories: [], categoryAssignments: [] },
      ]) {
        expect(() => validateTargetManagementData(input)).toThrowError(
          expect.objectContaining({
            code: expect.stringMatching(/invalid-storage-data|unsupported-schema-version/),
          }),
        )
      }
    })

    it('rejects sparse arrays', () => {
      expect(() => validateTargetManagementData({
        ...validTargetData(),
        targets: new Array(1),
      })).toThrowError(expect.objectContaining({ code: 'invalid-storage-data' }))
      expect(() => validateTargetManagementData({
        ...validTargetData(),
        categories: new Array(1),
      })).toThrowError(expect.objectContaining({ code: 'invalid-storage-data' }))
      expect(() => validateTargetManagementData({
        ...validTargetData(),
        categoryAssignments: new Array(1),
      })).toThrowError(expect.objectContaining({ code: 'invalid-storage-data' }))
    })

    it('rejects invalid BlockingTarget values and duplicate target IDs', () => {
      const invalid = {
        ...validTargetData(),
        targets: [{
          id: 'target-a',
          name: '',
          scope: 'registrable-domain' as const,
          domains: ['example.com'],
          isEnabled: true,
          source: 'manual' as const,
          createdAt: 1,
          updatedAt: 1,
        }],
        categoryAssignments: [],
      }
      expect(() => validateTargetManagementData(invalid))
        .toThrowError(expect.objectContaining({ code: 'invalid-storage-data' }))

      const target = {
        id: 'target-a',
        name: 'example.com',
        scope: 'registrable-domain' as const,
        domains: ['example.com'] as const,
        isEnabled: true,
        source: 'manual' as const,
        createdAt: 1,
        updatedAt: 1,
      }
      const duplicate = {
        ...validTargetData(),
        targets: [target, { ...target }],
        categoryAssignments: [
          { targetId: 'target-a', categoryId: null },
        ],
      }
      expect(() => validateTargetManagementData(duplicate))
        .toThrowError(expect.objectContaining({ code: 'invalid-storage-data' }))
    })

    it('rejects invalid categories and duplicate category IDs or names', () => {
      const invalidCategory = {
        ...validTargetData(),
        categories: [{
          id: '',
          name: 'Invalid',
          isDefault: false,
          createdAt: 1,
          updatedAt: 1,
        }],
      }
      expect(() => validateTargetManagementData(invalidCategory))
        .toThrowError(expect.objectContaining({ code: 'invalid-storage-data' }))

      const baseCategories = validTargetData().categories
      const duplicateId = {
        ...validTargetData(),
        categories: [
          baseCategories[0],
          { ...baseCategories[0], name: 'Duplicate ID' },
        ],
      }
      expect(() => validateTargetManagementData(duplicateId))
        .toThrowError(expect.objectContaining({ code: 'invalid-storage-data' }))

      const duplicateName = {
        ...validTargetData(),
        categories: [
          baseCategories[0],
          { ...baseCategories[1], name: baseCategories[0].name.toUpperCase() },
        ],
      }
      expect(() => validateTargetManagementData(duplicateName))
        .toThrowError(expect.objectContaining({ code: 'invalid-storage-data' }))
    })

    it('rejects invalid default category definitions', () => {
      const categories = structuredClone(validTargetData().categories)
      const input = {
        ...validTargetData(),
        categories: [
          { ...categories[0], name: 'Modified' },
          ...categories.slice(1),
        ],
      }
      expect(() => validateTargetManagementData(input))
        .toThrowError(expect.objectContaining({ code: 'invalid-storage-data' }))
    })

    it('rejects category timestamps containing NaN or infinity', () => {
      for (const timestamp of [
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
      ]) {
        const categories = structuredClone(validTargetData().categories)
        const input = {
          ...validTargetData(),
          categories: [
            { ...categories[0], createdAt: timestamp },
            ...categories.slice(1),
          ],
        }
        expect(() => validateTargetManagementData(input))
          .toThrowError(expect.objectContaining({ code: 'invalid-storage-data' }))

        const updatedInput = {
          ...validTargetData(),
          categories: [
            { ...categories[0], updatedAt: timestamp },
            ...categories.slice(1),
          ],
        }
        expect(() => validateTargetManagementData(updatedInput))
          .toThrowError(expect.objectContaining({ code: 'invalid-storage-data' }))
      }
    })

    it('rejects custom categories marked as default', () => {
      const input = {
        ...validTargetData(),
        categories: [
          ...validTargetData().categories,
          {
            id: 'custom-default',
            name: 'Custom',
            isDefault: true,
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      }
      expect(() => validateTargetManagementData(input))
        .toThrowError(expect.objectContaining({ code: 'invalid-storage-data' }))
    })

    it('rejects missing, duplicate, unknown-target, and unknown-category assignments', () => {
      const target = {
        id: 'target-a',
        name: 'example.com',
        scope: 'registrable-domain' as const,
        domains: ['example.com'] as const,
        isEnabled: true,
        source: 'manual' as const,
        createdAt: 1,
        updatedAt: 1,
      }
      const base = {
        ...validTargetData(),
        targets: [target],
      }

      expect(() => validateTargetManagementData({
        ...base,
        categoryAssignments: [],
      })).toThrowError(expect.objectContaining({ code: 'invalid-storage-data' }))

      expect(() => validateTargetManagementData({
        ...base,
        categoryAssignments: [
          { targetId: 'target-a', categoryId: null },
          { targetId: 'target-a', categoryId: null },
        ],
      })).toThrowError(expect.objectContaining({ code: 'invalid-storage-data' }))

      expect(() => validateTargetManagementData({
        ...base,
        categoryAssignments: [
          { targetId: 'unknown', categoryId: null },
        ],
      })).toThrowError(expect.objectContaining({ code: 'invalid-storage-data' }))

      expect(() => validateTargetManagementData({
        ...base,
        categoryAssignments: [
          { targetId: 'target-a', categoryId: 'missing-category' },
        ],
      })).toThrowError(expect.objectContaining({ code: 'invalid-storage-data' }))
    })

    it('rejects malformed and extra assignment fields', () => {
      const base = {
        ...validTargetData(),
        targets: [{
          id: 'target-a',
          name: 'example.com',
          scope: 'registrable-domain' as const,
          domains: ['example.com'],
          isEnabled: true,
          source: 'manual' as const,
          createdAt: 1,
          updatedAt: 1,
        }],
      }
      for (const assignment of [
        null,
        {},
        { targetId: 'target-a' },
        { categoryId: null },
        { targetId: 'target-a', categoryId: null, extra: true },
      ]) {
        expect(() => validateTargetManagementData({
          ...base,
          categoryAssignments: [assignment],
        })).toThrowError(expect.objectContaining({ code: 'invalid-storage-data' }))
      }
    })

    it('rejects invalid targetId assignment identifiers', () => {
      const base = {
        ...validTargetData(),
        targets: [{
          id: 'target-a',
          name: 'example.com',
          scope: 'registrable-domain' as const,
          domains: ['example.com'],
          isEnabled: true,
          source: 'manual' as const,
          createdAt: 1,
          updatedAt: 1,
        }],
      }
      for (const targetId of [123, '', '   ']) {
        expect(() => validateTargetManagementData({
          ...base,
          categoryAssignments: [{ targetId, categoryId: null }],
        })).toThrowError(expect.objectContaining({ code: 'invalid-storage-data' }))
      }
    })

    it('rejects invalid categoryId assignment identifiers', () => {
      const base = {
        ...validTargetData(),
        targets: [{
          id: 'target-a',
          name: 'example.com',
          scope: 'registrable-domain' as const,
          domains: ['example.com'],
          isEnabled: true,
          source: 'manual' as const,
          createdAt: 1,
          updatedAt: 1,
        }],
        categoryAssignments: [],
      }
      for (const categoryId of [123, '', '   ']) {
        expect(() => validateTargetManagementData({
          ...base,
          categoryAssignments: [{ targetId: 'target-a', categoryId }],
        })).toThrowError(expect.objectContaining({ code: 'invalid-storage-data' }))
      }
    })

    it('does not mutate input', () => {
      const input = {
        ...validTargetData(),
        targets: [{
          id: 'target-a',
          name: 'example.com',
          scope: 'registrable-domain' as const,
          domains: ['example.com'],
          isEnabled: true,
          source: 'manual' as const,
          createdAt: 1,
          updatedAt: 1,
        }],
        categoryAssignments: [{
          targetId: 'target-a',
          categoryId: null,
        }],
      }
      const before = structuredClone(input)

      const output = validateTargetManagementData(input)

      expect(input).toEqual(before)
      expect(output).not.toBe(input)
      expect(output.targets).not.toBe(input.targets)
      expect(output.targets[0]).not.toBe(input.targets[0])
      expect(output.categories).not.toBe(input.categories)
      expect(output.categories[0]).not.toBe(input.categories[0])
      expect(output.categoryAssignments).not.toBe(input.categoryAssignments)
      expect(output.categoryAssignments[0]).not.toBe(input.categoryAssignments[0])

      Reflect.set(output.targets[0].domains, 0, 'changed.example')
      Reflect.set(output.targets[0], 'name', 'changed')
      Reflect.set(output.categories[0], 'name', 'Changed')
      Reflect.set(output.categoryAssignments[0], 'categoryId', 'changed-category')

      expect(input).toEqual(before)
    })
  })

  it('recognizes and preserves valid v2 storage', async () => {
    const data = validTargetData()
    storage.setStoredValue(data)

    await expect(repository.initialize()).resolves.toEqual(data)
    await expect(repository.getData()).resolves.toEqual(data)
    expect(storage.set).not.toHaveBeenCalled()
  })

  it('rejects invalid v2 storage', async () => {
    const data = {
      ...validTargetData(),
      targets: [{
        id: 'target-a',
        name: '',
        scope: 'registrable-domain',
        domains: ['example.com'],
        isEnabled: true,
        source: 'manual',
        createdAt: 1,
        updatedAt: 1,
      }],
      categoryAssignments: [],
    }
    storage.setStoredValue(data)

    await expect(repository.initialize()).rejects.toMatchObject({
      code: 'invalid-storage-data',
    })
  })

  it('rejects unsupported storage schema versions', async () => {
    storage.setStoredValue({
      version: 3,
      targets: [],
      categories: [],
      categoryAssignments: [],
    })

    await expect(repository.initialize()).rejects.toMatchObject({
      code: 'unsupported-schema-version',
    })
  })

  it('migrates valid existing v1 data to v2', async () => {
    const data = validData()
    storage.setStoredValue(data)

    await expect(repository.initialize()).resolves.toEqual(expectedV2Data(data))
    expect(storage.set).toHaveBeenCalledWith({
      [STORAGE_KEY]: expectedV2Data(data),
    })
  })

  it('migrates empty v1 data to empty v2 data', async () => {
    const data: WebsiteManagementData = {
      version: 1,
      websites: [],
      categories: createDefaultCategories(1_700_000_000_000),
    }
    storage.setStoredValue(data)

    await expect(repository.initialize()).resolves.toEqual({
      version: 2,
      targets: [],
      categories: data.categories,
      categoryAssignments: [],
    })
    expect(storage.set).toHaveBeenCalledOnce()
  })

  it('rejects invalid v1 data without storage writes', async () => {
    const data = validData()
    data.websites[0].domain = ''
    storage.setStoredValue(data)

    await expect(repository.initialize()).rejects.toMatchObject({
      code: 'invalid-storage-data',
    })
    expect(storage.set).not.toHaveBeenCalled()
  })

  it('rejects conversion failure without storage writes', async () => {
    const data = validData()
    data.websites[0].createdAt = -1
    storage.setStoredValue(data)

    await expect(repository.initialize()).rejects.toMatchObject({
      code: 'invalid-storage-data',
    })
    expect(storage.set).not.toHaveBeenCalled()
  })

  it('rejects invalid converted v2 data without storage writes', async () => {
    const data = validData()
    storage.setStoredValue(data)
    migrationMock.convert.mockReturnValueOnce({
      version: 2,
      targets: [],
      categories: data.categories,
      categoryAssignments: [{
        targetId: 'unknown-target',
        categoryId: null,
      }],
    })

    await expect(repository.initialize()).rejects.toMatchObject({
      code: 'invalid-storage-data',
    })
    expect(storage.set).not.toHaveBeenCalled()
  })

  it('preserves v1 on migration write failure and succeeds on retry', async () => {
    const data = validData()
    storage.setStoredValue(data)
    storage.setWriteError(new Error('write failed'))

    await expect(repository.initialize()).rejects.toMatchObject({
      code: 'storage-write-failure',
    })
    await expect(repository.initialize()).rejects.toMatchObject({
      code: 'storage-write-failure',
    })

    await expect(repository.getData()).resolves.toEqual(data)
    storage.setWriteError(undefined)

    await expect(repository.initialize()).resolves.toEqual(
      expectedV2Data(data),
    )
  })

  it('performs one migration write for concurrent initialization calls', async () => {
    const data = validData()
    storage.setStoredValue(data)

    const [first, second] = await Promise.all([
      repository.initialize(),
      repository.initialize(),
    ])

    expect(first).toEqual(expectedV2Data(data))
    expect(second).toEqual(first)
    expect(storage.set).toHaveBeenCalledTimes(1)
  })

  it('migrates legacy websites to enabled and persists the migration', async () => {
    const data = validData()
    const legacyData = structuredClone(data) as unknown as LegacyWebsiteManagementFixture
    delete legacyData.websites[0].isEnabled
    storage.setStoredValue(legacyData)

    const legacyV1 = {
      ...data,
      websites: data.websites.map((website, index) =>
        index === 0 ? { ...website, isEnabled: true } : website,
      ),
    }
    await expect(repository.initialize()).resolves.toEqual(
      expectedV2Data(legacyV1),
    )
    expect(storage.set).toHaveBeenCalledWith({
      [STORAGE_KEY]: expectedV2Data(legacyV1),
    })

    await expect(repository.initialize()).resolves.toEqual(
      expectedV2Data(legacyV1),
    )
    expect(storage.set).toHaveBeenCalledOnce()
    expect(migrationMock.convert).toHaveBeenCalledTimes(1)
  })

  it('serializes initialize and getData during legacy migration', async () => {
    const data = validData()
    const legacyData = structuredClone(data) as unknown as LegacyWebsiteManagementFixture
    delete legacyData.websites[0].isEnabled
    storage.setStoredValue(legacyData)
    storage.blockNextGet()

    const initializePromise = repository.initialize()
    const getDataPromise = repository.getData()
    await Promise.resolve()

    expect(storage.get).toHaveBeenCalledOnce()
    storage.releaseGet()

    await expect(initializePromise).resolves.toEqual(
      expectedV2Data(data),
    )
    await expect(getDataPromise).resolves.toEqual(expectedV2Data(data))
    expect(storage.set).toHaveBeenCalledOnce()
  })

  it('does not let migration overwrite a newer save', async () => {
    const data = validData()
    const legacyRecord = structuredClone(data) as unknown as LegacyWebsiteManagementFixture
    delete legacyRecord.websites[0].isEnabled
    storage.setStoredValue(legacyRecord)
    storage.blockNextGet()

    const migrationPromise = repository.getData()
    const newerData = validData()
    newerData.websites[0].isEnabled = false
    const savePromise = repository.saveData(newerData)
    await Promise.resolve()

    expect(storage.get).toHaveBeenCalledOnce()
    storage.releaseGet()

    await expect(migrationPromise).resolves.toEqual(data)
    await expect(savePromise).resolves.toBeUndefined()
    await expect(repository.getData()).resolves.toEqual(newerData)
  })

  it('serializes multiple concurrent migration callers', async () => {
    const data = validData()
    const legacyData =
      structuredClone(data) as unknown as LegacyWebsiteManagementFixture
    delete legacyData.websites[0].isEnabled
    storage.setStoredValue(legacyData)

    const results = await Promise.all([
      repository.getData(),
      repository.getData(),
      repository.getData(),
    ])

    expect(results).toEqual([data, data, data])
    expect(storage.set).toHaveBeenCalledOnce()
    expect(storage.get).toHaveBeenCalledTimes(3)
  })

  it.each([true, false])('preserves an existing isEnabled value: %s', async (isEnabled) => {
    const data = validData()
    data.websites[0].isEnabled = isEnabled
    storage.setStoredValue(data)

    await expect(repository.getData()).resolves.toEqual(data)
    expect(storage.set).not.toHaveBeenCalled()
  })

  it('reads and saves valid data', async () => {
    const data = validData()

    await repository.saveData(data)
    await expect(repository.getData()).resolves.toEqual(data)
    expect(storage.set).toHaveBeenCalledWith({ [STORAGE_KEY]: data })
  })

  it('rejects duplicate canonical website domains', async () => {
    const data = cloneData()
    data.websites.push({
      ...data.websites[0],
      id: 'website-2',
      hostname: 'm.example.com',
    })
    storage.setStoredValue(data)

    await expect(repository.getData()).rejects.toMatchObject({
      code: 'invalid-storage-data',
    })
  })

  it('rejects equivalent www and subdomain website domains', async () => {
    const data = cloneData()
    data.websites[0].hostname = 'www.example.com'
    data.websites.push({
      ...data.websites[0],
      id: 'website-2',
      hostname: 'm.example.com',
    })
    storage.setStoredValue(data)

    await expect(repository.getData()).rejects.toMatchObject({
      code: 'invalid-storage-data',
    })
  })

  it.each([
    ['missing default', (data: WebsiteManagementData) => {
      data.categories = data.categories.filter(
        (category) => category.id !== DEFAULT_CATEGORY_DEFINITIONS[0].id,
      )
    }],
    ['modified default ID', (data: WebsiteManagementData) => {
      data.categories[0].id = 'custom-social-media'
    }],
    ['modified default name', (data: WebsiteManagementData) => {
      data.categories[0].name = 'Custom Social'
    }],
    ['incorrect default flag', (data: WebsiteManagementData) => {
      data.categories[0].isDefault = false
    }],
  ])('rejects %s categories in existing storage', async (_name, update) => {
    const data = cloneData()
    update(data)
    storage.setStoredValue(data)

    await expect(repository.getData()).rejects.toMatchObject({
      code: 'invalid-storage-data',
    })
  })

  it('accepts valid custom categories alongside all defaults', async () => {
    const data = cloneData()
    data.categories.push({
      id: 'custom-focus',
      name: 'Focus',
      isDefault: false,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
    })
    storage.setStoredValue(data)

    await expect(repository.getData()).resolves.toEqual(data)
  })

  it('rejects custom categories marked as default', async () => {
    const data = cloneData()
    data.categories.push({
      id: 'custom-focus',
      name: 'Focus',
      isDefault: true,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
    })
    storage.setStoredValue(data)

    await expect(repository.getData()).rejects.toMatchObject({
      code: 'invalid-storage-data',
    })
  })

  it.each([
    ['unsupported schema version', (data: WebsiteManagementData) => ({ ...data, version: 3 }), 'unsupported-schema-version'],
    ['missing websites array', (data: WebsiteManagementData) => ({ ...data, websites: undefined }), 'invalid-storage-data'],
    ['missing categories array', (data: WebsiteManagementData) => ({ ...data, categories: undefined }), 'invalid-storage-data'],
    ['invalid website record', (data: WebsiteManagementData) => ({ ...data, websites: [{ ...data.websites[0], domain: '' }] }), 'invalid-storage-data'],
    ['invalid website enabled value', (data: WebsiteManagementData) => ({ ...data, websites: [{ ...data.websites[0], isEnabled: 'yes' }] }), 'invalid-storage-data'],
    ['invalid category record', (data: WebsiteManagementData) => ({ ...data, categories: [{ ...data.categories[0], name: '' }] }), 'invalid-storage-data'],
    ['duplicate website ID', (data: WebsiteManagementData) => ({ ...data, websites: [data.websites[0], { ...data.websites[0], domain: 'other.com', hostname: 'other.com' }] }), 'invalid-storage-data'],
    ['duplicate category ID', (data: WebsiteManagementData) => ({ ...data, categories: [data.categories[0], { ...data.categories[1], id: data.categories[0].id }] }), 'invalid-storage-data'],
    ['duplicate category name', (data: WebsiteManagementData) => ({ ...data, categories: [data.categories[0], { ...data.categories[1], name: data.categories[0].name }] }), 'invalid-storage-data'],
    ['invalid domain', (data: WebsiteManagementData) => ({ ...data, websites: [{ ...data.websites[0], domain: 'com', hostname: 'com' }] }), 'invalid-storage-data'],
    ['invalid category reference', (data: WebsiteManagementData) => ({ ...data, websites: [{ ...data.websites[0], categoryId: 'missing-category' }] }), 'invalid-storage-data'],
  ])('rejects %s', async (_name, update, code) => {
    storage.setStoredValue(update(cloneData()))

    await expect(repository.getData()).rejects.toMatchObject({ code })
  })

  it('rejects an uninitialized get', async () => {
    await expect(repository.getData()).rejects.toMatchObject({
      code: 'invalid-storage-data',
    })
  })

  it('reports storage read failures', async () => {
    storage.setReadError(new Error('read failed'))

    await expect(repository.getData()).rejects.toMatchObject({
      code: 'storage-read-failure',
    })
  })

  it('reports storage write failures', async () => {
    storage.setWriteError(new Error('write failed'))

    await expect(repository.saveData(validData())).rejects.toMatchObject({
      code: 'storage-write-failure',
    })
  })

  it('recovers the operation queue after a failed operation', async () => {
    storage.setWriteError(new Error('write failed'))

    await expect(repository.saveData(validData())).rejects.toMatchObject({
      code: 'storage-write-failure',
    })

    storage.setWriteError(undefined)
    await expect(repository.saveData(validData())).resolves.toBeUndefined()
    await expect(repository.getData()).resolves.toEqual(validData())
  })

  it('allows initialization to be retried after a failure', async () => {
    storage.setWriteError(new Error('write failed'))

    await expect(repository.initialize()).rejects.toMatchObject({
      code: 'storage-write-failure',
    })

    storage.setWriteError(undefined)
    const data = requireV1Data(await repository.initialize())

    expect(data.websites).toEqual([])
    expect(data.categories).toHaveLength(6)
    expect(storage.set).toHaveBeenCalledTimes(2)
  })

  it('reports unavailable Chrome storage', async () => {
    vi.stubGlobal('chrome', undefined)

    await expect(repository.getData()).rejects.toMatchObject({
      code: 'storage-unavailable',
    })
  })
})
