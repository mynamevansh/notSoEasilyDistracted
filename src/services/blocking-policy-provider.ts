import { evaluateTargetUsageLimits } from '../engines/usage/usage-accounting-engine.ts'
import { resolveTargetForUrl } from '../engines/blocking/target-resolver.ts'
import { validateBlockingRule } from '../engines/blocking/blocking-rule-evaluator.ts'
import { localCalendarDate } from '../storage/usage-data-repository.ts'
import type { UsageDataRepositoryApi } from '../storage/usage-data-repository.ts'
import type { DnrOwnershipRegistryRepositoryApi } from '../storage/dnr-ownership-registry-repository.ts'
import type { TargetManagementServiceApi, TargetWithCategory } from './target-management-service.ts'
import type { BlockingEvaluationContext, BlockingRule } from '../types/blocking.ts'
import { validateDnrOwnershipRegistry } from '../types/dnr-synchronization.ts'
import type { BuildDnrRulesInput } from '../dnr/dnr-rule-builder.ts'

export interface BlockingPolicySnapshot extends BuildDnrRulesInput {
  /** Reevaluate at this local day boundary even if no user action occurs. */
  readonly nextEvaluationAtMs: number
}

export interface BlockingPolicyProviderApi {
  getSnapshot(nowMs?: number): Promise<BlockingPolicySnapshot>
}

type TargetReader = Pick<TargetManagementServiceApi, 'getTargets'>
type UsageReader = Pick<UsageDataRepositoryApi, 'getData'>
type OwnershipReader = Pick<DnrOwnershipRegistryRepositoryApi, 'load'>

function nextLocalMidnight(nowMs: number): number {
  const next = new Date(nowMs)
  next.setHours(24, 0, 0, 0)
  const boundary = next.getTime()
  if (!Number.isFinite(boundary) || boundary <= nowMs) {
    throw new Error('Could not determine the next local calendar-day boundary.')
  }
  return boundary
}

function ruleForTarget(
  target: TargetWithCategory['target'],
  source: BlockingRule['source'],
  code: string,
  message: string,
): BlockingRule {
  return validateBlockingRule({
    id: `${source}:${target.id}`,
    source,
    active: true,
    explanation: { code, message },
    matches: (context: Readonly<BlockingEvaluationContext>) => {
      const resolution = resolveTargetForUrl(`https://${context.target.hostname}/`, [target])
      return resolution.status === 'matched' && resolution.match.targetId === target.id
    },
  })
}

/** Rebuilds current blocking decisions from persisted target, usage, and ownership state. */
export class BlockingPolicyProvider implements BlockingPolicyProviderApi {
  private readonly targetReader: TargetReader
  private readonly usageReader: UsageReader
  private readonly ownershipReader: OwnershipReader
  private readonly now: () => number

  constructor(
    targetReader: TargetReader,
    usageReader: UsageReader,
    ownershipReader: OwnershipReader,
    now: () => number = () => Date.now(),
  ) {
    this.targetReader = targetReader
    this.usageReader = usageReader
    this.ownershipReader = ownershipReader
    this.now = now
  }

  async getSnapshot(nowMs = this.now()): Promise<BlockingPolicySnapshot> {
    if (!Number.isSafeInteger(nowMs) || nowMs < 0 || nowMs > 8_640_000_000_000_000) {
      throw new Error('Blocking policy evaluation time must be a valid non-negative timestamp.')
    }

    // getTargets waits for in-flight target mutations before exposing their committed state.
    const targetRows = await this.targetReader.getTargets()
    const usageData = await this.usageReader.getData()
    const ownershipRegistry = await this.ownershipReader.load()
    const targets = targetRows.map(({ target }) => target)
    const targetIds = targets.map(({ id }) => id)
    const validatedRegistry = validateDnrOwnershipRegistry(ownershipRegistry, targetIds)
    const categoryAssignments = targetRows
      .map(({ target, categoryId }) => ({ targetId: target.id, categoryId }))
      .sort((left, right) => left.targetId < right.targetId ? -1 : left.targetId > right.targetId ? 1 : 0)
    const today = localCalendarDate(nowMs)
    const blockingRules: BlockingRule[] = []

    for (const row of [...targetRows].sort((left, right) =>
      left.target.id < right.target.id ? -1 : left.target.id > right.target.id ? 1 : 0,
    )) {
      if (!row.target.isEnabled) continue

      // An enabled target is an explicit selected-site block. Its acquisition source
      // (manual or catalogue) does not alter the user's blocking intent.
      blockingRules.push(ruleForTarget(
        row.target,
        'manual-website',
        'selected-target',
        `${row.target.name} is selected for blocking.`,
      ))

      const limits = evaluateTargetUsageLimits(usageData, row.target.id, today)
      if (limits.daily?.status === 'exceeded') {
        blockingRules.push(ruleForTarget(
          row.target,
          'daily-usage-limit',
          'daily-usage-limit-exceeded',
          'The daily usage limit has been reached.',
        ))
      }
      if (limits.session?.status === 'exceeded') {
        blockingRules.push(ruleForTarget(
          row.target,
          'session-restriction',
          'session-limit-exceeded',
          'The session usage limit has been reached.',
        ))
      }
    }

    return {
      targets,
      categoryAssignments,
      blockingRules,
      now: nowMs,
      ownershipRegistry: validatedRegistry,
      nextEvaluationAtMs: nextLocalMidnight(nowMs),
    }
  }
}
