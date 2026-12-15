import { describe, expect, it, vi } from 'vitest'
import { buildDnrRules } from '../src/dnr/dnr-rule-builder.ts'
import { BlockingPolicyProvider } from '../src/services/blocking-policy-provider.ts'
import type { TargetWithCategory } from '../src/services/target-management-service.ts'
import type { DnrOwnershipRegistry } from '../src/types/dnr-synchronization.ts'
import { createEmptyUsageData, validateUsageData, type UsageData } from '../src/types/usage-data.ts'
import { localCalendarDate } from '../src/storage/usage-data-repository.ts'

const timestamp = 1_741_852_800_000

function targetRow(
  id: string,
  overrides: Partial<TargetWithCategory['target']> = {},
  categoryId: string | null = null,
): TargetWithCategory {
  return {
    target: {
      id,
      name: `${id}.example`,
      scope: 'registrable-domain',
      domains: [`${id}.example`],
      isEnabled: true,
      source: 'manual',
      createdAt: timestamp,
      updatedAt: timestamp,
      ...overrides,
    },
    categoryId,
  }
}

function ownershipRegistry(targetIds: readonly string[]): DnrOwnershipRegistry {
  const assignments = targetIds.flatMap((targetId, index) => [
    { targetId, role: 'main-frame-redirect' as const, ruleId: 150_000 + index * 2 },
    { targetId, role: 'other-resource-block' as const, ruleId: 150_001 + index * 2 },
  ])
  return {
    schemaVersion: 4,
    assignments,
    retiredAssignments: [],
    managedRuleIds: assignments.map(({ ruleId }) => ruleId),
    lastConfirmedGenerationId: null,
  }
}

function usageData(options: {
  targetIds?: readonly string[]
  dailyLimitMs?: number | null
  sessionLimitMs?: number | null
  dailyUsage?: UsageData['dailyUsage']
  sessions?: UsageData['sessions']
} = {}): UsageData {
  const base = createEmptyUsageData()
  const targetIds = options.targetIds ?? ['target-a']
  return validateUsageData({
    ...base,
    targetLimits: targetIds.map((targetId) => ({
      targetId,
      dailyLimitMs: options.dailyLimitMs ?? null,
      sessionLimitMs: options.sessionLimitMs ?? null,
      updatedAtMs: timestamp,
    })),
    dailyUsage: options.dailyUsage ?? [],
    sessions: options.sessions ?? [],
  })
}

function activeSession(targetId: string, accumulatedMs: number, limitMs: number) {
  return {
    sessionId: `session-${targetId}`,
    targetId,
    accumulatedMs,
    effectiveSessionLimitMs: limitMs,
    startedAtMs: timestamp - accumulatedMs,
    lastCheckpointAtMs: timestamp,
    completedAtMs: null,
    gracePeriod: null,
    warnings: { warned75Percent: false, warned90Percent: false },
  }
}

function dailyRecord(targetId: string, day: string, accumulatedMs: number, limitMs: number) {
  return {
    targetId,
    localDate: day,
    accumulatedMs,
    effectiveDailyLimitMs: limitMs,
    warnings: { warned75Percent: false, warned90Percent: false },
  }
}

function createProvider(options: {
  rows?: TargetWithCategory[]
  usage?: UsageData
  now?: number
} = {}) {
  let rows = options.rows ?? [targetRow('target-a')]
  let usage = options.usage ?? usageData({ targetIds: rows.map(({ target }) => target.id) })
  const targets = { getTargets: vi.fn(async () => rows) }
  const usageRepository = { getData: vi.fn(async () => usage) }
  const registryRepository = {
    load: vi.fn(async () => ownershipRegistry(rows.map(({ target }) => target.id))),
  }
  const provider = new BlockingPolicyProvider(
    targets,
    usageRepository,
    registryRepository,
    () => options.now ?? timestamp,
  )
  return {
    provider,
    targets,
    usageRepository,
    registryRepository,
    setRows(value: TargetWithCategory[]) { rows = value },
    setUsage(value: UsageData) { usage = value },
  }
}

describe('BlockingPolicyProvider', () => {
  it('returns no rules when there are no targets or active policies', async () => {
    const harness = createProvider({ rows: [], usage: usageData({ targetIds: [] }) })

    const snapshot = await harness.provider.getSnapshot()

    expect(snapshot.blockingRules).toEqual([])
    expect(snapshot.targets).toEqual([])
    expect(snapshot.categoryAssignments).toEqual([])
  })

  it('derives a deterministic manual rule and DNR rules for an enabled selected target', async () => {
    const harness = createProvider()

    const snapshot = await harness.provider.getSnapshot()

    expect(snapshot.blockingRules.map(({ id, source, explanation }) => ({ id, source, explanation }))).toEqual([
      {
        id: 'manual-website:target-a',
        source: 'manual-website',
        explanation: { code: 'selected-target', message: 'target-a.example is selected for blocking.' },
      },
    ])
    expect(buildDnrRules(snapshot)).toHaveLength(2)
  })

  it('derives daily and active-session restrictions as independent rules', async () => {
    const day = localCalendarDate(timestamp)
    const harness = createProvider({
      usage: usageData({
        dailyLimitMs: 100,
        sessionLimitMs: 50,
        dailyUsage: [dailyRecord('target-a', day, 100, 100)],
        sessions: [activeSession('target-a', 50, 50)],
      }),
    })

    const snapshot = await harness.provider.getSnapshot()

    expect(snapshot.blockingRules.map(({ source }) => source)).toEqual([
      'manual-website',
      'daily-usage-limit',
      'session-restriction',
    ])
    expect(buildDnrRules(snapshot)).toHaveLength(2)
  })

  it('clearing the daily reason leaves the independent session reason active', async () => {
    const day = localCalendarDate(timestamp)
    const harness = createProvider({
      usage: usageData({
        dailyLimitMs: 100,
        sessionLimitMs: 50,
        dailyUsage: [dailyRecord('target-a', day, 100, 100)],
        sessions: [activeSession('target-a', 50, 50)],
      }),
    })
    await harness.provider.getSnapshot()
    harness.setUsage(usageData({
      dailyLimitMs: 100,
      sessionLimitMs: 50,
      dailyUsage: [dailyRecord('target-a', day, 90, 100)],
      sessions: [activeSession('target-a', 50, 50)],
    }))

    const snapshot = await harness.provider.getSnapshot()

    expect(snapshot.blockingRules.map(({ source }) => source)).toEqual([
      'manual-website',
      'session-restriction',
    ])
  })

  it('does not generate any rule for a disabled target', async () => {
    const harness = createProvider({
      rows: [targetRow('target-a', { isEnabled: false })],
      usage: usageData({ targetIds: ['target-a'], dailyLimitMs: 0, sessionLimitMs: 0 }),
    })

    expect((await harness.provider.getSnapshot()).blockingRules).toEqual([])
  })

  it('recomputes category assignments from persisted target state', async () => {
    const harness = createProvider({ rows: [targetRow('target-a', {}, 'category-old')] })
    const before = await harness.provider.getSnapshot()
    harness.setRows([targetRow('target-a', {}, 'category-new')])

    const after = await harness.provider.getSnapshot()

    expect(before.categoryAssignments).toEqual([{ targetId: 'target-a', categoryId: 'category-old' }])
    expect(after.categoryAssignments).toEqual([{ targetId: 'target-a', categoryId: 'category-new' }])
    expect(after.blockingRules.map(({ id }) => id)).toEqual(before.blockingRules.map(({ id }) => id))
  })

  it('reconstructs the same snapshot after provider restart from persisted repositories', async () => {
    const day = localCalendarDate(timestamp)
    const options = {
      rows: [targetRow('target-a', {}, 'default-social-media')],
      usage: usageData({
        dailyLimitMs: 1,
        dailyUsage: [dailyRecord('target-a', day, 2, 1)],
      }),
    }
    const first = createProvider(options)
    const expected = await first.provider.getSnapshot()
    const restarted = createProvider(options)
    const actual = await restarted.provider.getSnapshot()

    expect(actual.targets).toEqual(expected.targets)
    expect(actual.categoryAssignments).toEqual(expected.categoryAssignments)
    expect(actual.blockingRules.map(({ id, source, active, explanation }) => ({ id, source, active, explanation })))
      .toEqual(expected.blockingRules.map(({ id, source, active, explanation }) => ({ id, source, active, explanation })))
    expect(buildDnrRules(actual)).toEqual(buildDnrRules(expected))
  })

  it('clears yesterday daily limits at the next local midnight and exposes that transition', async () => {
    const now = new Date(2025, 2, 1, 23, 59, 0, 0).getTime()
    const day = localCalendarDate(now)
    const harness = createProvider({
      now,
      usage: usageData({
        dailyLimitMs: 100,
        dailyUsage: [dailyRecord('target-a', day, 100, 100)],
      }),
    })
    const beforeMidnight = await harness.provider.getSnapshot()

    const afterMidnight = await harness.provider.getSnapshot(beforeMidnight.nextEvaluationAtMs)

    expect(beforeMidnight.blockingRules.map(({ source }) => source)).toContain('daily-usage-limit')
    expect(afterMidnight.now).toBe(beforeMidnight.nextEvaluationAtMs)
    expect(afterMidnight.blockingRules.map(({ source }) => source)).not.toContain('daily-usage-limit')
    expect(localCalendarDate(afterMidnight.now)).not.toBe(day)
  })

  it('fails safely when persisted usage data is missing or invalid', async () => {
    const missing = createProvider()
    missing.usageRepository.getData.mockRejectedValueOnce(new Error('usage storage is missing'))
    await expect(missing.provider.getSnapshot()).rejects.toThrow('usage storage is missing')

    const invalid = createProvider()
    invalid.setUsage({ ...createEmptyUsageData(), schemaVersion: 99 } as unknown as UsageData)
    await expect(invalid.provider.getSnapshot()).rejects.toThrow()
  })

  it('validates registry ownership against the current persisted targets', async () => {
    const harness = createProvider()
    harness.registryRepository.load.mockResolvedValueOnce(ownershipRegistry([]))

    await expect(harness.provider.getSnapshot()).rejects.toThrow('Target target-a has no DNR rule assignments.')
  })
})
