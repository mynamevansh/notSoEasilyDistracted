import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  USAGE_DATA_STORAGE_KEY,
  UsageDataRepository,
  UsageDataRepositoryError,
} from '../src/storage/usage-data-repository.ts'
import {
  createEmptyUsageData,
  USAGE_SESSION_GRACE_PERIOD_MS,
  validateUsageData,
  type DailyUsageRecord,
  type SessionUsageRecord,
  type UsageData,
  type UsageRecoveryCheckpoint,
} from '../src/types/usage-data.ts'

function createStorageMock() {
  let storedValue: unknown
  let readError: Error | undefined
  let writeError: Error | undefined
  let commitThenReject = false

  const get = vi.fn(async () => {
    if (readError) throw readError
    return storedValue === undefined ? {} : { [USAGE_DATA_STORAGE_KEY]: storedValue }
  })
  const set = vi.fn(async (items: Record<string, unknown>) => {
    if (commitThenReject) {
      storedValue = structuredClone(items[USAGE_DATA_STORAGE_KEY])
      throw writeError ?? new Error('ambiguous write failure')
    }
    if (writeError) throw writeError
    storedValue = structuredClone(items[USAGE_DATA_STORAGE_KEY])
  })

  return {
    get,
    set,
    getStoredValue: () => structuredClone(storedValue),
    setStoredValue(value: unknown) { storedValue = structuredClone(value) },
    setReadError(error: Error | undefined) { readError = error },
    setWriteError(error: Error | undefined) { writeError = error },
    setCommitThenReject(value: boolean) { commitThenReject = value },
  }
}

function warningState(warned75Percent = false, warned90Percent = false) {
  return { warned75Percent, warned90Percent }
}

function sampleDaily(overrides: Partial<DailyUsageRecord> = {}): DailyUsageRecord {
  return {
    targetId: 'target-a',
    localDate: '2025-03-01',
    accumulatedMs: 9_000,
    effectiveDailyLimitMs: 10_000,
    warnings: warningState(true, false),
    ...overrides,
  }
}

function sampleSession(overrides: Partial<SessionUsageRecord> = {}): SessionUsageRecord {
  return {
    sessionId: 'session-a',
    targetId: 'target-a',
    accumulatedMs: 4_000,
    effectiveSessionLimitMs: 5_000,
    startedAtMs: 1_000,
    lastCheckpointAtMs: 5_000,
    completedAtMs: null,
    gracePeriod: null,
    warnings: warningState(false, false),
    ...overrides,
  }
}

function sampleCheckpoint(
  overrides: Partial<UsageRecoveryCheckpoint> = {},
): UsageRecoveryCheckpoint {
  return {
    accountingStatus: 'paused',
    pauseReason: 'recovery-required',
    lastAccountedTargetId: 'target-a',
    activeContext: { tabId: 4, windowId: 2, documentId: 'doc-a' },
    lastTrustworthyTimestampMs: 5_000,
    accountedThroughTimestampMs: 4_500,
    ...overrides,
  }
}

function sampleData(overrides: Partial<UsageData> = {}): UsageData {
  return {
    schemaVersion: 1,
    targetLimits: [{
      targetId: 'target-a',
      dailyLimitMs: 10_000,
      sessionLimitMs: 5_000,
      updatedAtMs: 1_000,
    }],
    dailyUsage: [sampleDaily()],
    sessions: [sampleSession()],
    checkpoint: sampleCheckpoint(),
    ...overrides,
  }
}

function localDate(year: number, monthIndex: number, day: number): string {
  const date = new Date(year, monthIndex, day)
  return `${String(date.getFullYear()).padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

describe('usage data validation', () => {
  it('creates and validates a fresh-install state paused for recovery', () => {
    const fresh = createEmptyUsageData()

    expect(validateUsageData(fresh)).toEqual({
      schemaVersion: 1,
      targetLimits: [],
      dailyUsage: [],
      sessions: [],
      checkpoint: {
        accountingStatus: 'paused',
        pauseReason: 'fresh-install',
        lastAccountedTargetId: null,
        activeContext: null,
        lastTrustworthyTimestampMs: null,
        accountedThroughTimestampMs: null,
      },
    })
  })

  it('validates daily history with an effective limit snapshot and warning state', () => {
    expect(validateUsageData(sampleData()).dailyUsage).toEqual([sampleDaily()])
  })

  it('validates active and completed sessions with independent limit and warning snapshots', () => {
    const data = sampleData({
      sessions: [
        sampleSession({ sessionId: 'active' }),
        sampleSession({
          sessionId: 'completed',
          startedAtMs: 10_000,
          lastCheckpointAtMs: 20_000,
          completedAtMs: 20_000,
          effectiveSessionLimitMs: 20_000,
          warnings: warningState(true, true),
        }),
      ],
    })

    expect(validateUsageData(data).sessions).toHaveLength(2)
  })

  it('validates a five-minute grace period', () => {
    const startedAtMs = 2_000
    const data = sampleData({
      sessions: [sampleSession({
        startedAtMs,
        lastCheckpointAtMs: startedAtMs + USAGE_SESSION_GRACE_PERIOD_MS,
        gracePeriod: {
          startedAtMs,
          deadlineAtMs: startedAtMs + USAGE_SESSION_GRACE_PERIOD_MS,
        },
      })],
    })

    expect(validateUsageData(data).sessions[0].gracePeriod?.deadlineAtMs)
      .toBe(startedAtMs + 5 * 60 * 1000)
  })

  it('validates a ready checkpoint with context and ordered trustworthy timestamps', () => {
    const checkpoint = sampleCheckpoint({
      accountingStatus: 'ready',
      pauseReason: null,
    })

    expect(validateUsageData(sampleData({ checkpoint })).checkpoint).toEqual(checkpoint)
  })

  it.each([
    ['empty target ID', { targetId: '' }],
    ['invalid local date', { localDate: '2025-02-29' }],
    ['invalid accumulated duration', { accumulatedMs: -1 }],
    ['fractional accumulated duration', { accumulatedMs: 1.5 }],
    ['malformed warning state', { warnings: { warned75Percent: true } }],
    ['warning with no limit snapshot', { effectiveDailyLimitMs: null, warnings: warningState(true, false) }],
  ] satisfies Array<[string, unknown]>)(
    'rejects a daily record with %s',
    (_label, override) => {
      expect(() => validateUsageData(sampleData({
        dailyUsage: [sampleDaily(override as Partial<DailyUsageRecord>)],
      }))).toThrow()
    },
  )

  it('rejects malformed limit records, duplicate target IDs and invalid dates', () => {
    expect(() => validateUsageData(sampleData({
      targetLimits: [{ targetId: 'target-a', dailyLimitMs: -1, sessionLimitMs: null, updatedAtMs: 0 }],
    }))).toThrow()
    expect(() => validateUsageData(sampleData({
      targetLimits: [
        { targetId: 'target-a', dailyLimitMs: null, sessionLimitMs: null, updatedAtMs: 0 },
        { targetId: 'target-a', dailyLimitMs: null, sessionLimitMs: null, updatedAtMs: 0 },
      ],
    }))).toThrow()
    expect(() => validateUsageData(sampleData({
      dailyUsage: [sampleDaily({ localDate: '2025-13-01' })],
    }))).toThrow()
  })

  it('rejects malformed session IDs, time ordering, grace periods and duplicate active sessions', () => {
    expect(() => validateUsageData(sampleData({
      sessions: [sampleSession({ sessionId: ' ' })],
    }))).toThrow()
    expect(() => validateUsageData(sampleData({
      sessions: [sampleSession({ startedAtMs: 10, lastCheckpointAtMs: 9 })],
    }))).toThrow()
    expect(() => validateUsageData(sampleData({
      sessions: [sampleSession({
        gracePeriod: { startedAtMs: 1_000, deadlineAtMs: 1_001 },
      })],
    }))).toThrow()
    expect(() => validateUsageData(sampleData({
      sessions: [sampleSession(), sampleSession({ sessionId: 'session-b' })],
    }))).toThrow()
  })

  it('rejects inconsistent target references and invalid recovery checkpoints', () => {
    expect(() => validateUsageData(sampleData({
      sessions: [sampleSession({ targetId: 'missing' })],
    }))).toThrow()
    expect(() => validateUsageData(sampleData({
      checkpoint: sampleCheckpoint({ accountedThroughTimestampMs: 6_000 }),
    }))).toThrow()
    expect(() => validateUsageData(sampleData({
      checkpoint: sampleCheckpoint({ lastAccountedTargetId: 'missing' }),
    }))).toThrow()
    expect(() => validateUsageData(sampleData({
      checkpoint: sampleCheckpoint({ accountingStatus: 'ready', pauseReason: null, activeContext: null }),
    }))).toThrow()
    expect(() => validateUsageData(sampleData({
      dailyUsage: [sampleDaily(), sampleDaily()],
    }))).toThrow()
  })

  it('allows historical daily usage without current target-limit settings', () => {
    const data = sampleData({
      targetLimits: [],
      dailyUsage: [sampleDaily({ targetId: 'removed-target' })],
      sessions: [],
      checkpoint: sampleCheckpoint({ lastAccountedTargetId: null }),
    })

    expect(validateUsageData(data).dailyUsage).toEqual(data.dailyUsage)
  })

  it('allows completed historical sessions without current target-limit settings', () => {
    const completed = sampleSession({
      targetId: 'removed-target',
      completedAtMs: 5_000,
    })
    const data = sampleData({
      targetLimits: [],
      dailyUsage: [],
      sessions: [completed],
      checkpoint: sampleCheckpoint({ lastAccountedTargetId: null }),
    })

    expect(validateUsageData(data).sessions).toEqual([completed])
  })

  it('retains removed-target history while keeping unrelated current usage valid', () => {
    const unrelatedDaily = sampleDaily({ targetId: 'target-b', localDate: '2025-03-02' })
    const unrelatedActiveSession = sampleSession({
      sessionId: 'session-b',
      targetId: 'target-b',
    })
    const removedCompletedSession = sampleSession({
      sessionId: 'removed-session',
      targetId: 'removed-target',
      completedAtMs: 5_000,
    })
    const data = sampleData({
      targetLimits: [{
        targetId: 'target-b',
        dailyLimitMs: 10_000,
        sessionLimitMs: 5_000,
        updatedAtMs: 1_000,
      }],
      dailyUsage: [sampleDaily({ targetId: 'removed-target' }), unrelatedDaily],
      sessions: [removedCompletedSession, unrelatedActiveSession],
      checkpoint: sampleCheckpoint({ lastAccountedTargetId: 'target-b' }),
    })

    const validated = validateUsageData(data)
    expect(validated.dailyUsage).toEqual(data.dailyUsage)
    expect(validated.sessions).toEqual(data.sessions)
    expect(validated.targetLimits.map(({ targetId }) => targetId)).toEqual(['target-b'])
  })

  it('rejects an active session without current target-limit settings', () => {
    const data = sampleData({
      targetLimits: [],
      dailyUsage: [],
      sessions: [sampleSession({ targetId: 'removed-target' })],
      checkpoint: sampleCheckpoint({ lastAccountedTargetId: null }),
    })

    expect(() => validateUsageData(data)).toThrow(/Active session references target/)
  })

  it('returns detached validated data rather than references to persisted input', () => {
    const input = sampleData()
    const validated = validateUsageData(input)
    ;(validated.dailyUsage[0] as { accumulatedMs: number }).accumulatedMs = 1

    expect(input.dailyUsage[0].accumulatedMs).toBe(9_000)
  })
})

describe('UsageDataRepository', () => {
  let storage: ReturnType<typeof createStorageMock>
  let repository: UsageDataRepository

  beforeEach(() => {
    storage = createStorageMock()
    vi.stubGlobal('chrome', { storage: { local: storage } })
    repository = new UsageDataRepository()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('initializes genuinely missing storage with an empty paused state under targetUsage', async () => {
    await expect(repository.initialize()).resolves.toEqual(createEmptyUsageData())

    expect(storage.set).toHaveBeenCalledWith({
      [USAGE_DATA_STORAGE_KEY]: createEmptyUsageData(),
    })
    await expect(repository.getData()).resolves.toEqual(createEmptyUsageData())
  })

  it('distinguishes missing storage from malformed persisted data', async () => {
    await expect(repository.getData()).rejects.toMatchObject({
      name: 'UsageDataRepositoryError',
      code: 'storage-not-initialized',
    })

    storage.setStoredValue({ schemaVersion: 1, dailyUsage: [] })
    await expect(repository.initialize()).rejects.toMatchObject({ code: 'invalid-usage-data' })
    expect(storage.set).not.toHaveBeenCalled()
    expect(storage.getStoredValue()).toEqual({ schemaVersion: 1, dailyUsage: [] })
  })

  it('loads valid daily, active/completed session, limit, warning, grace and checkpoint state', async () => {
    const data = sampleData({
      sessions: [sampleSession({
        gracePeriod: { startedAtMs: 1_000, deadlineAtMs: 1_000 + USAGE_SESSION_GRACE_PERIOD_MS },
      })],
    })
    storage.setStoredValue(data)

    await expect(repository.initialize()).resolves.toEqual(data)
  })

  it('rejects malformed persisted state without returning or storing an empty state', async () => {
    const corrupted = sampleData({ dailyUsage: [sampleDaily({ accumulatedMs: Number.NaN })] })
    storage.setStoredValue(corrupted)

    await expect(repository.initialize()).rejects.toBeInstanceOf(UsageDataRepositoryError)
    await expect(repository.getData()).rejects.toMatchObject({ code: 'invalid-usage-data' })
    expect(storage.set).not.toHaveBeenCalled()
    expect(storage.getStoredValue()).toEqual(corrupted)
  })

  it('rejects failed storage reads and remains usable after a later successful read', async () => {
    storage.setStoredValue(sampleData())
    storage.setReadError(new Error('temporary read failure'))
    await expect(repository.initialize()).rejects.toMatchObject({ code: 'storage-read-failure' })

    storage.setReadError(undefined)
    await expect(repository.getData()).resolves.toEqual(sampleData())
  })

  it('rejects failed writes and remains usable for a later write', async () => {
    const fresh = createEmptyUsageData()
    storage.setStoredValue(fresh)
    storage.setWriteError(new Error('temporary write failure'))

    await expect(repository.saveData(fresh)).rejects.toMatchObject({ code: 'storage-write-failure' })
    storage.setWriteError(undefined)
    await expect(repository.saveData(fresh)).resolves.toBeUndefined()
  })

  it('propagates an ambiguous write failure and permits read-back inspection', async () => {
    const initial = createEmptyUsageData()
    storage.setStoredValue(initial)
    const changed = sampleData()
    storage.setCommitThenReject(true)

    await expect(repository.saveData(changed)).rejects.toMatchObject({ code: 'storage-write-failure' })
    storage.setCommitThenReject(false)
    await expect(repository.getData()).resolves.toEqual(changed)
  })

  it('validates proposed data and refuses to overwrite corrupted current state', async () => {
    storage.setStoredValue(sampleData())
    const invalid = sampleData({ dailyUsage: [sampleDaily({ accumulatedMs: -2 })] })
    await expect(repository.saveData(invalid)).rejects.toMatchObject({ code: 'invalid-usage-data' })
    expect(storage.set).not.toHaveBeenCalled()

    storage.setStoredValue({ broken: true })
    await expect(repository.saveData(createEmptyUsageData())).rejects.toMatchObject({
      code: 'invalid-usage-data',
    })
    expect(storage.getStoredValue()).toEqual({ broken: true })
  })

  it('removes target settings while retaining that target history and unrelated records', async () => {
    const data = sampleData({
      targetLimits: [
        { targetId: 'target-a', dailyLimitMs: 10_000, sessionLimitMs: 5_000, updatedAtMs: 1_000 },
        { targetId: 'target-b', dailyLimitMs: 20_000, sessionLimitMs: 8_000, updatedAtMs: 1_000 },
      ],
      dailyUsage: [
        sampleDaily({ targetId: 'target-a' }),
        sampleDaily({ targetId: 'target-b', localDate: '2025-03-02' }),
      ],
      sessions: [
        sampleSession({ targetId: 'target-a', completedAtMs: 5_000 }),
        sampleSession({ targetId: 'target-b', sessionId: 'session-b' }),
      ],
      checkpoint: sampleCheckpoint({ lastAccountedTargetId: 'target-b' }),
    })
    storage.setStoredValue(data)

    const updated = await repository.updateData((current) => ({
      ...current,
      targetLimits: current.targetLimits.filter(({ targetId }) => targetId !== 'target-a'),
    }))

    expect(updated.targetLimits.map(({ targetId }) => targetId)).toEqual(['target-b'])
    expect(updated.dailyUsage.map(({ targetId }) => targetId)).toEqual(['target-a', 'target-b'])
    expect(updated.sessions.map(({ targetId }) => targetId)).toEqual(['target-a', 'target-b'])
    expect(await repository.getData()).toEqual(updated)
  })

  it('serializes validated updates and does not persist when an updater returns invalid data', async () => {
    storage.setStoredValue(createEmptyUsageData())
    await repository.updateData((current) => ({
      ...current,
      targetLimits: [{
        targetId: 'target-a',
        dailyLimitMs: 60_000,
        sessionLimitMs: null,
        updatedAtMs: 100,
      }],
    }))
    expect((await repository.getData()).targetLimits).toHaveLength(1)

    const before = storage.getStoredValue()
    await expect(repository.updateData((current) => ({
      ...current,
      sessions: [sampleSession({ targetId: 'missing-target' })],
    }))).rejects.toMatchObject({ code: 'invalid-usage-data' })
    expect(storage.getStoredValue()).toEqual(before)
  })

  it('serializes concurrent updates without losing either target limit entry', async () => {
    storage.setStoredValue(createEmptyUsageData())
    const addLimit = (targetId: string) => repository.updateData((current) => ({
      ...current,
      targetLimits: [...current.targetLimits, {
        targetId,
        dailyLimitMs: 60_000,
        sessionLimitMs: 30_000,
        updatedAtMs: 100,
      }],
    }))

    await Promise.all([addLimit('target-a'), addLimit('target-b')])

    expect((await repository.getData()).targetLimits.map(({ targetId }) => targetId).sort())
      .toEqual(['target-a', 'target-b'])
  })

  it('prunes records outside the 90-day local-calendar window but keeps enforcement state', async () => {
    const now = new Date(2025, 3, 1, 12).getTime()
    const oldDay = localDate(2024, 11, 31)
    const currentDay = localDate(2025, 3, 1)
    const oldCompletedAt = new Date(2024, 11, 31, 12).getTime()
    const currentCompletedAt = new Date(2025, 2, 1, 12).getTime()
    const oldSession = sampleSession({
      sessionId: 'old-complete',
      startedAtMs: oldCompletedAt - 10,
      lastCheckpointAtMs: oldCompletedAt,
      completedAtMs: oldCompletedAt,
    })
    const retainedCompleted = sampleSession({
      sessionId: 'recent-complete',
      startedAtMs: currentCompletedAt - 10,
      lastCheckpointAtMs: currentCompletedAt,
      completedAtMs: currentCompletedAt,
    })
    const activeSession = sampleSession({
      sessionId: 'active-old',
      startedAtMs: 1_000,
      lastCheckpointAtMs: 2_000,
      completedAtMs: null,
    })
    const data = sampleData({
      dailyUsage: [
        sampleDaily({ localDate: oldDay }),
        sampleDaily({ localDate: currentDay, accumulatedMs: 2_000 }),
      ],
      sessions: [oldSession, retainedCompleted, activeSession],
    })
    storage.setStoredValue(data)

    const pruned = await repository.pruneHistory(now)

    expect(pruned.dailyUsage).toEqual([sampleDaily({ localDate: currentDay, accumulatedMs: 2_000 })])
    expect(pruned.sessions.map(({ sessionId }) => sessionId)).toEqual(['recent-complete', 'active-old'])
    expect(pruned.targetLimits).toEqual(data.targetLimits)
    expect(pruned.checkpoint).toEqual(data.checkpoint)
    expect(await repository.getData()).toEqual(pruned)
  })

  it('rejects invalid pruning times without writing', async () => {
    storage.setStoredValue(createEmptyUsageData())

    await expect(repository.pruneHistory(Number.NaN)).rejects.toMatchObject({ code: 'invalid-usage-data' })
    expect(storage.set).not.toHaveBeenCalled()
  })
})
