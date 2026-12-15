import {
  USAGE_SESSION_GRACE_PERIOD_MS,
  validateUsageData,
  type DailyUsageRecord,
  type SessionUsageRecord,
  type UsageData,
  type UsageCheckpointPauseReason,
  type UsageLimitMs,
  type UsageWarningState,
} from '../../types/usage-data.ts'
import type { UsageActiveContextIdentity } from '../../types/usage-data.ts'

export type UsageAttribution =
  | { readonly status: 'qualified'; readonly targetId: string }
  | {
      readonly status: 'unmatched' | 'ambiguous' | 'invalid' | 'disabled' | 'unconfigured'
    }

export type UsageIneligibleReason =
  | 'background-tab'
  | 'browser-unfocused'
  | 'user-idle'
  | 'other'

interface UsageEventBase {
  readonly timestampAssessment: 'trusted' | 'untrusted'
}

export type UsageAccountingEvent =
  | (UsageEventBase & {
      readonly type: 'account-interval'
      readonly intervalStartMs: number
      readonly intervalEndMs: number
      readonly elapsedMs: number
      readonly localDate: string
      readonly eligible: boolean
      readonly ineligibleReason?: UsageIneligibleReason
      readonly attribution: UsageAttribution
      readonly activeContext: UsageActiveContextIdentity | null
    })
  | (UsageEventBase & {
      readonly type: 'target-returned'
      readonly targetId: string
      readonly targetState: 'enabled' | 'disabled' | 'invalid'
      readonly atMs: number
      readonly localDate: string
      readonly activeContext: UsageActiveContextIdentity
    })
  | (UsageEventBase & {
      readonly type: 'target-left'
      readonly targetId: string
      readonly atMs: number
      readonly cause: 'target-switch' | 'tab-closed'
      readonly hasRemainingTabs: boolean
    })
  | (UsageEventBase & {
      readonly type: 'target-paused'
      readonly targetId: string | null
      readonly atMs: number
      readonly localDate: string
      readonly activeContext: UsageActiveContextIdentity | null
      readonly reason: 'idle' | 'browser-unfocused' | 'recovery' | null
    })
  | (UsageEventBase & {
      readonly type: 'target-disabled' | 'target-removed'
      readonly targetId: string
      readonly atMs: number
    })

export type UsageAccountingStatus = 'accepted' | 'ignored' | 'paused' | 'rejected'

export type UsageAccountingReason =
  | 'usage-accounted'
  | 'ineligible-interval'
  | 'unmatched-target'
  | 'ambiguous-target'
  | 'invalid-target'
  | 'disabled-target'
  | 'unconfigured-target'
  | 'duplicate-interval'
  | 'overlapping-interval'
  | 'invalid-duration'
  | 'invalid-local-date'
  | 'untrusted-timestamp'
  | 'backwards-local-date'
  | 'target-returned'
  | 'target-left'
  | 'target-paused'
  | 'recover-checkpoint'
  | 'other-target-tabs-remain'
  | 'target-disabled'
  | 'target-removed'
  | 'target-not-configured'
  | 'invalid-event'
  | 'invalid-current-data'
  | 'invalid-proposed-data'

export interface UsageWarningEvent {
  readonly targetId: string
  readonly period: 'daily' | 'session'
  readonly threshold: 75 | 90
  readonly sessionId?: string
}

export interface UsageLimitEvaluation {
  readonly targetId: string
  readonly period: 'daily' | 'session'
  readonly sessionId?: string
  readonly usageMs: number
  readonly limitMs: UsageLimitMs
  readonly status: 'unlimited' | 'within-limit' | 'exceeded'
  readonly reached75Percent: boolean
  readonly reached90Percent: boolean
}

export interface UsageAccountingResult {
  /** Persist accepted/ignored state; paused results contain only a safe checkpoint pause, rejected results must not be persisted. */
  readonly proposedData: UsageData
  readonly status: UsageAccountingStatus
  readonly reason: UsageAccountingReason
  readonly warningEvents: readonly UsageWarningEvent[]
  readonly limits: {
    readonly daily: UsageLimitEvaluation | null
    readonly session: UsageLimitEvaluation | null
  }
}

interface ExpiryResult {
  readonly data: UsageData
  readonly expiredTargetIds: ReadonlySet<string>
}

interface WarningUpdate {
  readonly data: UsageData
  readonly events: readonly UsageWarningEvent[]
}

const EMPTY_LIMITS = { daily: null, session: null } as const

type PausableAccountingReason = Extract<
  UsageAccountingReason,
  | 'invalid-duration'
  | 'invalid-local-date'
  | 'overlapping-interval'
  | 'untrusted-timestamp'
  | 'backwards-local-date'
  | 'invalid-event'
>

function checkpointPauseReasonFor(
  reason: PausableAccountingReason,
): UsageCheckpointPauseReason {
  switch (reason) {
    case 'untrusted-timestamp':
      return 'clock-anomaly'
    case 'invalid-duration':
    case 'invalid-local-date':
    case 'overlapping-interval':
    case 'backwards-local-date':
      return 'recovery-required'
    case 'invalid-event':
      return 'untrusted-state'
    default: {
      const exhaustive: never = reason
      return exhaustive
    }
  }
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value
}

function isSafeTimestamp(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= 8_640_000_000_000_000
  )
}

function isValidActiveContextIdentity(
  value: unknown,
): value is UsageActiveContextIdentity {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const context = value as Record<string, unknown>
  return Number.isSafeInteger(context.tabId) &&
    (context.tabId as number) >= 0 &&
    Number.isSafeInteger(context.windowId) &&
    (context.windowId as number) >= 0 &&
    (context.documentId === null || isNonEmptyString(context.documentId))
}

function isValidLocalDate(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false
  }
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!parts) {
    return false
  }
  const year = Number(parts[1])
  const month = Number(parts[2])
  const day = Number(parts[3])
  if (year < 1 || month < 1 || month > 12) {
    return false
  }
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const monthDays = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  return day >= 1 && day <= monthDays[month - 1]
}

function warningState(): UsageWarningState {
  return { warned75Percent: false, warned90Percent: false }
}

function configuredLimits(data: UsageData, targetId: string) {
  return data.targetLimits.find((limits) => limits.targetId === targetId)
}

function getDailyRecord(data: UsageData, targetId: string, localDate: string) {
  return data.dailyUsage.findIndex((record) =>
    record.targetId === targetId && record.localDate === localDate
  )
}

function latestKnownLocalDate(data: UsageData): string | undefined {
  return data.dailyUsage
    .reduce<string | undefined>((latest, record) =>
      latest === undefined || record.localDate > latest ? record.localDate : latest,
    undefined)
}

function advanceDailyPeriod(
  data: UsageData,
  targetId: string,
  localDate: string,
): { readonly data: UsageData; readonly reason?: 'backwards-local-date' } {
  const limits = configuredLimits(data, targetId)
  if (!limits) {
    return { data }
  }

  const latest = latestKnownLocalDate(data)
  if (latest !== undefined && localDate < latest) {
    return { data, reason: 'backwards-local-date' }
  }

  const existingIndex = getDailyRecord(data, targetId, localDate)
  if (existingIndex === -1) {
    const record: DailyUsageRecord = {
      targetId,
      localDate,
      accumulatedMs: 0,
      effectiveDailyLimitMs: limits.dailyLimitMs,
      warnings: warningState(),
    }
    return { data: { ...data, dailyUsage: [...data.dailyUsage, record] } }
  }

  const existing = data.dailyUsage[existingIndex]
  if (
    existing.accumulatedMs === 0 &&
    existing.effectiveDailyLimitMs !== limits.dailyLimitMs
  ) {
    const dailyUsage = data.dailyUsage.map((record, index) =>
      index === existingIndex
        ? { ...record, effectiveDailyLimitMs: limits.dailyLimitMs }
        : record
    )
    return { data: { ...data, dailyUsage } }
  }
  return { data }
}

function createSessionId(data: UsageData, targetId: string, startedAtMs: number): string {
  const base = `usage-session:${targetId}:${startedAtMs}`
  const existingIds = new Set(data.sessions.map((session) => session.sessionId))
  if (!existingIds.has(base)) {
    return base
  }
  let suffix = 1
  while (existingIds.has(`${base}:${suffix}`)) {
    suffix += 1
  }
  return `${base}:${suffix}`
}

function expireGraceSessions(data: UsageData, atMs: number): ExpiryResult {
  const expiredTargetIds = new Set<string>()
  let changed = false
  const sessions = data.sessions.map((session) => {
    if (
      session.completedAtMs === null &&
      session.gracePeriod !== null &&
      atMs >= session.gracePeriod.deadlineAtMs
    ) {
      changed = true
      expiredTargetIds.add(session.targetId)
      return { ...session, completedAtMs: session.gracePeriod.deadlineAtMs }
    }
    return session
  })
  return {
    data: changed ? { ...data, sessions } : data,
    expiredTargetIds,
  }
}

function ensureSession(data: UsageData, targetId: string, atMs: number): {
  readonly data: UsageData
  readonly session: SessionUsageRecord
  readonly startedNew: boolean
} {
  const activeIndex = data.sessions.findIndex((session) =>
    session.targetId === targetId && session.completedAtMs === null
  )
  if (activeIndex !== -1) {
    const active = data.sessions[activeIndex]
    if (active.gracePeriod !== null) {
      const sessions = data.sessions.map((session, index) =>
        index === activeIndex ? { ...session, gracePeriod: null } : session
      )
      const resumed = sessions[activeIndex]
      return { data: { ...data, sessions }, session: resumed, startedNew: false }
    }
    return { data, session: active, startedNew: false }
  }

  const limits = configuredLimits(data, targetId)
  if (!limits) {
    throw new Error(`Target ${targetId} has no current usage settings.`)
  }
  const session: SessionUsageRecord = {
    sessionId: createSessionId(data, targetId, atMs),
    targetId,
    accumulatedMs: 0,
    effectiveSessionLimitMs: limits.sessionLimitMs,
    startedAtMs: atMs,
    lastCheckpointAtMs: atMs,
    completedAtMs: null,
    gracePeriod: null,
    warnings: warningState(),
  }
  return { data: { ...data, sessions: [...data.sessions, session] }, session, startedNew: true }
}

function startGraceForPreviousTarget(
  data: UsageData,
  nextTargetId: string,
  atMs: number,
): { readonly data: UsageData; readonly reason?: 'untrusted-timestamp' } {
  const previousTargetId = data.checkpoint.lastAccountedTargetId
  if (previousTargetId === null || previousTargetId === nextTargetId) {
    return { data }
  }
  const activeIndex = data.sessions.findIndex((session) =>
    session.targetId === previousTargetId && session.completedAtMs === null
  )
  if (activeIndex === -1 || data.sessions[activeIndex].gracePeriod !== null) {
    return { data }
  }
  const active = data.sessions[activeIndex]
  const deadlineAtMs = atMs + USAGE_SESSION_GRACE_PERIOD_MS
  if (atMs < active.lastCheckpointAtMs || !isSafeTimestamp(deadlineAtMs)) {
    return { data, reason: 'untrusted-timestamp' }
  }
  const sessions = data.sessions.map((session, index) =>
    index === activeIndex
      ? { ...session, gracePeriod: { startedAtMs: atMs, deadlineAtMs } }
      : session
  )
  return { data: { ...data, sessions } }
}

function getLimitEvaluation(
  targetId: string,
  period: 'daily' | 'session',
  usageMs: number,
  limitMs: UsageLimitMs,
  sessionId?: string,
): UsageLimitEvaluation {
  const reached75Percent = limitMs !== null && (limitMs === 0 || usageMs / limitMs >= 0.75)
  const reached90Percent = limitMs !== null && (limitMs === 0 || usageMs / limitMs >= 0.9)
  return {
    targetId,
    period,
    ...(sessionId === undefined ? {} : { sessionId }),
    usageMs,
    limitMs,
    status: limitMs === null
      ? 'unlimited'
      : usageMs >= limitMs
        ? 'exceeded'
        : 'within-limit',
    reached75Percent,
    reached90Percent,
  }
}

function evaluateLimits(data: UsageData, targetId: string | undefined, localDate?: string) {
  if (targetId === undefined || !configuredLimits(data, targetId)) {
    return EMPTY_LIMITS
  }

  const dailyRecord = localDate === undefined
    ? data.dailyUsage
      .filter((record) => record.targetId === targetId)
      .sort((left, right) => right.localDate.localeCompare(left.localDate))[0]
    : data.dailyUsage.find((record) => record.targetId === targetId && record.localDate === localDate)
  const activeSession = data.sessions.find((session) =>
    session.targetId === targetId && session.completedAtMs === null
  )
  return {
    daily: dailyRecord
      ? getLimitEvaluation(targetId, 'daily', dailyRecord.accumulatedMs, dailyRecord.effectiveDailyLimitMs)
      : null,
    session: activeSession
      ? getLimitEvaluation(
          targetId,
          'session',
          activeSession.accumulatedMs,
          activeSession.effectiveSessionLimitMs,
          activeSession.sessionId,
        )
      : null,
  }
}

/** Evaluates the persisted daily and active-session limits for the supplied local day. */
export function evaluateTargetUsageLimits(
  data: UsageData,
  targetId: string,
  localDate: string,
) {
  if (!isNonEmptyString(targetId) || !isValidLocalDate(localDate)) {
    throw new Error('Usage limit evaluation requires a valid target ID and local calendar date.')
  }
  return evaluateLimits(validateUsageData(data), targetId, localDate)
}

function appendWarningEvents(data: UsageData, targetId: string): WarningUpdate {
  const events: UsageWarningEvent[] = []
  const dailyUsage = [...data.dailyUsage]
  const sessions = [...data.sessions]
  let changed = false

  const warn = (
    period: 'daily' | 'session',
    sessionId: string | undefined,
    usageMs: number,
    limitMs: UsageLimitMs,
    previous: UsageWarningState,
  ): UsageWarningState => {
    if (limitMs === null) {
      return previous
    }
    let warned75Percent = previous.warned75Percent
    let warned90Percent = previous.warned90Percent
    if (!warned75Percent && (limitMs === 0 || usageMs / limitMs >= 0.75)) {
      warned75Percent = true
      events.push({ targetId, period, threshold: 75, ...(sessionId ? { sessionId } : {}) })
    }
    if (!warned90Percent && (limitMs === 0 || usageMs / limitMs >= 0.9)) {
      warned90Percent = true
      events.push({ targetId, period, threshold: 90, ...(sessionId ? { sessionId } : {}) })
    }
    if (warned75Percent !== previous.warned75Percent || warned90Percent !== previous.warned90Percent) {
      changed = true
    }
    return { warned75Percent, warned90Percent }
  }

  // Daily rows are unique by date; only the greatest local date is the current period.
  const currentDailyIndex = dailyUsage.reduce((latestIndex, record, index) =>
    record.targetId === targetId &&
    (latestIndex === -1 || record.localDate > dailyUsage[latestIndex].localDate)
      ? index
      : latestIndex,
  -1)
  if (currentDailyIndex !== -1) {
    const record = dailyUsage[currentDailyIndex]
    const warnings = warn('daily', undefined, record.accumulatedMs, record.effectiveDailyLimitMs, record.warnings)
    dailyUsage[currentDailyIndex] = { ...record, warnings }
  }

  const activeIndex = sessions.findIndex((session) =>
    session.targetId === targetId && session.completedAtMs === null
  )
  if (activeIndex !== -1) {
    const session = sessions[activeIndex]
    const warnings = warn(
      'session',
      session.sessionId,
      session.accumulatedMs,
      session.effectiveSessionLimitMs,
      session.warnings,
    )
    sessions[activeIndex] = { ...session, warnings }
  }

  return {
    data: changed ? { ...data, dailyUsage, sessions } : data,
    events,
  }
}

function advanceCheckpoint(
  data: UsageData,
  atMs: number,
  options: {
    readonly status: 'paused' | 'ready'
    readonly reason: 'fresh-install' | 'recovery-required' | 'idle' | 'no-active-context' | 'clock-anomaly' | 'untrusted-state' | null
    readonly targetId: string | null
    readonly activeContext: UsageActiveContextIdentity | null
  },
): UsageData {
  return {
    ...data,
    checkpoint: {
      accountingStatus: options.status,
      pauseReason: options.reason,
      lastAccountedTargetId: options.targetId,
      activeContext: options.activeContext,
      lastTrustworthyTimestampMs: atMs,
      accountedThroughTimestampMs: atMs,
    },
  }
}

function finishResult(
  originalData: UsageData,
  proposedData: UsageData,
  status: UsageAccountingStatus,
  reason: UsageAccountingReason,
  targetId?: string,
  localDate?: string,
  warningEvents: readonly UsageWarningEvent[] = [],
): UsageAccountingResult {
  try {
    const validated = validateUsageData(proposedData)
    return {
      proposedData: validated,
      status,
      reason,
      warningEvents,
      limits: evaluateLimits(validated, targetId, localDate),
    }
  } catch {
    return {
      proposedData: originalData,
      status: 'rejected',
      reason: 'invalid-proposed-data',
      warningEvents: [],
      limits: evaluateLimits(originalData, targetId, localDate),
    }
  }
}

function rejected(
  data: UsageData,
  reason: UsageAccountingReason,
  targetId?: string,
): UsageAccountingResult {
  return {
    proposedData: data,
    status: 'rejected',
    reason,
    warningEvents: [],
    limits: evaluateLimits(data, targetId),
  }
}

function paused(
  data: UsageData,
  reason: PausableAccountingReason,
  targetId?: string,
): UsageAccountingResult {
  const pausedData: UsageData = {
    ...data,
    checkpoint: {
      ...data.checkpoint,
      accountingStatus: 'paused',
      pauseReason: checkpointPauseReasonFor(reason),
      lastAccountedTargetId: reason === 'untrusted-timestamp'
        ? null
        : data.checkpoint.lastAccountedTargetId,
      activeContext: null,
    },
  }
  return {
    proposedData: pausedData,
    status: 'paused',
    reason,
    warningEvents: [],
    limits: evaluateLimits(pausedData, targetId),
  }
}

function timestampIsMonotonic(data: UsageData, timestampMs: number): boolean {
  const { lastTrustworthyTimestampMs, accountedThroughTimestampMs } = data.checkpoint
  return (
    (lastTrustworthyTimestampMs === null || timestampMs >= lastTrustworthyTimestampMs) &&
    (accountedThroughTimestampMs === null || timestampMs >= accountedThroughTimestampMs)
  )
}

function expireAndAdvance(data: UsageData, timestampMs: number): ExpiryResult {
  const expired = expireGraceSessions(data, timestampMs)
  if (
    expired.expiredTargetIds.has(data.checkpoint.lastAccountedTargetId ?? '')
  ) {
    return {
      ...expired,
      data: advanceCheckpoint(expired.data, timestampMs, {
        status: 'paused',
        reason: 'no-active-context',
        targetId: null,
        activeContext: null,
      }),
    }
  }
  return expired
}

function getIneligibleAttributionReason(attribution: UsageAttribution): UsageAccountingReason {
  switch (attribution.status) {
    case 'unmatched': return 'unmatched-target'
    case 'ambiguous': return 'ambiguous-target'
    case 'invalid': return 'invalid-target'
    case 'disabled': return 'disabled-target'
    case 'unconfigured': return 'unconfigured-target'
    case 'qualified': return 'ineligible-interval'
  }
}

function accountInterval(
  originalData: UsageData,
  data: UsageData,
  event: Extract<UsageAccountingEvent, { type: 'account-interval' }>,
): UsageAccountingResult {
  const { intervalStartMs: start, intervalEndMs: end, elapsedMs } = event
  if (
    !isSafeTimestamp(start) ||
    !isSafeTimestamp(end) ||
    end < start
  ) {
    return paused(originalData, 'untrusted-timestamp', event.attribution.status === 'qualified' ? event.attribution.targetId : undefined)
  }
  if (
    !Number.isSafeInteger(elapsedMs) ||
    elapsedMs < 0 ||
    end - start !== elapsedMs
  ) {
    return paused(originalData, 'invalid-duration', event.attribution.status === 'qualified' ? event.attribution.targetId : undefined)
  }
  if (!isValidLocalDate(event.localDate)) {
    return paused(originalData, 'invalid-local-date', event.attribution.status === 'qualified' ? event.attribution.targetId : undefined)
  }

  const accountedThrough = data.checkpoint.accountedThroughTimestampMs
  if (accountedThrough !== null && end <= accountedThrough) {
    return finishResult(originalData, data, 'ignored', 'duplicate-interval', event.attribution.status === 'qualified' ? event.attribution.targetId : undefined, event.localDate)
  }
  if (
    (accountedThrough !== null && start < accountedThrough) ||
    (data.checkpoint.lastTrustworthyTimestampMs !== null && start < data.checkpoint.lastTrustworthyTimestampMs)
  ) {
    return paused(originalData, 'overlapping-interval', event.attribution.status === 'qualified' ? event.attribution.targetId : undefined)
  }
  if (!timestampIsMonotonic(data, start) || !timestampIsMonotonic(data, end)) {
    return paused(originalData, 'untrusted-timestamp', event.attribution.status === 'qualified' ? event.attribution.targetId : undefined)
  }

  const expired = expireAndAdvance(data, start)
  let state = expired.data
  const targetId = event.attribution.status === 'qualified' ? event.attribution.targetId : undefined

  if (!event.eligible || event.attribution.status !== 'qualified') {
    state = expireAndAdvance(state, end).data
    const preserveIdentity = event.ineligibleReason === 'user-idle' ||
      event.ineligibleReason === 'browser-unfocused'
    const checkpoint = advanceCheckpoint(state, end, {
      status: 'paused',
      reason: event.ineligibleReason === 'user-idle' ? 'idle' : 'recovery-required',
      targetId: preserveIdentity ? state.checkpoint.lastAccountedTargetId : null,
      activeContext: null,
    })
    return finishResult(
      originalData,
      checkpoint,
      'ignored',
      !event.eligible ? 'ineligible-interval' : getIneligibleAttributionReason(event.attribution),
      targetId,
      event.localDate,
    )
  }

  if (!isNonEmptyString(targetId)) {
    return rejected(originalData, 'invalid-event')
  }
  const limits = configuredLimits(state, targetId)
  if (!limits) {
    const checkpoint = advanceCheckpoint(state, end, {
      status: 'paused',
      reason: 'no-active-context',
      targetId: null,
      activeContext: null,
    })
    return finishResult(originalData, checkpoint, 'ignored', 'unconfigured-target', targetId, event.localDate)
  }
  if (event.activeContext === null) {
    return paused(originalData, 'invalid-event', targetId)
  }

  const daily = advanceDailyPeriod(state, targetId, event.localDate)
  if (daily.reason) {
    return paused(originalData, daily.reason, targetId)
  }
  state = daily.data

  const switched = startGraceForPreviousTarget(state, targetId, start)
  if (switched.reason) return paused(originalData, switched.reason, targetId)
  state = switched.data

  const sessionState = ensureSession(state, targetId, start)
  state = sessionState.data
  const sessionIndex = state.sessions.findIndex((session) =>
    session.sessionId === sessionState.session.sessionId
  )
  const currentSession = state.sessions[sessionIndex]
  if (start < currentSession.lastCheckpointAtMs) {
    return paused(originalData, 'untrusted-timestamp', targetId)
  }
  const sessions = state.sessions.map((session, index) =>
    index === sessionIndex
      ? { ...session, accumulatedMs: session.accumulatedMs + elapsedMs, lastCheckpointAtMs: end }
      : session
  )
  const dailyUsage = [...state.dailyUsage]
  const dailyIndex = getDailyRecord(state, targetId, event.localDate)
  if (dailyIndex === -1) {
    return rejected(originalData, 'invalid-proposed-data', targetId)
  }
  const dailyRecord = dailyUsage[dailyIndex]
  dailyUsage[dailyIndex] = {
    ...dailyRecord,
    accumulatedMs: dailyRecord.accumulatedMs + elapsedMs,
  }
  state = {
    ...state,
    dailyUsage,
    sessions,
  }
  state = advanceCheckpoint(state, end, {
    status: 'ready',
    reason: null,
    targetId,
    activeContext: event.activeContext,
  })
  const warningUpdate = appendWarningEvents(state, targetId)
  return finishResult(
    originalData,
    warningUpdate.data,
    'accepted',
    'usage-accounted',
    targetId,
    event.localDate,
    warningUpdate.events,
  )
}

function transitionTimestampIsValid(
  originalData: UsageData,
  data: UsageData,
  atMs: number,
  targetId: string,
): UsageAccountingResult | undefined {
  if (!isSafeTimestamp(atMs)) {
    return paused(originalData, 'untrusted-timestamp', targetId)
  }
  if (!timestampIsMonotonic(data, atMs)) {
    return paused(originalData, 'untrusted-timestamp', targetId)
  }
  return undefined
}

function targetReturned(
  originalData: UsageData,
  data: UsageData,
  event: Extract<UsageAccountingEvent, { type: 'target-returned' }>,
): UsageAccountingResult {
  const invalidTimestamp = transitionTimestampIsValid(originalData, data, event.atMs, event.targetId)
  if (invalidTimestamp) return invalidTimestamp
  if (!isValidLocalDate(event.localDate)) return paused(originalData, 'invalid-local-date', event.targetId)
  const activeBeforeReturn = data.sessions.find((session) =>
    session.targetId === event.targetId && session.completedAtMs === null
  )
  if (activeBeforeReturn && event.atMs < activeBeforeReturn.lastCheckpointAtMs) {
    return paused(originalData, 'untrusted-timestamp', event.targetId)
  }
  const limits = configuredLimits(data, event.targetId)
  if (!limits || event.targetState !== 'enabled') {
    const state = advanceCheckpoint(data, event.atMs, {
      status: 'paused',
      reason: !limits ? 'no-active-context' : 'recovery-required',
      targetId: null,
      activeContext: null,
    })
    return finishResult(
      originalData,
      state,
      'ignored',
      !limits ? 'unconfigured-target' : event.targetState === 'disabled' ? 'disabled-target' : 'invalid-target',
      event.targetId,
      event.localDate,
    )
  }

  const expired = expireAndAdvance(data, event.atMs)
  const switched = startGraceForPreviousTarget(expired.data, event.targetId, event.atMs)
  if (switched.reason) return paused(originalData, switched.reason, event.targetId)
  const daily = advanceDailyPeriod(switched.data, event.targetId, event.localDate)
  if (daily.reason) return paused(originalData, daily.reason, event.targetId)
  const ensured = ensureSession(daily.data, event.targetId, event.atMs)
  const state = advanceCheckpoint(ensured.data, event.atMs, {
    status: 'ready',
    reason: null,
    targetId: event.targetId,
    activeContext: event.activeContext,
  })
  const warningUpdate = appendWarningEvents(state, event.targetId)
  return finishResult(
    originalData,
    warningUpdate.data,
    'accepted',
    'target-returned',
    event.targetId,
    event.localDate,
    warningUpdate.events,
  )
}

function targetLeft(
  originalData: UsageData,
  data: UsageData,
  event: Extract<UsageAccountingEvent, { type: 'target-left' }>,
): UsageAccountingResult {
  const invalidTimestamp = transitionTimestampIsValid(originalData, data, event.atMs, event.targetId)
  if (invalidTimestamp) return invalidTimestamp
  if (data.checkpoint.lastAccountedTargetId !== event.targetId) {
    return paused(originalData, 'invalid-event', event.targetId)
  }
  const activeBeforeLeave = data.sessions.find((session) =>
    session.targetId === event.targetId && session.completedAtMs === null
  )
  if (activeBeforeLeave && event.atMs < activeBeforeLeave.lastCheckpointAtMs) {
    return paused(originalData, 'untrusted-timestamp', event.targetId)
  }
  const expired = expireAndAdvance(data, event.atMs)
  let state = expired.data
  const shouldStartGrace = event.cause === 'target-switch' || !event.hasRemainingTabs
  if (!shouldStartGrace) {
    state = advanceCheckpoint(state, event.atMs, {
      status: 'paused',
      reason: 'recovery-required',
      targetId: event.targetId,
      activeContext: null,
    })
    return finishResult(originalData, state, 'ignored', 'other-target-tabs-remain', event.targetId)
  }

  const activeIndex = state.sessions.findIndex((session) =>
    session.targetId === event.targetId && session.completedAtMs === null
  )
  if (activeIndex !== -1) {
    const active = state.sessions[activeIndex]
    if (active.gracePeriod === null) {
      const deadlineAtMs = event.atMs + USAGE_SESSION_GRACE_PERIOD_MS
      if (!isSafeTimestamp(deadlineAtMs)) return paused(originalData, 'untrusted-timestamp', event.targetId)
      const sessions = state.sessions.map((session, index) =>
        index === activeIndex
          ? {
              ...session,
              gracePeriod: { startedAtMs: event.atMs, deadlineAtMs },
            }
          : session
      )
      state = { ...state, sessions }
    }
  }
  state = advanceCheckpoint(state, event.atMs, {
    status: 'paused',
    reason: 'no-active-context',
    targetId: event.targetId,
    activeContext: null,
  })
  return finishResult(originalData, state, 'accepted', 'target-left', event.targetId)
}

function targetPaused(
  originalData: UsageData,
  data: UsageData,
  event: Extract<UsageAccountingEvent, { type: 'target-paused' }>,
): UsageAccountingResult {
  const { atMs, targetId } = event
  if (!isSafeTimestamp(atMs)) {
    return paused(originalData, 'untrusted-timestamp', targetId ?? undefined)
  }
  if (!timestampIsMonotonic(data, atMs)) {
    return paused(originalData, 'untrusted-timestamp', targetId ?? undefined)
  }
  if (!isValidLocalDate(event.localDate)) {
    return paused(originalData, 'invalid-local-date', targetId ?? undefined)
  }
  const pauseReason: UsageCheckpointPauseReason =
    event.reason === 'idle'
      ? 'idle'
      : event.reason === 'recovery'
        ? 'recovery-required'
        : 'no-active-context'
  const state = advanceCheckpoint(data, atMs, {
    status: 'paused',
    reason: pauseReason,
    targetId: data.checkpoint.lastAccountedTargetId,
    activeContext: null,
  })
  return finishResult(originalData, state, 'accepted', 'target-paused', targetId ?? undefined, event.localDate)
}

function endTargetSession(data: UsageData, targetId: string, atMs: number): UsageData {
  let changed = false
  const sessions = data.sessions.map((session) => {
    if (session.targetId === targetId && session.completedAtMs === null) {
      changed = true
      return {
        ...session,
        lastCheckpointAtMs: Math.max(session.lastCheckpointAtMs, atMs),
        completedAtMs: Math.max(session.lastCheckpointAtMs, atMs),
      }
    }
    return session
  })
  return changed ? { ...data, sessions } : data
}

function targetEnded(
  originalData: UsageData,
  data: UsageData,
  event: Extract<UsageAccountingEvent, { type: 'target-disabled' | 'target-removed' }>,
): UsageAccountingResult {
  const invalidTimestamp = transitionTimestampIsValid(originalData, data, event.atMs, event.targetId)
  if (invalidTimestamp) return invalidTimestamp
  const activeBeforeEnd = data.sessions.find((session) =>
    session.targetId === event.targetId && session.completedAtMs === null
  )
  if (activeBeforeEnd && event.atMs < activeBeforeEnd.lastCheckpointAtMs) {
    return paused(originalData, 'untrusted-timestamp', event.targetId)
  }
  const wasConfigured = configuredLimits(data, event.targetId) !== undefined
  let state = expireAndAdvance(data, event.atMs).data
  state = endTargetSession(state, event.targetId, event.atMs)
  if (event.type === 'target-removed') {
    state = {
      ...state,
      targetLimits: state.targetLimits.filter((limits) => limits.targetId !== event.targetId),
    }
  }

  if (state.checkpoint.lastAccountedTargetId === event.targetId) {
    state = advanceCheckpoint(state, event.atMs, {
      status: 'paused',
      reason: 'no-active-context',
      targetId: null,
      activeContext: null,
    })
  } else {
    state = {
      ...state,
      checkpoint: {
        ...state.checkpoint,
        lastTrustworthyTimestampMs: event.atMs,
        accountedThroughTimestampMs: event.atMs,
      },
    }
  }

  const resultReason = event.type === 'target-removed' ? 'target-removed' : 'target-disabled'
  return finishResult(
    originalData,
    state,
    wasConfigured ? 'accepted' : 'ignored',
    wasConfigured ? resultReason : 'target-not-configured',
  )
}

/**
 * Recovers the usage checkpoint after service-worker restart or browser startup.
 * Preserves the previously active target identity and applies the five-minute
 * grace policy on browser startup without charging downtime.
 */
export function recoverCheckpoint(
  currentData: UsageData,
  atMs: number,
  activeContext: UsageActiveContextIdentity | null,
  isBrowserStartup: boolean,
): UsageAccountingResult {
  let data: UsageData
  try {
    data = validateUsageData(currentData)
  } catch {
    return rejected(currentData, 'invalid-current-data')
  }

  if (!isSafeTimestamp(atMs)) {
    return paused(currentData, 'untrusted-timestamp', data.checkpoint.lastAccountedTargetId ?? undefined)
  }
  if (!timestampIsMonotonic(data, atMs)) {
    return paused(currentData, 'untrusted-timestamp', data.checkpoint.lastAccountedTargetId ?? undefined)
  }
  if (activeContext !== null && !isValidActiveContextIdentity(activeContext)) {
    return paused(data, 'invalid-event', data.checkpoint.lastAccountedTargetId ?? undefined)
  }

  const expired = expireGraceSessions(data, atMs)
  let state = expired.data

  if (isBrowserStartup) {
    const activeIndex = state.sessions.findIndex(
      (session) => session.completedAtMs === null && session.gracePeriod === null,
    )
    if (activeIndex !== -1) {
      const session = state.sessions[activeIndex]
      const startedAtMs = Math.max(
        session.lastCheckpointAtMs,
        state.checkpoint.lastTrustworthyTimestampMs ?? 0,
      )
      const deadlineAtMs = startedAtMs + USAGE_SESSION_GRACE_PERIOD_MS
      const sessions = state.sessions.map((s, i) =>
        i === activeIndex ? { ...s, gracePeriod: { startedAtMs, deadlineAtMs } } : s,
      )
      state = { ...state, sessions }
      const expiredAgain = expireGraceSessions(state, atMs)
      state = expiredAgain.data
    }
  }

  state = advanceCheckpoint(state, atMs, {
    status: activeContext ? 'ready' : 'paused',
    reason: activeContext ? null : 'no-active-context',
    targetId: state.checkpoint.lastAccountedTargetId,
    activeContext,
  })

  return finishResult(currentData, state, 'accepted', 'recover-checkpoint', state.checkpoint.lastAccountedTargetId ?? undefined)
}

/** Calculates usage changes from validated state and explicit coordinator events. */
export function accountUsage(
  currentData: UsageData,
  event: UsageAccountingEvent,
): UsageAccountingResult {
  let data: UsageData
  try {
    data = validateUsageData(currentData)
  } catch {
    return rejected(currentData, 'invalid-current-data')
  }

  if (typeof event !== 'object' || event === null || Array.isArray(event)) {
    return rejected(data, 'invalid-event')
  }
  if (event.timestampAssessment === 'untrusted') {
    return paused(data, 'untrusted-timestamp')
  }
  if (event.timestampAssessment !== 'trusted') return paused(data, 'untrusted-timestamp')
  if (event.type !== 'account-interval' && !isNonEmptyString(event.targetId)) {
    return rejected(data, 'invalid-event')
  }
  if (event.type === 'account-interval') {
    const attribution = event.attribution as UsageAttribution | null | undefined
    const validAttribution = attribution !== null && typeof attribution === 'object' && (
      attribution.status === 'qualified'
        ? isNonEmptyString(attribution.targetId)
        : ['unmatched', 'ambiguous', 'invalid', 'disabled', 'unconfigured'].includes(attribution.status)
    )
    if (
      typeof event.eligible !== 'boolean' ||
      !validAttribution ||
      (event.activeContext !== null && !isValidActiveContextIdentity(event.activeContext)) ||
      (event.ineligibleReason !== undefined && ![
        'background-tab', 'browser-unfocused', 'user-idle', 'other',
      ].includes(event.ineligibleReason))
    ) {
      return rejected(data, 'invalid-event')
    }
  } else if (event.type === 'target-left') {
    if (
      (event.cause !== 'target-switch' && event.cause !== 'tab-closed') ||
      typeof event.hasRemainingTabs !== 'boolean'
    ) {
      return rejected(data, 'invalid-event', event.targetId ?? undefined)
    }
  } else if (event.type === 'target-paused') {
    if (
      (event.reason !== null &&
        !['idle', 'browser-unfocused', 'recovery'].includes(event.reason)) ||
      (event.targetId !== null && !isNonEmptyString(event.targetId)) ||
      (event.activeContext !== null && !isValidActiveContextIdentity(event.activeContext))
    ) {
      return rejected(data, 'invalid-event', event.targetId ?? undefined)
    }
  } else if (event.type === 'target-returned') {
    if (
      (event.targetState !== 'enabled' && event.targetState !== 'disabled' && event.targetState !== 'invalid') ||
      !isValidLocalDate(event.localDate) ||
      !isValidActiveContextIdentity(event.activeContext)
    ) {
      return rejected(data, 'invalid-event', event.targetId)
    }
  } else if (event.type !== 'target-disabled' && event.type !== 'target-removed') {
    return rejected(data, 'invalid-event')
  }

  switch (event.type) {
    case 'account-interval':
      return accountInterval(currentData, data, event)
    case 'target-returned':
      return targetReturned(currentData, data, event)
    case 'target-left':
      return targetLeft(currentData, data, event)
    case 'target-paused':
      return targetPaused(currentData, data, event)
    case 'target-disabled':
    case 'target-removed':
      return targetEnded(currentData, data, event)
    default:
      return rejected(currentData, 'invalid-event')
  }
}
