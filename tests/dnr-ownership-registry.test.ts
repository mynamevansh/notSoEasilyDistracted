import { describe, expect, it } from 'vitest'
import {
  DNR_OWNERSHIP_REGISTRY_V3_SCHEMA_VERSION,
  DNR_OWNERSHIP_REGISTRY_SCHEMA_VERSION,
  DnrOwnershipRegistryValidationError,
  migrateDnrOwnershipRegistry,
  validateDnrOwnershipRegistry,
} from '../src/types/dnr-synchronization.ts'

function rolePair(targetId: string, firstRuleId: number) {
  return [
    { targetId, role: 'main-frame-redirect', ruleId: firstRuleId },
    { targetId, role: 'other-resource-block', ruleId: firstRuleId + 1 },
  ]
}

function validRegistry(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: DNR_OWNERSHIP_REGISTRY_SCHEMA_VERSION,
    assignments: [],
    retiredAssignments: [],
    managedRuleIds: [],
    lastConfirmedGenerationId: null,
    ...overrides,
  }
}

describe('validateDnrOwnershipRegistry', () => {
  it('accepts an empty V4 registry', () => {
    expect(validateDnrOwnershipRegistry(validRegistry())).toEqual(validRegistry())
  })

  it('accepts both stable rule roles for one target', () => {
    const registry = validRegistry({
      assignments: rolePair('target-a', 150_000),
      managedRuleIds: [150_000, 150_001],
    })
    expect(validateDnrOwnershipRegistry(registry)).toEqual(registry)
  })

  it('accepts unique role assignments across multiple targets', () => {
    const registry = validRegistry({
      assignments: [...rolePair('target-a', 150_000), ...rolePair('target-b', 150_002)],
      managedRuleIds: [150_000, 150_001, 150_002, 150_003],
    })
    expect(validateDnrOwnershipRegistry(registry)).toEqual(registry)
  })

  it('accepts positive legacy managed IDs without assigning them to targets', () => {
    const registry = validRegistry({ managedRuleIds: [101, 205, 150_000] })
    expect(validateDnrOwnershipRegistry(registry)).toEqual(registry)
  })

  it('preserves extra managed IDs and assigned roles unchanged', () => {
    const assignments = rolePair('target-a', 150_000)
    const registry = validRegistry({
      assignments,
      managedRuleIds: [101, 150_000, 150_001, 175_000],
    })
    expect(validateDnrOwnershipRegistry(registry)).toBe(registry)
    expect(registry.assignments).toBe(assignments)
  })

  it('rejects an assignment outside the allocator range even when owned', () => {
    expect(() => validateDnrOwnershipRegistry(validRegistry({
      assignments: [
        { targetId: 'target-a', role: 'main-frame-redirect', ruleId: 101 },
        { targetId: 'target-a', role: 'other-resource-block', ruleId: 150_001 },
      ],
      managedRuleIds: [101, 150_001],
    }))).toThrowError(expect.objectContaining({ code: 'invalid-rule-id' }))
  })

  it('rejects invalid and duplicate roles', () => {
    expect(() => validateDnrOwnershipRegistry(validRegistry({
      assignments: [
        { targetId: 'target-a', role: 'manual', ruleId: 150_000 },
        { targetId: 'target-a', role: 'other-resource-block', ruleId: 150_001 },
      ],
      managedRuleIds: [150_000, 150_001],
    }))).toThrowError(expect.objectContaining({ code: 'invalid-rule-role' }))

    expect(() => validateDnrOwnershipRegistry(validRegistry({
      assignments: [
        { targetId: 'target-a', role: 'main-frame-redirect', ruleId: 150_000 },
        { targetId: 'target-a', role: 'main-frame-redirect', ruleId: 150_001 },
      ],
      managedRuleIds: [150_000, 150_001],
    }))).toThrowError(expect.objectContaining({ code: 'duplicate-target-role-assignment' }))
  })

  it('rejects incomplete target role pairs', () => {
    expect(() => validateDnrOwnershipRegistry(validRegistry({
      assignments: [{ targetId: 'target-a', role: 'main-frame-redirect', ruleId: 150_000 }],
      managedRuleIds: [150_000],
    }))).toThrowError(expect.objectContaining({ code: 'incomplete-target-assignments' }))
  })

  it('validates target references and complete assignments when target IDs are supplied', () => {
    const registry = validRegistry({
      assignments: rolePair('target-a', 150_000),
      managedRuleIds: [150_000, 150_001],
    })
    expect(() => validateDnrOwnershipRegistry(registry, ['target-b']))
      .toThrowError(expect.objectContaining({ code: 'unknown-target-reference' }))
    expect(() => validateDnrOwnershipRegistry(validRegistry(), ['target-a']))
      .toThrowError(expect.objectContaining({ code: 'missing-target-assignment' }))
    expect(validateDnrOwnershipRegistry(registry, ['target-a'])).toEqual(registry)
  })

  it('accepts retired role pairs for removed targets and keeps them reserved', () => {
    const registry = validRegistry({
      retiredAssignments: rolePair('removed-target', 150_010),
      managedRuleIds: [150_010, 150_011],
    })
    expect(validateDnrOwnershipRegistry(registry, [])).toEqual(registry)
  })

  it('rejects duplicate active and retired ownership IDs', () => {
    expect(() => validateDnrOwnershipRegistry(validRegistry({
      assignments: rolePair('target-a', 150_000),
      retiredAssignments: rolePair('removed-target', 150_000),
      managedRuleIds: [150_000, 150_001],
    }))).toThrowError(expect.objectContaining({ code: 'duplicate-assignment-rule-id' }))
  })

  it('requires retired assignment IDs to be reserved and retired target pairs to be complete', () => {
    expect(() => validateDnrOwnershipRegistry(validRegistry({
      retiredAssignments: rolePair('removed-target', 150_000),
      managedRuleIds: [150_000],
    }))).toThrowError(expect.objectContaining({ code: 'assignment-not-owned' }))

    expect(() => validateDnrOwnershipRegistry(validRegistry({
      retiredAssignments: [{ targetId: 'removed-target', role: 'main-frame-redirect', ruleId: 150_000 }],
      managedRuleIds: [150_000],
    }))).toThrowError(expect.objectContaining({ code: 'incomplete-retired-target-assignments' }))
  })

  it('rejects duplicate assignment rule IDs', () => {
    expect(() => validateDnrOwnershipRegistry(validRegistry({
      assignments: [
        { targetId: 'target-a', role: 'main-frame-redirect', ruleId: 150_000 },
        { targetId: 'target-a', role: 'other-resource-block', ruleId: 150_000 },
      ],
      managedRuleIds: [150_000],
    }))).toThrowError(expect.objectContaining({ code: 'duplicate-assignment-rule-id' }))
  })

  it('rejects duplicate managed rule IDs', () => {
    expect(() => validateDnrOwnershipRegistry(validRegistry({
      managedRuleIds: [150_000, 150_000],
    }))).toThrowError(expect.objectContaining({ code: 'duplicate-managed-rule-id' }))
  })

  it('rejects assignment rule IDs absent from managed IDs', () => {
    expect(() => validateDnrOwnershipRegistry(validRegistry({
      assignments: rolePair('target-a', 150_000),
      managedRuleIds: [150_001],
    }))).toThrowError(expect.objectContaining({ code: 'assignment-not-owned' }))
  })

  it('rejects invalid target IDs', () => {
    for (const targetId of ['', '   ', ' target-a', 'target-a ', 123]) {
      expect(() => validateDnrOwnershipRegistry(validRegistry({
        assignments: rolePair(targetId as string, 150_000),
        managedRuleIds: [150_000, 150_001],
      }))).toThrowError(expect.objectContaining({ code: 'invalid-target-id' }))
    }
  })

  it('rejects invalid rule IDs', () => {
    for (const ruleId of [0, -1, 1.5, Number.NaN, Infinity, 99_999, 200_000]) {
      expect(() => validateDnrOwnershipRegistry(validRegistry({
        assignments: [
          { targetId: 'target-a', role: 'main-frame-redirect', ruleId },
          { targetId: 'target-a', role: 'other-resource-block', ruleId: 150_001 },
        ],
        managedRuleIds: [ruleId, 150_001],
      }))).toThrowError(expect.objectContaining({ code: 'invalid-rule-id' }))
    }
  })

  it('rejects invalid managed IDs', () => {
    for (const ruleId of [0, -1, 150_000.5, Number.NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => validateDnrOwnershipRegistry(validRegistry({
        managedRuleIds: [ruleId],
      }))).toThrowError(expect.objectContaining({ code: 'invalid-rule-id' }))
    }
  })

  it('rejects sparse assignment and managed ID arrays', () => {
    expect(() => validateDnrOwnershipRegistry(validRegistry({
      assignments: new Array(1),
    }))).toThrowError(expect.objectContaining({ code: 'invalid-assignment' }))
    expect(() => validateDnrOwnershipRegistry(validRegistry({
      managedRuleIds: new Array(1),
    }))).toThrowError(expect.objectContaining({ code: 'missing-managed-rule-ids' }))
  })

  it('rejects malformed assignment objects', () => {
    for (const assignment of [
      null,
      'target-a',
      {},
      { targetId: 'target-a', role: 'main-frame-redirect' },
      { targetId: 'target-a', ruleId: 150_000 },
      { targetId: 'target-a', role: 'main-frame-redirect', ruleId: 150_000, enabled: true },
    ]) {
      expect(() => validateDnrOwnershipRegistry(validRegistry({
        assignments: [assignment],
        managedRuleIds: [150_000],
      }))).toThrowError(expect.objectContaining({ code: 'invalid-assignment' }))
    }
  })

  it('rejects unsupported schema versions', () => {
    for (const schemaVersion of [1, 2, 3, 5, '4', null]) {
      expect(() => validateDnrOwnershipRegistry(validRegistry({ schemaVersion })))
        .toThrowError(expect.objectContaining({ code: 'invalid-schema-version' }))
    }

    expect(() => validateDnrOwnershipRegistry(validRegistry({ schemaVersion: 3 })))
      .toThrowError('DNR ownership registry schemaVersion must be 4.')
  })

  it('preserves the confirmed generation ID', () => {
    const registry = validRegistry({ lastConfirmedGenerationId: 'generation-123' })
    expect(validateDnrOwnershipRegistry(registry).lastConfirmedGenerationId)
      .toBe('generation-123')
  })

  it('rejects invalid generation metadata', () => {
    for (const lastConfirmedGenerationId of [123, '', '   ', ' generation', 'generation ', undefined]) {
      expect(() => validateDnrOwnershipRegistry(validRegistry({ lastConfirmedGenerationId })))
        .toThrowError(expect.objectContaining({ code: 'invalid-generation-id' }))
    }
  })

  it('exposes typed registry validation errors', () => {
    try {
      validateDnrOwnershipRegistry(validRegistry({ schemaVersion: 2 }))
      throw new Error('Expected registry validation to fail.')
    } catch (error) {
      expect(error).toBeInstanceOf(DnrOwnershipRegistryValidationError)
      expect(error).toMatchObject({ code: 'invalid-schema-version' })
    }
  })

  it('preserves unassigned managed IDs and does not assign them by numeric range', () => {
    const registry = validRegistry({
      assignments: [],
      managedRuleIds: [150_000, 150_001],
      lastConfirmedGenerationId: 'old-generation',
    })
    expect(validateDnrOwnershipRegistry(registry).managedRuleIds).toEqual([150_000, 150_001])
  })

  it('migrates V3 assignments and opaque reservations to V4 without inventing tombstones', () => {
    const v3 = {
      schemaVersion: DNR_OWNERSHIP_REGISTRY_V3_SCHEMA_VERSION,
      assignments: rolePair('target-a', 150_000),
      managedRuleIds: [101, 150_000, 150_001, 175_000],
      lastConfirmedGenerationId: 'generation-v3',
    }

    expect(migrateDnrOwnershipRegistry(v3)).toEqual({
      schemaVersion: DNR_OWNERSHIP_REGISTRY_SCHEMA_VERSION,
      assignments: v3.assignments,
      retiredAssignments: [],
      managedRuleIds: v3.managedRuleIds,
      lastConfirmedGenerationId: 'generation-v3',
    })
  })
})
