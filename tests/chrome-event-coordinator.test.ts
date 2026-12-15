/// <reference types="node" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChromeEventCoordinator } from '../src/background/chrome-event-coordinator.ts'
import { localCalendarDate, type UsageDataRepositoryApi } from '../src/storage/usage-data-repository.ts'
import type { TargetManagementServiceApi, TargetWithCategory } from '../src/services/target-management-service.ts'
import { createEmptyUsageData } from '../src/types/usage-data.ts'
import type { UsageData } from '../src/types/usage-data.ts'


type CommittedDetails = { frameId: number; tabId: number; url?: string | null }
type ActivatedInfo = { tabId: number; windowId: number }

interface ChromeStub {
  webNavigation: { onCommitted: { addListener: ReturnType<typeof vi.fn>; _fire: (d: CommittedDetails) => Promise<void> } }
  tabs: {
    onActivated: { addListener: ReturnType<typeof vi.fn>; _fire: (i: ActivatedInfo) => Promise<void> }
    onRemoved: { addListener: ReturnType<typeof vi.fn>; _fire: (tabId: number) => Promise<void> }
    onCreated: { addListener: ReturnType<typeof vi.fn>; _fire: (tab: { id?: number; url?: string; pendingUrl?: string }) => Promise<void> }
    onUpdated: { addListener: ReturnType<typeof vi.fn>; _fire: (tabId: number, changeInfo: { url?: string | null; status?: string }) => Promise<void> }
    query: ReturnType<typeof vi.fn>
  }
  windows: { onFocusChanged: { addListener: ReturnType<typeof vi.fn>; _fire: (windowId: number) => Promise<void> } }
  idle: {
    onStateChanged: { addListener: ReturnType<typeof vi.fn>; _fire: (state: string) => Promise<void> }
    setDetectionInterval: ReturnType<typeof vi.fn>
    queryState: ReturnType<typeof vi.fn>
  }
  runtime: { onStartup: { addListener: ReturnType<typeof vi.fn>; _fire: () => Promise<void> } }
  permissions: {
    contains: ReturnType<typeof vi.fn>
    onAdded: { addListener: ReturnType<typeof vi.fn>; _fire: (permissions: { origins?: string[] }) => Promise<void> }
    onRemoved: { addListener: ReturnType<typeof vi.fn>; _fire: (permissions: { origins?: string[] }) => Promise<void> }
  }
}

function makeListener<T extends unknown[]>() {
  let handler: ((...args: T) => void) | undefined
  const addListener = vi.fn((...args: unknown[]) => {
    handler = args[0] as (...args: T) => void
  })
  const _fire = async (...args: T): Promise<void> => {
    if (handler) await handler(...args)
  }
  return { addListener, _fire }
}

function createChromeStub(idleState: 'active' | 'idle' | 'locked' = 'active'): ChromeStub {
  const committed = makeListener<[CommittedDetails]>()
  const activated = makeListener<[ActivatedInfo]>()
  const removed = makeListener<[number]>()
  const created = makeListener<[{ id?: number; url?: string; pendingUrl?: string }]>()
  const updated = makeListener<[number, { url?: string | null; status?: string }]>()
  const focusChanged = makeListener<[number]>()
  const idleStateChanged = makeListener<[string]>()
  const startup = makeListener<[]>()
  const permissionAdded = makeListener<[{ origins?: string[] }]>()
  const permissionRemoved = makeListener<[{ origins?: string[] }]>()

  return {
    webNavigation: { onCommitted: { addListener: committed.addListener, _fire: committed._fire } },
    tabs: {
      onActivated: { addListener: activated.addListener, _fire: activated._fire },
      onRemoved: { addListener: removed.addListener, _fire: removed._fire },
      onCreated: { addListener: created.addListener, _fire: created._fire },
      onUpdated: { addListener: updated.addListener, _fire: updated._fire },
      query: vi.fn(async () => []),
    },
    windows: { onFocusChanged: { addListener: focusChanged.addListener, _fire: focusChanged._fire } },
    idle: {
      onStateChanged: { addListener: idleStateChanged.addListener, _fire: idleStateChanged._fire },
      setDetectionInterval: vi.fn(),
      queryState: vi.fn(async () => idleState),
    },
    runtime: { onStartup: { addListener: startup.addListener, _fire: startup._fire } },
    permissions: {
      contains: vi.fn(async () => true),
      onAdded: { addListener: permissionAdded.addListener, _fire: permissionAdded._fire },
      onRemoved: { addListener: permissionRemoved.addListener, _fire: permissionRemoved._fire },
    },
  }
}


function createUsageRepository(targetIds: string[] = ['target-a', 'target-b'], initial?: Partial<UsageData>): {
  repository: UsageDataRepositoryApi
  getData: () => UsageData
} {
  const base = createEmptyUsageData()
  let stored: UsageData = {
    ...base,
    targetLimits: targetIds.map((targetId) => ({
      targetId,
      dailyLimitMs: null,
      sessionLimitMs: null,
      updatedAtMs: 1_700_000_000_000,
    })),
    ...initial,
  }
  const repository: UsageDataRepositoryApi = {
    initialize: vi.fn(async () => stored),
    getData: vi.fn(async () => ({ ...stored })),
    saveData: vi.fn(async (data) => { stored = data }),
    updateData: vi.fn(async (updater) => {
      stored = updater(stored)
      return stored
    }),
    pruneHistory: vi.fn(async () => stored),
  }
  return { repository, getData: () => stored }
}

function makeTarget(id: string, domain: string, enabled = true): TargetWithCategory {
  return {
    target: {
      id,
      name: domain,
      scope: 'registrable-domain',
      domains: [domain],
      isEnabled: enabled,
      source: 'manual',
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
    },
    categoryId: null,
  }
}

function createService(targets: TargetWithCategory[] = []): TargetManagementServiceApi {
  return {
    getTargets: vi.fn(async () => targets),
    getTargetById: vi.fn(async () => targets[0]),
    addTarget: vi.fn(async () => targets[0]),
    updateTarget: vi.fn(async () => targets[0]),
    setTargetEnabled: vi.fn(async () => targets[0]),
    removeTarget: vi.fn(async () => targets[0]),
    assignCategory: vi.fn(async () => targets[0]),
  }
}


import { recoverCheckpoint } from '../src/engines/usage/usage-accounting-engine.ts'
import { USAGE_SESSION_GRACE_PERIOD_MS } from '../src/types/usage-data.ts'

describe('recoverCheckpoint() â€” pure engine', () => {
  const T0 = 1_700_000_000_000

  function dataWithSession(opts: {
    targetId: string
    lastCheckpointAtMs: number
    gracePeriod?: { startedAtMs: number; deadlineAtMs: number } | null
    completedAtMs?: number | null
  }): UsageData {
    const base = createEmptyUsageData()
    return {
      ...base,
      targetLimits: [{ targetId: opts.targetId, dailyLimitMs: null, sessionLimitMs: null, updatedAtMs: T0 }],
      sessions: [{
        sessionId: `s-${opts.targetId}`,
        targetId: opts.targetId,
        accumulatedMs: 0,
        effectiveSessionLimitMs: null,
        startedAtMs: T0,
        lastCheckpointAtMs: opts.lastCheckpointAtMs,
        completedAtMs: opts.completedAtMs ?? null,
        gracePeriod: opts.gracePeriod ?? null,
        warnings: { warned75Percent: false, warned90Percent: false },
      }],
      checkpoint: {
        accountingStatus: 'ready',
        pauseReason: null,
        lastAccountedTargetId: opts.targetId,
        activeContext: { tabId: 1, windowId: 1, documentId: null },
        lastTrustworthyTimestampMs: opts.lastCheckpointAtMs,
        accountedThroughTimestampMs: opts.lastCheckpointAtMs,
      },
    }
  }

  it('service-worker restart: preserves active session without grace', () => {
    const data = dataWithSession({ targetId: 'target-a', lastCheckpointAtMs: T0 })
    const now = T0 + 10_000
    const result = recoverCheckpoint(data, now, { tabId: 1, windowId: 1, documentId: null }, false)

    expect(result.status).toBe('accepted')
    const session = result.proposedData.sessions.find((s) => s.targetId === 'target-a')
    expect(session?.completedAtMs).toBeNull()
    expect(session?.gracePeriod).toBeNull()
  })

  it('service-worker restart: checkpoint advances to now with active context', () => {
    const data = dataWithSession({ targetId: 'target-a', lastCheckpointAtMs: T0 })
    const now = T0 + 5_000
    const ctx = { tabId: 2, windowId: 2, documentId: null }
    const result = recoverCheckpoint(data, now, ctx, false)

    expect(result.proposedData.checkpoint.accountedThroughTimestampMs).toBe(now)
    expect(result.proposedData.checkpoint.activeContext).toEqual(ctx)
    expect(result.proposedData.checkpoint.accountingStatus).toBe('ready')
  })

  it('service-worker restart: no active context produces paused checkpoint', () => {
    const data = dataWithSession({ targetId: 'target-a', lastCheckpointAtMs: T0 })
    const now = T0 + 5_000
    const result = recoverCheckpoint(data, now, null, false)

    expect(result.proposedData.checkpoint.accountingStatus).toBe('paused')
    expect(result.proposedData.checkpoint.activeContext).toBeNull()
  })

  it('browser startup: applies five-minute grace to active session', () => {
    const data = dataWithSession({ targetId: 'target-a', lastCheckpointAtMs: T0 })
    const now = T0 + 10_000
    const result = recoverCheckpoint(data, now, null, true)

    expect(result.status).toBe('accepted')
    const session = result.proposedData.sessions.find((s) => s.targetId === 'target-a')
    expect(session?.gracePeriod).not.toBeNull()
    expect(session?.completedAtMs).toBeNull()
  })

  it('browser startup: expires grace when now >= deadline', () => {
    const data = dataWithSession({ targetId: 'target-a', lastCheckpointAtMs: T0 })
    const now = T0 + USAGE_SESSION_GRACE_PERIOD_MS + 1_000
    const result = recoverCheckpoint(data, now, null, true)

    const session = result.proposedData.sessions.find((s) => s.targetId === 'target-a')
    expect(session?.completedAtMs).not.toBeNull()
  })

  it('browser startup: does not apply grace when session already has one', () => {
    const existingGrace = { startedAtMs: T0, deadlineAtMs: T0 + USAGE_SESSION_GRACE_PERIOD_MS }
    const data = dataWithSession({ targetId: 'target-a', lastCheckpointAtMs: T0, gracePeriod: existingGrace })
    const now = T0 + 1_000
    const result = recoverCheckpoint(data, now, null, true)

    const session = result.proposedData.sessions.find((s) => s.targetId === 'target-a')
    expect(session?.gracePeriod?.startedAtMs).toBe(T0)
  })

  it('rejects invalid current data', () => {
    const result = recoverCheckpoint({ invalid: true } as unknown as UsageData, T0, null, false)
    expect(result.status).toBe('rejected')
  })

  it('pauses on non-monotonic timestamp', () => {
    const data = dataWithSession({ targetId: 'target-a', lastCheckpointAtMs: T0 + 10_000 })
    const result = recoverCheckpoint(data, T0, null, false)
    expect(result.status).toBe('paused')
  })
})

describe('ChromeEventCoordinator', () => {
  const T0 = 1_700_000_000_000
  let currentTime = T0
  let chromeStub: ChromeStub
  let targetA: TargetWithCategory
  let targetB: TargetWithCategory

  beforeEach(() => {
    currentTime = T0
    vi.spyOn(Date, 'now').mockImplementation(() => currentTime)
    chromeStub = createChromeStub('active')
    vi.stubGlobal('chrome', chromeStub)
    targetA = makeTarget('target-a', 'example.com')
    targetB = makeTarget('target-b', 'youtube.com')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('queues events before start() and processes them in order on start()', async () => {
    const coordinator = new ChromeEventCoordinator()
    const { repository, getData } = createUsageRepository()
    const service = createService([targetA])

    await chromeStub.windows.onFocusChanged._fire(1)
    await chromeStub.tabs.onActivated._fire({ tabId: 10, windowId: 1 })
    await chromeStub.webNavigation.onCommitted._fire({
      frameId: 0,
      tabId: 10,
      url: 'https://example.com/home',
    })

    await coordinator.start(repository, service)

    const data = getData()
    expect(data.checkpoint.activeContext).toEqual({
      tabId: 10,
      windowId: 1,
      documentId: null,
    })
    expect(data.checkpoint.lastAccountedTargetId).toBe('target-a')
  })

  it('background-tab navigation never changes active-tab attribution', async () => {
    const coordinator = new ChromeEventCoordinator()
    const { repository, getData } = createUsageRepository()
    const service = createService([targetA, targetB])

    await coordinator.start(repository, service)

    await chromeStub.windows.onFocusChanged._fire(1)
    await chromeStub.tabs.onActivated._fire({ tabId: 1, windowId: 1 })
    await chromeStub.webNavigation.onCommitted._fire({
      frameId: 0,
      tabId: 1,
      url: 'https://example.com',
    })
    await coordinator.flush()

    currentTime += 5_000

    await chromeStub.webNavigation.onCommitted._fire({
      frameId: 0,
      tabId: 2,
      url: 'https://youtube.com',
    })
    await coordinator.flush()

    currentTime += 5_000

    await chromeStub.windows.onFocusChanged._fire(1)
    await coordinator.flush()

    const data = getData()
    const targetASession = data.sessions.find((s) => s.targetId === 'target-a')
    const targetBSession = data.sessions.find((s) => s.targetId === 'target-b')

    expect(targetASession?.accumulatedMs).toBe(10_000)
    expect(targetBSession).toBeUndefined()
    expect(data.checkpoint.lastAccountedTargetId).toBe('target-a')
    expect(data.checkpoint.activeContext?.tabId).toBe(1)
  })

  it('same-target transitions use target-returned without target-left', async () => {
    const coordinator = new ChromeEventCoordinator()
    const { repository, getData } = createUsageRepository()
    const service = createService([targetA])

    await coordinator.start(repository, service)

    await chromeStub.windows.onFocusChanged._fire(1)
    await chromeStub.tabs.onActivated._fire({ tabId: 1, windowId: 1 })
    await chromeStub.webNavigation.onCommitted._fire({
      frameId: 0,
      tabId: 1,
      url: 'https://example.com/page1',
    })
    await coordinator.flush()

    currentTime += 5_000

    await chromeStub.webNavigation.onCommitted._fire({
      frameId: 0,
      tabId: 2,
      url: 'https://example.com/page2',
    })
    await coordinator.flush()

    currentTime += 5_000

    await chromeStub.tabs.onActivated._fire({ tabId: 2, windowId: 1 })
    await coordinator.flush()

    currentTime += 5_000

    await chromeStub.windows.onFocusChanged._fire(1)
    await coordinator.flush()

    const data = getData()
    const sessions = data.sessions.filter((s) => s.targetId === 'target-a')
    expect(sessions).toHaveLength(1)
    expect(sessions[0].completedAtMs).toBeNull()
    expect(sessions[0].gracePeriod).toBeNull()
    expect(sessions[0].accumulatedMs).toBe(15_000)
    expect(data.checkpoint.activeContext?.tabId).toBe(2)
  })

  it('different-target transitions account previous interval and switch targets', async () => {
    const coordinator = new ChromeEventCoordinator()
    const { repository, getData } = createUsageRepository()
    const service = createService([targetA, targetB])

    await coordinator.start(repository, service)

    await chromeStub.windows.onFocusChanged._fire(1)
    await chromeStub.tabs.onActivated._fire({ tabId: 1, windowId: 1 })
    await chromeStub.webNavigation.onCommitted._fire({
      frameId: 0,
      tabId: 1,
      url: 'https://example.com',
    })
    await coordinator.flush()

    currentTime += 10_000

    await chromeStub.tabs.onActivated._fire({ tabId: 2, windowId: 1 })
    await chromeStub.webNavigation.onCommitted._fire({
      frameId: 0,
      tabId: 2,
      url: 'https://youtube.com',
    })
    await coordinator.flush()

    currentTime += 10_000
    await chromeStub.windows.onFocusChanged._fire(1)
    await coordinator.flush()

    const data = getData()
    const sessionA = data.sessions.find((s) => s.targetId === 'target-a')
    const sessionB = data.sessions.find((s) => s.targetId === 'target-b')

    expect(sessionA?.accumulatedMs).toBe(10_000)
    expect(sessionB?.accumulatedMs).toBe(10_000)
    expect(data.checkpoint.lastAccountedTargetId).toBe('target-b')
  })

  it('idle and focus changes pause accounting and do not charge downtime', async () => {
    const coordinator = new ChromeEventCoordinator()
    const { repository, getData } = createUsageRepository()
    const service = createService([targetA])

    await coordinator.start(repository, service)

    await chromeStub.windows.onFocusChanged._fire(1)
    await chromeStub.tabs.onActivated._fire({ tabId: 1, windowId: 1 })
    await chromeStub.webNavigation.onCommitted._fire({
      frameId: 0,
      tabId: 1,
      url: 'https://example.com',
    })
    await coordinator.flush()

    currentTime += 10_000

    await chromeStub.windows.onFocusChanged._fire(-1)
    await coordinator.flush()

    currentTime += 30_000

    await chromeStub.windows.onFocusChanged._fire(1)
    await coordinator.flush()

    currentTime += 10_000
    await chromeStub.windows.onFocusChanged._fire(1)
    await coordinator.flush()

    let data = getData()
    let session = data.sessions.find((s) => s.targetId === 'target-a')
    expect(session?.accumulatedMs).toBe(20_000)

    await chromeStub.idle.onStateChanged._fire('idle')
    await coordinator.flush()

    currentTime += 60_000

    await chromeStub.idle.onStateChanged._fire('active')
    await coordinator.flush()

    currentTime += 5_000
    await chromeStub.windows.onFocusChanged._fire(1)
    await coordinator.flush()

    data = getData()
    session = data.sessions.find((s) => s.targetId === 'target-a')
    expect(session?.accumulatedMs).toBe(25_000)
  })

  it('closing active tab removes it and pauses or leaves target', async () => {
    const coordinator = new ChromeEventCoordinator()
    const { repository, getData } = createUsageRepository()
    const service = createService([targetA])

    await coordinator.start(repository, service)

    await chromeStub.windows.onFocusChanged._fire(1)
    await chromeStub.tabs.onActivated._fire({ tabId: 1, windowId: 1 })
    await chromeStub.webNavigation.onCommitted._fire({
      frameId: 0,
      tabId: 1,
      url: 'https://example.com',
    })
    await coordinator.flush()

    currentTime += 10_000

    await chromeStub.tabs.onRemoved._fire(1)
    await coordinator.flush()

    const data = getData()
    const session = data.sessions.find((s) => s.targetId === 'target-a')
    expect(session?.accumulatedMs).toBe(10_000)
    expect(session?.gracePeriod).not.toBeNull()
    expect(data.checkpoint.activeContext).toBeNull()
    expect(data.checkpoint.accountingStatus).toBe('paused')
  })

  it('closing background tab does not interrupt active tab accounting', async () => {
    const coordinator = new ChromeEventCoordinator()
    const { repository, getData } = createUsageRepository()
    const service = createService([targetA, targetB])

    await coordinator.start(repository, service)

    await chromeStub.windows.onFocusChanged._fire(1)
    await chromeStub.tabs.onActivated._fire({ tabId: 1, windowId: 1 })
    await chromeStub.webNavigation.onCommitted._fire({
      frameId: 0,
      tabId: 1,
      url: 'https://example.com',
    })
    await coordinator.flush()

    await chromeStub.webNavigation.onCommitted._fire({
      frameId: 0,
      tabId: 2,
      url: 'https://youtube.com',
    })
    await coordinator.flush()

    currentTime += 5_000

    await chromeStub.tabs.onRemoved._fire(2)
    await coordinator.flush()

    currentTime += 5_000
    await chromeStub.windows.onFocusChanged._fire(1)
    await coordinator.flush()

    const data = getData()
    const sessionA = data.sessions.find((s) => s.targetId === 'target-a')
    expect(sessionA?.accumulatedMs).toBe(10_000)
    expect(sessionA?.completedAtMs).toBeNull()
    expect(data.checkpoint.lastAccountedTargetId).toBe('target-a')
  })

  it('startup recovery applies 5-minute grace on browser startup', async () => {
    const initialData: UsageData = {
      ...createEmptyUsageData(),
      targetLimits: [{
        targetId: 'target-a',
        dailyLimitMs: null,
        sessionLimitMs: null,
        updatedAtMs: T0,
      }],
      sessions: [{
        sessionId: 's-target-a',
        targetId: 'target-a',
        accumulatedMs: 10_000,
        effectiveSessionLimitMs: null,
        startedAtMs: T0,
        lastCheckpointAtMs: T0 + 10_000,
        completedAtMs: null,
        gracePeriod: null,
        warnings: { warned75Percent: false, warned90Percent: false },
      }],
      checkpoint: {
        accountingStatus: 'ready',
        pauseReason: null,
        lastAccountedTargetId: 'target-a',
        activeContext: { tabId: 1, windowId: 1, documentId: null },
        lastTrustworthyTimestampMs: T0 + 10_000,
        accountedThroughTimestampMs: T0 + 10_000,
      },
    }

    const { repository, getData } = createUsageRepository(['target-a'], initialData)
    const service = createService([targetA])
    const coordinator = new ChromeEventCoordinator()

    await chromeStub.runtime.onStartup._fire()

    currentTime = T0 + 20_000
    await coordinator.start(repository, service)

    const data = getData()
    const session = data.sessions.find((s) => s.targetId === 'target-a')
    expect(session?.gracePeriod).not.toBeNull()
    expect(session?.completedAtMs).toBeNull()
  })

  it('service worker restart preserves active session without grace period', async () => {
    const initialData: UsageData = {
      ...createEmptyUsageData(),
      targetLimits: [{
        targetId: 'target-a',
        dailyLimitMs: null,
        sessionLimitMs: null,
        updatedAtMs: T0,
      }],
      sessions: [{
        sessionId: 's-target-a',
        targetId: 'target-a',
        accumulatedMs: 10_000,
        effectiveSessionLimitMs: null,
        startedAtMs: T0,
        lastCheckpointAtMs: T0 + 10_000,
        completedAtMs: null,
        gracePeriod: null,
        warnings: { warned75Percent: false, warned90Percent: false },
      }],
      checkpoint: {
        accountingStatus: 'ready',
        pauseReason: null,
        lastAccountedTargetId: 'target-a',
        activeContext: { tabId: 1, windowId: 1, documentId: null },
        lastTrustworthyTimestampMs: T0 + 10_000,
        accountedThroughTimestampMs: T0 + 10_000,
      },
    }

    const { repository, getData } = createUsageRepository(['target-a'], initialData)
    const service = createService([targetA])
    const coordinator = new ChromeEventCoordinator()

    currentTime = T0 + 20_000
    await coordinator.start(repository, service)

    const data = getData()
    const session = data.sessions.find((s) => s.targetId === 'target-a')
    expect(session?.gracePeriod).toBeNull()
    expect(session?.completedAtMs).toBeNull()
  })


  it('rapid consecutive tab events charge each tab its own interval', async () => {
    const coordinator = new ChromeEventCoordinator()
    const { repository, getData } = createUsageRepository([targetA.target.id, targetB.target.id])
    const service = createService([targetA, targetB])

    await coordinator.start(repository, service)

    await chromeStub.windows.onFocusChanged._fire(1)
    await chromeStub.tabs.onActivated._fire({ tabId: 1, windowId: 1 })
    await chromeStub.webNavigation.onCommitted._fire({ frameId: 0, tabId: 1, url: 'https://example.com' })
    await coordinator.flush()

    currentTime += 5_000

    await chromeStub.tabs.onActivated._fire({ tabId: 2, windowId: 1 })
    await chromeStub.webNavigation.onCommitted._fire({ frameId: 0, tabId: 2, url: 'https://youtube.com' })
    await coordinator.flush()

    currentTime += 5_000

    await chromeStub.windows.onFocusChanged._fire(1)
    await coordinator.flush()

    const data = getData()
    const sessionA = data.sessions.find((s) => s.targetId === targetA.target.id)
    const sessionB = data.sessions.find((s) => s.targetId === targetB.target.id)

    expect(sessionA?.accumulatedMs).toBe(5_000)
    expect(sessionB?.accumulatedMs).toBe(5_000)
    expect(data.checkpoint.lastAccountedTargetId).toBe(targetB.target.id)
  })

  it('events queued while another is processing run in arrival order', async () => {
    const coordinator = new ChromeEventCoordinator()
    const { repository, getData } = createUsageRepository([targetA.target.id])
    const service = createService([targetA])

    await coordinator.start(repository, service)

    await chromeStub.windows.onFocusChanged._fire(1)
    await chromeStub.tabs.onActivated._fire({ tabId: 1, windowId: 1 })
    await chromeStub.webNavigation.onCommitted._fire({ frameId: 0, tabId: 1, url: 'https://example.com' })
    await coordinator.flush()

    currentTime += 5_000

    const p1 = chromeStub.tabs.onActivated._fire({ tabId: 2, windowId: 1 })
    const p2 = chromeStub.webNavigation.onCommitted._fire({ frameId: 0, tabId: 2, url: 'https://example.com' })
    await Promise.all([p1, p2])
    await coordinator.flush()

    currentTime += 5_000

    await chromeStub.windows.onFocusChanged._fire(1)
    await coordinator.flush()

    const data = getData()
    const sessions = data.sessions.filter((s) => s.targetId === targetA.target.id)

    expect(sessions).toHaveLength(1)
    expect(sessions[0].completedAtMs).toBeNull()
    expect(data.checkpoint.activeContext?.tabId).toBe(2)
  })


  async function establishTab(
    coordinator: ChromeEventCoordinator,
    tabId: number,
    url: string,
  ): Promise<void> {
    await chromeStub.windows.onFocusChanged._fire(1)
    await chromeStub.tabs.onActivated._fire({ tabId, windowId: 1 })
    await chromeStub.webNavigation.onCommitted._fire({ frameId: 0, tabId, url })
    await coordinator.flush()
  }

  it('leaves accounting paused when startup recovery fails and retries on requestRecovery', async () => {
    const coordinator = new ChromeEventCoordinator()
    const { repository, getData } = createUsageRepository([
      targetA.target.id,
      targetB.target.id,
    ])
    const service = createService([targetA, targetB])

    let startupReadBlocked = true
    const originalGetData = repository.getData
    repository.getData = vi.fn(async () => {
      if (startupReadBlocked) {
        throw new Error('startup read failure')
      }
      return originalGetData()
    })

    await coordinator.start(repository, service)
    expect(coordinator.isRecoveryRequired).toBe(true)
    expect(getData().sessions).toHaveLength(0)

    currentTime = T0 + 5_000
    await establishTab(coordinator, 1, 'https://example.com')
    expect(coordinator.isRecoveryRequired).toBe(true)
    expect(getData().sessions).toHaveLength(0)

    startupReadBlocked = false
    repository.getData = originalGetData
    await coordinator.requestRecovery()
    await coordinator.flush()
    expect(coordinator.isRecoveryRequired).toBe(false)
    expect(coordinator.isRecoveryInProgress).toBe(false)

    currentTime = T0 + 10_000
    await establishTab(coordinator, 1, 'https://example.com')
    currentTime = T0 + 15_000
    await chromeStub.windows.onFocusChanged._fire(1)
    await coordinator.flush()

    const data = getData()
    const sessionA = data.sessions.find((s) => s.targetId === targetA.target.id)
    expect(sessionA?.accumulatedMs).toBe(10_000)
    expect(data.sessions.find((s) => s.targetId === targetB.target.id)).toBeUndefined()
  })

  it('serializes concurrent start calls through one startup recovery', async () => {
    const coordinator = new ChromeEventCoordinator()
    const { repository } = createUsageRepository([targetA.target.id])
    const service = createService([targetA])
    let releaseRead!: () => void
    let signalReadStarted!: () => void
    const blockedRead = new Promise<void>((resolve) => { releaseRead = resolve })
    const readStarted = new Promise<void>((resolve) => { signalReadStarted = resolve })
    const originalGetData = repository.getData
    let getDataCalls = 0
    repository.getData = vi.fn(async () => {
      getDataCalls += 1
      signalReadStarted()
      await blockedRead
      return originalGetData()
    })

    const firstStart = coordinator.start(repository, service)
    const secondStart = coordinator.start(repository, service)
    await readStarted
    expect(getDataCalls).toBe(1)
    releaseRead()
    await Promise.all([firstStart, secondStart])
    expect(getDataCalls).toBe(1)
    expect(coordinator.isRecoveryRequired).toBe(false)
  })

  it('pauses safely when getData() fails during accountInterval and retries on a later event', async () => {
    const coordinator = new ChromeEventCoordinator()
    const { repository, getData } = createUsageRepository([
      targetA.target.id,
      targetB.target.id,
    ])
    const service = createService([targetA, targetB])

    let getDataCalls = 0
    const originalGetData = repository.getData
    repository.getData = vi.fn(async () => {
      getDataCalls += 1
      if (getDataCalls === 3) {
        throw new Error('transient read failure')
      }
      return originalGetData()
    })

    await coordinator.start(repository, service)
    expect(coordinator.isRecoveryRequired).toBe(false)

    currentTime = T0
    await establishTab(coordinator, 1, 'https://example.com')
    expect(getData().sessions.find((s) => s.targetId === targetA.target.id)?.accumulatedMs).toBe(0)

    currentTime = T0 + 5_000
    await chromeStub.windows.onFocusChanged._fire(1)
    await coordinator.flush()
    expect(coordinator.isRecoveryRequired).toBe(true)
    expect(getData().sessions.find((s) => s.targetId === targetA.target.id)?.accumulatedMs).toBe(0)

    currentTime = T0 + 10_000
    await chromeStub.windows.onFocusChanged._fire(1)
    await coordinator.flush()
    expect(getData().sessions.find((s) => s.targetId === targetA.target.id)?.accumulatedMs).toBe(0)

    repository.getData = originalGetData
    await coordinator.requestRecovery()
    await coordinator.flush()
    expect(coordinator.isRecoveryRequired).toBe(false)

    currentTime = T0 + 15_000
    await establishTab(coordinator, 1, 'https://example.com')
    currentTime = T0 + 20_000
    await chromeStub.windows.onFocusChanged._fire(1)
    await coordinator.flush()

    const data = getData()
    expect(data.sessions.find((s) => s.targetId === targetA.target.id)?.accumulatedMs).toBe(10_000)
    expect(data.sessions.find((s) => s.targetId === targetB.target.id)).toBeUndefined()
  })

  it('pauses safely when getData() fails during accountEvent', async () => {
    const coordinator = new ChromeEventCoordinator()
    const { repository, getData } = createUsageRepository([
      targetA.target.id,
      targetB.target.id,
    ])
    const service = createService([targetA, targetB])

    let accountEventReadBlocked = false
    const originalGetData = repository.getData
    repository.getData = vi.fn(async () => {
      if (accountEventReadBlocked) {
        throw new Error('transient read failure')
      }
      return originalGetData()
    })

    await coordinator.start(repository, service)
    currentTime = T0
    accountEventReadBlocked = true
    await establishTab(coordinator, 1, 'https://example.com')
    expect(getData().sessions).toHaveLength(0)
    expect(coordinator.isRecoveryRequired).toBe(true)

    currentTime = T0 + 5_000
    await chromeStub.windows.onFocusChanged._fire(1)
    await coordinator.flush()
    expect(getData().sessions).toHaveLength(0)

    accountEventReadBlocked = false
    repository.getData = originalGetData
    await coordinator.requestRecovery()
    await coordinator.flush()
    expect(coordinator.isRecoveryRequired).toBe(false)

    currentTime = T0 + 10_000
    await establishTab(coordinator, 1, 'https://example.com')
    currentTime = T0 + 15_000
    await chromeStub.windows.onFocusChanged._fire(1)
    await coordinator.flush()

    expect(getData().sessions.find((s) => s.targetId === targetA.target.id)?.accumulatedMs).toBe(10_000)
  })

  it('does not launch overlapping recovery attempts', async () => {
    const coordinator = new ChromeEventCoordinator()
    const { repository, getData } = createUsageRepository([targetA.target.id])
    const service = createService([targetA])

    let releaseRead!: () => void
    let signalReadStarted!: () => void
    const readStarted = new Promise<void>((resolve) => {
      signalReadStarted = resolve
    })
    const blockedRead = new Promise<void>((resolve) => {
      releaseRead = resolve
    })
    let getDataCalls = 0
    const originalGetData = repository.getData
    repository.getData = vi.fn(async () => {
      getDataCalls += 1
      if (getDataCalls === 1) throw new Error('startup read failure')
      if (getDataCalls === 2) {
        signalReadStarted()
        await blockedRead
      }
      throw new Error('storage read failure')
    })

    await coordinator.start(repository, service)
    expect(coordinator.isRecoveryRequired).toBe(true)

    const p1 = coordinator.requestRecovery()
    const p2 = coordinator.requestRecovery()
    await readStarted
    expect(coordinator.isRecoveryInProgress).toBe(true)
    releaseRead()
    await Promise.all([p1, p2])
    expect(getDataCalls).toBe(2)
    expect(coordinator.isRecoveryRequired).toBe(true)
    await coordinator.flush()
    expect(coordinator.isRecoveryRequired).toBe(true)

    repository.getData = originalGetData
    await coordinator.requestRecovery()
    await coordinator.flush()
    expect(coordinator.isRecoveryRequired).toBe(false)
    expect(coordinator.isRecoveryInProgress).toBe(false)

    currentTime = T0
    await establishTab(coordinator, 1, 'https://example.com')
    expect(getData().sessions.find((s) => s.targetId === targetA.target.id)).toBeDefined()
  })

  it('survives an updateData() failure without losing confirmed usage or double-counting on recovery', async () => {
    const initialData: UsageData = {
      ...createEmptyUsageData(),
      targetLimits: [{ targetId: 'target-a', dailyLimitMs: null, sessionLimitMs: null, updatedAtMs: T0 }],
      sessions: [{
        sessionId: 'session-a',
        targetId: 'target-a',
        accumulatedMs: 10_000,
        effectiveSessionLimitMs: null,
        startedAtMs: T0,
        lastCheckpointAtMs: T0 + 10_000,
        completedAtMs: null,
        gracePeriod: null,
        warnings: { warned75Percent: false, warned90Percent: false },
      }],
      checkpoint: {
        accountingStatus: 'ready',
        pauseReason: null,
        lastAccountedTargetId: 'target-a',
        activeContext: { tabId: 1, windowId: 1, documentId: null },
        lastTrustworthyTimestampMs: T0 + 10_000,
        accountedThroughTimestampMs: T0 + 10_000,
      },
    }

    const coordinator = new ChromeEventCoordinator()
    const { repository, getData } = createUsageRepository(['target-a'], initialData)
    const service = createService([targetA])

    currentTime = T0 + 20_000
    await coordinator.start(repository, service)
    expect(coordinator.isRecoveryRequired).toBe(false)
    expect(getData().sessions.find((s) => s.targetId === 'target-a')?.accumulatedMs).toBe(10_000)

    let updateDataBlocked = true
    let updateDataCalls = 0
    const originalUpdateData = repository.updateData
    repository.updateData = vi.fn(async (updater: (current: UsageData) => UsageData) => {
      updateDataCalls += 1
      if (updateDataBlocked) {
        throw new Error('transient write failure')
      }
      return originalUpdateData(updater)
    })

    currentTime = T0 + 50_000
    await establishTab(coordinator, 1, 'https://example.com')
    expect(coordinator.isRecoveryRequired).toBe(true)
    expect(updateDataCalls).toBeGreaterThan(0)
    expect(getData().sessions.find((s) => s.targetId === 'target-a')?.accumulatedMs).toBe(10_000)

    currentTime = T0 + 60_000
    await chromeStub.windows.onFocusChanged._fire(1)
    await coordinator.flush()
    expect(coordinator.isRecoveryRequired).toBe(true)
    expect(getData().sessions.find((s) => s.targetId === 'target-a')?.accumulatedMs).toBe(10_000)

    updateDataBlocked = false
    repository.updateData = originalUpdateData
    await coordinator.requestRecovery()
    await coordinator.flush()
    expect(coordinator.isRecoveryRequired).toBe(false)

    currentTime = T0 + 70_000
    await chromeStub.windows.onFocusChanged._fire(1)
    await coordinator.flush()

    expect(getData().sessions.find((s) => s.targetId === 'target-a')?.accumulatedMs).toBe(20_000)
  })

  it('does not double-count when a write commits and then rejects', async () => {
    const coordinator = new ChromeEventCoordinator()
    const { repository, getData } = createUsageRepository([targetA.target.id])
    const service = createService([targetA])
    await coordinator.start(repository, service)
    currentTime = T0
    await establishTab(coordinator, 1, 'https://example.com')

    const originalUpdateData = repository.updateData
    let rejectAfterCommit = true
    repository.updateData = vi.fn(async (updater: (current: UsageData) => UsageData) => {
      const updated = await originalUpdateData(updater)
      if (rejectAfterCommit) {
        rejectAfterCommit = false
        throw new Error('write committed but acknowledgement failed')
      }
      return updated
    })

    currentTime = T0 + 5_000
    await chromeStub.windows.onFocusChanged._fire(1)
    await coordinator.flush()
    expect(coordinator.isRecoveryRequired).toBe(true)
    expect(getData().sessions.find((s) => s.targetId === targetA.target.id)?.accumulatedMs).toBe(5_000)

    currentTime = T0 + 10_000
    await chromeStub.windows.onFocusChanged._fire(1)
    await coordinator.flush()
    expect(coordinator.isRecoveryRequired).toBe(false)
    expect(getData().sessions.find((s) => s.targetId === targetA.target.id)?.accumulatedMs).toBe(5_000)

    currentTime = T0 + 15_000
    await chromeStub.windows.onFocusChanged._fire(1)
    await coordinator.flush()
    expect(getData().sessions.find((s) => s.targetId === targetA.target.id)?.accumulatedMs).toBe(10_000)
  })

  it('persists a safe pause on a backwards clock and resumes only after recovery', async () => {
    const coordinator = new ChromeEventCoordinator()
    const { repository, getData } = createUsageRepository([targetA.target.id])
    const service = createService([targetA])
    await coordinator.start(repository, service)
    currentTime = T0
    await establishTab(coordinator, 1, 'https://example.com')
    currentTime = T0 + 5_000
    await chromeStub.windows.onFocusChanged._fire(1)
    await coordinator.flush()
    expect(getData().sessions.find((s) => s.targetId === targetA.target.id)?.accumulatedMs).toBe(5_000)

    currentTime = T0 + 4_000
    await chromeStub.windows.onFocusChanged._fire(1)
    await coordinator.flush()
    expect(coordinator.isRecoveryRequired).toBe(true)
    expect(getData().sessions.find((s) => s.targetId === targetA.target.id)?.accumulatedMs).toBe(5_000)
    expect(getData().checkpoint.accountingStatus).toBe('paused')
    expect(getData().checkpoint.lastAccountedTargetId).toBeNull()
    expect(getData().checkpoint.activeContext).toBeNull()

    currentTime = T0 + 6_000
    await coordinator.requestRecovery()
    expect(coordinator.isRecoveryRequired).toBe(false)
    expect(getData().sessions.find((s) => s.targetId === targetA.target.id)?.accumulatedMs).toBe(5_000)
  })

  it('processes a subsequent event after a queued operation fails, in FIFO order, staying paused until recovery succeeds', async () => {
    const coordinator = new ChromeEventCoordinator()
    const { repository, getData } = createUsageRepository([
      targetA.target.id,
      targetB.target.id,
    ])
    const service = createService([targetA, targetB])

    await coordinator.start(repository, service)
    expect(coordinator.isRecoveryRequired).toBe(false)

    let updateDataBlocked = true
    const originalUpdateData = repository.updateData
    repository.updateData = vi.fn(async (updater: (current: UsageData) => UsageData) => {
      if (updateDataBlocked) {
        throw new Error('transient write failure')
      }
      return originalUpdateData(updater)
    })

    currentTime = T0
    await establishTab(coordinator, 1, 'https://example.com')
    expect(coordinator.isRecoveryRequired).toBe(true)
    expect(getData().sessions).toHaveLength(0)

    currentTime = T0 + 5_000
    await establishTab(coordinator, 2, 'https://youtube.com')
    expect(coordinator.isRecoveryRequired).toBe(true)
    expect(getData().sessions).toHaveLength(0)

    updateDataBlocked = false
    repository.updateData = originalUpdateData

    currentTime = T0 + 10_000
    await chromeStub.windows.onFocusChanged._fire(1)
    await coordinator.flush()
    expect(coordinator.isRecoveryRequired).toBe(false)

    currentTime = T0 + 15_000
    await establishTab(coordinator, 2, 'https://youtube.com')

    const data = getData()
    const sessionA = data.sessions.find((s) => s.targetId === targetA.target.id)
    const sessionB = data.sessions.find((s) => s.targetId === targetB.target.id)
    expect(sessionA).toBeUndefined()
    expect(sessionB?.accumulatedMs).toBe(5_000)
  })


  it('excludes idle time for active -> idle -> active processed with a delayed queue', async () => {
    const coordinator = new ChromeEventCoordinator()
    const { repository, getData } = createUsageRepository([targetA.target.id])
    const service = createService([targetA])

    await coordinator.start(repository, service)

    currentTime = T0
    await chromeStub.windows.onFocusChanged._fire(1)
    await chromeStub.tabs.onActivated._fire({ tabId: 1, windowId: 1 })
    await chromeStub.webNavigation.onCommitted._fire({ frameId: 0, tabId: 1, url: 'https://example.com' })

    currentTime = T0 + 5_000
    await chromeStub.idle.onStateChanged._fire('idle')

    currentTime = T0 + 10_000
    await chromeStub.idle.onStateChanged._fire('active')
    await chromeStub.windows.onFocusChanged._fire(1)

    await coordinator.flush()

    const data = getData()
    const session = data.sessions.find((s) => s.targetId === targetA.target.id)
    expect(session?.accumulatedMs).toBe(5_000)
    expect(data.checkpoint.lastAccountedTargetId).toBe(targetA.target.id)
  })

  it('preserves the target and open session across idle without charging idle time', async () => {
    const coordinator = new ChromeEventCoordinator()
    const { repository, getData } = createUsageRepository([targetA.target.id])
    const service = createService([targetA])

    await coordinator.start(repository, service)

    currentTime = T0
    await establishTab(coordinator, 1, 'https://example.com')

    currentTime = T0 + 5_000
    await chromeStub.idle.onStateChanged._fire('idle')
    await coordinator.flush()

    const idleData = getData()
    const idleSession = idleData.sessions.find((s) => s.targetId === targetA.target.id)
    expect(idleData.sessions.filter((s) => s.targetId === targetA.target.id)).toHaveLength(1)
    expect(idleData.checkpoint.accountingStatus).toBe('paused')
    expect(idleData.checkpoint.lastAccountedTargetId).toBe(targetA.target.id)
    expect(idleData.checkpoint.activeContext).toBeNull()
    expect(idleSession?.completedAtMs).toBeNull()
    expect(idleSession?.accumulatedMs).toBe(5_000)
    const sessionId = idleSession?.sessionId

    currentTime = T0 + 60_000
    await chromeStub.idle.onStateChanged._fire('active')
    await coordinator.flush()

    let data = getData()
    let session = data.sessions.find((s) => s.targetId === targetA.target.id)
    expect(session?.sessionId).toBe(sessionId)
    expect(session?.completedAtMs).toBeNull()
    expect(session?.accumulatedMs).toBe(5_000)
    expect(data.checkpoint.lastAccountedTargetId).toBe(targetA.target.id)

    currentTime = T0 + 65_000
    await chromeStub.windows.onFocusChanged._fire(1)
    await coordinator.flush()

    data = getData()
    session = data.sessions.find((s) => s.targetId === targetA.target.id)
    expect(data.sessions.filter((s) => s.targetId === targetA.target.id)).toHaveLength(1)
    expect(session?.sessionId).toBe(sessionId)
    expect(session?.completedAtMs).toBeNull()
    expect(session?.accumulatedMs).toBe(10_000)
  })

  it('preserves checkpoint identity across a browser-unfocused pause', async () => {
    const coordinator = new ChromeEventCoordinator()
    const { repository, getData } = createUsageRepository([targetA.target.id])
    await coordinator.start(repository, createService([targetA]))
    await establishTab(coordinator, 1, 'https://example.com')

    currentTime = T0 + 5_000
    await chromeStub.windows.onFocusChanged._fire(-1)
    await coordinator.flush()

    const data = getData()
    const session = data.sessions.find((item) => item.targetId === targetA.target.id)
    expect(data.checkpoint.accountingStatus).toBe('paused')
    expect(data.checkpoint.lastAccountedTargetId).toBe(targetA.target.id)
    expect(data.checkpoint.activeContext).toBeNull()
    expect(session?.accumulatedMs).toBe(5_000)
    expect(session?.completedAtMs).toBeNull()
  })

  it('preserves checkpoint identity across a locked-state pause', async () => {
    const coordinator = new ChromeEventCoordinator()
    const { repository, getData } = createUsageRepository([targetA.target.id])
    await coordinator.start(repository, createService([targetA]))
    await establishTab(coordinator, 1, 'https://example.com')

    currentTime = T0 + 5_000
    await chromeStub.idle.onStateChanged._fire('locked')
    await coordinator.flush()

    expect(getData().checkpoint).toMatchObject({
      accountingStatus: 'paused',
      pauseReason: 'idle',
      lastAccountedTargetId: targetA.target.id,
      activeContext: null,
    })
  })

  it('does not persist synthetic negative tab or window IDs', async () => {
    const coordinator = new ChromeEventCoordinator()
    const { repository, getData } = createUsageRepository([targetA.target.id])
    await coordinator.start(repository, createService([targetA]))

    await chromeStub.windows.onFocusChanged._fire(1)
    await chromeStub.tabs.onActivated._fire({ tabId: -1, windowId: -1 })
    await chromeStub.webNavigation.onCommitted._fire({
      frameId: 0,
      tabId: -1,
      url: 'https://example.com',
    })
    await coordinator.flush()

    expect(getData().checkpoint.activeContext).toBeNull()
    expect(getData().sessions).toEqual([])
  })


  describe('local calendar date', () => {
    const nyDate = new Date('2026-01-01T04:00:00.000Z')
    const isNewYorkTimezone = nyDate.getFullYear() === 2025 && nyDate.getMonth() === 11 && nyDate.getDate() === 31
    const dstBeforeOffset = new Date('2026-03-08T06:30:00.000Z').getTimezoneOffset()
    const dstAfterOffset = new Date('2026-03-08T07:30:00.000Z').getTimezoneOffset()
    const supportsNewYorkDst = dstBeforeOffset === 300 && dstAfterOffset === 240

    function supportsRuntimeTimezoneChange(): boolean {
      const oldTimezone = process.env.TZ
      try {
        process.env.TZ = 'UTC'
        const utcHour = new Date('2026-01-01T04:00:00.000Z').getHours()
        process.env.TZ = 'America/New_York'
        const newYorkHour = new Date('2026-01-01T04:00:00.000Z').getHours()
        return utcHour === 4 && newYorkHour === 23
      } finally {
        if (oldTimezone === undefined) delete process.env.TZ
        else process.env.TZ = oldTimezone
      }
    }

    it.skipIf(!isNewYorkTimezone)('uses the device local calendar date when it differs from the UTC date', async () => {
      const now = new Date('2026-01-01T04:00:00.000Z').getTime()
      currentTime = now

      const coordinator = new ChromeEventCoordinator()
      const { repository, getData } = createUsageRepository([targetA.target.id])
      const service = createService([targetA])

      await coordinator.start(repository, service)
      await establishTab(coordinator, 1, 'https://example.com')

      const data = getData()
      const record = data.dailyUsage.find((r) => r.targetId === targetA.target.id)
      expect(record?.localDate).toBe('2025-12-31')
      expect(record?.localDate).not.toBe(new Date(now).toISOString().split('T')[0])
    })

    it('starts a new daily record at local midnight', async () => {
      const beforeMidnight = new Date(2026, 0, 1, 23).getTime()
      const afterMidnight = new Date(2026, 0, 2, 0).getTime()

      const coordinator = new ChromeEventCoordinator()
      const { repository, getData } = createUsageRepository([targetA.target.id])
      const service = createService([targetA])

      await coordinator.start(repository, service)

      currentTime = beforeMidnight
      await establishTab(coordinator, 1, 'https://example.com')

      currentTime = afterMidnight
      await chromeStub.windows.onFocusChanged._fire(1)
      await coordinator.flush()

      const data = getData()
      const records = data.dailyUsage.filter((r) => r.targetId === targetA.target.id)
      expect(records.map((r) => [r.localDate, r.accumulatedMs])).toEqual([
        [localCalendarDate(beforeMidnight), 0],
        [localCalendarDate(afterMidnight), 3_600_000],
      ])
    })

    it.skipIf(!supportsNewYorkDst)('keeps a single local date across a daylight-saving transition', async () => {
      const before = new Date('2026-03-08T06:30:00.000Z').getTime()
      const after = new Date('2026-03-08T07:30:00.000Z').getTime()

      const coordinator = new ChromeEventCoordinator()
      const { repository, getData } = createUsageRepository([targetA.target.id])
      const service = createService([targetA])

      await coordinator.start(repository, service)

      currentTime = before
      await establishTab(coordinator, 1, 'https://example.com')

      currentTime = after
      await chromeStub.windows.onFocusChanged._fire(1)
      await coordinator.flush()

      const data = getData()
      const records = data.dailyUsage.filter((r) => r.targetId === targetA.target.id)
      expect(records).toHaveLength(1)
      expect(records[0].localDate).toBe('2026-03-08')
      expect(records[0].accumulatedMs).toBe(3_600_000)
    })

    it.skipIf(!supportsRuntimeTimezoneChange())('preserves confirmed usage across a timezone change', async () => {
      const originalTZ = process.env.TZ
      try {
        process.env.TZ = 'America/New_York'
        const firstInstant = new Date('2026-01-01T04:00:00.000Z').getTime()
        const secondInstant = new Date('2026-01-01T05:00:00.000Z').getTime()
        const coordinator = new ChromeEventCoordinator()
        const { repository, getData } = createUsageRepository([targetA.target.id])
        const service = createService([targetA])

        await coordinator.start(repository, service)
        currentTime = firstInstant
        await establishTab(coordinator, 1, 'https://example.com')
        currentTime = secondInstant
        await chromeStub.windows.onFocusChanged._fire(1)
        await coordinator.flush()

        process.env.TZ = 'Asia/Kolkata'
        const thirdInstant = new Date('2026-01-01T06:00:00.000Z').getTime()
        currentTime = thirdInstant
        await chromeStub.windows.onFocusChanged._fire(1)
        await coordinator.flush()

        const records = getData().dailyUsage.filter((r) => r.targetId === targetA.target.id)
        expect(records.map((r) => [r.localDate, r.accumulatedMs])).toEqual([
          ['2025-12-31', 0],
          ['2026-01-01', 7_200_000],
        ])
      } finally {
        if (originalTZ === undefined) delete process.env.TZ
        else process.env.TZ = originalTZ
      }
    })

  })


  it('attributes 5 seconds to each of two targets', async () => {
    const coordinator = new ChromeEventCoordinator()
    const { repository, getData } = createUsageRepository([
      targetA.target.id,
      targetB.target.id,
    ])
    const service = createService([targetA, targetB])

    await coordinator.start(repository, service)

    currentTime = T0
    await establishTab(coordinator, 1, 'https://example.com')

    currentTime = T0 + 5_000
    await establishTab(coordinator, 2, 'https://youtube.com')

    currentTime = T0 + 10_000
    await chromeStub.windows.onFocusChanged._fire(1)
    await coordinator.flush()

    const data = getData()
    const sessionA = data.sessions.find((s) => s.targetId === targetA.target.id)
    const sessionB = data.sessions.find((s) => s.targetId === targetB.target.id)
    expect(sessionA?.accumulatedMs).toBe(5_000)
    expect(sessionB?.accumulatedMs).toBe(5_000)
    expect(data.checkpoint.lastAccountedTargetId).toBe(targetB.target.id)
  })

  it('does not charge uncertain time to either target across a read failure and recovery', async () => {
    const coordinator = new ChromeEventCoordinator()
    const { repository, getData } = createUsageRepository([
      targetA.target.id,
      targetB.target.id,
    ])
    const service = createService([targetA, targetB])

    await coordinator.start(repository, service)

    currentTime = T0
    await establishTab(coordinator, 1, 'https://example.com')
    currentTime = T0 + 5_000
    await establishTab(coordinator, 2, 'https://youtube.com')

    const sessionA = getData().sessions.find((s) => s.targetId === targetA.target.id)
    expect(sessionA?.accumulatedMs).toBe(5_000)

    let getDataCalls = 0
    const originalGetData = repository.getData
    repository.getData = vi.fn(async () => {
      getDataCalls += 1
      if (getDataCalls === 1) {
        throw new Error('transient read failure')
      }
      return originalGetData()
    })

    currentTime = T0 + 10_000
    await chromeStub.windows.onFocusChanged._fire(1)
    await coordinator.flush()
    expect(coordinator.isRecoveryRequired).toBe(true)
    expect(getData().sessions.find((s) => s.targetId === targetA.target.id)?.accumulatedMs).toBe(5_000)
    expect(getData().sessions.find((s) => s.targetId === targetB.target.id)?.accumulatedMs).toBe(0)

    repository.getData = originalGetData
    await coordinator.requestRecovery()
    await coordinator.flush()
    expect(coordinator.isRecoveryRequired).toBe(false)

    currentTime = T0 + 10_000
    await establishTab(coordinator, 2, 'https://youtube.com')
    currentTime = T0 + 15_000
    await chromeStub.windows.onFocusChanged._fire(1)
    await coordinator.flush()

    const data = getData()
    expect(data.sessions.find((s) => s.targetId === targetA.target.id)?.accumulatedMs).toBe(5_000)
    expect(data.sessions.find((s) => s.targetId === targetB.target.id)?.accumulatedMs).toBe(5_000)
  })

  it('rebuilds target-specific inventory when host access is granted', async () => {
    chromeStub.tabs.query.mockResolvedValue([
      { id: 4, windowId: 1, active: false, url: 'https://example.com/one' },
      { id: 5, windowId: 1, active: false, url: 'https://sub.example.com/two' },
    ])
    const coordinator = new ChromeEventCoordinator()
    const { repository } = createUsageRepository()

    await coordinator.start(repository, createService([targetA]))

    expect(coordinator.tabInventoryConfidence).toBe('Reconciled')
    expect(chromeStub.permissions.contains).toHaveBeenCalledWith({
      origins: ['*://*.example.com/'],
    })
    expect(chromeStub.tabs.query).toHaveBeenCalledWith({
      url: ['*://*.example.com/*'],
    })
  })

  it('keeps inventory partial and does not infer no remaining tabs without host access', async () => {
    chromeStub.permissions.contains.mockResolvedValue(false)
    const coordinator = new ChromeEventCoordinator()
    const { repository, getData } = createUsageRepository()
    await coordinator.start(repository, createService([targetA, targetB]))
    expect(coordinator.tabInventoryConfidence).toBe('Partial')
    expect(chromeStub.tabs.query).not.toHaveBeenCalled()

    await chromeStub.windows.onFocusChanged._fire(1)
    await chromeStub.tabs.onActivated._fire({ tabId: 1, windowId: 1 })
    await chromeStub.webNavigation.onCommitted._fire({
      frameId: 0,
      tabId: 1,
      url: 'https://example.com',
    })
    await coordinator.flush()
    currentTime += 5_000
    await chromeStub.tabs.onRemoved._fire(1)
    await coordinator.flush()

    const session = getData().sessions.find((candidate) => candidate.targetId === targetA.target.id)
    expect(session?.completedAtMs).toBeNull()
    expect(session?.gracePeriod).toBeNull()
  })

  it('downgrades confidence after optional host permission is revoked', async () => {
    const coordinator = new ChromeEventCoordinator()
    const { repository } = createUsageRepository()
    await coordinator.start(repository, createService([targetA]))
    expect(coordinator.tabInventoryConfidence).toBe('Reconciled')

    chromeStub.permissions.contains.mockResolvedValue(false)
    await chromeStub.permissions.onRemoved._fire({ origins: ['https://example.com/'] })
    await coordinator.flush()

    expect(coordinator.tabInventoryConfidence).toBe('Partial')
  })

  it('reconciles inventory after a target host permission is newly granted', async () => {
    chromeStub.permissions.contains.mockResolvedValue(false)
    chromeStub.tabs.query.mockResolvedValue([
      { id: 4, windowId: 1, active: false, url: 'https://example.com/' },
    ])
    const coordinator = new ChromeEventCoordinator()
    const { repository } = createUsageRepository()
    await coordinator.start(repository, createService([targetA]))
    expect(coordinator.tabInventoryConfidence).toBe('Partial')

    chromeStub.permissions.contains.mockResolvedValue(true)
    await chromeStub.permissions.onAdded._fire({ origins: ['https://example.com/'] })
    await coordinator.flush()

    expect(coordinator.tabInventoryConfidence).toBe('Reconciled')
  })

  it('marks inventory partial for a pending navigation with a null URL', async () => {
    const coordinator = new ChromeEventCoordinator()
    const { repository, getData } = createUsageRepository()
    await coordinator.start(repository, createService([targetA]))

    await chromeStub.windows.onFocusChanged._fire(1)
    await chromeStub.tabs.onActivated._fire({ tabId: 8, windowId: 1 })
    await chromeStub.webNavigation.onCommitted._fire({
      frameId: 0,
      tabId: 8,
      url: 'https://example.com',
    })
    await coordinator.flush()
    currentTime += 5_000
    await chromeStub.tabs.onUpdated._fire(8, { status: 'loading', url: null })
    await coordinator.flush()

    expect(coordinator.tabInventoryConfidence).toBe('Partial')
    expect(getData().checkpoint.accountingStatus).toBe('paused')
    expect(getData().checkpoint.lastAccountedTargetId).toBe(targetA.target.id)
    expect(getData().checkpoint.activeContext).toBeNull()
    expect(getData().sessions.find((session) => session.targetId === targetA.target.id)).toMatchObject({
      accumulatedMs: 5_000,
      completedAtMs: null,
      gracePeriod: null,
    })
  })

  it('preserves a target session when another same-target tab remains open', async () => {
    chromeStub.tabs.query.mockImplementation(async ({ url }: { url: string[] }) =>
      url.some((pattern) => pattern.includes('example.com'))
        ? [
            { id: 1, windowId: 1, active: false, url: 'https://example.com/one' },
            { id: 2, windowId: 1, active: false, url: 'https://sub.example.com/two' },
          ]
        : [],
    )
    const coordinator = new ChromeEventCoordinator()
    const { repository, getData } = createUsageRepository()
    await coordinator.start(repository, createService([targetA, targetB]))

    await chromeStub.windows.onFocusChanged._fire(1)
    await chromeStub.tabs.onActivated._fire({ tabId: 1, windowId: 1 })
    currentTime += 5_000
    await chromeStub.tabs.onActivated._fire({ tabId: 3, windowId: 1 })
    await chromeStub.webNavigation.onCommitted._fire({
      frameId: 0,
      tabId: 3,
      url: 'https://youtube.com',
    })
    await coordinator.flush()

    const session = getData().sessions.find((candidate) => candidate.targetId === targetA.target.id)
    expect(session?.completedAtMs).toBeNull()
    expect(session?.gracePeriod).not.toBeNull()
  })

})
