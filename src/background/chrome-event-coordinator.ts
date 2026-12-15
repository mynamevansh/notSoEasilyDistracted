import {
  type UsageDataRepositoryApi,
  UsageDataRepositoryError,
  localCalendarDate,
} from '../storage/usage-data-repository.ts'
import type { TargetManagementServiceApi } from '../services/target-management-service.ts'
import { getTargetMatchPatterns, resolveTargetForUrl } from '../engines/blocking/target-resolver.ts'
import {
  accountUsage,
  type UsageAccountingEvent,
  type UsageAttribution,
  type UsageAccountingResult,
  recoverCheckpoint,
} from '../engines/usage/usage-accounting-engine.ts'
import type { UsageActiveContextIdentity, UsageData } from '../types/usage-data.ts'

const IDLE_THRESHOLD_SECONDS = 60

function isSafeChromeId(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0
}

export type TabInventoryConfidence = 'Unknown' | 'Partial' | 'Reconciled'

interface TargetTabInventory {
  confidence: TabInventoryConfidence
  readonly tabIds: Set<number>
}

class PersistenceError extends Error {
  readonly cause: unknown
  constructor(message: string, cause: unknown) {
    super(message)
    this.name = 'PersistenceError'
    this.cause = cause
  }
}

interface QueueFailure {
  readonly kind: string
  readonly error: unknown
  readonly atMs: number
  readonly persistent: boolean
}

class ChromeEventCoordinator {
  private repository: UsageDataRepositoryApi | null = null
  private service: TargetManagementServiceApi | null = null
  private startTask: Promise<void> | null = null
  private startResolve!: () => void
  private readonly startPromise = new Promise<void>((resolve) => {
    this.startResolve = resolve
  })
  private processing = Promise.resolve()

  private focusedWindowId: number | null = null
  private activeTabId: number | null = null
  private activeWindowId: number | null = null
  private tabUrls = new Map<number, string | null>()
  private pendingNavigationTabIds = new Set<number>()
  private targetInventories = new Map<string, TargetTabInventory>()
  private inventoryConfidence: TabInventoryConfidence = 'Unknown'
  private idleState: 'active' | 'idle' | 'locked' | 'unknown' = 'unknown'

  private lastAccountedAt: number | null = null
  private lastAccountedTargetId: string | null = null
  private lastAccountedContext: UsageActiveContextIdentity | null = null

  private readonly failureLog: QueueFailure[] = []
  private readonly MAX_FAILURES = 50
  private recoveryRequired = false
  private recoveryInProgress = false
  private recoveryAttempt: Promise<void> | null = null

  get isRecoveryRequired(): boolean {
    return this.recoveryRequired
  }

  get isRecoveryInProgress(): boolean {
    return this.recoveryInProgress
  }

  get tabInventoryConfidence(): TabInventoryConfidence {
    return this.inventoryConfidence
  }

  constructor() {
    if (typeof globalThis.chrome === 'undefined') return
    const chromeApi = globalThis.chrome
    chromeApi.webNavigation.onCommitted.addListener(
      (details) => void this.handleCommitted(details),
      { url: [] },
    )
    chromeApi.tabs.onActivated.addListener((info) => void this.handleActivated(info))
    chromeApi.tabs.onRemoved.addListener((tabId: number) => void this.handleRemoved(tabId))
    chromeApi.tabs.onCreated?.addListener((tab) => void this.handleTabCreated(tab))
    chromeApi.tabs.onUpdated?.addListener((tabId, changeInfo) => void this.handleTabUpdated(tabId, changeInfo))
    chromeApi.windows.onFocusChanged.addListener((windowId) => void this.handleFocusChanged(windowId))
    chromeApi.idle.onStateChanged.addListener((state) => void this.handleIdleStateChanged(state))
    chromeApi.runtime.onStartup.addListener(() => void this.handleStartup())
    chromeApi.permissions?.onAdded.addListener(() => {
      void this.queue(async () => {
        try {
          await this.rebuildTabInventory()
        } catch {
          this.markInventoryPartial()
        }
        await this.reconcileActiveTab({ atMs: Date.now() })
      })
    })
    chromeApi.permissions?.onRemoved.addListener(() => {
      void this.queue(async () => {
        this.markInventoryPartial()
        if (this.activeTabId !== null) {
          this.tabUrls.set(this.activeTabId, null)
          this.pendingNavigationTabIds.add(this.activeTabId)
        }
        try {
          await this.rebuildTabInventory()
        } catch {
          this.markInventoryPartial()
        }
        await this.reconcileActiveTab({ atMs: Date.now() })
      })
    })
    chromeApi.idle.setDetectionInterval(IDLE_THRESHOLD_SECONDS)
  }

  async start(
    repository: UsageDataRepositoryApi,
    service: TargetManagementServiceApi,
  ): Promise<void> {
    if (!this.startTask) {
      this.repository = repository
      this.service = service
      this.startTask = this.initializeStart()
    }
    await this.startTask
    await this.flush()
  }

  private async initializeStart(): Promise<void> {
    try {
      this.idleState = await this.queryIdleState().catch(() => 'unknown') as typeof this.idleState
      await this.recover(false, true)
    } catch {
      this.recoveryRequired = true
    }
    this.startResolve()
  }

  async flush(): Promise<void> {
    let pending: Promise<void>
    do {
      pending = this.processing
      await pending
    } while (pending !== this.processing)
  }

  private async attemptRecovery(): Promise<void> {
    if (this.recoveryAttempt) return this.recoveryAttempt
    const attempt = this.queue(async () => {
      await this.performRecovery(false)
      this.recoveryAttempt = null
    })
    this.recoveryAttempt = attempt
    return attempt
  }

  public async requestRecovery(): Promise<void> {
    await this.attemptRecovery()
  }

  public async refreshTabInventory(): Promise<void> {
    await this.queue(async () => {
      try {
        await this.rebuildTabInventory()
      } catch {
        this.markInventoryPartial()
      }
      await this.reconcileActiveTab({ atMs: Date.now() })
    })
  }

  private async performRecovery(isBrowserStartup: boolean): Promise<void> {
    this.recoveryRequired = true
    this.recoveryInProgress = true
    try {
      await this.recover(isBrowserStartup, isBrowserStartup)
    } catch (error) {
      this.recordFailure('recovery', error)
    } finally {
      this.recoveryInProgress = false
    }
  }

  private async recover(
    isBrowserStartup = false,
    discoverActiveTab = false,
  ): Promise<void> {
    if (!this.repository || !this.service) return
    await this.rebuildTabInventory(discoverActiveTab)
    const now = Date.now()
    const data = await this.repository.getData()
    const activeContext = this.buildActiveContext()
    const result = recoverCheckpoint(data, now, activeContext, isBrowserStartup)
    if (result.status !== 'accepted' && result.status !== 'ignored') {
      throw new Error(`Usage checkpoint recovery did not succeed: ${result.reason}`)
    }
    await this.safeUpdateData(() => result.proposedData)
    this.recoveryRequired = false
    this.failureLog.length = 0
    this.lastAccountedAt = now
    this.lastAccountedTargetId = result.proposedData.checkpoint.lastAccountedTargetId
    this.lastAccountedContext = result.proposedData.checkpoint.activeContext
    await this.reconcileActiveTab({ atMs: now })
  }

  private async handleCommitted(details: { frameId: number; tabId: number; url?: string | null; documentId?: string | null }): Promise<void> {
    if (details.frameId !== 0) return
    const { tabId, url } = details
    const atMs = Date.now()
    await this.queue(async () => {
      this.tabUrls.set(tabId, url || null)
      this.pendingNavigationTabIds.delete(tabId)
      if (url) await this.rebuildTabInventory()
      else this.markInventoryPartial()
      if (
        this.activeTabId !== tabId ||
        this.focusedWindowId === null
      ) {
        return
      }
      await this.reconcileActiveTab({ atMs })
    })
  }

  private async handleActivated(info: { tabId: number; windowId: number }): Promise<void> {
    const atMs = Date.now()
    await this.queue(async () => {
      if (isSafeChromeId(info.tabId) && isSafeChromeId(info.windowId)) {
        this.activeTabId = info.tabId
        this.activeWindowId = info.windowId
      } else {
        this.activeTabId = null
        this.activeWindowId = null
      }
      await this.reconcileActiveTab({ atMs })
    })
  }

  private async handleRemoved(tabId: number, info?: { windowId: number }): Promise<void> {
    void info
    const atMs = Date.now()
    await this.queue(async () => {
      this.tabUrls.delete(tabId)
      this.pendingNavigationTabIds.delete(tabId)
      for (const inventory of this.targetInventories.values()) {
        inventory.tabIds.delete(tabId)
      }
      await this.rebuildTabInventory()
      if (this.activeTabId === tabId) {
        this.activeTabId = null
        this.activeWindowId = null
      }
      await this.reconcileActiveTab({ atMs })
    })
  }

  private async handleTabCreated(tab: { id?: number; url?: string; pendingUrl?: string }): Promise<void> {
    const snapshot = { id: tab.id, url: tab.url, pendingUrl: tab.pendingUrl }
    if (snapshot.id === undefined) {
      await this.queue(async () => this.markInventoryPartial())
      return
    }
    await this.queue(async () => {
      this.tabUrls.set(snapshot.id!, snapshot.url ?? null)
      this.markInventoryPartial()
      if (snapshot.url) await this.rebuildTabInventory()
      else this.pendingNavigationTabIds.add(snapshot.id!)
    })
  }

  private async handleTabUpdated(
    tabId: number,
    changeInfo: { url?: string | null; status?: string },
  ): Promise<void> {
    if (changeInfo.url === undefined && changeInfo.status !== 'loading') return
    const snapshot = { url: changeInfo.url }
    await this.queue(async () => {
      if (snapshot.url === undefined || snapshot.url === null) {
        this.tabUrls.set(tabId, null)
        this.pendingNavigationTabIds.add(tabId)
        this.markInventoryPartial()
      } else {
        this.pendingNavigationTabIds.delete(tabId)
        this.tabUrls.set(tabId, snapshot.url)
        await this.rebuildTabInventory()
      }
      await this.reconcileActiveTab({ atMs: Date.now() })
    })
  }

  private async handleFocusChanged(windowId: number): Promise<void> {
    const atMs = Date.now()
    await this.queue(async () => {
      this.focusedWindowId = windowId > 0 ? windowId : null
      await this.reconcileActiveTab({ atMs })
    })
  }

  private async handleIdleStateChanged(state: string): Promise<void> {
    const atMs = Date.now()
    await this.queue(async () => {
      this.idleState = state === 'active' || state === 'idle' || state === 'locked'
        ? state
        : 'unknown'
      await this.reconcileActiveTab({ atMs })
    })
  }

  private async handleStartup(): Promise<void> {
    await this.queue(() => this.performRecovery(true))
  }

  private async queue(operation: () => Promise<void>): Promise<void> {
    this.processing = this.processing.then(
      async () => {
        await this.startPromise
        try {
          await operation()
        } catch (error) {
          this.recordFailure('event', error)
        }
      },
      () => {},
    )
    return this.processing
  }

  private recordFailure(kind: string, error: unknown): void {
    if (this.failureLog.length < this.MAX_FAILURES) {
      this.failureLog.push({ kind, error, atMs: Date.now(), persistent: error instanceof PersistenceError || error instanceof UsageDataRepositoryError })
    }
    this.recoveryRequired = true
  }

  private async safeUpdateData(updater: (current: UsageData) => UsageData): Promise<void> {
    if (!this.repository) return
    try {
      await this.repository.updateData(updater)
    } catch (error) {
      throw new PersistenceError(
        `Failed to persist usage data: ${error instanceof Error ? error.message : String(error)}`,
        error,
      )
    }
  }

  private buildActiveContext(): UsageActiveContextIdentity | null {
    if (!isSafeChromeId(this.activeTabId) || !isSafeChromeId(this.activeWindowId)) return null
    return {
      tabId: this.activeTabId,
      windowId: this.activeWindowId,
      documentId: null,
    }
  }

  private async hasRemainingTabsFor(targetId: string): Promise<boolean> {
    const inventory = this.targetInventories.get(targetId)
    if (!inventory || inventory.confidence !== 'Reconciled') return true
    return [...inventory.tabIds].some((tabId) => tabId !== this.activeTabId)
  }

  private markInventoryPartial(): void {
    this.inventoryConfidence = 'Partial'
    for (const inventory of this.targetInventories.values()) {
      inventory.confidence = 'Partial'
    }
  }

  private async rebuildTabInventory(discoverActiveTab = false): Promise<void> {
    if (!this.service) return
    this.inventoryConfidence = 'Unknown'
    if (discoverActiveTab) {
      this.activeTabId = null
      this.activeWindowId = null
      this.focusedWindowId = null
    }
    const targets = await this.service.getTargets()
    const enabledTargets = targets.filter(({ target }) => target.isEnabled)
    const inventories = new Map<string, TargetTabInventory>()
    for (const { target } of targets) {
      inventories.set(target.id, { confidence: 'Reconciled', tabIds: new Set() })
    }
    this.targetInventories = inventories
    if (enabledTargets.length === 0) {
      this.inventoryConfidence = 'Reconciled'
      return
    }

    const chromeApi = globalThis.chrome
    if (!chromeApi?.permissions?.contains || !chromeApi.tabs?.query) {
      this.markInventoryPartial()
      return
    }

    const rawTargets = enabledTargets.map(({ target }) => target)
    for (const { target } of enabledTargets) {
      const inventory = inventories.get(target.id)!
      try {
        const patterns = getTargetMatchPatterns(target)
        const origins = patterns.map((pattern) => pattern.replace(/\/\*$/, '/'))
        const permitted = await chromeApi.permissions.contains({ origins })
        if (!permitted) {
          inventory.confidence = 'Partial'
          continue
        }
        const tabs = await chromeApi.tabs.query({ url: patterns })
        for (const tab of tabs) {
          if (tab.id === undefined) {
            inventory.confidence = 'Partial'
            continue
          }
          if (typeof tab.url !== 'string') {
            inventory.tabIds.add(tab.id)
            this.pendingNavigationTabIds.add(tab.id)
            inventory.confidence = 'Partial'
            continue
          }
          if (typeof tab.pendingUrl === 'string' && tab.pendingUrl !== tab.url) {
            this.pendingNavigationTabIds.add(tab.id)
            this.tabUrls.set(tab.id, null)
            inventory.confidence = 'Partial'
            continue
          }
          this.pendingNavigationTabIds.delete(tab.id)
          this.tabUrls.set(tab.id, tab.url)
          const resolution = resolveTargetForUrl(tab.url, rawTargets)
          if (resolution.status === 'matched') {
            inventories.get(resolution.match.targetId)?.tabIds.add(tab.id)
          } else if (resolution.status === 'conflict') {
            for (const candidate of resolution.candidates) {
              const candidateInventory = inventories.get(candidate.targetId)
              if (candidateInventory) {
                candidateInventory.tabIds.add(tab.id)
                candidateInventory.confidence = 'Partial'
              }
            }
          } else {
            inventory.tabIds.add(tab.id)
            inventory.confidence = 'Partial'
          }
        }
        if (discoverActiveTab) {
          const activeTabs = await chromeApi.tabs.query({
            url: patterns,
            active: true,
            lastFocusedWindow: true,
          })
          for (const tab of activeTabs) {
            if (isSafeChromeId(tab.id) && isSafeChromeId(tab.windowId)) {
              this.activeTabId = tab.id
              this.activeWindowId = tab.windowId
              this.focusedWindowId = tab.windowId
              if (typeof tab.url === 'string') this.tabUrls.set(tab.id, tab.url)
              else this.markInventoryPartial()
            }
          }
        }
      } catch {
        inventory.confidence = 'Partial'
      }
    }

    this.inventoryConfidence = [...inventories.values()].every(
      ({ confidence }) => confidence === 'Reconciled',
    ) ? 'Reconciled' : 'Partial'
  }

  private async reconcileActiveTab(options?: {
    readonly atMs?: number
  }): Promise<void> {
    if (!this.repository || !this.service) return
    const now = options?.atMs ?? Date.now()
    if (this.recoveryRequired) {
      if (!this.recoveryInProgress) void this.attemptRecovery()
      this.lastAccountedAt = now
      return
    }
    const focused = this.focusedWindowId !== null
    const idle = this.idleState !== 'active'
    const activeTabId = focused ? this.activeTabId : null
    const activeWindowId = focused ? this.activeWindowId : null

    let url: string | null = null
    if (activeTabId !== null && this.tabUrls.has(activeTabId)) {
      url = this.tabUrls.get(activeTabId) ?? null
    }

    let targetId: string | null = null
    let ineligibleReason:
      | 'background-tab'
      | 'browser-unfocused'
      | 'user-idle'
      | 'other'
      | undefined

    if (!focused) {
      ineligibleReason = 'browser-unfocused'
    } else if (idle) {
      ineligibleReason = 'user-idle'
    } else if (activeTabId !== null && url !== null) {
      const targets = await this.service.getTargets()
      const rawTargets = targets.map((t) => t.target)
      const resolution = resolveTargetForUrl(url, rawTargets)
      if (resolution.status === 'matched') {
        targetId = resolution.match.targetId
      }
    }

    const context: UsageActiveContextIdentity | null =
      isSafeChromeId(activeTabId) && isSafeChromeId(activeWindowId)
        ? { tabId: activeTabId, windowId: activeWindowId, documentId: null }
        : null

    if (this.lastAccountedAt !== null && now < this.lastAccountedAt) {
      await this.accountInterval(
        this.lastAccountedAt,
        now,
        this.lastAccountedTargetId,
        this.lastAccountedContext,
        this.lastAccountedTargetId !== null,
      )
      return
    }

    if (this.lastAccountedAt !== null && now > this.lastAccountedAt) {
      const prevEligible =
        this.lastAccountedTargetId !== null && this.lastAccountedContext !== null
      await this.accountInterval(
        this.lastAccountedAt,
        now,
        this.lastAccountedTargetId,
        this.lastAccountedContext,
        prevEligible,
      )
    }

    if (activeTabId !== null && this.pendingNavigationTabIds.has(activeTabId)) {
      if (this.lastAccountedTargetId !== null) {
        await this.accountEvent({
          type: 'target-paused',
          targetId: this.lastAccountedTargetId,
          atMs: now,
          localDate: this.localDate(now),
          activeContext: null,
          reason: 'recovery',
          timestampAssessment: 'trusted',
        })
      }
      if (this.lastAccountedAt === null || now >= this.lastAccountedAt) {
        this.lastAccountedAt = now
        this.lastAccountedContext = null
      }
      return
    }

    if (targetId !== null && targetId !== this.lastAccountedTargetId) {
      if (this.lastAccountedTargetId !== null) {
        const hasRemainingTabs = await this.hasRemainingTabsFor(this.lastAccountedTargetId)
        await this.accountEvent({
          type: 'target-left',
          targetId: this.lastAccountedTargetId,
          atMs: now,
          cause: 'target-switch',
          hasRemainingTabs,
          timestampAssessment: 'trusted',
        })
      }
      if (context !== null) {
        await this.accountEvent({
          type: 'target-returned',
          targetId,
          targetState: 'enabled',
          atMs: now,
          localDate: this.localDate(now),
          activeContext: context,
          timestampAssessment: 'trusted',
        })
      }
    } else if (targetId === null && this.lastAccountedTargetId !== null) {
      if (ineligibleReason === 'user-idle' || ineligibleReason === 'browser-unfocused') {
        await this.accountEvent({
          type: 'target-paused',
          targetId: this.lastAccountedTargetId,
          atMs: now,
          localDate: this.localDate(now),
          activeContext: ineligibleReason === 'user-idle' ? null : context,
          reason: ineligibleReason === 'user-idle' ? 'idle' : 'browser-unfocused',
          timestampAssessment: 'trusted',
        })
      } else {
        const hasRemainingTabs = await this.hasRemainingTabsFor(this.lastAccountedTargetId)
        await this.accountEvent({
          type: 'target-left',
          targetId: this.lastAccountedTargetId,
          atMs: now,
          cause: this.activeTabId === null ? 'tab-closed' : 'target-switch',
          hasRemainingTabs,
          timestampAssessment: 'trusted',
        })
      }
    } else if (targetId === this.lastAccountedTargetId && targetId !== null && context !== null) {
      if (this.lastAccountedContext?.tabId !== context.tabId) {
        await this.accountEvent({
          type: 'target-returned',
          targetId,
          targetState: 'enabled',
          atMs: now,
          localDate: this.localDate(now),
          activeContext: context,
          timestampAssessment: 'trusted',
        })
      }
    }

    const advanced = this.lastAccountedAt === null || now >= this.lastAccountedAt
    if (advanced) {
      this.lastAccountedAt = now
      if (
        (ineligibleReason === 'user-idle' || ineligibleReason === 'browser-unfocused') &&
        this.lastAccountedTargetId !== null
      ) {
        this.lastAccountedContext = null
      } else {
        this.lastAccountedTargetId = targetId
        this.lastAccountedContext = context
      }
    }
  }

  private localDate(ms: number): string {
    return localCalendarDate(ms)
  }

  private async queryIdleState(): Promise<string> {
    if (typeof globalThis.chrome === 'undefined' || !globalThis.chrome.idle) return 'active'
    return globalThis.chrome.idle.queryState(IDLE_THRESHOLD_SECONDS)
  }

  private async accountEvent(event: UsageAccountingEvent): Promise<void> {
    if (!this.repository) return
    const data = await this.repository.getData()
    const result = accountUsage(data, event)
    await this.persistAccountingResult(result)
  }

  private async accountInterval(
    start: number,
    end: number,
    targetId: string | null,
    context: UsageActiveContextIdentity | null,
    eligible: boolean,
  ): Promise<void> {
    if (!this.repository) return
    const data = await this.repository.getData()
    const attribution: UsageAttribution =
      targetId !== null && eligible
        ? { status: 'qualified', targetId }
        : { status: 'unmatched' }
    const event: UsageAccountingEvent = {
      type: 'account-interval',
      timestampAssessment: 'trusted',
      intervalStartMs: start,
      intervalEndMs: end,
      elapsedMs: end - start,
      localDate: this.localDate(end),
      eligible,
      attribution,
      activeContext: context,
    }
    const result = accountUsage(data, event)
    await this.persistAccountingResult(result)
  }

  private async persistAccountingResult(result: UsageAccountingResult): Promise<void> {
    if (result.status === 'accepted' || result.status === 'ignored') {
      await this.safeUpdateData(() => result.proposedData)
      return
    }
    if (result.status === 'paused') {
      await this.safeUpdateData(() => result.proposedData)
    }
    throw new Error(`Usage accounting ${result.status}: ${result.reason}`)
  }
}

export { ChromeEventCoordinator }
export const chromeEventCoordinator = new ChromeEventCoordinator()
