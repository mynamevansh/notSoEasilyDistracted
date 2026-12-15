  import type {
    WebsiteManagementRepositoryApi,
  } from '../storage/website-management-repository.ts'
  import {
    type TargetCategoryAssignment,
    type TargetManagementData,
  } from '../types/website-management.ts'
  import type { BlockingTarget } from '../types/blocking-target.ts'
  import { normalizeDomain } from '../engines/blocking/index.ts'
  import { findEqualSpecificityPatternOverlaps } from '../engines/blocking/target-resolver.ts'
import {
  allocateDnrRuleRoleIds,
  areDnrAssignmentsEqual,
  areRuleIdSetsEqual,
} from '../dnr/dnr-rule-id-allocation.ts'
  import { type DnrOwnershipRegistryRepositoryApi } from '../storage/dnr-ownership-registry-repository.ts'
  import type { DnrOwnershipRegistry } from '../types/dnr-synchronization.ts'

  export interface TargetWithCategory {
    readonly target: BlockingTarget
    readonly categoryId: string | null
  }

  export interface AddTargetInput {
    domains: string[]
    scope?: 'hostname' | 'registrable-domain' | 'service'
    name?: string
    categoryId?: string | null
    source?: 'manual' | 'catalogue'
    catalogueId?: string
  }

export interface UpdateTargetInput {
  name?: string
  domains?: string[]
  scope?: 'hostname' | 'registrable-domain' | 'service'
  categoryId?: string | null
  source?: 'manual' | 'catalogue'
  catalogueId?: string
}

  export type TargetManagementServiceErrorCode =
    | 'target-not-found'
    | 'invalid-target-id'
    | 'category-not-found'
    | 'invalid-category-id'
    | 'unsupported-schema-version'
    | 'storage-unavailable'
    | 'storage-read-failure'
    | 'storage-write-failure'
    | 'invalid-storage-data'
    | 'invalid-target'
    | 'duplicate-target'
    | 'allocation-range-exhausted'
    | 'invalid-catalogue-id'

  export class TargetManagementServiceError extends Error {
    readonly code: TargetManagementServiceErrorCode

    constructor(code: TargetManagementServiceErrorCode, message: string) {
      super(message)
      this.name = 'TargetManagementServiceError'
      this.code = code
    }
  }

  export interface TargetManagementServiceApi {
    getTargets(): Promise<TargetWithCategory[]>
    getTargetById(targetId: string): Promise<TargetWithCategory>
    assignCategory(targetId: string, categoryId: string | null): Promise<TargetWithCategory>
    addTarget(input: AddTargetInput): Promise<TargetWithCategory>
  updateTarget(targetId: string, input: UpdateTargetInput): Promise<TargetWithCategory>
  setTargetEnabled(targetId: string, isEnabled: boolean): Promise<TargetWithCategory>
  removeTarget(targetId: string): Promise<TargetWithCategory>
  }

  function serviceError(
    code: TargetManagementServiceErrorCode,
    message: string,
  ): TargetManagementServiceError {
    return new TargetManagementServiceError(code, message)
  }

  function isNonEmptyString(value: unknown): value is string {
    return typeof value === 'string' && value.length > 0 && value.trim() === value
  }

  export class TargetManagementService implements TargetManagementServiceApi {
    private readonly repository: WebsiteManagementRepositoryApi
    private readonly dnrRegistry: DnrOwnershipRegistryRepositoryApi
    private readonly generateId: () => string
    private readonly now: () => number

    private mutationQueue: Promise<void> = Promise.resolve()

    constructor(
      repository: WebsiteManagementRepositoryApi,
      dnrRegistry: DnrOwnershipRegistryRepositoryApi,
      options: { generateId?: () => string; now?: () => number } = {},
    ) {
      this.repository = repository
      this.dnrRegistry = dnrRegistry
      this.generateId = options.generateId ?? (() => crypto.randomUUID())
      this.now = options.now ?? (() => Date.now())
    }

    async getTargets(): Promise<TargetWithCategory[]> {
      await this.waitForMutations()
      const data = await this.loadV2Data()
      return data.targets.map((target) => this.joinTargetWithCategory(target, data.categoryAssignments))
    }

    async getTargetById(targetId: string): Promise<TargetWithCategory> {
      await this.waitForMutations()
      if (!isNonEmptyString(targetId)) {
        throw serviceError('invalid-target-id', 'Target ID must be a non-empty string.')
      }
      const data = await this.loadV2Data()
      const target = data.targets.find((t) => t.id === targetId)
      if (!target) {
        throw serviceError('target-not-found', `Target ${targetId} was not found.`)
      }
      return this.joinTargetWithCategory(target, data.categoryAssignments)
    }

    assignCategory(targetId: string, categoryId: string | null): Promise<TargetWithCategory> {
      return this.enqueueMutation(() => this.assignCategoryInternal(targetId, categoryId))
    }

    addTarget(input: AddTargetInput): Promise<TargetWithCategory> {
      return this.enqueueMutation(() => this.addTargetInternal(input))
    }

  updateTarget(targetId: string, input: UpdateTargetInput): Promise<TargetWithCategory> {
    return this.enqueueMutation(() => this.updateTargetInternal(targetId, input))
  }

  setTargetEnabled(targetId: string, isEnabled: boolean): Promise<TargetWithCategory> {
    return this.enqueueMutation(() => this.setTargetEnabledInternal(targetId, isEnabled))
  }

  removeTarget(targetId: string): Promise<TargetWithCategory> {
    return this.enqueueMutation(() => this.setTargetEnabledInternal(targetId, false))
  }

  private async updateTargetInternal(
    targetId: string,
    input: UpdateTargetInput,
  ): Promise<TargetWithCategory> {
    if (!isNonEmptyString(targetId)) {
      throw serviceError('invalid-target-id', 'Target ID must be a non-empty string.')
    }
    if (typeof input !== 'object' || input === null || Array.isArray(input)) {
      throw serviceError('invalid-target', 'Target update must be a non-null object.')
    }

    const data = await this.loadV2Data()
    const targetIndex = data.targets.findIndex((target) => target.id === targetId)
    if (targetIndex === -1) {
      throw serviceError('target-not-found', `Target ${targetId} was not found.`)
    }

    const target = data.targets[targetIndex]
    const has = (key: keyof UpdateTargetInput) => Object.prototype.hasOwnProperty.call(input, key)

    let scope = target.scope
    if (has('scope')) {
      if (input.scope !== 'hostname' && input.scope !== 'registrable-domain' && input.scope !== 'service') {
        throw serviceError('invalid-target', `Unsupported target scope: ${String(input.scope)}.`)
      }
      scope = input.scope
    }

    const source = has('source') ? input.source : target.source
    if (source !== 'manual' && source !== 'catalogue') {
      throw serviceError('invalid-target', `Unsupported target source: ${String(source)}.`)
    }

    let name = target.name
    if (has('name')) {
      if (typeof input.name !== 'string') {
        throw serviceError('invalid-target', 'Target name must be a non-empty string.')
      }
      name = input.name.trim()
      if (name.length === 0) {
        throw serviceError('invalid-target', 'Target name must be a non-empty string.')
      }
    }

    const domainInputs: unknown = has('domains') ? input.domains : target.domains
    if (!Array.isArray(domainInputs) || domainInputs.length === 0) {
      throw serviceError('invalid-target', 'At least one domain is required.')
    }
    const normalizedDomains: Array<{ domain: string; hostname: string }> = []
    const seenDomains = new Set<string>()
    for (const domainInput of domainInputs) {
      const result = normalizeDomain(domainInput)
      if (!result.valid) {
        throw serviceError('invalid-target', result.error.message)
      }
      const key = scope === 'hostname' || scope === 'service'
        ? result.normalized.hostname
        : result.normalized.domain
      if (seenDomains.has(key)) {
        throw serviceError('invalid-target', `Duplicate domain in input: ${key}.`)
      }
      seenDomains.add(key)
      normalizedDomains.push(result.normalized)
    }
    if (scope !== 'service' && normalizedDomains.length !== 1) {
      throw serviceError('invalid-target', `${scope} scope requires exactly one domain.`)
    }
    const domains = normalizedDomains.map((domain) =>
      scope === 'hostname' || scope === 'service' ? domain.hostname : domain.domain
    )

    let categoryId = data.categoryAssignments.find((assignment) => assignment.targetId === targetId)?.categoryId
    const categoryAssignmentIndex = data.categoryAssignments.findIndex((assignment) => assignment.targetId === targetId)
    if (categoryAssignmentIndex === -1) {
      throw serviceError('invalid-storage-data', `Target ${targetId} missing category assignment.`)
    }
    if (has('categoryId')) {
      categoryId = input.categoryId as string | null
      if (categoryId !== null) {
        if (!isNonEmptyString(categoryId)) {
          throw serviceError('invalid-category-id', 'Category ID must be a non-empty string or null.')
        }
        if (!data.categories.some((category) => category.id === categoryId)) {
          throw serviceError('category-not-found', `Category ${categoryId} was not found.`)
        }
      }
    }

    const catalogueId = has('catalogueId') ? input.catalogueId : target.catalogueId
    if (has('catalogueId') && !isNonEmptyString(catalogueId)) {
      throw serviceError('invalid-catalogue-id', 'Catalogue ID must be a non-empty string when provided.')
    }
    if (source === 'catalogue' && !isNonEmptyString(catalogueId)) {
      throw serviceError('invalid-catalogue-id', 'Catalogue source requires a valid catalogueId.')
    }
    if (source === 'manual' && catalogueId !== undefined && !isNonEmptyString(catalogueId)) {
      throw serviceError('invalid-catalogue-id', 'Catalogue ID must be a non-empty string when provided.')
    }

    const updatedTarget: BlockingTarget = {
      ...target,
      name,
      domains,
      scope,
      source,
      catalogueId,
      updatedAt: this.now(),
    }
    this.assertNoNewEqualSpecificityConflicts(
      updatedTarget,
      data.targets.filter((currentTarget) => currentTarget.id !== targetId && currentTarget.isEnabled),
      target.isEnabled ? target : undefined,
    )
    const categoryAssignments = data.categoryAssignments.map((assignment, index) =>
      index === categoryAssignmentIndex ? { targetId, categoryId: categoryId! } : assignment
    )
    const targets = data.targets.map((currentTarget, index) =>
      index === targetIndex ? updatedTarget : currentTarget
    )

    await this.repository.saveData({
      ...data,
      targets,
      categoryAssignments,
    })

    return this.joinTargetWithCategory(updatedTarget, categoryAssignments)
  }

  private async setTargetEnabledInternal(
    targetId: string,
    isEnabled: boolean,
  ): Promise<TargetWithCategory> {
    if (!isNonEmptyString(targetId)) {
      throw serviceError('invalid-target-id', 'Target ID must be a non-empty string.')
    }
    if (typeof isEnabled !== 'boolean') {
      throw serviceError('invalid-target', 'Target enabled state must be a boolean.')
    }

    const data = await this.loadV2Data()
    const targetIndex = data.targets.findIndex((target) => target.id === targetId)
    if (targetIndex === -1) {
      throw serviceError('target-not-found', `Target ${targetId} was not found.`)
    }

    const updatedTarget: BlockingTarget = {
      ...data.targets[targetIndex],
      isEnabled,
      updatedAt: this.now(),
    }
    if (isEnabled) {
      const currentTarget = data.targets[targetIndex]
      this.assertNoNewEqualSpecificityConflicts(
        updatedTarget,
        data.targets.filter((target) => target.id !== targetId && target.isEnabled),
        currentTarget.isEnabled ? currentTarget : undefined,
      )
    }
    const targets = data.targets.map((target, index) => index === targetIndex ? updatedTarget : target)
    await this.repository.saveData({ ...data, targets })

    return this.joinTargetWithCategory(updatedTarget, data.categoryAssignments)
  }

    private async addTargetInternal(input: AddTargetInput): Promise<TargetWithCategory> {
      if (typeof input !== 'object' || input === null || Array.isArray(input)) {
        throw serviceError('invalid-target', 'Target input must be a non-null object.')
      }

      const data = await this.loadV2Data()
      const scope = input.scope ?? 'registrable-domain'

      if (scope !== 'hostname' && scope !== 'registrable-domain' && scope !== 'service') {
        throw serviceError('invalid-target', `Unsupported target scope: ${String(scope)}.`)
      }

      if (!Array.isArray(input.domains) || input.domains.length === 0) {
        throw serviceError('invalid-target', 'At least one domain is required.')
      }

      const normalizedDomains: Array<{ domain: string; hostname: string }> = []
      const seenDomains = new Set<string>()

      for (const domainInput of input.domains) {
        const result = normalizeDomain(domainInput)
        if (!result.valid) {
          throw serviceError('invalid-target', result.error.message)
        }
        const key = scope === 'hostname' || scope === 'service' ? result.normalized.hostname : result.normalized.domain
        if (seenDomains.has(key)) {
          throw serviceError('invalid-target', `Duplicate domain in input: ${key}.`)
        }
        seenDomains.add(key)
        normalizedDomains.push(result.normalized)
      }

      if (scope !== 'service' && normalizedDomains.length !== 1) {
        throw serviceError('invalid-target', `${scope} scope requires exactly one domain.`)
      }

      const primaryDomain = normalizedDomains[0]
      const defaultName = scope === 'hostname' ? primaryDomain.hostname : primaryDomain.domain
      const nameWasProvided = Object.prototype.hasOwnProperty.call(input, 'name')
      if (nameWasProvided && typeof input.name !== 'string') {
        throw serviceError('invalid-target', 'Target name must be a non-empty string when provided.')
      }
      const name = nameWasProvided ? input.name!.trim() : defaultName
      if (name.length === 0) {
        throw serviceError('invalid-target', 'Target name must be a non-empty string.')
      }

      const categoryId = input.categoryId ?? null
      if (categoryId !== null) {
        if (!isNonEmptyString(categoryId)) {
          throw serviceError('invalid-category-id', 'Category ID must be a non-empty string or null.')
        }
        if (!data.categories.some((c) => c.id === categoryId)) {
          throw serviceError('category-not-found', `Category ${categoryId} was not found.`)
        }
      }

      const sourceWasProvided = Object.prototype.hasOwnProperty.call(input, 'source')
      const source = sourceWasProvided ? input.source : 'manual'
      if (source !== 'manual' && source !== 'catalogue') {
        throw serviceError('invalid-target', `Unsupported target source: ${String(source)}.`)
      }
      if (source === 'catalogue') {
        if (!isNonEmptyString(input.catalogueId)) {
          throw serviceError('invalid-catalogue-id', 'Catalogue source requires a valid catalogueId.')
        }
      } else if (input.catalogueId !== undefined && !isNonEmptyString(input.catalogueId)) {
        throw serviceError('invalid-catalogue-id', 'Catalogue ID must be a non-empty string when provided.')
      }

      const domainValues = normalizedDomains.map((d) => (scope === 'hostname' || scope === 'service') ? d.hostname : d.domain)

      const targetId = this.generateId()
      const timestamp = this.now()

      const newTarget: BlockingTarget = {
        id: targetId,
        name,
        scope,
        domains: domainValues,
        isEnabled: true,
        source,
        catalogueId: input.catalogueId,
        createdAt: timestamp,
        updatedAt: timestamp,
      }
      this.assertNoNewEqualSpecificityConflicts(
        newTarget,
        data.targets.filter((existingTarget) => existingTarget.isEnabled),
      )

      const registry = await this.dnrRegistry.load()
      const updatedRegistry = this.reconcileDnrAssignments(
        [...data.targets, newTarget],
        registry,
      )

      const newCategoryAssignments: TargetCategoryAssignment[] = [
        ...data.categoryAssignments,
        { targetId, categoryId },
      ]

      const newTargetData: TargetManagementData = {
        version: 2,
        targets: [...data.targets, newTarget],
        categories: data.categories,
        categoryAssignments: newCategoryAssignments,
      }

      await this.repository.saveData(newTargetData)
      await this.dnrRegistry.save(updatedRegistry)

      return this.joinTargetWithCategory(newTarget, newCategoryAssignments)
    }

    private assertNoNewEqualSpecificityConflicts(
      proposedTarget: BlockingTarget,
      otherEnabledTargets: readonly BlockingTarget[],
      previousEnabledTarget?: BlockingTarget,
    ): void {
      if (!proposedTarget.isEnabled) {
        return
      }

      for (const otherTarget of otherEnabledTargets) {
        const proposedOverlaps = findEqualSpecificityPatternOverlaps(proposedTarget, otherTarget)
        if (proposedOverlaps.length === 0) {
          continue
        }

        const previousOverlaps = previousEnabledTarget
          ? findEqualSpecificityPatternOverlaps(previousEnabledTarget, otherTarget)
          : []
        const previousOverlapKeys = new Set(previousOverlaps.map((overlap) =>
          `${overlap.leftDomain}\u0000${overlap.rightDomain}\u0000${overlap.hostnameLabelCount}\u0000${overlap.exactOnly}`
        ))
        const introducedOverlap = proposedOverlaps.some((overlap) =>
          !previousOverlapKeys.has(
            `${overlap.leftDomain}\u0000${overlap.rightDomain}\u0000${overlap.hostnameLabelCount}\u0000${overlap.exactOnly}`,
          )
        )

        if (introducedOverlap) {
          throw serviceError(
            'duplicate-target',
            'Target would create an equal-specificity matching conflict.',
          )
        }
      }
    }

    private reconcileDnrAssignments(
      targets: readonly BlockingTarget[],
      registry: DnrOwnershipRegistry,
    ): DnrOwnershipRegistry {
      const targetIds = targets.map((target) => target.id)
      const targetIdSet = new Set(targetIds)
      const assignments = allocateDnrRuleRoleIds({
        targetIds,
        existingAssignments: [
          ...registry.assignments.filter((assignment) => targetIdSet.has(assignment.targetId)),
          ...registry.retiredAssignments.filter((assignment) => targetIdSet.has(assignment.targetId)),
        ],
        reservedRuleIds: registry.managedRuleIds,
      })
      const retiredAssignments = [
        ...registry.retiredAssignments.filter((assignment) => !targetIdSet.has(assignment.targetId)),
        ...registry.assignments.filter((assignment) => !targetIdSet.has(assignment.targetId)),
      ].sort((left, right) =>
        left.targetId < right.targetId ? -1 : left.targetId > right.targetId ? 1 :
          left.role < right.role ? -1 : left.role > right.role ? 1 : left.ruleId - right.ruleId,
      )
      const managedRuleIds = [...new Set([
        ...registry.managedRuleIds,
        ...assignments.map((assignment) => assignment.ruleId),
      ])].sort((left, right) => left - right)

      if (
        areDnrAssignmentsEqual(assignments, registry.assignments) &&
        areDnrAssignmentsEqual(retiredAssignments, registry.retiredAssignments) &&
        areRuleIdSetsEqual(managedRuleIds, registry.managedRuleIds)
      ) {
        return registry
      }

      return {
        schemaVersion: 4,
        assignments,
        retiredAssignments,
        managedRuleIds,
        lastConfirmedGenerationId: registry.lastConfirmedGenerationId,
      }
    }

    private async assignCategoryInternal(
      targetId: string,
      categoryId: string | null,
    ): Promise<TargetWithCategory> {
      const data = await this.loadV2Data()

      const targetIndex = data.targets.findIndex((t) => t.id === targetId)
      if (targetIndex === -1) {
        throw serviceError('target-not-found', `Target ${targetId} was not found.`)
      }

      if (categoryId !== null) {
        if (!isNonEmptyString(categoryId)) {
          throw serviceError('invalid-category-id', 'Category ID must be a non-empty string or null.')
        }
        if (!data.categories.some((c) => c.id === categoryId)) {
          throw serviceError('category-not-found', `Category ${categoryId} was not found.`)
        }
      }

      const assignmentIndex = data.categoryAssignments.findIndex((a) => a.targetId === targetId)
      if (assignmentIndex === -1) {
        throw serviceError('invalid-storage-data', `Target ${targetId} missing category assignment.`)
      }

      const newAssignments = data.categoryAssignments.map((a, i) =>
        i === assignmentIndex ? { targetId, categoryId } : a
      )

      await this.repository.saveData({
        ...data,
        categoryAssignments: newAssignments,
      })

      return this.joinTargetWithCategory(data.targets[targetIndex], newAssignments)
    }

    private enqueueMutation<T>(operation: () => Promise<T>): Promise<T> {
      const result = this.mutationQueue.then(operation)
      this.mutationQueue = result.then(
        () => undefined,
        () => undefined,
      )
      return result
    }

    private async waitForMutations(): Promise<void> {
      await this.mutationQueue
    }

    private async loadV2Data(): Promise<TargetManagementData> {
      const data = await this.repository.initialize()
      if (data.version !== 2) {
        throw serviceError(
          'unsupported-schema-version',
          'TargetManagementService requires V2 target-management storage.',
        )
      }
      return data
    }

    private joinTargetWithCategory(
      target: BlockingTarget,
      assignments: readonly TargetCategoryAssignment[],
    ): TargetWithCategory {
      const assignment = assignments.find((a) => a.targetId === target.id)
      return {
        target: { ...target, domains: [...target.domains] },
        categoryId: assignment?.categoryId ?? null,
      }
    }
  }
