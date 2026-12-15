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

export interface TargetManagementWriteOptions {
  legacyWebsiteHostname?: string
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
    | 'legacy-website-incompatible'
    | 'legacy-website-duplicate'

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
    addTarget(input: AddTargetInput, options?: TargetManagementWriteOptions): Promise<TargetWithCategory>
  updateTarget(targetId: string, input: UpdateTargetInput, options?: TargetManagementWriteOptions): Promise<TargetWithCategory>
  setTargetEnabled(targetId: string, isEnabled: boolean, options?: TargetManagementWriteOptions): Promise<TargetWithCategory>
  removeTarget(targetId: string): Promise<TargetWithCategory>
  permanentlyDeleteTarget(targetId: string): Promise<void>
  reconcileDnrOwnershipRegistry(): Promise<void>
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

  function withoutLegacyWebsiteHostname(target: BlockingTarget): BlockingTarget {
    const { legacyWebsiteHostname, ...targetWithoutLegacyWebsiteHostname } = target
    return legacyWebsiteHostname === undefined
      ? target
      : targetWithoutLegacyWebsiteHostname
  }

  export class TargetManagementService implements TargetManagementServiceApi {
    private readonly repository: WebsiteManagementRepositoryApi
    private readonly dnrRegistry: DnrOwnershipRegistryRepositoryApi
    private readonly generateId: () => string
    private readonly now: () => number

    private mutationQueue: Promise<void> = Promise.resolve()
    private dnrReconciliationRequired = false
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
      const data = await this.reconcileDnrRegistryWithCurrentData()
      return data.targets.map((target) => this.joinTargetWithCategory(target, data.categoryAssignments))
    }

    async getTargetById(targetId: string): Promise<TargetWithCategory> {
      await this.waitForMutations()
      const data = await this.reconcileDnrRegistryWithCurrentData()
      if (!isNonEmptyString(targetId)) {
        throw serviceError('invalid-target-id', 'Target ID must be a non-empty string.')
      }
      const target = data.targets.find((t) => t.id === targetId)
      if (!target) {
        throw serviceError('target-not-found', `Target ${targetId} was not found.`)
      }
      return this.joinTargetWithCategory(target, data.categoryAssignments)
    }

    assignCategory(targetId: string, categoryId: string | null): Promise<TargetWithCategory> {
      return this.enqueueMutation(() => this.assignCategoryInternal(targetId, categoryId))
    }

    addTarget(
      input: AddTargetInput,
      options?: TargetManagementWriteOptions,
    ): Promise<TargetWithCategory> {
      return this.enqueueMutation(() => this.addTargetInternal(input, options))
    }

  updateTarget(
    targetId: string,
    input: UpdateTargetInput,
    options?: TargetManagementWriteOptions,
  ): Promise<TargetWithCategory> {
    return this.enqueueMutation(() => this.updateTargetInternal(targetId, input, options))
  }

  setTargetEnabled(
    targetId: string,
    isEnabled: boolean,
    options?: TargetManagementWriteOptions,
  ): Promise<TargetWithCategory> {
    return this.enqueueMutation(() =>
      this.setTargetEnabledInternal(targetId, isEnabled, options),
    )
  }

  removeTarget(targetId: string): Promise<TargetWithCategory> {
    return this.enqueueMutation(() => this.setTargetEnabledInternal(targetId, false))
  }

  permanentlyDeleteTarget(targetId: string): Promise<void> {
    return this.enqueueMutation(() => this.permanentlyDeleteTargetInternal(targetId))
  }

  async reconcileDnrOwnershipRegistry(): Promise<void> {
    await this.enqueueMutation(async () => {
      await this.reconcileDnrRegistryWithCurrentData()
    })
  }

  private async updateTargetInternal(
    targetId: string,
    input: UpdateTargetInput,
    options?: TargetManagementWriteOptions,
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
    if (options?.legacyWebsiteHostname !== undefined) {
      this.assertLegacyWebsiteTarget(target)
    }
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

    const updatedTargetBase: BlockingTarget = {
      ...target,
      name,
      domains,
      scope,
      source,
      catalogueId,
      updatedAt: this.now(),
    }
    const invalidatesLegacyWebsite =
      has('domains') || has('scope') || has('source') || has('catalogueId')
    const legacyWebsiteHostname = options?.legacyWebsiteHostname ??
      (invalidatesLegacyWebsite ? undefined : target.legacyWebsiteHostname)
    if (options?.legacyWebsiteHostname !== undefined) {
      this.assertLegacyWebsiteMetadata(
        updatedTargetBase,
        options.legacyWebsiteHostname,
      )
      if (
        data.targets.some((candidate) =>
          candidate.id !== targetId &&
          candidate.legacyWebsiteHostname !== undefined &&
          candidate.domains[0] === updatedTargetBase.domains[0]
        )
      ) {
        throw serviceError(
          'legacy-website-duplicate',
          `A website for ${updatedTargetBase.domains[0]} already exists.`,
        )
      }
    }
    const updatedTarget = legacyWebsiteHostname === undefined
      ? withoutLegacyWebsiteHostname(updatedTargetBase)
      : { ...updatedTargetBase, legacyWebsiteHostname }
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

    await this.reconcileDnrRegistryWithCurrentData()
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
    options?: TargetManagementWriteOptions,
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

    const currentTarget = data.targets[targetIndex]
    if (options?.legacyWebsiteHostname !== undefined) {
      this.assertLegacyWebsiteTarget(currentTarget)
      this.assertLegacyWebsiteMetadata(currentTarget, options.legacyWebsiteHostname)
      if (currentTarget.isEnabled === isEnabled) {
        return this.joinTargetWithCategory(currentTarget, data.categoryAssignments)
      }
    }

    const updatedTarget: BlockingTarget = {
      ...currentTarget,
      isEnabled,
      updatedAt: this.now(),
    }
    if (isEnabled) {
      this.assertNoNewEqualSpecificityConflicts(
        updatedTarget,
        data.targets.filter((target) => target.id !== targetId && target.isEnabled),
        currentTarget.isEnabled ? currentTarget : undefined,
      )
    }
    const targets = data.targets.map((target, index) => index === targetIndex ? updatedTarget : target)
    await this.reconcileDnrRegistryWithCurrentData()
    await this.repository.saveData({ ...data, targets })

    return this.joinTargetWithCategory(updatedTarget, data.categoryAssignments)
  }

    private async addTargetInternal(
      input: AddTargetInput,
      options?: TargetManagementWriteOptions,
    ): Promise<TargetWithCategory> {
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

      if (
        options?.legacyWebsiteHostname !== undefined &&
        data.targets.some((target) => target.domains.includes(domainValues[0]))
      ) {
        throw serviceError(
          'legacy-website-duplicate',
          `A website for ${domainValues[0]} already exists.`,
        )
      }

      let targetId = this.generateId()
      if (options?.legacyWebsiteHostname !== undefined) {
        while (data.targets.some((target) => target.id === targetId)) {
          targetId = this.generateId()
        }
      }
      const timestamp = this.now()

      const newTarget: BlockingTarget = {
        id: targetId,
        name,
        scope,
        domains: domainValues,
        isEnabled: true,
        source,
        catalogueId: input.catalogueId,
        ...(options?.legacyWebsiteHostname === undefined
          ? {}
          : { legacyWebsiteHostname: options.legacyWebsiteHostname }),
        createdAt: timestamp,
        updatedAt: timestamp,
      }
      if (options?.legacyWebsiteHostname !== undefined) {
        this.assertLegacyWebsiteMetadata(newTarget, options.legacyWebsiteHostname)
      }
      this.assertNoNewEqualSpecificityConflicts(
        newTarget,
        data.targets.filter((existingTarget) => existingTarget.isEnabled),
      )

      await this.reconcileDnrRegistryWithCurrentData()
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

    private async permanentlyDeleteTargetInternal(targetId: string): Promise<void> {
      if (!isNonEmptyString(targetId)) {
        throw serviceError('invalid-target-id', 'Target ID must be a non-empty string.')
      }

      const data = await this.loadV2Data()
      const target = data.targets.find((candidate) => candidate.id === targetId)
      if (!target) {
        throw serviceError('target-not-found', `Target ${targetId} was not found.`)
      }
      this.assertLegacyWebsiteTarget(target)
      await this.reconcileDnrRegistryWithCurrentData()

      const updatedData: TargetManagementData = {
        ...data,
        targets: data.targets.filter((candidate) => candidate.id !== targetId),
        categoryAssignments: data.categoryAssignments.filter(
          (assignment) => assignment.targetId !== targetId,
        ),
      }

      try {
        await this.repository.saveData(updatedData)
        await this.reconcileDnrRegistryWithCurrentData()
      } catch (error) {
        this.dnrReconciliationRequired = true
        const recoveredData = await this.reconcileDnrRegistryWithCurrentData()
        if (!recoveredData.targets.some((candidate) => candidate.id === targetId)) {
          return
        }
        throw error
      }
    }

    private assertLegacyWebsiteTarget(target: BlockingTarget): void {
      if (
        target.scope !== 'registrable-domain' ||
        target.source !== 'manual' ||
        target.domains.length !== 1 ||
        target.legacyWebsiteHostname === undefined
      ) {
        throw serviceError(
          'legacy-website-incompatible',
          `Target ${target.id} cannot be represented faithfully as a V1 website.`,
        )
      }
      this.assertLegacyWebsiteMetadata(target, target.legacyWebsiteHostname)
    }

    private assertLegacyWebsiteMetadata(
      target: BlockingTarget,
      hostname: string,
    ): void {
      const normalized = normalizeDomain(hostname)
      if (
        !normalized.valid ||
        normalized.normalized.hostname !== hostname ||
        normalized.normalized.domain !== target.domains[0]
      ) {
        throw serviceError(
          'legacy-website-incompatible',
          `Target ${target.id} has no valid V1 website hostname metadata.`,
        )
      }
    }

    private async reconcileDnrRegistryWithCurrentData(): Promise<TargetManagementData> {
      const data = await this.loadV2Data()
      const registry = await this.dnrRegistry.load()
      const reconciledRegistry = this.reconcileDnrAssignments(data.targets, registry)
      if (reconciledRegistry !== registry) {
        await this.dnrRegistry.save(reconciledRegistry)
      }
      this.dnrReconciliationRequired = false
      return data
    }

    private async reconcileDnrRegistryIfRequired(): Promise<void> {
      if (this.dnrReconciliationRequired) {
        await this.reconcileDnrRegistryWithCurrentData()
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

      await this.reconcileDnrRegistryWithCurrentData()
      await this.repository.saveData({
        ...data,
        categoryAssignments: newAssignments,
      })

      return this.joinTargetWithCategory(data.targets[targetIndex], newAssignments)
    }

    private enqueueMutation<T>(operation: () => Promise<T>): Promise<T> {
      const result = this.mutationQueue.then(async () => {
        await this.reconcileDnrRegistryIfRequired()
        return operation()
      })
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
