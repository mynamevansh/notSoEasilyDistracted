import { describe, expect, it } from 'vitest'
import { buildDnrRules, DnrRuleBuilderError } from '../src/dnr/dnr-rule-builder.ts'
import type { BlockingTarget } from '../src/types/blocking-target.ts'
import type { BlockingRule } from '../src/types/blocking.ts'
import type { DnrOwnershipRegistry } from '../src/types/dnr-synchronization.ts'

function target(
  id = 'target-a',
  scope: BlockingTarget['scope'] = 'hostname',
  domains: string[] = ['www.example.com'],
  isEnabled = true,
): BlockingTarget {
  return {
    id,
    name: id,
    scope,
    domains,
    isEnabled,
    source: 'manual',
    createdAt: 1,
    updatedAt: 1,
  }
}

function blockingRule(
  id: string,
  matches: BlockingRule['matches'] = () => true,
): BlockingRule {
  return {
    id,
    source: 'manual-website',
    active: true,
    explanation: { code: id, message: id },
    matches,
  }
}

function registry(targetIds = ['target-a']): DnrOwnershipRegistry {
  const assignments = targetIds.flatMap((targetId, index) => [
    { targetId, role: 'main-frame-redirect' as const, ruleId: 150_000 + index * 2 },
    { targetId, role: 'other-resource-block' as const, ruleId: 150_001 + index * 2 },
  ])
  return {
    schemaVersion: 4,
    assignments,
    retiredAssignments: [],
    managedRuleIds: assignments.map(({ ruleId }) => ruleId),
    lastConfirmedGenerationId: null,
  }
}

function build(
  targets: readonly BlockingTarget[] = [target()],
  blockingRules: readonly BlockingRule[] = [blockingRule('manual')],
  ownershipRegistry: DnrOwnershipRegistry = registry(targets.map(({ id }) => id)),
) {
  return buildDnrRules({
    targets,
    categoryAssignments: [{ targetId: targets[0]?.id ?? 'target-a', categoryId: 'social' }],
    blockingRules,
    now: 10,
    ownershipRegistry,
  })
}

function matchesDestination(
  condition: chrome.declarativeNetRequest.RuleCondition,
  url: string,
  resourceType: string,
): boolean {
  const rt = resourceType as chrome.declarativeNetRequest.ResourceType
  if (condition.resourceTypes && !condition.resourceTypes.includes(rt)) return false
  if (condition.excludedResourceTypes?.includes(rt)) return false
  if (condition.regexFilter && !new RegExp(condition.regexFilter).test(url)) return false
  if (condition.requestDomains) {
    const hostname = new URL(url).hostname
    if (!condition.requestDomains.some((domain) =>
      hostname === domain || hostname.endsWith(`.${domain}`),
    )) return false
  }
  return true
}

describe('buildDnrRules', () => {
  it('generates no rules for disabled targets or when no blocking reason is active', () => {
    expect(build([target('target-a', 'hostname', ['www.example.com'], false)])).toEqual([])
    expect(build([target()], [blockingRule('inactive', () => false)])).toEqual([])
  })

  it('generates exactly two rules for one or multiple active reasons', () => {
    expect(build()).toHaveLength(2)
    expect(build([target()], [blockingRule('one'), blockingRule('two')])).toHaveLength(2)
  })

  it('keeps both rules when one of multiple blocking reasons is cleared', () => {
    const rules = build([target()], [
      blockingRule('manual', () => false),
      blockingRule('focus-session'),
    ])

    expect(rules).toHaveLength(2)
  })

  it('uses the assigned roles for main-frame redirect and non-main-frame blocking', () => {
    const [redirectRule, blockRule] = build()

    expect(redirectRule).toMatchObject({
      id: 150_000,
      action: { type: 'redirect', redirect: { extensionPath: '/blocked/index.html' } },
      condition: {
        regexFilter: '^https?://www\\.example\\.com(:[0-9]+)?/',
        resourceTypes: ['main_frame'],
      },
    })
    expect(blockRule).toMatchObject({
      id: 150_001,
      action: { type: 'block' },
      condition: { excludedResourceTypes: ['main_frame'] },
    })
    expect(matchesDestination(redirectRule.condition, 'https://www.example.com/page', 'main_frame')).toBe(true)
    expect(matchesDestination(blockRule.condition, 'https://www.example.com/frame', 'sub_frame')).toBe(true)
    expect(matchesDestination(blockRule.condition, 'https://www.example.com/app.js', 'script')).toBe(true)
    expect(matchesDestination(redirectRule.condition, 'https://www.example.com/frame', 'sub_frame')).toBe(false)
    expect(matchesDestination(blockRule.condition, 'https://www.example.com/', 'main_frame')).toBe(false)
  })

  it('keeps exact-host scope exact and subtree scopes inclusive of their listed subdomains', () => {
    const [exactRedirect] = build([target()])
    expect(matchesDestination(exactRedirect.condition, 'https://www.example.com/', 'main_frame')).toBe(true)
    expect(matchesDestination(exactRedirect.condition, 'https://sub.www.example.com/', 'main_frame')).toBe(false)

    const [registrableRedirect] = build([
      target('target-a', 'registrable-domain', ['example.com']),
    ])
    expect(registrableRedirect.condition.requestDomains).toEqual(['example.com'])
    expect(matchesDestination(registrableRedirect.condition, 'https://a.example.com/', 'main_frame')).toBe(true)

    const [serviceRedirect] = build([
      target('target-a', 'service', ['api.example.com', 'shop.example.net']),
    ])
    expect(serviceRedirect.condition.requestDomains).toEqual(['api.example.com', 'shop.example.net'])
    expect(matchesDestination(serviceRedirect.condition, 'https://v2.api.example.com/', 'main_frame')).toBe(true)
  })

  it('matches blocked destinations rather than third-party request initiators', () => {
    const [, blockRule] = build([
      target('target-a', 'registrable-domain', ['example.com']),
    ])
    expect(matchesDestination(blockRule.condition, 'https://cdn.other.net/app.js', 'script')).toBe(false)
    expect(matchesDestination(blockRule.condition, 'https://api.example.com/data', 'xmlhttprequest')).toBe(true)
    expect(blockRule.condition.initiatorDomains).toBeUndefined()
  })

  it('rejects missing or duplicate ownership assignments for eligible targets', () => {
    const missingAssignment: DnrOwnershipRegistry = {
      ...registry(),
      assignments: registry().assignments.slice(0, 1),
      managedRuleIds: [150_000],
    }
    expect(() => build([target()], [blockingRule('active')], missingAssignment))
      .toThrowError(expect.objectContaining({ code: 'invalid-ownership-registry' }))

    const duplicateId: DnrOwnershipRegistry = {
      ...registry(),
      assignments: [
        { targetId: 'target-a', role: 'main-frame-redirect', ruleId: 150_000 },
        { targetId: 'target-a', role: 'other-resource-block', ruleId: 150_000 },
      ],
      managedRuleIds: [150_000],
    }
    expect(() => build([target()], [blockingRule('active')], duplicateId))
      .toThrowError(expect.objectContaining({ code: 'invalid-ownership-registry' }))
  })

  it('rejects an ownership assignment for a target that is not present', () => {
    expect(() => build([target()], [], {
      ...registry(),
      assignments: [
        { targetId: 'other-target', role: 'main-frame-redirect', ruleId: 150_000 },
        { targetId: 'other-target', role: 'other-resource-block', ruleId: 150_001 },
      ],
    })).toThrowError(DnrRuleBuilderError)
  })
})
