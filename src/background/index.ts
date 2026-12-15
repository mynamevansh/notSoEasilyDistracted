import {
  TARGET_MANAGEMENT_ERROR,
  TARGET_MANAGEMENT_MESSAGE,
  TARGET_MANAGEMENT_RESPONSE,
  WEBSITE_MANAGEMENT_ERROR,
  WEBSITE_MANAGEMENT_MESSAGE,
  WEBSITE_MANAGEMENT_RESPONSE,
  type ExtensionResponse,
  type MutationSynchronizationStatus,
  type TargetManagementErrorResponse,
  type TargetManagementRequest,
  type TargetManagementResponse,
  type TargetManagementResponseErrorCode,
  type TargetManagementSuccessResponse,
  type WebsiteManagementErrorResponse,
  type WebsiteManagementRequest,
  type WebsiteManagementResponse,
  type WebsiteManagementResponseErrorCode,
  type WebsiteManagementSuccessResponse,
  isPingMessage,
  isTargetManagementRequest,
  isWebsiteManagementRequest,
} from '../types/messages.ts'
import {
  WEBSITE_MANAGEMENT_ERROR_CODES,
} from '../types/website-management.ts'
import { WebsiteManagementCompatibilityAdapter } from '../services/website-management-compatibility-adapter.ts'
import {
  backgroundSynchronizationRepository,
  type BackgroundSynchronizationState,
} from '../storage/background-synchronization-repository.ts'
import { backgroundManager } from './background-manager.ts'

const targetServiceErrorCodes = new Set<string>([
  'target-not-found',
  'invalid-target-id',
  'category-not-found',
  'invalid-category-id',
  'unsupported-schema-version',
  'storage-unavailable',
  'storage-read-failure',
  'storage-write-failure',
  'invalid-storage-data',
  'invalid-target',
  'duplicate-target',
  'allocation-range-exhausted',
  'invalid-catalogue-id',
  'legacy-website-incompatible',
  'legacy-website-duplicate',
])
const dnrRegistryErrorCodes = new Set<string>([
  'storage-unavailable',
  'storage-read-failure',
  'storage-write-failure',
  'invalid-registry',
])
const websiteManagementErrorCodes = new Set<string>(WEBSITE_MANAGEMENT_ERROR_CODES)

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function createWebsiteManagementError(
  code: WebsiteManagementResponseErrorCode,
  message: string,
): WebsiteManagementErrorResponse {
  return {
    ok: false,
    type: WEBSITE_MANAGEMENT_ERROR,
    error: { code, message },
  }
}

function getWebsiteManagementError(error: unknown): WebsiteManagementErrorResponse {
  if (
    isRecord(error) &&
    typeof error.code === 'string' &&
    typeof error.message === 'string' &&
    error.message.length > 0
  ) {
    if (websiteManagementErrorCodes.has(error.code)) {
      return createWebsiteManagementError(
        error.code as WebsiteManagementResponseErrorCode,
        error.message,
      )
    }
    if (
      error.code === 'unsupported-message' ||
      error.code === 'internal-error'
    ) {
      return createWebsiteManagementError(error.code, error.message)
    }
  }

  return createWebsiteManagementError(
    'internal-error',
    'The website-management operation could not be completed.',
  )
}

function createTargetManagementError(
  code: TargetManagementResponseErrorCode,
  message: string,
): TargetManagementErrorResponse {
  return {
    ok: false,
    type: TARGET_MANAGEMENT_ERROR,
    error: { code, message },
  }
}

function getTargetManagementError(error: unknown): TargetManagementErrorResponse {
  if (isRecord(error) && typeof error.code === 'string') {
    const code = error.code
    if (
      (
        targetServiceErrorCodes.has(code) ||
        dnrRegistryErrorCodes.has(code)
      ) &&
      typeof error.message === 'string' &&
      error.message.length > 0
    ) {
      return createTargetManagementError(
        code as TargetManagementResponseErrorCode,
        error.message,
      )
    }
  }

  return createTargetManagementError(
    'internal-error',
    'The target-management operation could not be completed.',
  )
}

let synchronizationQueue: Promise<void> = Promise.resolve()
let volatilePending = {
  policyPending: false,
  tabInventoryPending: false,
}

async function refreshPolicyAndInventory(
  refreshInventory: boolean,
  retryPending = false,
  startup = false,
): Promise<MutationSynchronizationStatus> {
  const result = synchronizationQueue.then(async () => {
    let state: BackgroundSynchronizationState
    let pendingStatePersisted = true

    try {
      state = await backgroundSynchronizationRepository.getState()
    } catch (error) {
      console.error('Unable to load background synchronization state.', error)
      volatilePending = {
        policyPending: true,
        tabInventoryPending: true,
      }
      return createSynchronizationStatus(volatilePending, false)
    }

    const hasPersistedWork = state.policyPending || state.tabInventoryPending
    const baseDesiredState: BackgroundSynchronizationState = {
      version: 1,
      policyPending: state.policyPending || volatilePending.policyPending || !retryPending,
      tabInventoryPending: state.tabInventoryPending || volatilePending.tabInventoryPending ||
        (!retryPending && refreshInventory),
    }
    const desiredState = startup && !hasPersistedWork &&
      !volatilePending.policyPending && !volatilePending.tabInventoryPending
      ? { ...baseDesiredState, policyPending: true, tabInventoryPending: true }
      : baseDesiredState

    if (
      desiredState.policyPending !== state.policyPending ||
      desiredState.tabInventoryPending !== state.tabInventoryPending
    ) {
      try {
        state = await backgroundSynchronizationRepository.updateState(() => desiredState)
      } catch (error) {
        console.error('Unable to persist background synchronization work.', error)
        volatilePending = {
          policyPending: desiredState.policyPending,
          tabInventoryPending: desiredState.tabInventoryPending,
        }
        pendingStatePersisted = false
        return createSynchronizationStatus(volatilePending, pendingStatePersisted)
      }
    } else {
      state = desiredState
    }

    volatilePending = {
      policyPending: state.policyPending,
      tabInventoryPending: state.tabInventoryPending,
    }

    const refreshPolicy = retryPending || startup
      ? state.policyPending
      : true
    const refreshInventoryNow = retryPending || startup
      ? state.tabInventoryPending
      : refreshInventory

    if (refreshPolicy && state.policyPending) {
      try {
        await backgroundManager.getBlockingPolicySnapshot()
        state = await backgroundSynchronizationRepository.updateState((current) => ({
          ...current,
          policyPending: false,
        }))
        volatilePending.policyPending = state.policyPending
      } catch (error) {
        console.error('Background policy refresh remains pending.', error)
      }
    }

    if (refreshInventoryNow && state.tabInventoryPending) {
      try {
        const coordinator = await backgroundManager.getInitializedCoordinator()
        await coordinator.refreshTabInventory()
        state = await backgroundSynchronizationRepository.updateState((current) => ({
          ...current,
          tabInventoryPending: false,
        }))
        volatilePending.tabInventoryPending = state.tabInventoryPending
      } catch (error) {
        console.error('Background tab inventory refresh remains pending.', error)
      }
    }

    try {
      state = await backgroundSynchronizationRepository.getState()
      volatilePending = {
        policyPending: state.policyPending,
        tabInventoryPending: state.tabInventoryPending,
      }
    } catch (error) {
      console.error('Unable to confirm background synchronization state.', error)
      volatilePending = {
        policyPending: true,
        tabInventoryPending: true,
      }
      pendingStatePersisted = false
    }
    return createSynchronizationStatus(
      pendingStatePersisted ? state : volatilePending,
      pendingStatePersisted,
    )
  })
  synchronizationQueue = result.then(
    () => undefined,
    () => undefined,
  )
  return result
}

function createSynchronizationStatus(
  state: Pick<BackgroundSynchronizationState, 'policyPending' | 'tabInventoryPending'>,
  pendingStatePersisted: boolean,
): MutationSynchronizationStatus {
  const pending = {
    policy: state.policyPending,
    tabInventory: state.tabInventoryPending,
  }
  const failed = pending.policy || pending.tabInventory
  return {
    mutationCommitted: true,
    synchronization: failed ? 'failed' : 'completed',
    retry: failed ? 'synchronize-only' : 'none',
    pendingStatePersisted,
    pending,
  }
}

function withMutationSynchronizationStatus<
  T extends WebsiteManagementSuccessResponse | TargetManagementSuccessResponse,
>(
  response: T,
  status: MutationSynchronizationStatus,
): T {
  return {
    ...response,
    mutationCommitted: status.mutationCommitted,
    synchronization: status.synchronization,
    retry: status.retry,
    pendingStatePersisted: status.pendingStatePersisted,
    pending: status.pending,
  } as T
}

export async function retryBackgroundSynchronization(): Promise<
  Omit<MutationSynchronizationStatus, 'mutationCommitted'> & { mutationCommitted: false }
> {
  const status = await refreshPolicyAndInventory(false, true)
  return {
    mutationCommitted: false,
    synchronization: status.synchronization,
    retry: status.retry,
    pendingStatePersisted: status.pendingStatePersisted,
    pending: status.pending,
  }
}

export async function recoverBackgroundSynchronizationOnStartup(): Promise<void> {
  await refreshPolicyAndInventory(false, true, true)
}

export async function dispatchWebsiteManagementRequest(
  request: WebsiteManagementRequest,
): Promise<WebsiteManagementResponse> {
  try {
    const service = await backgroundManager.getInitializedService()
    const adapter = new WebsiteManagementCompatibilityAdapter(service)
    let response: WebsiteManagementSuccessResponse | undefined
    let refreshInventory = false

    switch (request.operation) {
      case 'GET_WEBSITES':
        response = {
          ok: true,
          type: WEBSITE_MANAGEMENT_RESPONSE,
          operation: 'GET_WEBSITES',
          data: await adapter.getWebsites(),
        }
        break
      case 'GET_WEBSITE_BY_ID':
        response = {
          ok: true,
          type: WEBSITE_MANAGEMENT_RESPONSE,
          operation: 'GET_WEBSITE_BY_ID',
          data: await adapter.getWebsiteById(request.websiteId),
        }
        break
      case 'ADD_WEBSITE':
        response = {
          ok: true,
          type: WEBSITE_MANAGEMENT_RESPONSE,
          operation: 'ADD_WEBSITE',
          data: await adapter.addWebsite(request.input),
        }
        refreshInventory = true
        break
      case 'UPDATE_WEBSITE':
        response = {
          ok: true,
          type: WEBSITE_MANAGEMENT_RESPONSE,
          operation: 'UPDATE_WEBSITE',
          data: await adapter.updateWebsite(request.websiteId, request.updates),
        }
        refreshInventory = true
        break
      case 'REMOVE_WEBSITE':
        await adapter.removeWebsite(request.websiteId)
        response = {
          ok: true,
          type: WEBSITE_MANAGEMENT_RESPONSE,
          operation: 'REMOVE_WEBSITE',
          data: null,
        }
        refreshInventory = true
        break
      case 'ASSIGN_CATEGORY':
        response = {
          ok: true,
          type: WEBSITE_MANAGEMENT_RESPONSE,
          operation: 'ASSIGN_CATEGORY',
          data: await adapter.assignCategory(request.websiteId, request.categoryId),
        }
        break
      case 'SET_WEBSITE_ENABLED':
        response = {
          ok: true,
          type: WEBSITE_MANAGEMENT_RESPONSE,
          operation: 'SET_WEBSITE_ENABLED',
          data: await adapter.setWebsiteEnabled(request.websiteId, request.isEnabled),
        }
        refreshInventory = true
        break
    }

    if (!response) {
      return createWebsiteManagementError(
        'unsupported-message',
        'The website-management operation is unsupported.',
      )
    }
    if (request.operation !== 'GET_WEBSITES' && request.operation !== 'GET_WEBSITE_BY_ID') {
      const synchronization = await refreshPolicyAndInventory(refreshInventory)
      return withMutationSynchronizationStatus(response, synchronization)
    }
    return response
  } catch (error) {
    return getWebsiteManagementError(error)
  }
}

export async function dispatchTargetManagementRequest(
  request: TargetManagementRequest,
): Promise<TargetManagementResponse> {
  try {
    const service = await backgroundManager.getInitializedService()
    let response: TargetManagementSuccessResponse | undefined
    let refreshInventory = false

    switch (request.operation) {
      case 'GET_TARGETS':
        response = {
          ok: true,
          type: TARGET_MANAGEMENT_RESPONSE,
          operation: 'GET_TARGETS',
          data: await service.getTargets(),
        }
        break
      case 'GET_TARGET_BY_ID':
        response = {
          ok: true,
          type: TARGET_MANAGEMENT_RESPONSE,
          operation: 'GET_TARGET_BY_ID',
          data: await service.getTargetById(request.targetId),
        }
        break
      case 'ADD_TARGET':
        response = {
          ok: true,
          type: TARGET_MANAGEMENT_RESPONSE,
          operation: 'ADD_TARGET',
          data: await service.addTarget(request.input),
        }
        refreshInventory = true
        break
      case 'UPDATE_TARGET':
        response = {
          ok: true,
          type: TARGET_MANAGEMENT_RESPONSE,
          operation: 'UPDATE_TARGET',
          data: await service.updateTarget(request.targetId, request.input),
        }
        refreshInventory = true
        break
      case 'SET_TARGET_ENABLED':
        response = {
          ok: true,
          type: TARGET_MANAGEMENT_RESPONSE,
          operation: 'SET_TARGET_ENABLED',
          data: await service.setTargetEnabled(request.targetId, request.isEnabled),
        }
        refreshInventory = true
        break
      case 'REMOVE_TARGET':
        response = {
          ok: true,
          type: TARGET_MANAGEMENT_RESPONSE,
          operation: 'REMOVE_TARGET',
          data: await service.removeTarget(request.targetId),
        }
        refreshInventory = true
        break
      case 'ASSIGN_CATEGORY':
        response = {
          ok: true,
          type: TARGET_MANAGEMENT_RESPONSE,
          operation: 'ASSIGN_CATEGORY',
          data: await service.assignCategory(request.targetId, request.categoryId),
        }
        break
      case 'RETRY_BACKGROUND_SYNCHRONIZATION':
        response = {
          ok: true,
          type: TARGET_MANAGEMENT_RESPONSE,
          operation: 'RETRY_BACKGROUND_SYNCHRONIZATION',
          data: await retryBackgroundSynchronization(),
        }
        break
    }

    if (!response) {
      return createTargetManagementError(
        'internal-error',
        'The target-management operation could not be completed.',
      )
    }
    if (
      request.operation !== 'GET_TARGETS' &&
      request.operation !== 'GET_TARGET_BY_ID' &&
      request.operation !== 'RETRY_BACKGROUND_SYNCHRONIZATION'
    ) {
      const synchronization = await refreshPolicyAndInventory(refreshInventory)
      return withMutationSynchronizationStatus(response, synchronization)
    }
    return response
  } catch (error) {
    return getTargetManagementError(error)
  }
}

chrome.runtime.onMessage.addListener(
  (
    message: unknown,
    _sender: chrome.runtime.MessageSender,
    sendResponse: (
      response: ExtensionResponse | WebsiteManagementResponse | TargetManagementResponse,
    ) => void,
  ) => {
    if (isPingMessage(message)) {
      sendResponse({ ok: true, type: 'PONG' })
      return false
    }

    if (isRecord(message) && message.type === TARGET_MANAGEMENT_MESSAGE) {
      if (!isTargetManagementRequest(message)) {
        sendResponse(createTargetManagementError(
          'invalid-message',
          'The target-management request is invalid.',
        ))
        return false
      }

      void dispatchTargetManagementRequest(message).then(sendResponse)
      return true
    }

    if (isRecord(message) && message.type === WEBSITE_MANAGEMENT_MESSAGE) {
      if (!isWebsiteManagementRequest(message)) {
        sendResponse(
          createWebsiteManagementError(
            'invalid-message',
            'The website-management request is invalid.',
          ),
        )
        return false
      }

      void dispatchWebsiteManagementRequest(message).then(sendResponse)
      return true
    }

    sendResponse({
      ok: false,
      type: 'ERROR',
      error: 'Unsupported message type',
    })
    return false
  },
)

export const backgroundStartupSynchronization = recoverBackgroundSynchronizationOnStartup()
  .catch((error: unknown) => {
    console.error('Background synchronization startup recovery failed.', error)
  })
