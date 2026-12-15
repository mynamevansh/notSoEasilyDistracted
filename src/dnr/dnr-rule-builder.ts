import { evaluateBlockingRules } from '../engines/blocking/blocking-rule-evaluator.ts'
import { getTargetMatchPatterns } from '../engines/blocking/target-resolver.ts'
import { normalizeDomain } from '../engines/blocking/domain-normalizer.ts'
import type { BlockingTarget } from '../types/blocking-target.ts'
import type { BlockingRule } from '../types/blocking.ts'
import {
  validateDnrOwnershipRegistry,
  type DnrOwnershipRegistry,
} from '../types/dnr-synchronization.ts'
import type { TargetCategoryAssignment } from '../types/website-management.ts'

export interface BuildDnrRulesInput {
  readonly targets: readonly BlockingTarget[]
  readonly categoryAssignments: readonly TargetCategoryAssignment[]
  readonly blockingRules: readonly BlockingRule[]
  readonly now: number
  readonly ownershipRegistry: DnrOwnershipRegistry
}

export class DnrRuleBuilderError extends Error {
  readonly code: 'invalid-input' | 'invalid-ownership-registry'

  constructor(code: DnrRuleBuilderError['code'], message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'DnrRuleBuilderError'
    this.code = code
  }
}

function invalidInput(message: string): DnrRuleBuilderError {
  return new DnrRuleBuilderError('invalid-input', message)
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function domainsFromMatchPatterns(patterns: readonly string[]): {
  readonly exactHosts: readonly string[]
  readonly subdomainHosts: readonly string[]
} {
  const exactHosts: string[] = []
  const subdomainHosts: string[] = []

  for (const pattern of patterns) {
    const subdomainPattern = pattern.startsWith('*://*.')
    const prefix = subdomainPattern ? '*://*.' : '*://'
    const host = pattern.slice(prefix.length, -2)
    ;(subdomainPattern ? subdomainHosts : exactHosts).push(host)
  }

  return { exactHosts, subdomainHosts }
}

function makeCondition(
  target: BlockingTarget,
  domains: ReturnType<typeof domainsFromMatchPatterns>,
  resourceType: 'main_frame' | 'other',
): chrome.declarativeNetRequest.RuleCondition {
  const condition: chrome.declarativeNetRequest.RuleCondition = resourceType === 'main_frame'
    ? { resourceTypes: ['main_frame'] }
    : { excludedResourceTypes: ['main_frame'] }

  if (target.scope === 'hostname') {
    const [hostname] = domains.exactHosts
    condition.regexFilter = `^https?://${escapeRegex(hostname)}(:[0-9]+)?/`
  } else {
    condition.requestDomains = [...domains.subdomainHosts].sort()
  }

  return condition
}

function normalizedEvaluationDomains(target: BlockingTarget) {
  return target.domains.map((domain) => {
    const result = normalizeDomain(domain)
    if (!result.valid) {
      throw invalidInput(`Target ${target.id} has an invalid domain: ${result.error.message}`)
    }
    return target.scope === 'registrable-domain'
      ? { domain: result.normalized.domain, hostname: result.normalized.domain }
      : result.normalized
  })
}

/** Builds deterministic Chrome DNR rules without accessing browser APIs. */
export function buildDnrRules(
  input: BuildDnrRulesInput,
): chrome.declarativeNetRequest.Rule[] {
  if (
    !input ||
    !Array.isArray(input.targets) ||
    !Array.isArray(input.categoryAssignments) ||
    !Array.isArray(input.blockingRules) ||
    typeof input.now !== 'number' ||
    !Number.isFinite(input.now) ||
    input.now < 0
  ) {
    throw invalidInput('DNR rule builder input is invalid.')
  }

  const targetsById = new Map<string, BlockingTarget>()
  for (const target of input.targets) {
    if (!target || typeof target.id !== 'string' || target.id.trim() !== target.id || target.id.length === 0) {
      throw invalidInput('Every blocking target must have a valid target ID.')
    }
    if (targetsById.has(target.id)) {
      throw invalidInput(`Duplicate blocking target ID: ${target.id}.`)
    }
    targetsById.set(target.id, target)
  }

  let registry: DnrOwnershipRegistry
  try {
    registry = validateDnrOwnershipRegistry(input.ownershipRegistry)
  } catch (error) {
    throw new DnrRuleBuilderError(
      'invalid-ownership-registry',
      error instanceof Error ? error.message : 'DNR ownership registry is invalid.',
      { cause: error },
    )
  }

  const targetIds = new Set(targetsById.keys())
  const assignmentsByTarget = new Map<string, Map<string, number>>()
  for (const assignment of registry.assignments) {
    if (!targetIds.has(assignment.targetId)) {
      throw new DnrRuleBuilderError(
        'invalid-ownership-registry',
        `DNR ownership assignment references unknown target ${assignment.targetId}.`,
      )
    }
    const roles = assignmentsByTarget.get(assignment.targetId) ?? new Map<string, number>()
    roles.set(assignment.role, assignment.ruleId)
    assignmentsByTarget.set(assignment.targetId, roles)
  }

  const categoryIdsByTarget = new Map<string, string[]>()
  for (const assignment of input.categoryAssignments) {
    if (!assignment || typeof assignment.targetId !== 'string') {
      throw invalidInput('Category assignments must contain a target ID.')
    }
    if (!targetIds.has(assignment.targetId)) continue
    const categoryIds = categoryIdsByTarget.get(assignment.targetId) ?? []
    if (assignment.categoryId !== null) categoryIds.push(assignment.categoryId)
    categoryIdsByTarget.set(assignment.targetId, categoryIds)
  }

  const rules: chrome.declarativeNetRequest.Rule[] = []
  for (const target of [...targetsById.values()].sort((left, right) =>
    left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
  )) {
    if (!target.isEnabled) continue

    const blocking = normalizedEvaluationDomains(target).some((evaluationTarget) =>
      evaluateBlockingRules({
        target: evaluationTarget,
        categoryIds: categoryIdsByTarget.get(target.id) ?? [],
        now: input.now,
        rules: input.blockingRules,
      }).decision === 'BLOCK',
    )
    if (!blocking) continue

    const roles = assignmentsByTarget.get(target.id)
    const redirectRuleId = roles?.get('main-frame-redirect')
    const blockRuleId = roles?.get('other-resource-block')
    if (redirectRuleId === undefined || blockRuleId === undefined) {
      throw new DnrRuleBuilderError(
        'invalid-ownership-registry',
        `Target ${target.id} is missing one or more DNR rule role assignments.`,
      )
    }

    const domains = domainsFromMatchPatterns(getTargetMatchPatterns(target))
    rules.push(
      {
        id: redirectRuleId,
        priority: 1,
        action: { type: 'redirect', redirect: { extensionPath: '/blocked/index.html' } },
        condition: makeCondition(target, domains, 'main_frame'),
      },
      {
        id: blockRuleId,
        priority: 1,
        action: { type: 'block' },
        condition: makeCondition(target, domains, 'other'),
      },
    )
  }

  const ruleIds = new Set<number>()
  for (const rule of rules) {
    if (ruleIds.has(rule.id)) {
      throw new DnrRuleBuilderError(
        'invalid-ownership-registry',
        `Duplicate DNR rule ID ${rule.id} among generated rules.`,
      )
    }
    ruleIds.add(rule.id)
  }

  return rules
}
