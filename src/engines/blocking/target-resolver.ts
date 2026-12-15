import {
  BlockingTargetValidationError,
  validateBlockingTarget,
} from '../../types/blocking-target.ts'
import type {
  BlockingTarget,
  BlockingTargetScope,
} from '../../types/blocking-target.ts'
import { normalizeDomain } from './domain-normalizer.ts'

export interface InvalidTargetDiagnostic {
  readonly targetIndex: number
  readonly targetId?: string
  readonly code: string
  readonly message: string
}

export interface TargetMatchExplanation {
  readonly targetId: string
  readonly scope: BlockingTargetScope
  readonly matchedDomain: string
  readonly matchKind: 'exact-hostname' | 'subtree'
  readonly specificity: {
    readonly hostnameLabelCount: number
    readonly exactOnly: boolean
  }
}

interface ResolutionDetails {
  readonly hostname: string
  readonly invalidTargets: readonly InvalidTargetDiagnostic[]
}

export type TargetResolution =
  | (ResolutionDetails & {
      readonly status: 'matched'
      readonly match: TargetMatchExplanation
    })
  | (ResolutionDetails & { readonly status: 'unmatched' })
  | (ResolutionDetails & {
      readonly status: 'conflict'
      readonly candidates: readonly TargetMatchExplanation[]
    })
  | {
      readonly status: 'invalid-url'
      readonly code: string
      readonly message: string
      readonly invalidTargets: readonly InvalidTargetDiagnostic[]
    }

interface ValidTarget {
  readonly target: BlockingTarget
  readonly domains: readonly string[]
}

interface Candidate extends TargetMatchExplanation {
  readonly score: readonly [number, number]
}

interface MatchingPattern {
  readonly domain: string
  readonly scope: BlockingTargetScope
  readonly hostnameLabelCount: number
  readonly exactOnly: boolean
}

export interface EqualSpecificityPatternOverlap {
  readonly leftDomain: string
  readonly rightDomain: string
  readonly hostnameLabelCount: number
  readonly exactOnly: boolean
}

function getTargetId(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined
  }

  try {
    const id = (value as Record<string, unknown>).id
    return typeof id === 'string' ? id : undefined
  } catch {
    return undefined
  }
}

function validateTargets(
  rawTargets: readonly unknown[],
): { validTargets: ValidTarget[]; invalidTargets: InvalidTargetDiagnostic[] } {
  const validTargets: ValidTarget[] = []
  const invalidTargets: InvalidTargetDiagnostic[] = []

  rawTargets.forEach((rawTarget, targetIndex) => {
    const targetId = getTargetId(rawTarget)

    try {
      const target = validateBlockingTarget(rawTarget)
      const domains = target.domains.map((domain) => {
        const normalized = normalizeDomain(domain)
        if (!normalized.valid) {
          throw new Error(normalized.error.message)
        }

        return target.scope === 'registrable-domain'
          ? normalized.normalized.domain
          : normalized.normalized.hostname
      })

      if (new Set(domains).size !== domains.length) {
        throw new Error('Target domains contain duplicates after normalization.')
      }

      validTargets.push({ target, domains })
    } catch (error) {
      invalidTargets.push({
        targetIndex,
        ...(targetId === undefined ? {} : { targetId }),
        code:
          error instanceof BlockingTargetValidationError
            ? error.code
            : 'invalid-domain',
        message:
          error instanceof Error
            ? error.message
            : 'Target could not be validated.',
      })
    }
  })

  return { validTargets, invalidTargets }
}

function domainMatches(
  hostname: string,
  domain: string,
  scope: BlockingTargetScope,
): boolean {
  if (scope === 'hostname') {
    return hostname === domain
  }

  return hostname === domain || hostname.endsWith(`.${domain}`)
}

function patternsFor(target: BlockingTarget, domains: readonly string[]): MatchingPattern[] {
  return domains.map((domain) => ({
    domain,
    scope: target.scope,
    hostnameLabelCount: domain.split('.').length,
    exactOnly: target.scope === 'hostname',
  }))
}

export function getTargetMatchPatterns(rawTarget: unknown): string[] {
  const { validTargets, invalidTargets } = validateTargets([rawTarget])
  if (validTargets.length !== 1) {
    throw new Error(invalidTargets[0]?.message ?? 'Target could not be validated.')
  }

  const { target, domains } = validTargets[0]
  return patternsFor(target, domains).map(({ domain, scope }) => {
    const host = scope === 'hostname' ? domain : `*.${domain}`
    return `*://${host}/*`
  })
}

function comparePatternSpecificity(left: MatchingPattern, right: MatchingPattern): number {
  return (
    left.hostnameLabelCount - right.hostnameLabelCount ||
    Number(left.exactOnly) - Number(right.exactOnly)
  )
}

function patternsOverlap(left: MatchingPattern, right: MatchingPattern): boolean {
  if (left.exactOnly && right.exactOnly) {
    return left.domain === right.domain
  }
  if (left.exactOnly) {
    return domainMatches(left.domain, right.domain, right.scope)
  }
  if (right.exactOnly) {
    return domainMatches(right.domain, left.domain, left.scope)
  }
  return domainMatches(left.domain, right.domain, right.scope) ||
    domainMatches(right.domain, left.domain, left.scope)
}

/**
 * Returns matching-pattern intersections whose specificity ties. Enabled state
 * is intentionally left to the caller so the same pure pattern rules can be
 * used when evaluating a proposed mutation.
 */
export function findEqualSpecificityPatternOverlaps(
  leftTarget: unknown,
  rightTarget: unknown,
): EqualSpecificityPatternOverlap[] {
  const { validTargets } = validateTargets([leftTarget, rightTarget])
  if (validTargets.length !== 2) {
    return []
  }

  const leftPatterns = patternsFor(validTargets[0].target, validTargets[0].domains)
  const rightPatterns = patternsFor(validTargets[1].target, validTargets[1].domains)
  const overlaps: EqualSpecificityPatternOverlap[] = []

  for (const left of leftPatterns) {
    for (const right of rightPatterns) {
      if (
        comparePatternSpecificity(left, right) === 0 &&
        patternsOverlap(left, right)
      ) {
        overlaps.push({
          leftDomain: left.domain,
          rightDomain: right.domain,
          hostnameLabelCount: left.hostnameLabelCount,
          exactOnly: left.exactOnly,
        })
      }
    }
  }

  return overlaps
}

function compareSpecificity(left: Candidate, right: Candidate): number {
  return (
    left.score[0] - right.score[0] ||
    left.score[1] - right.score[1]
  )
}

/** Resolves a committed HTTP(S) URL against raw target records without mutating them. */
export function resolveTargetForUrl(
  committedUrl: unknown,
  rawTargets: readonly unknown[],
): TargetResolution {
  const { validTargets, invalidTargets } = Array.isArray(rawTargets)
    ? validateTargets(rawTargets)
    : {
        validTargets: [],
        invalidTargets: [{
          targetIndex: -1,
          code: 'invalid-target-list',
          message: 'Targets must be supplied as an array.',
        }],
      }

  if (typeof committedUrl !== 'string') {
    return {
      status: 'invalid-url',
      code: 'invalid-url',
      message: 'A committed URL must be a valid HTTP(S) URL.',
      invalidTargets,
    }
  }

  let parsedUrl: URL
  try {
    parsedUrl = new URL(committedUrl)
  } catch {
    return {
      status: 'invalid-url',
      code: 'invalid-url',
      message: 'The committed URL is not valid.',
      invalidTargets,
    }
  }

  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return {
      status: 'invalid-url',
      code: 'unsupported-protocol',
      message: 'Only HTTP and HTTPS URLs can be resolved.',
      invalidTargets,
    }
  }

  if (parsedUrl.username.length > 0 || parsedUrl.password.length > 0) {
    return {
      status: 'invalid-url',
      code: 'url-credentials-not-allowed',
      message: 'URLs containing usernames or passwords are not allowed.',
      invalidTargets,
    }
  }

  const normalizedUrl = normalizeDomain(committedUrl)
  if (!normalizedUrl.valid) {
    return {
      status: 'invalid-url',
      code: normalizedUrl.error.code,
      message: normalizedUrl.error.message,
      invalidTargets,
    }
  }

  const hostname = normalizedUrl.normalized.hostname
  const candidates: Candidate[] = []

  for (const { target, domains } of validTargets) {
    if (!target.isEnabled) {
      continue
    }

    let strongest: Candidate | undefined
    for (const domain of domains) {
      if (!domainMatches(hostname, domain, target.scope)) {
        continue
      }

      const pattern = patternsFor(target, [domain])[0]
      const exactOnly = pattern.exactOnly
      const candidate: Candidate = {
        targetId: target.id,
        scope: target.scope,
        matchedDomain: domain,
        matchKind: exactOnly
          ? 'exact-hostname'
          : hostname === domain
            ? 'exact-hostname'
            : 'subtree',
        specificity: {
          hostnameLabelCount: pattern.hostnameLabelCount,
          exactOnly,
        },
        score: [pattern.hostnameLabelCount, exactOnly ? 1 : 0],
      }

      if (!strongest || compareSpecificity(candidate, strongest) > 0) {
        strongest = candidate
      }
    }

    if (strongest) {
      candidates.push(strongest)
    }
  }

  if (candidates.length === 0) {
    return { status: 'unmatched', hostname, invalidTargets }
  }

  const highest = candidates.reduce((best, candidate) =>
    compareSpecificity(candidate, best) > 0 ? candidate : best,
  )
  const winners = candidates
    .filter((candidate) => compareSpecificity(candidate, highest) === 0)
    .map((candidate): TargetMatchExplanation => ({
      targetId: candidate.targetId,
      scope: candidate.scope,
      matchedDomain: candidate.matchedDomain,
      matchKind: candidate.matchKind,
      specificity: candidate.specificity,
    }))

  if (winners.length > 1) {
    return { status: 'conflict', hostname, candidates: winners, invalidTargets }
  }

  return { status: 'matched', hostname, match: winners[0], invalidTargets }
}
