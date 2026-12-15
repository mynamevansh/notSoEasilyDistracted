import { normalizeDomain } from '../engines/blocking/index.ts'
import {
  validateBlockingTarget,
  type BlockingTarget,
} from '../types/blocking-target.ts'
import {
  DEFAULT_CATEGORY_DEFINITIONS,
  createDefaultCategories,
  type Category,
  type TargetManagementData,
  type TargetCategoryAssignment,
  type Website,
  type WebsiteManagementData,
  type WebsiteManagementErrorCode,
} from '../types/website-management.ts'
import { convertWebsiteManagementDataToTargetManagementData } from '../migrations/website-management-migration.ts'

export const WEBSITE_MANAGEMENT_STORAGE_KEY = 'websiteManagement' as const

export class WebsiteManagementRepositoryError extends Error {
  readonly code: WebsiteManagementErrorCode

  constructor(code: WebsiteManagementErrorCode, message: string) {
    super(message)
    this.name = 'WebsiteManagementRepositoryError'
    this.code = code
  }
}

function repositoryError(
  code: WebsiteManagementErrorCode,
  message: string,
): WebsiteManagementRepositoryError {
  return new WebsiteManagementRepositoryError(code, message)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value
}

function isTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function validateWebsite(value: unknown, index: number): Website {
  if (!isRecord(value)) {
    throw repositoryError(
      'invalid-storage-data',
      `Website at index ${index} must be an object.`,
    )
  }

  const { id, domain, hostname, categoryId, createdAt, updatedAt } = value
  const isEnabled = !('isEnabled' in value) ? true : value.isEnabled
  if (
    !isNonEmptyString(id) ||
    !isNonEmptyString(domain) ||
    !isNonEmptyString(hostname) ||
    (categoryId !== null && !isNonEmptyString(categoryId)) ||
    typeof isEnabled !== 'boolean' ||
    !isTimestamp(createdAt) ||
    !isTimestamp(updatedAt)
  ) {
    throw repositoryError(
      'invalid-storage-data',
      `Website at index ${index} has invalid required fields.`,
    )
  }

  const normalizedDomain = normalizeDomain(domain)
  const normalizedHostname = normalizeDomain(hostname)
  if (
    !normalizedDomain.valid ||
    !normalizedHostname.valid ||
    normalizedDomain.normalized.domain !== domain ||
    normalizedHostname.normalized.hostname !== hostname ||
    normalizedDomain.normalized.domain !== normalizedHostname.normalized.domain
  ) {
    throw repositoryError(
      'invalid-storage-data',
      `Website at index ${index} has a non-canonical domain or hostname.`,
    )
  }

  return { id, domain, hostname, categoryId, isEnabled, createdAt, updatedAt }
}

function hasLegacyWebsiteRecords(value: unknown): boolean {
  return (
    isRecord(value) &&
    Array.isArray(value.websites) &&
    value.websites.some(
      (website) => isRecord(website) && !('isEnabled' in website),
    )
  )
}

function validateCategory(value: unknown, index: number): Category {
  if (!isRecord(value)) {
    throw repositoryError(
      'invalid-storage-data',
      `Category at index ${index} must be an object.`,
    )
  }

  const { id, name, isDefault, createdAt, updatedAt } = value
  if (
    !isNonEmptyString(id) ||
    !isNonEmptyString(name) ||
    typeof isDefault !== 'boolean' ||
    !isTimestamp(createdAt) ||
    !isTimestamp(updatedAt)
  ) {
    throw repositoryError(
      'invalid-storage-data',
      `Category at index ${index} has invalid required fields.`,
    )
  }

  return { id, name, isDefault, createdAt, updatedAt }
}

function validateCategoryCollection(
  value: readonly unknown[],
): {
  categories: Category[]
  categoryIds: Set<string>
} {
  const categories: Category[] = []
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.prototype.hasOwnProperty.call(value, index)) {
      throw repositoryError(
        'invalid-storage-data',
        'Category array must not contain sparse entries.',
      )
    }
    categories.push(validateCategory(value[index], index))
  }

  const categoryIds = new Set<string>()
  const categoryNames = new Set<string>()
  const defaultCategoryIds = new Set<string>(
    DEFAULT_CATEGORY_DEFINITIONS.map((definition) => definition.id),
  )

  for (const category of categories) {
    const normalizedName = category.name.toLocaleLowerCase()
    if (categoryIds.has(category.id)) {
      throw repositoryError(
        'invalid-storage-data',
        `Duplicate category ID: ${category.id}.`,
      )
    }
    if (categoryNames.has(normalizedName)) {
      throw repositoryError(
        'invalid-storage-data',
        `Duplicate category name: ${category.name}.`,
      )
    }
    if (category.isDefault && !defaultCategoryIds.has(category.id)) {
      throw repositoryError(
        'invalid-storage-data',
        `Custom category ${category.id} cannot be marked as default.`,
      )
    }
    categoryIds.add(category.id)
    categoryNames.add(normalizedName)
  }

  for (const definition of DEFAULT_CATEGORY_DEFINITIONS) {
    const category = categories.find(
      (candidate) => candidate.id === definition.id,
    )
    if (
      !category ||
      category.name !== definition.name ||
      category.isDefault !== true
    ) {
      throw repositoryError(
        'invalid-storage-data',
        `Default category ${definition.id} is missing or has been modified.`,
      )
    }
  }

  return { categories, categoryIds }
}

export function validateWebsiteManagementData(
  value: unknown,
): WebsiteManagementData {
  if (!isRecord(value)) {
    throw repositoryError(
      'invalid-storage-data',
      'Website-management storage data must be an object.',
    )
  }

  if (value.version !== 1) {
    throw repositoryError(
      'unsupported-schema-version',
      `Website-management schema version ${String(value.version)} is not supported.`,
    )
  }

  if (!Array.isArray(value.websites) || !Array.isArray(value.categories)) {
    throw repositoryError(
      'invalid-storage-data',
      'Website-management storage data must contain websites and categories arrays.',
    )
  }

  const websites = value.websites.map(validateWebsite)
  const categoryValidation = validateCategoryCollection(value.categories)
  const categories = categoryValidation.categories
  const websiteIds = new Set<string>()
  const websiteDomains = new Set<string>()
  const categoryIds = categoryValidation.categoryIds

  for (const website of websites) {
    if (websiteIds.has(website.id)) {
      throw repositoryError(
        'invalid-storage-data',
        `Duplicate website ID: ${website.id}.`,
      )
    }
    if (websiteDomains.has(website.domain)) {
      throw repositoryError(
        'invalid-storage-data',
        `Duplicate website domain: ${website.domain}.`,
      )
    }
    websiteIds.add(website.id)
    websiteDomains.add(website.domain)
  }

  for (const website of websites) {
    if (website.categoryId !== null && !categoryIds.has(website.categoryId)) {
      throw repositoryError(
        'invalid-storage-data',
        `Website ${website.id} references a missing category.`,
      )
    }
  }

  return {
    version: 1,
    websites,
    categories,
  }
}

export function validateTargetManagementData(
  value: unknown,
): TargetManagementData {
  if (!isRecord(value)) {
    throw repositoryError(
      'invalid-storage-data',
      'Target-management storage data must be an object.',
    )
  }

  if (value.version !== 2) {
    throw repositoryError(
      'unsupported-schema-version',
      `Target-management schema version ${String(value.version)} is not supported.`,
    )
  }

  if (
    !Array.isArray(value.targets) ||
    !Array.isArray(value.categories) ||
    !Array.isArray(value.categoryAssignments)
  ) {
    throw repositoryError(
      'invalid-storage-data',
      'Target-management storage data must contain targets, categories and categoryAssignments arrays.',
    )
  }

  const targets: BlockingTarget[] = []
  for (let index = 0; index < value.targets.length; index += 1) {
    if (!Object.prototype.hasOwnProperty.call(value.targets, index)) {
      throw repositoryError(
        'invalid-storage-data',
        'Target-management targets must not contain sparse entries.',
      )
    }
    try {
      const target = validateBlockingTarget(value.targets[index])
      targets.push({
        ...target,
        domains: [...target.domains],
      })
    } catch {
      throw repositoryError(
        'invalid-storage-data',
        `Target at index ${index} is invalid.`,
      )
    }
  }

  for (let index = 0; index < value.categoryAssignments.length; index += 1) {
    if (
      !Object.prototype.hasOwnProperty.call(value.categoryAssignments, index)
    ) {
      throw repositoryError(
        'invalid-storage-data',
        'Target-management categoryAssignments must not contain sparse entries.',
      )
    }
  }

  const categoryValidation = validateCategoryCollection(value.categories)
  const categories = categoryValidation.categories

  const targetIds = new Set<string>()
  for (const target of targets) {
    if (targetIds.has(target.id)) {
      throw repositoryError(
        'invalid-storage-data',
        `Duplicate target ID: ${target.id}.`,
      )
    }
    targetIds.add(target.id)
  }

  const categoryIds = categoryValidation.categoryIds

  const assignmentTargetIds = new Set<string>()
  const categoryAssignments: TargetCategoryAssignment[] =
    value.categoryAssignments.map((assignment, index) => {
      if (
        !isRecord(assignment) ||
        Object.keys(assignment).length !== 2 ||
        !Object.prototype.hasOwnProperty.call(assignment, 'targetId') ||
        !Object.prototype.hasOwnProperty.call(assignment, 'categoryId')
      ) {
        throw repositoryError(
          'invalid-storage-data',
          `Category assignment at index ${index} is malformed.`,
        )
      }
      if (!isNonEmptyString(assignment.targetId)) {
        throw repositoryError(
          'invalid-storage-data',
          `Category assignment at index ${index} has an invalid targetId.`,
        )
      }
      if (
        assignment.categoryId !== null &&
        !isNonEmptyString(assignment.categoryId)
      ) {
        throw repositoryError(
          'invalid-storage-data',
          `Category assignment at index ${index} has an invalid categoryId.`,
        )
      }
      if (assignmentTargetIds.has(assignment.targetId)) {
        throw repositoryError(
          'invalid-storage-data',
          `Duplicate target category assignment: ${assignment.targetId}.`,
        )
      }
      if (!targetIds.has(assignment.targetId)) {
        throw repositoryError(
          'invalid-storage-data',
          `Category assignment references unknown target ${assignment.targetId}.`,
        )
      }
      if (
        assignment.categoryId !== null &&
        !categoryIds.has(assignment.categoryId)
      ) {
        throw repositoryError(
          'invalid-storage-data',
          `Category assignment references unknown category ${assignment.categoryId}.`,
        )
      }

      assignmentTargetIds.add(assignment.targetId)
      return {
        targetId: assignment.targetId,
        categoryId: assignment.categoryId,
      }
    })

  for (const targetId of targetIds) {
    if (!assignmentTargetIds.has(targetId)) {
      throw repositoryError(
        'invalid-storage-data',
        `Target ${targetId} is missing a category assignment.`,
      )
    }
  }
  for (const assignmentTargetId of assignmentTargetIds) {
    if (!targetIds.has(assignmentTargetId)) {
      throw repositoryError(
        'invalid-storage-data',
        `Category assignment references unknown target ${assignmentTargetId}.`,
      )
    }
  }

  return {
    version: 2,
    targets,
    categories,
    categoryAssignments,
  }
}

export type WebsiteStorageData =
  | WebsiteManagementData
  | TargetManagementData

export function validateWebsiteStorageData(
  value: unknown,
): WebsiteStorageData {
  if (!isRecord(value)) {
    throw repositoryError(
      'invalid-storage-data',
      'Website storage data must be an object.',
    )
  }

  if (value.version === 1) {
    return validateWebsiteManagementData(value)
  }
  if (value.version === 2) {
    return validateTargetManagementData(value)
  }

  throw repositoryError(
    'unsupported-schema-version',
    `Website storage schema version ${String(value.version)} is not supported.`,
  )
}

export interface WebsiteManagementRepositoryApi {
  initialize(): Promise<WebsiteStorageData>
  getData(): Promise<WebsiteStorageData>
  saveData(data: WebsiteStorageData): Promise<void>
}

export class WebsiteManagementRepository
  implements WebsiteManagementRepositoryApi
{
  private initializationPromise: Promise<WebsiteStorageData> | undefined

  // This queue serializes repository operations on this instance only, not separate instances.
  private operationQueue: Promise<void> = Promise.resolve()

  private getStorageArea(): chrome.storage.LocalStorageArea {
    if (
      typeof globalThis.chrome === 'undefined' ||
      !globalThis.chrome.storage ||
      !globalThis.chrome.storage.local
    ) {
      throw repositoryError(
        'storage-unavailable',
        'Chrome local storage is unavailable.',
      )
    }

    return globalThis.chrome.storage.local
  }

  private async readStoredValue(): Promise<unknown> {
    const storage = this.getStorageArea()
    try {
      const result = await storage.get(WEBSITE_MANAGEMENT_STORAGE_KEY)
      return result[WEBSITE_MANAGEMENT_STORAGE_KEY]
    } catch (error) {
      throw repositoryError(
        'storage-read-failure',
        `Failed to read website-management storage: ${getErrorMessage(error)}`,
      )
    }
  }

  private enqueueOperation<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.operationQueue.then(operation)
    this.operationQueue = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  // This lock coordinates calls on this instance only, not separate contexts or instances.
  initialize(): Promise<WebsiteStorageData> {
    if (this.initializationPromise) {
      return this.initializationPromise
    }

    const initializationPromise = this.enqueueOperation(() =>
      this.initializeOnce(),
    )
    this.initializationPromise = initializationPromise
    void initializationPromise.then(
      () => {
        if (this.initializationPromise === initializationPromise) {
          this.initializationPromise = undefined
        }
      },
      () => {
        if (this.initializationPromise === initializationPromise) {
          this.initializationPromise = undefined
        }
      },
    )
    return initializationPromise
  }

  private async initializeOnce(): Promise<WebsiteStorageData> {
    const storedValue = await this.readStoredValue()
    if (storedValue !== undefined) {
      if (!isRecord(storedValue)) {
        throw repositoryError(
          'invalid-storage-data',
          'Website storage data must be an object.',
        )
      }

      if (storedValue.version === 2) {
        return validateTargetManagementData(storedValue)
      }

      if (storedValue.version === 1) {
        const validatedV1 = validateWebsiteManagementData(storedValue)
        let convertedV2: TargetManagementData
        try {
          convertedV2 =
            convertWebsiteManagementDataToTargetManagementData(validatedV1)
        } catch {
          throw repositoryError(
            'invalid-storage-data',
            'V1 website storage could not be converted to valid V2 target storage.',
          )
        }

        const validatedV2 = validateTargetManagementData(convertedV2)
        const storage = this.getStorageArea()
        try {
          await storage.set({
            [WEBSITE_MANAGEMENT_STORAGE_KEY]: validatedV2,
          })
        } catch (error) {
          throw repositoryError(
            'storage-write-failure',
            `Failed to write V2 target-management storage: ${getErrorMessage(error)}`,
          )
        }
        return validatedV2
      }

      throw repositoryError(
        'unsupported-schema-version',
        `Website storage schema version ${String(storedValue.version)} is not supported.`,
      )
    }

    const initialData: WebsiteManagementData = {
      version: 1,
      websites: [],
      categories: createDefaultCategories(),
    }
    await this.saveDataInternal(initialData)
    return initialData
  }

  async getData(): Promise<WebsiteStorageData> {
    return this.enqueueOperation(async () => {
      const storedValue = await this.readStoredValue()
      if (storedValue === undefined) {
        throw repositoryError(
          'invalid-storage-data',
          'Website-management storage has not been initialized.',
        )
      }

      const data = validateWebsiteStorageData(storedValue)
      if (data.version === 1 && hasLegacyWebsiteRecords(storedValue)) {
        await this.saveDataInternal(data)
      }
      return data
    })
  }

  async saveData(data: WebsiteStorageData): Promise<void> {
    return this.enqueueOperation(() => this.saveDataInternal(data))
  }

  private async saveDataInternal(data: WebsiteStorageData): Promise<void> {
    const validatedData = validateWebsiteStorageData(data)
    const storage = this.getStorageArea()
    try {
      await storage.set({
        [WEBSITE_MANAGEMENT_STORAGE_KEY]: validatedData,
      })
    } catch (error) {
      throw repositoryError(
        'storage-write-failure',
        `Failed to write website-management storage: ${getErrorMessage(error)}`,
      )
    }
  }
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
