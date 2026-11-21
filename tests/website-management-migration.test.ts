import { describe, expect, it } from 'vitest'
import { convertWebsiteManagementDataToTargetManagementData } from '../src/migrations/website-management-migration.ts'
import {
  createDefaultCategories,
  type WebsiteManagementData,
} from '../src/types/website-management.ts'

function createData(
  overrides: Partial<WebsiteManagementData> = {},
): WebsiteManagementData {
  return {
    version: 1,
    websites: [],
    categories: createDefaultCategories(1_700_000_000_000),
    ...overrides,
  }
}

describe('convertWebsiteManagementDataToTargetManagementData', () => {
  it('converts an empty v1 website collection', () => {
    const input = createData()

    expect(convertWebsiteManagementDataToTargetManagementData(input)).toEqual({
      version: 2,
      targets: [],
      categories: input.categories,
      categoryAssignments: [],
    })
  })

  it('converts one website into a registrable-domain manual target', () => {
    const input = createData({
      websites: [{
        id: 'website-1',
        domain: 'example.com',
        hostname: 'www.example.com',
        categoryId: 'default-gaming',
        isEnabled: true,
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_001,
      }],
    })

    expect(convertWebsiteManagementDataToTargetManagementData(input)).toEqual({
      version: 2,
      targets: [{
        id: 'website-1',
        name: 'example.com',
        scope: 'registrable-domain',
        domains: ['example.com'],
        isEnabled: true,
        source: 'manual',
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_001,
      }],
      categories: input.categories,
      categoryAssignments: [{
        targetId: 'website-1',
        categoryId: 'default-gaming',
      }],
    })
  })

  it('converts multiple websites and preserves IDs, enabled states, and timestamps', () => {
    const input = createData({
      websites: [
        {
          id: 'stable-a',
          domain: 'a.example',
          hostname: 'www.a.example',
          categoryId: 'default-social-media',
          isEnabled: true,
          createdAt: 1,
          updatedAt: 2,
        },
        {
          id: 'stable-b',
          domain: 'b.example',
          hostname: 'b.example',
          categoryId: null,
          isEnabled: false,
          createdAt: 3,
          updatedAt: 4,
        },
      ],
    })

    const output = convertWebsiteManagementDataToTargetManagementData(input)

    expect(output.targets.map((target) => target.id))
      .toEqual(['stable-a', 'stable-b'])
    expect(output.targets.map((target) => target.isEnabled))
      .toEqual([true, false])
    expect(output.targets.map((target) => [target.createdAt, target.updatedAt]))
      .toEqual([[1, 2], [3, 4]])
  })

  it('uses domain rather than hostname for name and domains', () => {
    const input = createData({
      websites: [{
        id: 'website-1',
        domain: 'example.com',
        hostname: 'www.example.com',
        categoryId: null,
        isEnabled: true,
        createdAt: 1,
        updatedAt: 1,
      }],
    })

    const output = convertWebsiteManagementDataToTargetManagementData(input)

    expect(output.targets[0].name).toBe('example.com')
    expect(output.targets[0].domains).toEqual(['example.com'])
  })

  it('preserves all categories and null category assignments', () => {
    const input = createData({
      websites: [{
        id: 'website-1',
        domain: 'example.com',
        hostname: 'example.com',
        categoryId: null,
        isEnabled: true,
        createdAt: 1,
        updatedAt: 1,
      }],
    })

    const output = convertWebsiteManagementDataToTargetManagementData(input)

    expect(output.categories).toEqual(input.categories)
    expect(output.categoryAssignments).toEqual([
      { targetId: 'website-1', categoryId: null },
    ])
  })

  it('does not mutate input or return shared category objects', () => {
    const input = createData({
      websites: [{
        id: 'website-1',
        domain: 'example.com',
        hostname: 'example.com',
        categoryId: 'default-gaming',
        isEnabled: true,
        createdAt: 1,
        updatedAt: 1,
      }],
    })
    const before = structuredClone(input)

    const output = convertWebsiteManagementDataToTargetManagementData(input)
    output.categories[0].name = 'Changed'

    expect(input).toEqual(before)
  })

  it('defaults a legacy website missing isEnabled to enabled', () => {
    const input = createData()
    const legacyInput = {
      ...input,
      websites: [{
        id: 'legacy-1',
        domain: 'example.com',
        hostname: 'example.com',
        categoryId: null,
        createdAt: 1,
        updatedAt: 1,
      }],
    }

    const output = convertWebsiteManagementDataToTargetManagementData(legacyInput)

    expect(output.targets[0].isEnabled).toBe(true)
  })

  it('rejects invalid IDs and domains', () => {
    for (const website of [
      {
        id: '',
        domain: 'example.com',
        hostname: 'example.com',
        categoryId: null,
        isEnabled: true,
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 'website-1',
        domain: '',
        hostname: '',
        categoryId: null,
        isEnabled: true,
        createdAt: 1,
        updatedAt: 1,
      },
    ]) {
      expect(() => convertWebsiteManagementDataToTargetManagementData(
        createData({ websites: [website] }),
      )).toThrow()
    }
  })

  it('rejects invalid target timestamps', () => {
    for (const [createdAt, updatedAt] of [
      [-1, 1],
      [2, 1],
      [Number.NaN, 1],
    ]) {
      expect(() => convertWebsiteManagementDataToTargetManagementData(
        createData({
          websites: [{
            id: 'website-1',
            domain: 'example.com',
            hostname: 'example.com',
            categoryId: null,
            isEnabled: true,
            createdAt,
            updatedAt,
          }],
        }),
      )).toThrow()
    }
  })

  it('rejects invalid category references', () => {
    expect(() => convertWebsiteManagementDataToTargetManagementData(
      createData({
        websites: [{
          id: 'website-1',
          domain: 'example.com',
          hostname: 'example.com',
          categoryId: 'missing-category',
          isEnabled: true,
          createdAt: 1,
          updatedAt: 1,
        }],
      }),
    )).toThrow()
  })

  it('rejects duplicate websites and malformed legacy records', () => {
    const duplicate = createData({
      websites: [
        {
          id: 'website-1',
          domain: 'example.com',
          hostname: 'example.com',
          categoryId: null,
          isEnabled: true,
          createdAt: 1,
          updatedAt: 1,
        },
        {
          id: 'website-2',
          domain: 'example.com',
          hostname: 'example.com',
          categoryId: null,
          isEnabled: true,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    })

    expect(() => convertWebsiteManagementDataToTargetManagementData(duplicate))
      .toThrow()

    expect(() => convertWebsiteManagementDataToTargetManagementData({
      ...createData(),
      websites: [null],
    })).toThrow()
  })
})
