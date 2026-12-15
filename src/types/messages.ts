import type {
  AddWebsiteInput,
  UpdateWebsiteInput,
} from '../services/website-service.ts'
import type {
  AddTargetInput,
  TargetManagementServiceErrorCode,
  TargetWithCategory,
  UpdateTargetInput,
} from '../services/target-management-service.ts'
import type { DnrOwnershipRegistryErrorCode } from './dnr-synchronization.ts'
import type {
  Website,
  WebsiteManagementErrorCode,
} from './website-management.ts'

export const PING_MESSAGE = 'PING' as const
export const WEBSITE_MANAGEMENT_MESSAGE = 'WEBSITE_MANAGEMENT' as const
export const WEBSITE_MANAGEMENT_RESPONSE = 'WEBSITE_MANAGEMENT_RESPONSE' as const
export const WEBSITE_MANAGEMENT_ERROR = 'WEBSITE_MANAGEMENT_ERROR' as const
export const SET_WEBSITE_ENABLED = 'SET_WEBSITE_ENABLED' as const
export const TARGET_MANAGEMENT_MESSAGE = 'TARGET_MANAGEMENT' as const
export const TARGET_MANAGEMENT_RESPONSE = 'TARGET_MANAGEMENT_RESPONSE' as const
export const TARGET_MANAGEMENT_ERROR = 'TARGET_MANAGEMENT_ERROR' as const

export interface PingMessage {
  type: typeof PING_MESSAGE
}

export interface SetWebsiteEnabledRequest {
  type: typeof WEBSITE_MANAGEMENT_MESSAGE
  operation: typeof SET_WEBSITE_ENABLED
  websiteId: string
  isEnabled: boolean
}

export type WebsiteManagementRequest =
  | {
      type: typeof WEBSITE_MANAGEMENT_MESSAGE
      operation: 'GET_WEBSITES'
    }
  | {
      type: typeof WEBSITE_MANAGEMENT_MESSAGE
      operation: 'GET_WEBSITE_BY_ID'
      websiteId: string
    }
  | {
      type: typeof WEBSITE_MANAGEMENT_MESSAGE
      operation: 'ADD_WEBSITE'
      input: AddWebsiteInput
    }
  | {
      type: typeof WEBSITE_MANAGEMENT_MESSAGE
      operation: 'UPDATE_WEBSITE'
      websiteId: string
      updates: UpdateWebsiteInput
    }
  | {
      type: typeof WEBSITE_MANAGEMENT_MESSAGE
      operation: 'REMOVE_WEBSITE'
      websiteId: string
    }
  | {
      type: typeof WEBSITE_MANAGEMENT_MESSAGE
      operation: 'ASSIGN_CATEGORY'
      websiteId: string
      categoryId: string | null
    }
  | SetWebsiteEnabledRequest

export type WebsiteManagementOperation = WebsiteManagementRequest['operation']

export type TargetManagementRequest =
  | { type: typeof TARGET_MANAGEMENT_MESSAGE; operation: 'GET_TARGETS' }
  | { type: typeof TARGET_MANAGEMENT_MESSAGE; operation: 'GET_TARGET_BY_ID'; targetId: string }
  | { type: typeof TARGET_MANAGEMENT_MESSAGE; operation: 'ADD_TARGET'; input: AddTargetInput }
  | { type: typeof TARGET_MANAGEMENT_MESSAGE; operation: 'UPDATE_TARGET'; targetId: string; input: UpdateTargetInput }
  | { type: typeof TARGET_MANAGEMENT_MESSAGE; operation: 'SET_TARGET_ENABLED'; targetId: string; isEnabled: boolean }
  | { type: typeof TARGET_MANAGEMENT_MESSAGE; operation: 'REMOVE_TARGET'; targetId: string }
  | { type: typeof TARGET_MANAGEMENT_MESSAGE; operation: 'ASSIGN_CATEGORY'; targetId: string; categoryId: string | null }
  | { type: typeof TARGET_MANAGEMENT_MESSAGE; operation: 'RETRY_BACKGROUND_SYNCHRONIZATION' }

export type TargetManagementOperation = TargetManagementRequest['operation']

export interface MutationSynchronizationStatus {
  mutationCommitted: true
  synchronization: 'completed' | 'failed'
  retry: 'none' | 'synchronize-only'
  pendingStatePersisted: boolean
  pending: {
    policy: boolean
    tabInventory: boolean
  }
}

export type TargetManagementSuccessResponse =
  | { ok: true; type: typeof TARGET_MANAGEMENT_RESPONSE; operation: 'GET_TARGETS'; data: TargetWithCategory[] }
  | ({
      ok: true
      type: typeof TARGET_MANAGEMENT_RESPONSE
      operation: Exclude<TargetManagementOperation, 'GET_TARGETS' | 'RETRY_BACKGROUND_SYNCHRONIZATION'>
      data: TargetWithCategory
    } & Partial<MutationSynchronizationStatus>)
  | {
      ok: true
      type: typeof TARGET_MANAGEMENT_RESPONSE
      operation: 'RETRY_BACKGROUND_SYNCHRONIZATION'
      data: Omit<MutationSynchronizationStatus, 'mutationCommitted'> & { mutationCommitted: false }
    }

export type TargetManagementResponseErrorCode =
  | TargetManagementServiceErrorCode
  | DnrOwnershipRegistryErrorCode
  | 'invalid-message'
  | 'unsupported-message'
  | 'internal-error'

export interface TargetManagementErrorResponse {
  ok: false
  type: typeof TARGET_MANAGEMENT_ERROR
  error: { code: TargetManagementResponseErrorCode; message: string }
}

export type TargetManagementResponse =
  | TargetManagementSuccessResponse
  | TargetManagementErrorResponse

export interface GetWebsitesResponse {
  ok: true
  type: typeof WEBSITE_MANAGEMENT_RESPONSE
  operation: 'GET_WEBSITES'
  data: Website[]
}

export interface GetWebsiteByIdResponse {
  ok: true
  type: typeof WEBSITE_MANAGEMENT_RESPONSE
  operation: 'GET_WEBSITE_BY_ID'
  data: Website
}

export interface AddWebsiteResponse {
  ok: true
  type: typeof WEBSITE_MANAGEMENT_RESPONSE
  operation: 'ADD_WEBSITE'
  data: Website
  mutationCommitted?: true
  synchronization?: 'completed' | 'failed'
  retry?: 'none' | 'synchronize-only'
  pending?: { policy: boolean; tabInventory: boolean }
  pendingStatePersisted?: boolean
}

export interface UpdateWebsiteResponse {
  ok: true
  type: typeof WEBSITE_MANAGEMENT_RESPONSE
  operation: 'UPDATE_WEBSITE'
  data: Website
  mutationCommitted?: true
  synchronization?: 'completed' | 'failed'
  retry?: 'none' | 'synchronize-only'
  pending?: { policy: boolean; tabInventory: boolean }
  pendingStatePersisted?: boolean
}

export interface RemoveWebsiteResponse {
  ok: true
  type: typeof WEBSITE_MANAGEMENT_RESPONSE
  operation: 'REMOVE_WEBSITE'
  data: null
  mutationCommitted?: true
  synchronization?: 'completed' | 'failed'
  retry?: 'none' | 'synchronize-only'
  pending?: { policy: boolean; tabInventory: boolean }
  pendingStatePersisted?: boolean
}

export interface AssignCategoryResponse {
  ok: true
  type: typeof WEBSITE_MANAGEMENT_RESPONSE
  operation: 'ASSIGN_CATEGORY'
  data: Website
  mutationCommitted?: true
  synchronization?: 'completed' | 'failed'
  retry?: 'none' | 'synchronize-only'
  pending?: { policy: boolean; tabInventory: boolean }
  pendingStatePersisted?: boolean
}

export interface SetWebsiteEnabledResponse {
  ok: true
  type: typeof WEBSITE_MANAGEMENT_RESPONSE
  operation: typeof SET_WEBSITE_ENABLED
  data: Website
  mutationCommitted?: true
  synchronization?: 'completed' | 'failed'
  retry?: 'none' | 'synchronize-only'
  pending?: { policy: boolean; tabInventory: boolean }
  pendingStatePersisted?: boolean
}

export type WebsiteManagementSuccessResponse =
  | GetWebsitesResponse
  | GetWebsiteByIdResponse
  | AddWebsiteResponse
  | UpdateWebsiteResponse
  | RemoveWebsiteResponse
  | AssignCategoryResponse
  | SetWebsiteEnabledResponse

export type WebsiteManagementTransportErrorCode =
  | 'invalid-message'
  | 'unsupported-message'
  | 'internal-error'

export type WebsiteManagementResponseErrorCode =
  | WebsiteManagementErrorCode
  | WebsiteManagementTransportErrorCode

export interface WebsiteManagementErrorResponse {
  ok: false
  type: typeof WEBSITE_MANAGEMENT_ERROR
  error: {
    code: WebsiteManagementResponseErrorCode
    message: string
  }
}

export type WebsiteManagementResponse =
  | WebsiteManagementSuccessResponse
  | WebsiteManagementErrorResponse

export type ExtensionMessage = PingMessage | WebsiteManagementRequest | TargetManagementRequest

export interface PongResponse {
  ok: true
  type: 'PONG'
}

export interface ErrorResponse {
  ok: false
  type: 'ERROR'
  error: string
}

export type ExtensionResponse = PongResponse | ErrorResponse

export type ExtensionMessageResponse =
  | ExtensionResponse
  | WebsiteManagementResponse
  | TargetManagementResponse

export function isTargetManagementRequest(
  message: unknown,
): message is TargetManagementRequest {
  if (!isRecord(message) || message.type !== TARGET_MANAGEMENT_MESSAGE) {
    return false
  }

  switch (message.operation) {
    case 'GET_TARGETS':
      return true
    case 'GET_TARGET_BY_ID':
    case 'REMOVE_TARGET':
      return isNonEmptyString(message.targetId)
    case 'ADD_TARGET':
      return isAddTargetInput(message.input)
    case 'UPDATE_TARGET':
      return isNonEmptyString(message.targetId) && isUpdateTargetInput(message.input)
    case 'SET_TARGET_ENABLED':
      return isNonEmptyString(message.targetId) && typeof message.isEnabled === 'boolean'
    case 'ASSIGN_CATEGORY':
      return isNonEmptyString(message.targetId) && isNullableNonEmptyString(message.categoryId)
    case 'RETRY_BACKGROUND_SYNCHRONIZATION':
      return true
    default:
      return false
  }
}

export function isPingMessage(message: unknown): message is PingMessage {
  if (!isRecord(message)) {
    return false
  }

  return message.type === PING_MESSAGE
}

export function isWebsiteManagementRequest(
  message: unknown,
): message is WebsiteManagementRequest {
  if (!isRecord(message) || message.type !== WEBSITE_MANAGEMENT_MESSAGE) {
    return false
  }

  switch (message.operation) {
    case 'GET_WEBSITES':
      return true
    case 'GET_WEBSITE_BY_ID':
    case 'REMOVE_WEBSITE':
      return isNonEmptyString(message.websiteId)
    case 'ADD_WEBSITE':
      return isAddWebsiteInput(message.input)
    case 'UPDATE_WEBSITE':
      return (
        isNonEmptyString(message.websiteId) &&
        isUpdateWebsiteInput(message.updates)
      )
    case 'ASSIGN_CATEGORY':
      return (
        isNonEmptyString(message.websiteId) &&
        isNullableNonEmptyString(message.categoryId)
      )
    case SET_WEBSITE_ENABLED:
      return (
        isNonEmptyString(message.websiteId) &&
        typeof message.isEnabled === 'boolean'
      )
    default:
      return false
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value
}

function isNullableNonEmptyString(value: unknown): value is string | null {
  return value === null || isNonEmptyString(value)
}

function isAddWebsiteInput(value: unknown): value is AddWebsiteInput {
  if (!isRecord(value) || !isNonEmptyString(value.domain)) {
    return false
  }

  return (
    !('categoryId' in value) ||
    value.categoryId === undefined ||
    isNullableNonEmptyString(value.categoryId)
  )
}

function isUpdateWebsiteInput(value: unknown): value is UpdateWebsiteInput {
  if (!isRecord(value)) {
    return false
  }

  const hasDomainUpdate = value.domain !== undefined
  const hasCategoryUpdate = value.categoryId !== undefined
  if (!hasDomainUpdate && !hasCategoryUpdate) {
    return false
  }

  return (
    (!('domain' in value) ||
      value.domain === undefined ||
      isNonEmptyString(value.domain)) &&
    (!('categoryId' in value) ||
      value.categoryId === undefined ||
      isNullableNonEmptyString(value.categoryId))
  )
}

function isAddTargetInput(value: unknown): value is AddTargetInput {
  if (
    !isRecord(value) ||
    'legacyWebsiteHostname' in value ||
    !Array.isArray(value.domains) ||
    !value.domains.every((domain) => typeof domain === 'string')
  ) {
    return false
  }

  return (
    (!('scope' in value) || value.scope === 'hostname' || value.scope === 'registrable-domain' || value.scope === 'service') &&
    (!('name' in value) || typeof value.name === 'string') &&
    (!('categoryId' in value) || value.categoryId === null || typeof value.categoryId === 'string') &&
    (!('source' in value) || value.source === 'manual' || value.source === 'catalogue') &&
    (!('catalogueId' in value) || typeof value.catalogueId === 'string')
  )
}

function isUpdateTargetInput(value: unknown): value is UpdateTargetInput {
  if (!isRecord(value) || 'legacyWebsiteHostname' in value) {
    return false
  }

  const hasSupportedField = ['name', 'domains', 'scope', 'categoryId', 'source', 'catalogueId']
    .some((field) => Object.prototype.hasOwnProperty.call(value, field))
  if (!hasSupportedField) {
    return false
  }

  return (
    (!('name' in value) || typeof value.name === 'string') &&
    (!('domains' in value) || (Array.isArray(value.domains) && value.domains.every((domain) => typeof domain === 'string'))) &&
    (!('scope' in value) || value.scope === 'hostname' || value.scope === 'registrable-domain' || value.scope === 'service') &&
    (!('categoryId' in value) || value.categoryId === null || typeof value.categoryId === 'string') &&
    (!('source' in value) || value.source === 'manual' || value.source === 'catalogue') &&
    (!('catalogueId' in value) || typeof value.catalogueId === 'string')
  )
}
