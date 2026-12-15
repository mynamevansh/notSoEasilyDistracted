import { describe, expect, it } from 'vitest'
import { accountUsage, type UsageAccountingEvent } from '../src/engines/usage/usage-accounting-engine.ts'
import {
  createEmptyUsageData,
  validateUsageData,
  type SessionUsageRecord,
  type UsageData,
  type UsageWarningState,
} from '../src/types/usage-data.ts'

const context = { tabId: 3, windowId: 1, documentId: 'doc-3' } as const
const warnings = (): UsageWarningState => ({ warned75Percent: false, warned90Percent: false })

function usageData(options: {
  targetIds?: string[]
  dailyLimitMs?: number | null
  sessionLimitMs?: number | null
  dailyUsage?: UsageData['dailyUsage']
  sessions?: UsageData['sessions']
  checkpoint?: UsageData['checkpoint']
} = {}): UsageData {
  const ids = options.targetIds ?? ['target-a']
  return validateUsageData({
    ...createEmptyUsageData(),
    targetLimits: ids.map((targetId) => ({
      targetId,
      dailyLimitMs: options.dailyLimitMs === undefined ? 10_000 : options.dailyLimitMs,
      sessionLimitMs: options.sessionLimitMs === undefined ? 5_000 : options.sessionLimitMs,
      updatedAtMs: 1_000,
    })),
    dailyUsage: options.dailyUsage ?? [],
    sessions: options.sessions ?? [],
    checkpoint: options.checkpoint ?? createEmptyUsageData().checkpoint,
  })
}

function confirmedUsageData(overrides: Partial<Parameters<typeof usageData>[0]> = {}): UsageData {
  return usageData({
    dailyUsage: [{
      targetId: 'target-a',
      localDate: '2025-03-01',
      accumulatedMs: 200,
      effectiveDailyLimitMs: 10_000,
      warnings: warnings(),
    }],
    sessions: [activeSession('target-a', { accumulatedMs: 300 })],
    checkpoint: checkpoint(1_000, 'target-a'),
    ...overrides,
  })
}

function activeSession(
  targetId = 'target-a',
  overrides: Partial<SessionUsageRecord> = {},
): SessionUsageRecord {
  return {
    sessionId: `session-${targetId}`,
    targetId,
    accumulatedMs: 0,
    effectiveSessionLimitMs: 5_000,
    startedAtMs: 1_000,
    lastCheckpointAtMs: 1_000,
    completedAtMs: null,
    gracePeriod: null,
    warnings: warnings(),
    ...overrides,
  }
}

function checkpoint(atMs = 1_000, targetId: string | null = null): UsageData['checkpoint'] {
  return {
    accountingStatus: 'paused',
    pauseReason: 'recovery-required',
    lastAccountedTargetId: targetId,
    activeContext: null,
    lastTrustworthyTimestampMs: atMs,
    accountedThroughTimestampMs: atMs,
  }
}

function accountEvent(overrides: Partial<Extract<UsageAccountingEvent, { type: 'account-interval' }>> = {}) {
  return {
    type: 'account-interval' as const,
    timestampAssessment: 'trusted' as const,
    intervalStartMs: 1_000,
    intervalEndMs: 2_000,
    elapsedMs: 1_000,
    localDate: '2025-03-01',
    eligible: true,
    attribution: { status: 'qualified' as const, targetId: 'target-a' },
    activeContext: context,
    ...overrides,
  }
}

function account(data: UsageData, event: UsageAccountingEvent = accountEvent()) {
  return accountUsage(data, event)
}

describe('pure usage accounting engine', () => {
  it('accumulates an explicitly eligible interval for a qualified target', () => {
    const before = usageData()
    const result = account(before)

    expect(result.status).toBe('accepted')
    expect(result.reason).toBe('usage-accounted')
    expect(result.proposedData.dailyUsage[0]).toMatchObject({
      targetId: 'target-a', localDate: '2025-03-01', accumulatedMs: 1_000,
    })
    expect(result.proposedData.sessions[0]).toMatchObject({
      targetId: 'target-a', accumulatedMs: 1_000, effectiveSessionLimitMs: 5_000,
    })
    expect(result.proposedData.checkpoint.accountedThroughTimestampMs).toBe(2_000)
    expect(before.dailyUsage).toEqual([])
    expect(before.sessions).toEqual([])
  })

  it('ignores ineligible intervals without charging any target', () => {
    const result = account(usageData(), accountEvent({
      eligible: false,
      ineligibleReason: 'background-tab',
    }))

    expect(result.status).toBe('ignored')
    expect(result.reason).toBe('ineligible-interval')
    expect(result.proposedData.dailyUsage).toEqual([])
    expect(result.proposedData.sessions).toEqual([])
    expect(result.proposedData.checkpoint.accountedThroughTimestampMs).toBe(2_000)
  })

  it.each([
    ['unmatched', { status: 'unmatched' as const }],
    ['ambiguous', { status: 'ambiguous' as const }],
    ['invalid', { status: 'invalid' as const }],
    ['disabled', { status: 'disabled' as const }],
    ['unconfigured', { status: 'unconfigured' as const }],
  ])('does not charge a %s attribution', (_name, attribution) => {
    const result = account(usageData(), accountEvent({ attribution }))
    expect(result.status).toBe('ignored')
    expect(result.proposedData.dailyUsage).toEqual([])
    expect(result.proposedData.sessions).toEqual([])
  })

  it('does not count the same interval twice', () => {
    const data = usageData()
    const first = account(data)
    const duplicate = account(first.proposedData, accountEvent())

    expect(duplicate.status).toBe('ignored')
    expect(duplicate.reason).toBe('duplicate-interval')
    expect(duplicate.proposedData.dailyUsage[0].accumulatedMs).toBe(1_000)
    expect(duplicate.proposedData.sessions[0].accumulatedMs).toBe(1_000)
  })

  it('does not account for time gaps between explicit intervals', () => {
    const first = account(usageData())
    const later = account(first.proposedData, accountEvent({
      intervalStartMs: 10_000,
      intervalEndMs: 10_100,
      elapsedMs: 100,
    }))

    expect(later.proposedData.dailyUsage[0].accumulatedMs).toBe(1_100)
    expect(later.proposedData.sessions[0].accumulatedMs).toBe(1_100)
  })

  it.each([
    ['negative elapsed time', { elapsedMs: -1 }],
    ['fractional elapsed time', { elapsedMs: 0.5 }],
    ['unsafe elapsed time', { elapsedMs: Number.MAX_SAFE_INTEGER + 1 }],
    ['duration/timestamp mismatch', { intervalEndMs: 2_001 }],
  ])('pauses safely for %s', (_name, overrides) => {
    const before = confirmedUsageData()
    const result = account(before, accountEvent(overrides))
    expect(result.status).toBe('paused')
    expect(result.proposedData.checkpoint.pauseReason).toBe('recovery-required')
    expect(result.proposedData.dailyUsage).toEqual(before.dailyUsage)
    expect(result.proposedData.sessions).toEqual(before.sessions)
    expect(result.proposedData.checkpoint.accountingStatus).toBe('paused')
  })

  it.each([
    ['negative timestamp', { intervalStartMs: -1 }],
    ['backwards interval', { intervalStartMs: 2_000, intervalEndMs: 1_000, elapsedMs: -1 }],
  ])('clears checkpoint identity for %s clock corruption', (_name, overrides) => {
    const before = confirmedUsageData()
    const result = account(before, accountEvent(overrides))

    expect(result.status).toBe('paused')
    expect(result.reason).toBe('untrusted-timestamp')
    expect(result.proposedData.checkpoint.pauseReason).toBe('clock-anomaly')
    expect(result.proposedData.checkpoint.lastAccountedTargetId).toBeNull()
    expect(result.proposedData.checkpoint.activeContext).toBeNull()
    expect(result.proposedData.dailyUsage).toEqual(before.dailyUsage)
    expect(result.proposedData.sessions).toEqual(before.sessions)
  })

  it('preserves checkpoint A when an invalid interval claims target B', () => {
    const before = confirmedUsageData({ targetIds: ['target-a', 'target-b'] })
    const result = account(before, accountEvent({
      elapsedMs: 999,
      attribution: { status: 'qualified', targetId: 'target-b' },
    }))

    expect(result.status).toBe('paused')
    expect(result.proposedData.checkpoint.lastAccountedTargetId).toBe('target-a')
    expect(result.proposedData.checkpoint.activeContext).toBeNull()
    expect(result.proposedData.dailyUsage).toEqual(before.dailyUsage)
    expect(result.proposedData.sessions).toEqual(before.sessions)
  })

  it('preserves an established checkpoint identity for idle and unfocused pauses', () => {
    const before = confirmedUsageData()
    const idle = account(before, {
      type: 'target-paused', timestampAssessment: 'trusted', targetId: 'target-a',
      atMs: 2_000, localDate: '2025-03-01', activeContext: null, reason: 'idle',
    })
    const unfocused = account(before, {
      type: 'target-paused', timestampAssessment: 'trusted', targetId: 'target-a',
      atMs: 2_000, localDate: '2025-03-01', activeContext: context, reason: 'browser-unfocused',
    })

    expect(idle.proposedData.checkpoint).toMatchObject({
      lastAccountedTargetId: 'target-a', activeContext: null, pauseReason: 'idle',
    })
    expect(unfocused.proposedData.checkpoint).toMatchObject({
      lastAccountedTargetId: 'target-a', activeContext: null, pauseReason: 'no-active-context',
    })
  })

  it('does not replace checkpoint A with pause event B or establish identity from null', () => {
    const withCheckpoint = confirmedUsageData({ targetIds: ['target-a', 'target-b'] })
    const mismatched = account(withCheckpoint, {
      type: 'target-paused', timestampAssessment: 'trusted', targetId: 'target-b',
      atMs: 2_000, localDate: '2025-03-01', activeContext: context, reason: 'idle',
    })
    const withoutCheckpoint = usageData({
      targetIds: ['target-a', 'target-b'],
      checkpoint: checkpoint(1_000, null),
    })
    const unverified = account(withoutCheckpoint, {
      type: 'target-paused', timestampAssessment: 'trusted', targetId: 'target-b',
      atMs: 2_000, localDate: '2025-03-01', activeContext: context, reason: 'recovery',
    })

    expect(mismatched.proposedData.checkpoint.lastAccountedTargetId).toBe('target-a')
    expect(mismatched.proposedData.checkpoint.activeContext).toBeNull()
    expect(mismatched.proposedData.checkpoint.pauseReason).toBe('idle')
    expect(unverified.proposedData.checkpoint.lastAccountedTargetId).toBeNull()
    expect(unverified.proposedData.checkpoint.activeContext).toBeNull()
  })

  it('ignores target-left events that do not match checkpoint identity', () => {
    const before = confirmedUsageData({ targetIds: ['target-a', 'target-b'] })
    const result = account(before, {
      type: 'target-left', timestampAssessment: 'trusted', targetId: 'target-b',
      atMs: 2_000, cause: 'tab-closed', hasRemainingTabs: false,
    })

    expect(result.status).toBe('paused')
    expect(result.reason).toBe('invalid-event')
    expect(result.proposedData.checkpoint.lastAccountedTargetId).toBe('target-a')
    expect(result.proposedData.sessions).toEqual(before.sessions)
  })

  it('rejects synthetic negative tab or window context IDs', () => {
    const before = usageData()
    const result = account(before, {
      type: 'target-returned', timestampAssessment: 'trusted', targetId: 'target-a',
      targetState: 'enabled', atMs: 2_000, localDate: '2025-03-01',
      activeContext: { tabId: -1, windowId: 1, documentId: null },
    })

    expect(result.status).toBe('rejected')
    expect(result.reason).toBe('invalid-event')
    expect(result.proposedData).toEqual(before)
    expect(result.proposedData.sessions).toEqual([])
  })

  it('pauses on overlapping intervals rather than double-accounting', () => {
    const data = confirmedUsageData({ checkpoint: checkpoint(1_500, 'target-a') })
    const result = account(data, accountEvent({ intervalStartMs: 1_000, intervalEndMs: 2_000 }))

    expect(result.status).toBe('paused')
    expect(result.reason).toBe('overlapping-interval')
    expect(result.proposedData.checkpoint.pauseReason).toBe('recovery-required')
    expect(result.proposedData.dailyUsage).toEqual(data.dailyUsage)
    expect(result.proposedData.sessions).toEqual(data.sessions)
  })

  it('tracks daily and session usage independently per target', () => {
    const first = account(usageData({ targetIds: ['target-a', 'target-b'] }))
    const second = account(first.proposedData, accountEvent({
      intervalStartMs: 2_000,
      intervalEndMs: 3_000,
      attribution: { status: 'qualified', targetId: 'target-b' },
    }))

    expect(second.proposedData.dailyUsage.map(({ targetId, accumulatedMs }) => [targetId, accumulatedMs]))
      .toEqual([['target-a', 1_000], ['target-b', 1_000]])
    expect(second.proposedData.sessions.map(({ targetId, accumulatedMs }) => [targetId, accumulatedMs]))
      .toEqual([['target-a', 1_000], ['target-b', 1_000]])
    expect(second.proposedData.sessions.find(({ targetId }) => targetId === 'target-a')?.gracePeriod)
      .toEqual({ startedAtMs: 2_000, deadlineAtMs: 302_000 })
  })

  it('starts a new local daily period without deleting the previous period', () => {
    const first = account(usageData())
    const second = account(first.proposedData, accountEvent({
      intervalStartMs: 2_000,
      intervalEndMs: 3_000,
      localDate: '2025-03-02',
    }))

    expect(second.proposedData.dailyUsage.map(({ localDate, accumulatedMs }) => [localDate, accumulatedMs]))
      .toEqual([['2025-03-01', 1_000], ['2025-03-02', 1_000]])
  })

  it('rejects a backwards local date without reducing confirmed usage', () => {
    const first = account(usageData(), accountEvent({ localDate: '2025-03-02' }))
    const before = first.proposedData
    const backwards = account(before, accountEvent({
      intervalStartMs: 2_000,
      intervalEndMs: 3_000,
      localDate: '2025-03-01',
    }))

    expect(backwards.status).toBe('paused')
    expect(backwards.reason).toBe('backwards-local-date')
    expect(backwards.proposedData.checkpoint.pauseReason).toBe('recovery-required')
    expect(backwards.proposedData.dailyUsage).toEqual(before.dailyUsage)
    expect(backwards.proposedData.sessions).toEqual(before.sessions)
  })

  it('does not grant an earlier date to a target with no daily row when another target has later history', () => {
    const data = usageData({
      targetIds: ['target-a', 'target-b'],
      dailyUsage: [{
        targetId: 'target-a', localDate: '2025-03-02', accumulatedMs: 1_000,
        effectiveDailyLimitMs: 10_000, warnings: warnings(),
      }],
    })
    const result = account(data, accountEvent({
      attribution: { status: 'qualified', targetId: 'target-b' },
      localDate: '2025-03-01',
    }))

    expect(result.status).toBe('paused')
    expect(result.reason).toBe('backwards-local-date')
    expect(result.proposedData.dailyUsage).toEqual(data.dailyUsage)
  })

  it('rejects an invalid local date', () => {
    const data = confirmedUsageData()
    const result = account(data, accountEvent({ localDate: '2025-02-30' }))

    expect(result.status).toBe('paused')
    expect(result.reason).toBe('invalid-local-date')
    expect(result.proposedData.checkpoint.pauseReason).toBe('recovery-required')
    expect(result.proposedData.dailyUsage).toEqual(data.dailyUsage)
    expect(result.proposedData.sessions).toEqual(data.sessions)
  })

  it('applies a changed daily limit immediately when current-period usage is zero', () => {
    const data = usageData({
      dailyLimitMs: 50,
      dailyUsage: [{
        targetId: 'target-a', localDate: '2025-03-01', accumulatedMs: 0,
        effectiveDailyLimitMs: 100, warnings: warnings(),
      }],
    })
    const result = account(data, accountEvent({ elapsedMs: 10, intervalEndMs: 1_010 }))

    expect(result.proposedData.dailyUsage[0]).toMatchObject({
      accumulatedMs: 10,
      effectiveDailyLimitMs: 50,
    })
  })

  it('preserves the daily limit snapshot after usage has accrued', () => {
    const data = usageData({
      dailyLimitMs: 50,
      dailyUsage: [{
        targetId: 'target-a', localDate: '2025-03-01', accumulatedMs: 20,
        effectiveDailyLimitMs: 100, warnings: warnings(),
      }],
    })
    const result = account(data, accountEvent({ elapsedMs: 10, intervalEndMs: 1_010 }))

    expect(result.proposedData.dailyUsage[0]).toMatchObject({
      accumulatedMs: 30,
      effectiveDailyLimitMs: 100,
    })
  })

  it('continues an existing session and preserves its effective session limit', () => {
    const data = usageData({
      sessionLimitMs: 2_000,
      sessions: [activeSession('target-a', {
        accumulatedMs: 500,
        effectiveSessionLimitMs: 1_000,
        lastCheckpointAtMs: 1_000,
      })],
      checkpoint: checkpoint(1_000, 'target-a'),
    })
    const result = account(data)

    expect(result.proposedData.sessions).toHaveLength(1)
    expect(result.proposedData.sessions[0]).toMatchObject({
      sessionId: 'session-target-a',
      accumulatedMs: 1_500,
      effectiveSessionLimitMs: 1_000,
    })
  })

  it('creates a new session using the latest configured session limit', () => {
    const result = account(usageData({ sessionLimitMs: 8_000 }))

    expect(result.proposedData.sessions).toHaveLength(1)
    expect(result.proposedData.sessions[0]).toMatchObject({
      effectiveSessionLimitMs: 8_000,
      startedAtMs: 1_000,
    })
  })

  it('resumes the same session when the target returns within five-minute grace', () => {
    const active = activeSession('target-a', { accumulatedMs: 250, lastCheckpointAtMs: 1_000 })
    const left = account(usageData({
      sessions: [active],
      checkpoint: checkpoint(1_000, 'target-a'),
    }), {
      type: 'target-left', timestampAssessment: 'trusted', targetId: 'target-a',
      atMs: 2_000, cause: 'target-switch', hasRemainingTabs: true,
    })
    const returned = account(left.proposedData, {
      type: 'target-returned', timestampAssessment: 'trusted', targetId: 'target-a',
      targetState: 'enabled', atMs: 2_000 + 300_000 - 1,
      localDate: '2025-03-01', activeContext: context,
    })

    expect(left.proposedData.sessions[0].gracePeriod?.deadlineAtMs).toBe(302_000)
    expect(returned.proposedData.sessions).toHaveLength(1)
    expect(returned.proposedData.sessions[0]).toMatchObject({
      sessionId: 'session-target-a', completedAtMs: null, gracePeriod: null,
    })
  })

  it('starts grace for the previous target when an explicit visit switches targets', () => {
    const initial = usageData({
      targetIds: ['target-a', 'target-b'],
      sessions: [activeSession()],
      checkpoint: checkpoint(1_000, 'target-a'),
    })
    const result = account(initial, {
      type: 'target-returned', timestampAssessment: 'trusted', targetId: 'target-b',
      targetState: 'enabled', atMs: 2_000, localDate: '2025-03-01', activeContext: context,
    })

    expect(result.proposedData.sessions.find(({ targetId }) => targetId === 'target-a')?.gracePeriod)
      .toEqual({ startedAtMs: 2_000, deadlineAtMs: 302_000 })
    expect(result.proposedData.sessions.find(({ targetId }) => targetId === 'target-b')?.startedAtMs)
      .toBe(2_000)
  })

  it('starts a new session when the target returns at grace expiry', () => {
    const left = account(usageData({
      sessions: [activeSession()],
      checkpoint: checkpoint(1_000, 'target-a'),
    }), {
      type: 'target-left', timestampAssessment: 'trusted', targetId: 'target-a',
      atMs: 2_000, cause: 'target-switch', hasRemainingTabs: false,
    })
    const returned = account(left.proposedData, {
      type: 'target-returned', timestampAssessment: 'trusted', targetId: 'target-a',
      targetState: 'enabled', atMs: 302_000,
      localDate: '2025-03-01', activeContext: context,
    })

    expect(returned.proposedData.sessions).toHaveLength(2)
    expect(returned.proposedData.sessions[0].completedAtMs).toBe(302_000)
    expect(returned.proposedData.sessions[1]).toMatchObject({
      startedAtMs: 302_000, completedAtMs: null, effectiveSessionLimitMs: 5_000,
    })
  })

  it('expires grace during an idle interval without accruing usage', () => {
    const left = account(usageData({
      sessions: [activeSession()],
      checkpoint: checkpoint(1_000, 'target-a'),
    }), {
      type: 'target-left', timestampAssessment: 'trusted', targetId: 'target-a',
      atMs: 2_000, cause: 'target-switch', hasRemainingTabs: true,
    })
    const idle = account(left.proposedData, accountEvent({
      intervalStartMs: 2_000,
      intervalEndMs: 400_000,
      elapsedMs: 398_000,
      eligible: false,
      ineligibleReason: 'user-idle',
      attribution: { status: 'unmatched' },
      activeContext: null,
    }))

    expect(idle.status).toBe('ignored')
    expect(idle.proposedData.sessions[0].completedAtMs).toBe(302_000)
    expect(idle.proposedData.sessions[0].accumulatedMs).toBe(0)
  })

  it('starts grace on target switch and shares same-target session across tabs', () => {
    const start = account(usageData(), {
      type: 'target-returned', timestampAssessment: 'trusted', targetId: 'target-a',
      targetState: 'enabled', atMs: 1_000, localDate: '2025-03-01', activeContext: context,
    })
    const left = account(start.proposedData, {
      type: 'target-left', timestampAssessment: 'trusted', targetId: 'target-a',
      atMs: 2_000, cause: 'target-switch', hasRemainingTabs: true,
    })

    expect(start.proposedData.sessions).toHaveLength(1)
    expect(left.proposedData.sessions[0].gracePeriod).toEqual({
      startedAtMs: 2_000, deadlineAtMs: 302_000,
    })
  })

  it('does not start grace when one tab closes but another same-target tab remains', () => {
    const result = account(usageData({
      sessions: [activeSession()],
      checkpoint: checkpoint(1_000, 'target-a'),
    }), {
      type: 'target-left', timestampAssessment: 'trusted', targetId: 'target-a',
      atMs: 2_000, cause: 'tab-closed', hasRemainingTabs: true,
    })

    expect(result.reason).toBe('other-target-tabs-remain')
    expect(result.proposedData.sessions[0].gracePeriod).toBeNull()
  })

  it('starts grace when the last same-target tab closes', () => {
    const result = account(usageData({
      sessions: [activeSession()],
      checkpoint: checkpoint(1_000, 'target-a'),
    }), {
      type: 'target-left', timestampAssessment: 'trusted', targetId: 'target-a',
      atMs: 2_000, cause: 'tab-closed', hasRemainingTabs: false,
    })

    expect(result.proposedData.sessions[0].gracePeriod?.deadlineAtMs).toBe(302_000)
  })

  it('ends a disabled target session immediately and starts a fresh session on re-enable visit', () => {
    const left = account(usageData({
      sessions: [activeSession()],
      checkpoint: checkpoint(1_000, 'target-a'),
    }), {
      type: 'target-left', timestampAssessment: 'trusted', targetId: 'target-a',
      atMs: 1_500, cause: 'target-switch', hasRemainingTabs: true,
    })
    const disabled = account(left.proposedData, {
      type: 'target-disabled', timestampAssessment: 'trusted', targetId: 'target-a', atMs: 2_000,
    })
    const returned = account(disabled.proposedData, {
      type: 'target-returned', timestampAssessment: 'trusted', targetId: 'target-a',
      targetState: 'enabled', atMs: 3_000, localDate: '2025-03-01', activeContext: context,
    })

    expect(disabled.proposedData.sessions[0].completedAtMs).toBe(2_000)
    expect(returned.proposedData.sessions).toHaveLength(2)
    expect(returned.proposedData.sessions[1].startedAtMs).toBe(3_000)
  })

  it('removes target restrictions and ends its session while retaining history', () => {
    const daily = {
      targetId: 'target-a', localDate: '2025-03-01', accumulatedMs: 250,
      effectiveDailyLimitMs: 10_000, warnings: warnings(),
    }
    const data = usageData({
      targetIds: ['target-a', 'target-b'],
      dailyUsage: [daily, { ...daily, targetId: 'target-b' }],
      sessions: [activeSession('target-a'), activeSession('target-b', { sessionId: 'session-b' })],
      checkpoint: checkpoint(1_000, 'target-a'),
    })
    const result = account(data, {
      type: 'target-removed', timestampAssessment: 'trusted', targetId: 'target-a', atMs: 2_000,
    })

    expect(result.proposedData.targetLimits.map(({ targetId }) => targetId)).toEqual(['target-b'])
    expect(result.proposedData.dailyUsage).toEqual(data.dailyUsage)
    expect(result.proposedData.sessions.find(({ targetId }) => targetId === 'target-a')?.completedAtMs)
      .toBe(2_000)
    expect(result.proposedData.sessions.find(({ targetId }) => targetId === 'target-b')?.completedAtMs)
      .toBeNull()
    expect(result.proposedData.checkpoint.lastAccountedTargetId).toBeNull()
  })

  it('emits 75% and 90% warnings once and reports immediate exceeded status at 100%', () => {
    const data = usageData({ dailyLimitMs: 100, sessionLimitMs: 100 })
    const at75 = account(data, accountEvent({ elapsedMs: 75, intervalEndMs: 1_075 }))
    const repeated75 = account(at75.proposedData, accountEvent({
      intervalStartMs: 1_075, intervalEndMs: 1_080, elapsedMs: 5,
    }))
    const at90 = account(repeated75.proposedData, accountEvent({
      intervalStartMs: 1_080, intervalEndMs: 1_090, elapsedMs: 10,
    }))
    const at100 = account(at90.proposedData, accountEvent({
      intervalStartMs: 1_090, intervalEndMs: 1_100, elapsedMs: 10,
    }))

    expect(at75.warningEvents.map(({ period, threshold }) => [period, threshold]))
      .toEqual([['daily', 75], ['session', 75]])
    expect(repeated75.warningEvents).toEqual([])
    expect(at90.warningEvents.map(({ period, threshold }) => [period, threshold]))
      .toEqual([['daily', 90], ['session', 90]])
    expect(at100.limits.daily?.status).toBe('exceeded')
    expect(at100.limits.session?.status).toBe('exceeded')
  })

  it('keeps daily and session warning thresholds independent', () => {
    const result = account(usageData({ dailyLimitMs: 200, sessionLimitMs: 100 }),
      accountEvent({ elapsedMs: 75, intervalEndMs: 1_075 }))

    expect(result.warningEvents.map(({ period, threshold }) => [period, threshold]))
      .toEqual([['session', 75]])
  })

  it('does not warn for unlimited limits and immediately warns/exceeds a zero limit', () => {
    const unlimited = account(usageData({ dailyLimitMs: null, sessionLimitMs: null }))
    expect(unlimited.warningEvents).toEqual([])
    expect(unlimited.limits.daily?.status).toBe('unlimited')
    expect(unlimited.limits.session?.status).toBe('unlimited')

    const zero = account(usageData({ dailyLimitMs: 0, sessionLimitMs: 0 }),
      accountEvent({ elapsedMs: 0, intervalEndMs: 1_000 }))
    expect(zero.limits.daily?.status).toBe('exceeded')
    expect(zero.limits.session?.status).toBe('exceeded')
    expect(zero.warningEvents.map(({ period, threshold }) => [period, threshold]))
      .toEqual([['daily', 75], ['daily', 90], ['session', 75], ['session', 90]])
  })

  it('pauses without changing confirmed usage for untrusted clock inputs', () => {
    const data = confirmedUsageData()
    const result = account(data, accountEvent({ timestampAssessment: 'untrusted' }))

    expect(result.status).toBe('paused')
    expect(result.reason).toBe('untrusted-timestamp')
    expect(result.proposedData.checkpoint.pauseReason).toBe('clock-anomaly')
    expect(result.proposedData.dailyUsage).toEqual(data.dailyUsage)
    expect(result.proposedData.sessions).toEqual(data.sessions)
    expect(result.proposedData.checkpoint.accountingStatus).toBe('paused')
    expect(result.proposedData.checkpoint.lastAccountedTargetId).toBeNull()
    expect(result.proposedData.checkpoint.activeContext).toBeNull()
  })

  it('rejects malformed events without mutating the original data', () => {
    const data = confirmedUsageData()
    const before = structuredClone(data)
    const result = accountUsage(data, null as never)

    expect(result.status).toBe('rejected')
    expect(result.proposedData).toEqual(before)
    expect(data).toEqual(before)
  })

  it('does not grant a new daily allowance after a forward jump marked untrusted', () => {
    const first = account(usageData(), accountEvent())
    const before = first.proposedData
    const jump = account(before, accountEvent({
      intervalStartMs: 2_000,
      intervalEndMs: 86_402_000,
      elapsedMs: 86_400_000,
      localDate: '2025-03-05',
      timestampAssessment: 'untrusted',
    }))

    expect(jump.status).toBe('paused')
    expect(jump.proposedData.dailyUsage).toEqual(before.dailyUsage)
    expect(jump.proposedData.sessions).toEqual(before.sessions)
    expect(jump.proposedData.checkpoint.accountingStatus).toBe('paused')
  })

  it('does not mutate input data and preserves unrelated targets', () => {
    const data = usageData({
      targetIds: ['target-a', 'target-b'],
      dailyUsage: [{
        targetId: 'target-b', localDate: '2025-03-01', accumulatedMs: 12,
        effectiveDailyLimitMs: 10_000, warnings: warnings(),
      }],
      sessions: [activeSession('target-b', { sessionId: 'session-b', accumulatedMs: 8 })],
    })
    const before = structuredClone(data)

    const result = account(data)

    expect(data).toEqual(before)
    expect(result.proposedData.dailyUsage.find(({ targetId }) => targetId === 'target-b'))
      .toEqual(before.dailyUsage[0])
    expect(result.proposedData.sessions.find(({ targetId }) => targetId === 'target-b'))
      .toEqual(before.sessions[0])
  })

  it('accepts a device local calendar date even when the UTC date differs', () => {
    // The engine makes no UTC assumption: a locally generated calendar date is
    // accepted as-is, matching the coordinator's localDate() convention.
    const result = account(usageData(), accountEvent({ localDate: '2025-12-31' }))
    expect(result.status).toBe('accepted')
    expect(result.proposedData.dailyUsage[0]).toMatchObject({
      targetId: 'target-a', localDate: '2025-12-31', accumulatedMs: 1_000,
    })
  })
})
