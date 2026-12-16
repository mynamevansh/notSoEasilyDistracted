import { normalizeDomain } from '../engines/blocking/index.ts'
import type {
  TargetManagementServiceApi,
  TargetWithCategory,
} from './target-management-service.ts'
import type {
  Website,
  WebsiteManagementErrorCode,
} from '../types/website-management.ts'

export interface WebsiteManagementCompatibilityAdapterApi {
  getWebsites(): Promise<Website[]>
  getWebsiteById(websiteId: string): Promise<Website>
  addWebsite(input: { domain: string; categoryId?: string | null }): Promise<Website>
  updateWebsite(
    websiteId: string,
    updates: { domain?: string; categoryId?: string | null },
  ): Promise<Website>
  setWebsiteEnabled(websiteId: string, isEnabled: boolean): Promise<Website>
  removeWebsite(websiteId: string): Promise<void>
  assignCategory(websiteId: string, categoryId: string | null): Promise<Website>
}

export class WebsiteManagementCompatibilityError extends Error {
  readonly code: WebsiteManagementErrorCode | 'unsupported-message'

  constructor(
    code: WebsiteManagementErrorCode | 'unsupported-message',
    message: string,
  ) {
    super(message)
    this.name = 'WebsiteManagementCompatibilityError'
    this.code = code
  }
}

function compatibilityError(
  code: WebsiteManagementCompatibilityError['code'],
  message: string,
): WebsiteManagementCompatibilityError {
  return new WebsiteManagementCompatibilityError(code, message)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export class WebsiteManagementCompatibilityAdapter
  implements WebsiteManagementCompatibilityAdapterApi
{
  private readonly service: TargetManagementServiceApi

  constructor(service: TargetManagementServiceApi) {
    this.service = service
  }

  async getWebsites(): Promise<Website[]> {
    const targets = await this.callV2(() => this.service.getTargets())
    return targets.map(({ target, categoryId }) =>
      this.toWebsite(target, categoryId),
    )
  }

  async getWebsiteById(websiteId: string): Promise<Website> {
    const { target, categoryId } = await this.getCompatibleTarget(websiteId)
    return this.toWebsite(target, categoryId)
  }

  async addWebsite(input: { domain: string; categoryId?: string | null }): Promise<Website> {
    if (!isRecord(input)) {
      throw compatibilityError('invalid-website', 'Website input must be a non-null object.')
    }
    const normalized = this.normalizeWebsiteDomain(input?.domain)
    const { target, categoryId } = await this.callV2(() => this.service.addTarget(
      {
        domains: [normalized.domain],
        scope: 'registrable-domain',
        name: normalized.domain,
        categoryId: input.categoryId === undefined
          ? 'default-other'
          : input.categoryId,
        source: 'manual',
      },
      { legacyWebsiteHostname: normalized.hostname },
    ))
    return this.toWebsite(target, categoryId)
  }

  async updateWebsite(
    websiteId: string,
    updates: { domain?: string; categoryId?: string | null },
  ): Promise<Website> {
    if (!isRecord(updates)) {
      throw compatibilityError('invalid-website', 'Website updates must be a non-null object.')
    }
    const current = await this.getCompatibleTarget(websiteId)
    const normalized = updates.domain === undefined
      ? undefined
      : this.normalizeWebsiteDomain(updates.domain)
    const input = {
      ...(normalized === undefined
        ? {}
        : {
            domains: [normalized.domain],
            name: normalized.domain,
          }),
      ...(updates.categoryId === undefined
        ? {}
        : { categoryId: updates.categoryId }),
    }
    const { target, categoryId } = await this.callV2(() => this.service.updateTarget(
      websiteId,
      input,
      normalized === undefined
        ? { legacyWebsiteHostname: current.target.legacyWebsiteHostname }
        : { legacyWebsiteHostname: normalized.hostname },
    ))
    return this.toWebsite(target, categoryId)
  }

  async setWebsiteEnabled(websiteId: string, isEnabled: boolean): Promise<Website> {
    const current = await this.getCompatibleTarget(websiteId)
    if (typeof isEnabled !== 'boolean') {
      throw compatibilityError('invalid-website', 'Website enabled state must be a boolean.')
    }
    if (current.target.isEnabled === isEnabled) {
      return this.toWebsite(current.target, current.categoryId)
    }
    const { target, categoryId } = await this.callV2(() => this.service.setTargetEnabled(
      websiteId,
      isEnabled,
      { legacyWebsiteHostname: current.target.legacyWebsiteHostname },
    ))
    return this.toWebsite(target, categoryId)
  }

  async removeWebsite(websiteId: string): Promise<void> {
    await this.getCompatibleTarget(websiteId)
    await this.callV2(() => this.service.permanentlyDeleteTarget(websiteId))
  }

  async assignCategory(
    websiteId: string,
    categoryId: string | null,
  ): Promise<Website> {
    return this.updateWebsite(websiteId, { categoryId })
  }

  private async getCompatibleTarget(websiteId: string) {
    if (typeof websiteId !== 'string' || websiteId.length === 0 || websiteId.trim() !== websiteId) {
      throw compatibilityError('website-not-found', 'Website ID must be a non-empty string.')
    }
    const result = await this.callV2(() => this.service.getTargetById(websiteId))
    this.assertCompatible(result.target)
    return result
  }

  private toWebsite(
    target: TargetWithCategory['target'],
    categoryId: string | null,
  ): Website {
    this.assertCompatible(target)
    const domain = target.domains[0]
    const hostname = target.legacyWebsiteHostname
    if (domain === undefined || hostname === undefined) {
      throw compatibilityError(
        'unsupported-message',
        `Target ${target.id} cannot be represented faithfully as a V1 website.`,
      )
    }
    return {
      id: target.id,
      domain,
      hostname,
      categoryId,
      isEnabled: target.isEnabled,
      createdAt: target.createdAt,
      updatedAt: target.updatedAt,
    }
  }

  private assertCompatible(target: TargetWithCategory['target']): void {
    const normalizedHostname = target.legacyWebsiteHostname === undefined
      ? undefined
      : normalizeDomain(target.legacyWebsiteHostname)
    if (
      target.scope !== 'registrable-domain' ||
      target.domains.length !== 1 ||
      target.source !== 'manual' ||
      !normalizedHostname?.valid ||
      normalizedHostname.normalized.hostname !== target.legacyWebsiteHostname ||
      normalizedHostname.normalized.domain !== target.domains[0]
    ) {
      throw compatibilityError(
        'unsupported-message',
        `Target ${target.id} cannot be represented faithfully as a V1 website.`,
      )
    }
  }

  private normalizeWebsiteDomain(input: unknown): {
    domain: string
    hostname: string
  } {
    const result = normalizeDomain(input)
    if (!result.valid) {
      throw compatibilityError('invalid-website', result.error.message)
    }
    return result.normalized
  }

  private async callV2<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation()
    } catch (error) {
      if (error instanceof WebsiteManagementCompatibilityError) {
        throw error
      }

      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        typeof error.code === 'string'
      ) {
        const code = error.code
        const message = error instanceof Error ? error.message : String(error)
        const legacyErrorCodes: Record<string, WebsiteManagementCompatibilityError['code']> = {
          'target-not-found': 'website-not-found',
          'invalid-target-id': 'website-not-found',
          'invalid-target': 'invalid-website',
          'duplicate-target': 'duplicate-website',
          'legacy-website-duplicate': 'duplicate-website',
          'legacy-website-incompatible': 'unsupported-message',
          'invalid-category-id': 'invalid-category',
          'invalid-registry': 'invalid-storage-data',
        }
        const legacyCode = legacyErrorCodes[code]
        if (legacyCode !== undefined) {
          throw compatibilityError(legacyCode, message)
        }
      }

      throw error
    }
  }
}
