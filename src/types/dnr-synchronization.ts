import {
  DNR_RULE_ID_ALLOCATION_MAX,
  DNR_RULE_ID_ALLOCATION_MIN,
  DNR_RULE_ROLES,
  allocateDnrRuleRoleIds,
  type DnrRuleIdAssignment,
  type DnrRuleRole,
  type DnrRuleRoleAssignment,
} from '../dnr/dnr-rule-id-allocation.ts'

export const DNR_OWNERSHIP_REGISTRY_V1_SCHEMA_VERSION = 1 as const
export const DNR_OWNERSHIP_REGISTRY_V2_SCHEMA_VERSION = 2 as const
export const DNR_OWNERSHIP_REGISTRY_V3_SCHEMA_VERSION = 3 as const
export const DNR_OWNERSHIP_REGISTRY_SCHEMA_VERSION = 4 as const

export interface DnrOwnershipRegistryV1 {
  readonly schemaVersion: typeof DNR_OWNERSHIP_REGISTRY_V1_SCHEMA_VERSION
  readonly managedRuleIds: readonly number[]
  readonly lastConfirmedGenerationId: string
}

export interface DnrOwnershipRegistryV2 {
  readonly schemaVersion: typeof DNR_OWNERSHIP_REGISTRY_V2_SCHEMA_VERSION
  readonly assignments: readonly DnrRuleIdAssignment[]
  readonly managedRuleIds: readonly number[]
  readonly lastConfirmedGenerationId: string | null
}

export interface DnrOwnershipRegistryV3 {
  readonly schemaVersion: typeof DNR_OWNERSHIP_REGISTRY_V3_SCHEMA_VERSION
  readonly assignments: readonly DnrRuleRoleAssignment[]
  readonly managedRuleIds: readonly number[]
  readonly lastConfirmedGenerationId: string | null
}

export interface DnrOwnershipRegistry {
  readonly schemaVersion: typeof DNR_OWNERSHIP_REGISTRY_SCHEMA_VERSION
  readonly assignments: readonly DnrRuleRoleAssignment[]
  readonly retiredAssignments: readonly DnrRuleRoleAssignment[]
  readonly managedRuleIds: readonly number[]
  readonly lastConfirmedGenerationId: string | null
}

export type DnrOwnershipRegistryRecord =
  | DnrOwnershipRegistryV1
  | DnrOwnershipRegistryV2
  | DnrOwnershipRegistryV3
  | DnrOwnershipRegistry

export type DnrOwnershipRegistryValidationErrorCode =
  | 'invalid-registry'
  | 'invalid-schema-version'
  | 'missing-assignments'
  | 'missing-managed-rule-ids'
  | 'invalid-assignment'
  | 'invalid-target-id'
  | 'invalid-rule-id'
  | 'duplicate-target-id'
  | 'duplicate-assignment-rule-id'
  | 'duplicate-managed-rule-id'
  | 'assignment-not-owned'
  | 'invalid-generation-id'
  | 'invalid-rule-role'
  | 'duplicate-target-role-assignment'
  | 'incomplete-target-assignments'
  | 'unknown-target-reference'
  | 'missing-target-assignment'
  | 'invalid-retired-assignment'
  | 'duplicate-retired-target-role-assignment'
  | 'incomplete-retired-target-assignments'
  | 'retired-assignment-target-is-active'

export class DnrOwnershipRegistryValidationError extends Error {
  readonly code: DnrOwnershipRegistryValidationErrorCode

  constructor(
    code: DnrOwnershipRegistryValidationErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'DnrOwnershipRegistryValidationError'
    this.code = code
  }
}

function invalid(
  code: DnrOwnershipRegistryValidationErrorCode,
  message: string,
): DnrOwnershipRegistryValidationError {
  return new DnrOwnershipRegistryValidationError(code, message)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyTargetId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.trim() === value &&
    value.trim().length > 0
  )
}

function isValidManagedRuleId(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 1
  )
}

function isValidAssignmentRuleId(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= DNR_RULE_ID_ALLOCATION_MIN &&
    value <= DNR_RULE_ID_ALLOCATION_MAX
  )
}

function isValidGenerationId(value: unknown): value is string | null {
  return (
    value === null ||
    (
      typeof value === 'string' &&
      value.length > 0 &&
      value.trim() === value &&
      value.trim().length > 0
    )
  )
}

export function validateDnrOwnershipRegistryV3(
  value: unknown,
  expectedTargetIds?: readonly string[],
): DnrOwnershipRegistryV3 {
  if (!isRecord(value)) {
    throw invalid(
      'invalid-registry',
      'DNR ownership registry must be a non-null object.',
    )
  }

  if (value.schemaVersion !== DNR_OWNERSHIP_REGISTRY_V3_SCHEMA_VERSION) {
    throw invalid(
      'invalid-schema-version',
      'DNR ownership registry schemaVersion must be 3.',
    )
  }

  if (!Array.isArray(value.assignments)) {
    throw invalid(
      'missing-assignments',
      'DNR ownership registry assignments must be an array.',
    )
  }

  if (!Array.isArray(value.managedRuleIds)) {
    throw invalid(
      'missing-managed-rule-ids',
      'DNR ownership registry managedRuleIds must be an array.',
    )
  }

  if (!isValidGenerationId(value.lastConfirmedGenerationId)) {
    throw invalid(
      'invalid-generation-id',
      'DNR ownership registry lastConfirmedGenerationId must be null or a non-empty string.',
    )
  }

  const managedRuleIds = new Set<number>()
  for (let index = 0; index < value.managedRuleIds.length; index += 1) {
    if (!Object.prototype.hasOwnProperty.call(value.managedRuleIds, index)) {
      throw invalid(
        'missing-managed-rule-ids',
        'DNR ownership registry managedRuleIds must not contain sparse entries.',
      )
    }

    const ruleId = value.managedRuleIds[index]
    if (!isValidManagedRuleId(ruleId)) {
      throw invalid(
        'invalid-rule-id',
        `Managed rule ID ${String(ruleId)} is invalid.`,
      )
    }
    if (managedRuleIds.has(ruleId)) {
      throw invalid(
        'duplicate-managed-rule-id',
        `Duplicate managed rule ID: ${ruleId}.`,
      )
    }
    managedRuleIds.add(ruleId)
  }

  const rolesByTarget = new Map<string, Set<DnrRuleRole>>()
  const assignmentRuleIds = new Set<number>()
  for (let index = 0; index < value.assignments.length; index += 1) {
    if (!Object.prototype.hasOwnProperty.call(value.assignments, index)) {
      throw invalid(
        'invalid-assignment',
        'DNR ownership registry assignments must not contain sparse entries.',
      )
    }

    const assignment = value.assignments[index]
    if (
      !isRecord(assignment) ||
      Object.keys(assignment).length !== 3 ||
      !Object.prototype.hasOwnProperty.call(assignment, 'targetId') ||
      !Object.prototype.hasOwnProperty.call(assignment, 'ruleId') ||
      !Object.prototype.hasOwnProperty.call(assignment, 'role')
    ) {
      throw invalid(
        'invalid-assignment',
        'Each DNR ownership assignment must contain only targetId, role and ruleId.',
      )
    }

    if (!isNonEmptyTargetId(assignment.targetId)) {
      throw invalid(
        'invalid-target-id',
        'DNR ownership assignment targetId must be a non-empty string.',
      )
    }

    if (!isValidAssignmentRuleId(assignment.ruleId)) {
      throw invalid(
        'invalid-rule-id',
        `Assignment rule ID ${String(assignment.ruleId)} is invalid.`,
      )
    }

    if (!DNR_RULE_ROLES.includes(assignment.role as DnrRuleRole)) {
      throw invalid(
        'invalid-rule-role',
        `Assignment role ${String(assignment.role)} is not supported.`,
      )
    }
    const role = assignment.role as DnrRuleRole
    const targetRoles = rolesByTarget.get(assignment.targetId) ?? new Set<DnrRuleRole>()
    if (targetRoles.has(role)) {
      throw invalid(
        'duplicate-target-role-assignment',
        `Duplicate ${role} assignment for target ${assignment.targetId}.`,
      )
    }
    if (assignmentRuleIds.has(assignment.ruleId)) {
      throw invalid(
        'duplicate-assignment-rule-id',
        `Duplicate assignment rule ID: ${assignment.ruleId}.`,
      )
    }
    if (!managedRuleIds.has(assignment.ruleId)) {
      throw invalid(
        'assignment-not-owned',
        `Assignment rule ID ${assignment.ruleId} is not present in managedRuleIds.`,
      )
    }

    targetRoles.add(role)
    rolesByTarget.set(assignment.targetId, targetRoles)
    assignmentRuleIds.add(assignment.ruleId)
  }

  for (const [targetId, roles] of rolesByTarget) {
    if (roles.size !== DNR_RULE_ROLES.length) {
      throw invalid(
        'incomplete-target-assignments',
        `Target ${targetId} must have an assignment for each DNR rule role.`,
      )
    }
  }

  if (expectedTargetIds !== undefined) {
    if (!Array.isArray(expectedTargetIds)) {
      throw invalid('invalid-registry', 'Expected target IDs must be an array.')
    }
    const expected = new Set<string>()
    for (const targetId of expectedTargetIds) {
      if (!isNonEmptyTargetId(targetId) || expected.has(targetId)) {
        throw invalid('invalid-target-id', 'Expected target IDs must be unique non-empty strings.')
      }
      expected.add(targetId)
    }
    for (const targetId of rolesByTarget.keys()) {
      if (!expected.has(targetId)) {
        throw invalid(
          'unknown-target-reference',
          `DNR ownership assignment references unknown target ${targetId}.`,
        )
      }
    }
    for (const targetId of expected) {
      if (!rolesByTarget.has(targetId)) {
        throw invalid(
          'missing-target-assignment',
          `Target ${targetId} has no DNR rule assignments.`,
        )
      }
    }
  }

  return value as unknown as DnrOwnershipRegistryV3
}

export function validateDnrOwnershipRegistry(
  value: unknown,
  expectedTargetIds?: readonly string[],
): DnrOwnershipRegistry {
  if (!isRecord(value) || value.schemaVersion !== DNR_OWNERSHIP_REGISTRY_SCHEMA_VERSION) {
    throw invalid('invalid-schema-version', 'DNR ownership registry schemaVersion must be 4.')
  }
  if (!Array.isArray(value.retiredAssignments)) {
    throw invalid('invalid-retired-assignment', 'DNR ownership registry retiredAssignments must be an array.')
  }

  const active = validateDnrOwnershipRegistryV3({
    schemaVersion: DNR_OWNERSHIP_REGISTRY_V3_SCHEMA_VERSION,
    assignments: value.assignments,
    managedRuleIds: value.managedRuleIds,
    lastConfirmedGenerationId: value.lastConfirmedGenerationId,
  }, expectedTargetIds)
  const managedRuleIds = new Set(active.managedRuleIds)
  const assignmentRuleIds = new Set(active.assignments.map(({ ruleId }) => ruleId))
  const rolesByTarget = new Map<string, Set<DnrRuleRole>>()
  const activeRolesByTarget = new Map<string, Set<DnrRuleRole>>()
  for (const assignment of active.assignments) {
    const roles = activeRolesByTarget.get(assignment.targetId) ?? new Set<DnrRuleRole>()
    roles.add(assignment.role)
    activeRolesByTarget.set(assignment.targetId, roles)
  }

  for (let index = 0; index < value.retiredAssignments.length; index += 1) {
    if (!Object.prototype.hasOwnProperty.call(value.retiredAssignments, index)) {
      throw invalid('invalid-retired-assignment', 'Retired assignments must not contain sparse entries.')
    }
    const assignment = value.retiredAssignments[index]
    if (
      !isRecord(assignment) ||
      Object.keys(assignment).length !== 3 ||
      !Object.prototype.hasOwnProperty.call(assignment, 'targetId') ||
      !Object.prototype.hasOwnProperty.call(assignment, 'role') ||
      !Object.prototype.hasOwnProperty.call(assignment, 'ruleId') ||
      !isNonEmptyTargetId(assignment.targetId) ||
      !DNR_RULE_ROLES.includes(assignment.role as DnrRuleRole) ||
      !isValidAssignmentRuleId(assignment.ruleId)
    ) {
      throw invalid('invalid-retired-assignment', 'A retired assignment is malformed.')
    }

    const role = assignment.role as DnrRuleRole
    const targetRoles = rolesByTarget.get(assignment.targetId) ?? new Set<DnrRuleRole>()
    if (targetRoles.has(role) || activeRolesByTarget.get(assignment.targetId)?.has(role)) {
      throw invalid(
        'duplicate-retired-target-role-assignment',
        `Duplicate retired ${role} assignment for target ${assignment.targetId}.`,
      )
    }
    if (assignmentRuleIds.has(assignment.ruleId)) {
      throw invalid(
        'duplicate-assignment-rule-id',
        `Rule ID ${assignment.ruleId} is assigned to multiple active or retired records.`,
      )
    }
    if (!managedRuleIds.has(assignment.ruleId)) {
      throw invalid(
        'assignment-not-owned',
        `Retired assignment rule ID ${assignment.ruleId} is not present in managedRuleIds.`,
      )
    }

    targetRoles.add(role)
    rolesByTarget.set(assignment.targetId, targetRoles)
    assignmentRuleIds.add(assignment.ruleId)
  }

  for (const [targetId, roles] of rolesByTarget) {
    if (roles.size !== DNR_RULE_ROLES.length) {
      throw invalid(
        'incomplete-retired-target-assignments',
        `Retired target ${targetId} must have an assignment for each DNR rule role.`,
      )
    }
    if (expectedTargetIds?.includes(targetId)) {
      throw invalid(
        'retired-assignment-target-is-active',
        `Retired target ${targetId} is present in the active target set.`,
      )
    }
  }

  return value as unknown as DnrOwnershipRegistry
}

export function migrateDnrOwnershipRegistry(value: unknown): DnrOwnershipRegistry {
  if (!isRecord(value)) {
    throw invalid('invalid-registry', 'DNR ownership registry must be a non-null object.')
  }

  if (value.schemaVersion === DNR_OWNERSHIP_REGISTRY_SCHEMA_VERSION) {
    return validateDnrOwnershipRegistry(value)
  }

  if (value.schemaVersion === DNR_OWNERSHIP_REGISTRY_V1_SCHEMA_VERSION) {
    if (
      !Array.isArray(value.managedRuleIds) ||
      new Set(value.managedRuleIds).size !== value.managedRuleIds.length ||
      !isNonEmptyTargetId(value.lastConfirmedGenerationId)
    ) {
      throw invalid('invalid-registry', 'V1 DNR ownership registry is malformed.')
    }
    for (let index = 0; index < value.managedRuleIds.length; index += 1) {
      if (
        !Object.prototype.hasOwnProperty.call(value.managedRuleIds, index) ||
        !isValidManagedRuleId(value.managedRuleIds[index])
      ) {
        throw invalid('invalid-registry', 'V1 DNR ownership registry is malformed.')
      }
    }

    return {
      schemaVersion: DNR_OWNERSHIP_REGISTRY_SCHEMA_VERSION,
      assignments: [],
      retiredAssignments: [],
      managedRuleIds: [...value.managedRuleIds],
      lastConfirmedGenerationId: null,
    }
  }

  if (value.schemaVersion === DNR_OWNERSHIP_REGISTRY_V3_SCHEMA_VERSION) {
    const v3 = validateDnrOwnershipRegistryV3(value)
    return validateDnrOwnershipRegistry({
      schemaVersion: DNR_OWNERSHIP_REGISTRY_SCHEMA_VERSION,
      assignments: v3.assignments,
      retiredAssignments: [],
      managedRuleIds: [...v3.managedRuleIds],
      lastConfirmedGenerationId: v3.lastConfirmedGenerationId,
    })
  }

  if (value.schemaVersion !== DNR_OWNERSHIP_REGISTRY_V2_SCHEMA_VERSION) {
    throw invalid('invalid-schema-version', 'Only V1, V2 and V3 DNR registries can be migrated.')
  }

  if (
    !Array.isArray(value.assignments) ||
    !Array.isArray(value.managedRuleIds) ||
    !isValidGenerationId(value.lastConfirmedGenerationId)
  ) {
    throw invalid('invalid-registry', 'V2 DNR ownership registry is malformed.')
  }

  const managedIds = new Set<number>()
  for (const ruleId of value.managedRuleIds) {
    if (!isValidManagedRuleId(ruleId) || managedIds.has(ruleId)) {
      throw invalid('invalid-rule-id', 'V2 managed rule IDs are malformed or duplicated.')
    }
    managedIds.add(ruleId)
  }

  const seenTargets = new Set<string>()
  const seenAssignments = new Set<number>()
  const legacyAssignments: DnrRuleRoleAssignment[] = []
  for (const assignment of value.assignments) {
    if (
      !isRecord(assignment) ||
      Object.keys(assignment).length !== 2 ||
      !isNonEmptyTargetId(assignment.targetId) ||
      !isValidAssignmentRuleId(assignment.ruleId) ||
      seenTargets.has(assignment.targetId) ||
      seenAssignments.has(assignment.ruleId) ||
      !managedIds.has(assignment.ruleId)
    ) {
      throw invalid('invalid-assignment', 'V2 DNR assignments are malformed or duplicated.')
    }
    seenTargets.add(assignment.targetId)
    seenAssignments.add(assignment.ruleId)
    legacyAssignments.push({
      targetId: assignment.targetId,
      role: 'main-frame-redirect',
      ruleId: assignment.ruleId,
    })
  }

  const assignments = allocateDnrRuleRoleIds({
    targetIds: [...seenTargets],
    existingAssignments: legacyAssignments,
    reservedRuleIds: [...managedIds],
  })
  const registry: DnrOwnershipRegistry = {
    schemaVersion: DNR_OWNERSHIP_REGISTRY_SCHEMA_VERSION,
    assignments,
    retiredAssignments: [],
    managedRuleIds: [...new Set([...managedIds, ...assignments.map(({ ruleId }) => ruleId)])],
    lastConfirmedGenerationId: value.lastConfirmedGenerationId as string | null,
  }
  return validateDnrOwnershipRegistry(registry)
}

export interface PendingDnrSynchronization {
  readonly generationId: string
  readonly previousConfirmedManagedRuleIds: readonly number[]
  readonly desiredManagedRuleIds: readonly number[]
}

export type DnrSynchronizationErrorCode =
  | 'storage-failure'
  | 'dnr-api-failure'
  | 'quota-exceeded'
  | 'verification-failure'
  | 'invalid-ownership-registry'
  | 'missing-ownership-registry'
  | 'recovery-required'

export interface DnrSynchronizationError {
  readonly code: DnrSynchronizationErrorCode
  readonly message: string
  readonly cause?: unknown
}

export interface DnrDesiredState {
  readonly generationId: string
  readonly managedRuleIds: readonly number[]
}

export interface DnrConfirmedInstalledState {
  readonly generationId: string
  readonly managedRuleIds: readonly number[]
}

export type DnrSynchronizationStatus =
  | 'synchronized'
  | 'failed'
  | 'recovery-required'

export interface DnrUnknownInstalledState {
  readonly generationId: null
  readonly managedRuleIds: null
}

export type DnrInstalledState =
  | DnrConfirmedInstalledState
  | DnrUnknownInstalledState

export interface DnrSynchronizationSuccess {
  readonly status: 'synchronized'
  readonly desired: DnrDesiredState
  readonly installed: DnrConfirmedInstalledState
}

export interface DnrSynchronizationFailure {
  readonly status: 'failed'
  readonly desired: DnrDesiredState
  readonly installed: DnrInstalledState
  readonly error: DnrSynchronizationError
}

export interface DnrSynchronizationRecoveryRequired {
  readonly status: 'recovery-required'
  readonly desired: DnrDesiredState
  readonly installed: DnrInstalledState
  readonly pending: PendingDnrSynchronization
  readonly error: DnrSynchronizationError
}

export type DnrSynchronizationResult =
  | DnrSynchronizationSuccess
  | DnrSynchronizationFailure
  | DnrSynchronizationRecoveryRequired

export type DnrOwnershipRegistryErrorCode =
  | 'storage-unavailable'
  | 'storage-read-failure'
  | 'storage-write-failure'
  | 'invalid-registry'
