export const USAGE_DATA_SCHEMA_VERSION = 1 as const
export const USAGE_HISTORY_DAYS = 90 as const
export const USAGE_SESSION_GRACE_PERIOD_MS = 5 * 60 * 1000

export type UsageLimitMs = number | null

export interface UsageWarningState {
  readonly warned75Percent: boolean
  readonly warned90Percent: boolean
}

export interface TargetUsageLimits {
  readonly targetId: string
  readonly dailyLimitMs: UsageLimitMs
  readonly sessionLimitMs: UsageLimitMs
  readonly updatedAtMs: number
}

export interface DailyUsageRecord {
  readonly targetId: string
  /** Local calendar date in YYYY-MM-DD form. */
  readonly localDate: string
  readonly accumulatedMs: number
  /** Limit snapshot applied for this target and local day. */
  readonly effectiveDailyLimitMs: UsageLimitMs
  readonly warnings: UsageWarningState
}

export interface SessionGracePeriod {
  readonly startedAtMs: number
  readonly deadlineAtMs: number
}

export interface SessionUsageRecord {
  readonly sessionId: string
  readonly targetId: string
  readonly accumulatedMs: number
  /** Limit snapshot captured when this target's session started. */
  readonly effectiveSessionLimitMs: UsageLimitMs
  readonly startedAtMs: number
  readonly lastCheckpointAtMs: number
  /** Null while the session is active. */
  readonly completedAtMs: number | null
  readonly gracePeriod: SessionGracePeriod | null
  readonly warnings: UsageWarningState
}

export type UsageCheckpointPauseReason =
  | 'fresh-install'
  | 'recovery-required'
  | 'idle'
  | 'no-active-context'
  | 'clock-anomaly'
  | 'untrusted-state'

export interface UsageActiveContextIdentity {
  readonly tabId: number
  readonly windowId: number
  readonly documentId: string | null
}

export interface UsageRecoveryCheckpoint {
  readonly accountingStatus: 'paused' | 'ready'
  readonly pauseReason: UsageCheckpointPauseReason | null
  readonly lastAccountedTargetId: string | null
  readonly activeContext: UsageActiveContextIdentity | null
  /** Most recent timestamp accepted as trustworthy by the future coordinator. */
  readonly lastTrustworthyTimestampMs: number | null
  /** End of the last interval already applied, preventing it being counted twice. */
  readonly accountedThroughTimestampMs: number | null
}

export interface UsageData {
  readonly schemaVersion: typeof USAGE_DATA_SCHEMA_VERSION
  readonly targetLimits: readonly TargetUsageLimits[]
  readonly dailyUsage: readonly DailyUsageRecord[]
  readonly sessions: readonly SessionUsageRecord[]
  readonly checkpoint: UsageRecoveryCheckpoint
}

export type UsageDataValidationErrorCode =
  | 'invalid-usage-data'
  | 'invalid-schema-version'
  | 'invalid-target-limits'
  | 'invalid-daily-usage'
  | 'invalid-session'
  | 'invalid-checkpoint'
  | 'inconsistent-usage-data'

export class UsageDataValidationError extends Error {
  readonly code: UsageDataValidationErrorCode

  constructor(code: UsageDataValidationErrorCode, message: string) {
    super(message)
    this.name = 'UsageDataValidationError'
    this.code = code
  }
}

function invalid(
  code: UsageDataValidationErrorCode,
  message: string,
): UsageDataValidationError {
  return new UsageDataValidationError(code, message)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every((key) =>
    Object.prototype.hasOwnProperty.call(value, key)
  )
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value
}

function isDuration(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isTimestamp(value: unknown): value is number {
  return isDuration(value) && value <= 8_640_000_000_000_000
}

function isLimit(value: unknown): value is UsageLimitMs {
  return value === null || isDuration(value)
}

function isLocalCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) {
    return false
  }

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (year < 1 || month < 1 || month > 12) {
    return false
  }

  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const monthLengths = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  return day >= 1 && day <= monthLengths[month - 1]
}

function validateWarnings(
  value: unknown,
  limit: UsageLimitMs,
  code: UsageDataValidationErrorCode,
  path: string,
): UsageWarningState {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ['warned75Percent', 'warned90Percent']) ||
    typeof value.warned75Percent !== 'boolean' ||
    typeof value.warned90Percent !== 'boolean'
  ) {
    throw invalid(code, `${path} must contain boolean 75% and 90% warning states.`)
  }
  if (limit === null && (value.warned75Percent || value.warned90Percent)) {
    throw invalid(code, `${path} cannot be set when its effective limit is unlimited.`)
  }
  return {
    warned75Percent: value.warned75Percent,
    warned90Percent: value.warned90Percent,
  }
}

function validateTargetLimits(value: unknown, index: number): TargetUsageLimits {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ['targetId', 'dailyLimitMs', 'sessionLimitMs', 'updatedAtMs']) ||
    !isNonEmptyString(value.targetId) ||
    !isLimit(value.dailyLimitMs) ||
    !isLimit(value.sessionLimitMs) ||
    !isTimestamp(value.updatedAtMs)
  ) {
    throw invalid('invalid-target-limits', `Target limit entry at index ${index} is malformed.`)
  }
  return {
    targetId: value.targetId,
    dailyLimitMs: value.dailyLimitMs,
    sessionLimitMs: value.sessionLimitMs,
    updatedAtMs: value.updatedAtMs,
  }
}

function validateDailyUsage(value: unknown, index: number): DailyUsageRecord {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, [
      'targetId',
      'localDate',
      'accumulatedMs',
      'effectiveDailyLimitMs',
      'warnings',
    ]) ||
    !isNonEmptyString(value.targetId) ||
    !isLocalCalendarDate(value.localDate) ||
    !isDuration(value.accumulatedMs) ||
    !isLimit(value.effectiveDailyLimitMs)
  ) {
    throw invalid('invalid-daily-usage', `Daily usage record at index ${index} is malformed.`)
  }
  return {
    targetId: value.targetId,
    localDate: value.localDate,
    accumulatedMs: value.accumulatedMs,
    effectiveDailyLimitMs: value.effectiveDailyLimitMs,
    warnings: validateWarnings(
      value.warnings,
      value.effectiveDailyLimitMs,
      'invalid-daily-usage',
      `Daily usage warnings at index ${index}`,
    ),
  }
}

function validateGracePeriod(value: unknown, index: number): SessionGracePeriod | null {
  if (value === null) {
    return null
  }
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ['startedAtMs', 'deadlineAtMs']) ||
    !isTimestamp(value.startedAtMs) ||
    !isTimestamp(value.deadlineAtMs) ||
    value.deadlineAtMs - value.startedAtMs !== USAGE_SESSION_GRACE_PERIOD_MS
  ) {
    throw invalid('invalid-session', `Session grace period at index ${index} is malformed.`)
  }
  return { startedAtMs: value.startedAtMs, deadlineAtMs: value.deadlineAtMs }
}

function validateSession(value: unknown, index: number): SessionUsageRecord {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, [
      'sessionId',
      'targetId',
      'accumulatedMs',
      'effectiveSessionLimitMs',
      'startedAtMs',
      'lastCheckpointAtMs',
      'completedAtMs',
      'gracePeriod',
      'warnings',
    ]) ||
    !isNonEmptyString(value.sessionId) ||
    !isNonEmptyString(value.targetId) ||
    !isDuration(value.accumulatedMs) ||
    !isLimit(value.effectiveSessionLimitMs) ||
    !isTimestamp(value.startedAtMs) ||
    !isTimestamp(value.lastCheckpointAtMs) ||
    (value.completedAtMs !== null && !isTimestamp(value.completedAtMs)) ||
    value.lastCheckpointAtMs < value.startedAtMs ||
    (value.completedAtMs !== null && value.completedAtMs < value.lastCheckpointAtMs)
  ) {
    throw invalid('invalid-session', `Session record at index ${index} is malformed.`)
  }
  const gracePeriod = validateGracePeriod(value.gracePeriod, index)
  if (
    gracePeriod !== null &&
    (gracePeriod.startedAtMs < value.startedAtMs ||
      (value.completedAtMs !== null && gracePeriod.startedAtMs > value.completedAtMs))
  ) {
    throw invalid('invalid-session', `Session grace period at index ${index} falls outside the session.`)
  }
  return {
    sessionId: value.sessionId,
    targetId: value.targetId,
    accumulatedMs: value.accumulatedMs,
    effectiveSessionLimitMs: value.effectiveSessionLimitMs,
    startedAtMs: value.startedAtMs,
    lastCheckpointAtMs: value.lastCheckpointAtMs,
    completedAtMs: value.completedAtMs,
    gracePeriod,
    warnings: validateWarnings(
      value.warnings,
      value.effectiveSessionLimitMs,
      'invalid-session',
      `Session warnings at index ${index}`,
    ),
  }
}

function validateActiveContext(value: unknown): UsageActiveContextIdentity | null {
  if (value === null) {
    return null
  }
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ['tabId', 'windowId', 'documentId']) ||
    !Number.isSafeInteger(value.tabId) ||
    (value.tabId as number) < 0 ||
    !Number.isSafeInteger(value.windowId) ||
    (value.windowId as number) < 0 ||
    (value.documentId !== null && !isNonEmptyString(value.documentId))
  ) {
    throw invalid('invalid-checkpoint', 'Checkpoint active context identity is malformed.')
  }
  return {
    tabId: value.tabId as number,
    windowId: value.windowId as number,
    documentId: value.documentId as string | null,
  }
}

const CHECKPOINT_PAUSE_REASONS: readonly UsageCheckpointPauseReason[] = [
  'fresh-install',
  'recovery-required',
  'idle',
  'no-active-context',
  'clock-anomaly',
  'untrusted-state',
]

function validateCheckpoint(value: unknown): UsageRecoveryCheckpoint {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, [
      'accountingStatus',
      'pauseReason',
      'lastAccountedTargetId',
      'activeContext',
      'lastTrustworthyTimestampMs',
      'accountedThroughTimestampMs',
    ]) ||
    (value.accountingStatus !== 'paused' && value.accountingStatus !== 'ready') ||
    (value.pauseReason !== null && !CHECKPOINT_PAUSE_REASONS.includes(value.pauseReason as UsageCheckpointPauseReason)) ||
    (value.lastAccountedTargetId !== null && !isNonEmptyString(value.lastAccountedTargetId)) ||
    (value.lastTrustworthyTimestampMs !== null && !isTimestamp(value.lastTrustworthyTimestampMs)) ||
    (value.accountedThroughTimestampMs !== null && !isTimestamp(value.accountedThroughTimestampMs))
  ) {
    throw invalid('invalid-checkpoint', 'Usage recovery checkpoint is malformed.')
  }

  if (value.accountingStatus === 'ready') {
    if (
      value.pauseReason !== null ||
      value.activeContext === null ||
      value.lastTrustworthyTimestampMs === null ||
      value.accountedThroughTimestampMs === null ||
      (value.accountedThroughTimestampMs as number) > (value.lastTrustworthyTimestampMs as number)
    ) {
      throw invalid('invalid-checkpoint', 'A ready checkpoint requires a trusted active context and ordered timestamps.')
    }
  } else if (value.pauseReason === null) {
    throw invalid('invalid-checkpoint', 'A paused checkpoint must include a pause reason.')
  }
  if (
    value.lastTrustworthyTimestampMs !== null &&
    value.accountedThroughTimestampMs !== null &&
    value.accountedThroughTimestampMs > value.lastTrustworthyTimestampMs
  ) {
    throw invalid('invalid-checkpoint', 'Checkpoint accounting cannot extend beyond the last trustworthy timestamp.')
  }

  return {
    accountingStatus: value.accountingStatus,
    pauseReason: value.pauseReason as UsageCheckpointPauseReason | null,
    lastAccountedTargetId: value.lastAccountedTargetId as string | null,
    activeContext: validateActiveContext(value.activeContext),
    lastTrustworthyTimestampMs: value.lastTrustworthyTimestampMs as number | null,
    accountedThroughTimestampMs: value.accountedThroughTimestampMs as number | null,
  }
}

export function createEmptyUsageData(): UsageData {
  return {
    schemaVersion: USAGE_DATA_SCHEMA_VERSION,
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
  }
}

export function validateUsageData(value: unknown): UsageData {
  if (!isRecord(value) || !hasExactKeys(value, [
    'schemaVersion',
    'targetLimits',
    'dailyUsage',
    'sessions',
    'checkpoint',
  ])) {
    throw invalid('invalid-usage-data', 'Usage storage data must contain the complete schema.')
  }
  if (value.schemaVersion !== USAGE_DATA_SCHEMA_VERSION) {
    throw invalid(
      'invalid-schema-version',
      `Usage data schema version ${String(value.schemaVersion)} is not supported.`,
    )
  }
  if (
    !Array.isArray(value.targetLimits) ||
    !Array.isArray(value.dailyUsage) ||
    !Array.isArray(value.sessions)
  ) {
    throw invalid('invalid-usage-data', 'Usage data collections must be arrays.')
  }

  const targetLimits: TargetUsageLimits[] = []
  const targetIds = new Set<string>()
  for (let index = 0; index < value.targetLimits.length; index += 1) {
    if (!Object.prototype.hasOwnProperty.call(value.targetLimits, index)) {
      throw invalid('invalid-target-limits', 'Target limit entries must not be sparse.')
    }
    const entry = validateTargetLimits(value.targetLimits[index], index)
    if (targetIds.has(entry.targetId)) {
      throw invalid('inconsistent-usage-data', `Duplicate target limit entry: ${entry.targetId}.`)
    }
    targetIds.add(entry.targetId)
    targetLimits.push(entry)
  }

  const dailyUsage: DailyUsageRecord[] = []
  const dailyKeys = new Set<string>()
  for (let index = 0; index < value.dailyUsage.length; index += 1) {
    if (!Object.prototype.hasOwnProperty.call(value.dailyUsage, index)) {
      throw invalid('invalid-daily-usage', 'Daily usage records must not be sparse.')
    }
    const record = validateDailyUsage(value.dailyUsage[index], index)
    const key = `${record.targetId}\u0000${record.localDate}`
    if (dailyKeys.has(key)) {
      throw invalid('inconsistent-usage-data', `Duplicate daily usage for ${record.targetId} on ${record.localDate}.`)
    }
    dailyKeys.add(key)
    dailyUsage.push(record)
  }

  const sessions: SessionUsageRecord[] = []
  const sessionIds = new Set<string>()
  const activeSessionTargets = new Set<string>()
  for (let index = 0; index < value.sessions.length; index += 1) {
    if (!Object.prototype.hasOwnProperty.call(value.sessions, index)) {
      throw invalid('invalid-session', 'Session records must not be sparse.')
    }
    const session = validateSession(value.sessions[index], index)
    if (session.completedAtMs === null && !targetIds.has(session.targetId)) {
      throw invalid(
        'inconsistent-usage-data',
        `Active session references target ${session.targetId} without current limit settings.`,
      )
    }
    if (sessionIds.has(session.sessionId)) {
      throw invalid('inconsistent-usage-data', `Duplicate session ID: ${session.sessionId}.`)
    }
    if (session.completedAtMs === null && activeSessionTargets.has(session.targetId)) {
      throw invalid('inconsistent-usage-data', `Target ${session.targetId} has more than one active session.`)
    }
    sessionIds.add(session.sessionId)
    if (session.completedAtMs === null) {
      activeSessionTargets.add(session.targetId)
    }
    sessions.push(session)
  }

  const checkpoint = validateCheckpoint(value.checkpoint)
  if (
    checkpoint.lastAccountedTargetId !== null &&
    !targetIds.has(checkpoint.lastAccountedTargetId)
  ) {
    throw invalid(
      'inconsistent-usage-data',
      `Checkpoint references unknown target ${checkpoint.lastAccountedTargetId}.`,
    )
  }

  return {
    schemaVersion: USAGE_DATA_SCHEMA_VERSION,
    targetLimits,
    dailyUsage,
    sessions,
    checkpoint,
  }
}
