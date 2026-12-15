import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  ExtensionResponse,
  TargetManagementRequest,
  TargetManagementResponse,
  WebsiteManagementResponse,
} from '../src/types/messages.ts'
import type { TargetWithCategory } from '../src/services/target-management-service.ts'
import type { Website } from '../src/types/website-management.ts'

const mocks = vi.hoisted(() => ({
  getInitializedService: vi.fn(),
  getInitializedCoordinator: vi.fn(),
  getBlockingPolicySnapshot: vi.fn(),
  synchronizationState: {
    version: 1 as const,
    policyPending: false,
    tabInventoryPending: false,
  },
  resetSynchronizationState() {
    mocks.synchronizationState = {
      version: 1,
      policyPending: false,
      tabInventoryPending: false,
    }
  },
  getSynchronizationState: vi.fn(async () => structuredClone(mocks.synchronizationState)),
  updateSynchronizationState: vi.fn(async (
    updater: (state: typeof mocks.synchronizationState) => typeof mocks.synchronizationState,
  ) => {
    mocks.synchronizationState = updater(structuredClone(mocks.synchronizationState))
    return structuredClone(mocks.synchronizationState)
  }),
  coordinator: {
    refreshTabInventory: vi.fn(),
  },
  service: {
    getTargets: vi.fn(),
    getTargetById: vi.fn(),
    addTarget: vi.fn(),
    updateTarget: vi.fn(),
    setTargetEnabled: vi.fn(),
    removeTarget: vi.fn(),
    permanentlyDeleteTarget: vi.fn(),
    assignCategory: vi.fn(),
  },
}))

vi.mock('../src/background/background-manager.ts', () => ({
  backgroundManager: {
    getInitializedService: mocks.getInitializedService,
    getInitializedCoordinator: mocks.getInitializedCoordinator,
    getBlockingPolicySnapshot: mocks.getBlockingPolicySnapshot,
  },
}))

vi.mock('../src/storage/background-synchronization-repository.ts', () => ({
  backgroundSynchronizationRepository: {
    getState: mocks.getSynchronizationState,
    updateState: mocks.updateSynchronizationState,
  },
}))

type MessageListener = (
  message: unknown,
  sender: object,
  sendResponse: (
    response: ExtensionResponse | WebsiteManagementResponse | TargetManagementResponse,
  ) => void,
) => boolean | undefined

let dispatchWebsiteManagementRequest:
  | typeof import('../src/background/index.ts').dispatchWebsiteManagementRequest
  | undefined
let dispatchTargetManagementRequest:
  | typeof import('../src/background/index.ts').dispatchTargetManagementRequest
  | undefined
let messageListener: MessageListener | undefined

const website: Website = {
  id: 'opaque:website-1',
  domain: 'example.com',
  hostname: 'www.example.com',
  categoryId: 'default-social-media',
  isEnabled: true,
  createdAt: 1,
  updatedAt: 1,
}

const targetRow: TargetWithCategory = {
  target: {
    id: website.id,
    name: website.domain,
    scope: 'registrable-domain',
    domains: [website.domain],
    isEnabled: website.isEnabled,
    source: 'manual',
    legacyWebsiteHostname: website.hostname,
    createdAt: website.createdAt,
    updatedAt: website.updatedAt,
  },
  categoryId: website.categoryId,
}

beforeAll(async () => {
  mocks.getInitializedCoordinator.mockResolvedValue(mocks.coordinator)
  mocks.getBlockingPolicySnapshot.mockResolvedValue({})
  mocks.coordinator.refreshTabInventory.mockResolvedValue(undefined)
  vi.stubGlobal('chrome', {
    runtime: {
      onMessage: {
        addListener: vi.fn((listener: MessageListener) => {
          messageListener = listener
        }),
      },
    },
  })

  const module = await import('../src/background/index.ts')
  await module.backgroundStartupSynchronization
  dispatchWebsiteManagementRequest = module.dispatchWebsiteManagementRequest
  dispatchTargetManagementRequest = module.dispatchTargetManagementRequest
})

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  mocks.resetSynchronizationState()
  mocks.getInitializedService.mockResolvedValue(mocks.service)
  mocks.getInitializedCoordinator.mockResolvedValue(mocks.coordinator)
  mocks.getBlockingPolicySnapshot.mockResolvedValue({})
  mocks.coordinator.refreshTabInventory.mockResolvedValue(undefined)
  mocks.service.getTargets.mockResolvedValue([targetRow])
  mocks.service.getTargetById.mockResolvedValue(targetRow)
  mocks.service.addTarget.mockResolvedValue(targetRow)
  mocks.service.updateTarget.mockResolvedValue(targetRow)
  mocks.service.setTargetEnabled.mockResolvedValue(targetRow)
  mocks.service.removeTarget.mockResolvedValue(targetRow)
  mocks.service.permanentlyDeleteTarget.mockResolvedValue(undefined)
  mocks.service.assignCategory.mockResolvedValue(targetRow)
})

describe('website-management dispatcher', () => {
  it('preserves V1 GET_WEBSITES and GET_WEBSITE_BY_ID response formats', async () => {
    await expect(dispatchWebsiteManagementRequest?.({
      type: 'WEBSITE_MANAGEMENT',
      operation: 'GET_WEBSITES',
    })).resolves.toEqual({
      ok: true,
      type: 'WEBSITE_MANAGEMENT_RESPONSE',
      operation: 'GET_WEBSITES',
      data: [website],
    })
    await expect(dispatchWebsiteManagementRequest?.({
      type: 'WEBSITE_MANAGEMENT',
      operation: 'GET_WEBSITE_BY_ID',
      websiteId: website.id,
    })).resolves.toEqual({
      ok: true,
      type: 'WEBSITE_MANAGEMENT_RESPONSE',
      operation: 'GET_WEBSITE_BY_ID',
      data: website,
    })
    expect(mocks.service.getTargets).toHaveBeenCalledOnce()
    expect(mocks.service.getTargetById).toHaveBeenCalledWith(website.id)
  })

  it('routes V1 ADD_WEBSITE through V2 and refreshes policy and tab inventory', async () => {
    const response = await dispatchWebsiteManagementRequest?.({
      type: 'WEBSITE_MANAGEMENT',
      operation: 'ADD_WEBSITE',
      input: { domain: 'https://www.example.com/path' },
    })

    expect(mocks.service.addTarget).toHaveBeenCalledWith({
      domains: ['example.com'],
      scope: 'registrable-domain',
      name: 'example.com',
      categoryId: 'default-other',
      source: 'manual',
    }, { legacyWebsiteHostname: 'www.example.com' })
    expect(response).toMatchObject({
      ok: true,
      type: 'WEBSITE_MANAGEMENT_RESPONSE',
      operation: 'ADD_WEBSITE',
      data: website,
    })
    expect(mocks.getBlockingPolicySnapshot).toHaveBeenCalledOnce()
    expect(mocks.coordinator.refreshTabInventory).toHaveBeenCalledOnce()
  })

  it('routes V1 UPDATE_WEBSITE and ASSIGN_CATEGORY through the shared target service', async () => {
    const updateResponse = await dispatchWebsiteManagementRequest?.({
      type: 'WEBSITE_MANAGEMENT',
      operation: 'UPDATE_WEBSITE',
      websiteId: website.id,
      updates: { domain: 'm.example.org', categoryId: 'default-gaming' },
    })
    expect(mocks.service.updateTarget).toHaveBeenCalledWith(
      website.id,
      {
        domains: ['example.org'],
        name: 'example.org',
        categoryId: 'default-gaming',
      },
      { legacyWebsiteHostname: 'm.example.org' },
    )
    expect(updateResponse).toMatchObject({
      ok: true,
      type: 'WEBSITE_MANAGEMENT_RESPONSE',
      operation: 'UPDATE_WEBSITE',
    })
    expect(mocks.coordinator.refreshTabInventory).toHaveBeenCalledOnce()

    vi.clearAllMocks()
    mocks.getInitializedService.mockResolvedValue(mocks.service)
    mocks.getBlockingPolicySnapshot.mockResolvedValue({})
    mocks.getInitializedCoordinator.mockResolvedValue(mocks.coordinator)
    mocks.service.getTargetById.mockResolvedValue(targetRow)
    mocks.service.updateTarget.mockResolvedValue(targetRow)
    const categoryResponse = await dispatchWebsiteManagementRequest?.({
      type: 'WEBSITE_MANAGEMENT',
      operation: 'ASSIGN_CATEGORY',
      websiteId: website.id,
      categoryId: 'default-shopping',
    })
    expect(mocks.service.updateTarget).toHaveBeenCalledWith(
      website.id,
      { categoryId: 'default-shopping' },
      { legacyWebsiteHostname: website.hostname },
    )
    expect(categoryResponse).toMatchObject({
      ok: true,
      type: 'WEBSITE_MANAGEMENT_RESPONSE',
      operation: 'ASSIGN_CATEGORY',
    })
    expect(mocks.getBlockingPolicySnapshot).toHaveBeenCalledOnce()
    expect(mocks.coordinator.refreshTabInventory).not.toHaveBeenCalled()
  })

  it('preserves V1 enabled-state semantics and permanent removal', async () => {
    const disabledRow: TargetWithCategory = {
      ...targetRow,
      target: { ...targetRow.target, isEnabled: false, updatedAt: 2 },
    }
    mocks.service.getTargetById.mockResolvedValue(disabledRow)

    await expect(dispatchWebsiteManagementRequest?.({
      type: 'WEBSITE_MANAGEMENT',
      operation: 'SET_WEBSITE_ENABLED',
      websiteId: website.id,
      isEnabled: false,
    })).resolves.toMatchObject({
      ok: true,
      operation: 'SET_WEBSITE_ENABLED',
      data: { isEnabled: false, updatedAt: 2 },
    })
    expect(mocks.service.setTargetEnabled).not.toHaveBeenCalled()

    const removeResponse = await dispatchWebsiteManagementRequest?.({
      type: 'WEBSITE_MANAGEMENT',
      operation: 'REMOVE_WEBSITE',
      websiteId: website.id,
    })
    expect(mocks.service.permanentlyDeleteTarget).toHaveBeenCalledWith(website.id)
    expect(mocks.service.removeTarget).not.toHaveBeenCalled()
    expect(removeResponse).toEqual({
      ok: true,
      type: 'WEBSITE_MANAGEMENT_RESPONSE',
      operation: 'REMOVE_WEBSITE',
      data: null,
      mutationCommitted: true,
      synchronization: 'completed',
      retry: 'none',
      pendingStatePersisted: true,
      pending: { policy: false, tabInventory: false },
    })
  })

  it('returns explicit compatibility errors and maps V2 service errors to V1 codes', async () => {
    mocks.service.getTargets.mockResolvedValue([{
      target: {
        ...targetRow.target,
        scope: 'service',
        domains: ['api.example.com', 'web.example.com'],
        legacyWebsiteHostname: undefined,
      },
      categoryId: null,
    }])
    await expect(dispatchWebsiteManagementRequest?.({
      type: 'WEBSITE_MANAGEMENT',
      operation: 'GET_WEBSITES',
    })).resolves.toMatchObject({
      ok: false,
      type: 'WEBSITE_MANAGEMENT_ERROR',
      error: { code: 'unsupported-message' },
    })

    mocks.service.getTargetById.mockRejectedValue({
      code: 'target-not-found',
      message: 'Target opaque:missing was not found.',
    })
    await expect(dispatchWebsiteManagementRequest?.({
      type: 'WEBSITE_MANAGEMENT',
      operation: 'GET_WEBSITE_BY_ID',
      websiteId: 'opaque:missing',
    })).resolves.toMatchObject({
      ok: false,
      type: 'WEBSITE_MANAGEMENT_ERROR',
      error: { code: 'website-not-found' },
    })
  })

  it('reports a committed mutation separately when policy refresh fails', async () => {
    mocks.getBlockingPolicySnapshot.mockRejectedValue(new Error('policy refresh failed'))

    await expect(dispatchWebsiteManagementRequest?.({
      type: 'WEBSITE_MANAGEMENT',
      operation: 'ADD_WEBSITE',
      input: { domain: 'example.com' },
    })).resolves.toMatchObject({
      ok: true,
      mutationCommitted: true,
      synchronization: 'failed',
      retry: 'synchronize-only',
      pending: { policy: true, tabInventory: false },
    })
    expect(mocks.service.addTarget).toHaveBeenCalledOnce()
  })

  it('reports a committed mutation separately when inventory refresh fails', async () => {
    mocks.coordinator.refreshTabInventory.mockRejectedValue(new Error('inventory refresh failed'))

    await expect(dispatchWebsiteManagementRequest?.({
      type: 'WEBSITE_MANAGEMENT',
      operation: 'UPDATE_WEBSITE',
      websiteId: website.id,
      updates: { domain: 'example.org' },
    })).resolves.toMatchObject({
      ok: true,
      mutationCommitted: true,
      synchronization: 'failed',
      retry: 'synchronize-only',
      pending: { policy: false, tabInventory: true },
    })
  })

  it('keeps inventory work pending after a later policy-only mutation succeeds', async () => {
    mocks.coordinator.refreshTabInventory.mockRejectedValueOnce(new Error('inventory refresh failed'))
    await dispatchWebsiteManagementRequest?.({
      type: 'WEBSITE_MANAGEMENT',
      operation: 'ADD_WEBSITE',
      input: { domain: 'first.example.com' },
    })
    expect(mocks.synchronizationState).toEqual({
      version: 1,
      policyPending: false,
      tabInventoryPending: true,
    })

    await expect(dispatchWebsiteManagementRequest?.({
      type: 'WEBSITE_MANAGEMENT',
      operation: 'ASSIGN_CATEGORY',
      websiteId: website.id,
      categoryId: 'default-shopping',
    })).resolves.toMatchObject({
      ok: true,
      synchronization: 'failed',
      pending: { policy: false, tabInventory: true },
    })
    expect(mocks.coordinator.refreshTabInventory).toHaveBeenCalledOnce()
  })

  it('clears only inventory pending when inventory succeeds and policy retry still fails', async () => {
    mocks.synchronizationState = {
      version: 1,
      policyPending: true,
      tabInventoryPending: true,
    }
    mocks.getBlockingPolicySnapshot.mockRejectedValue(new Error('policy remains unavailable'))

    await expect(dispatchTargetManagementRequest?.({
      type: 'TARGET_MANAGEMENT',
      operation: 'RETRY_BACKGROUND_SYNCHRONIZATION',
    })).resolves.toMatchObject({
      data: {
        synchronization: 'failed',
        pending: { policy: true, tabInventory: false },
      },
    })
    expect(mocks.synchronizationState.policyPending).toBe(true)
    expect(mocks.synchronizationState.tabInventoryPending).toBe(false)
  })

  it('clears only policy pending when policy succeeds and inventory retry still fails', async () => {
    mocks.synchronizationState = {
      version: 1,
      policyPending: true,
      tabInventoryPending: true,
    }
    mocks.coordinator.refreshTabInventory.mockRejectedValue(new Error('inventory remains unavailable'))

    await expect(dispatchTargetManagementRequest?.({
      type: 'TARGET_MANAGEMENT',
      operation: 'RETRY_BACKGROUND_SYNCHRONIZATION',
    })).resolves.toMatchObject({
      data: {
        synchronization: 'failed',
        pending: { policy: false, tabInventory: true },
      },
    })
    expect(mocks.synchronizationState.policyPending).toBe(false)
    expect(mocks.synchronizationState.tabInventoryPending).toBe(true)
  })

  it('retries only outstanding startup work', async () => {
    mocks.synchronizationState = {
      version: 1,
      policyPending: false,
      tabInventoryPending: true,
    }
    const module = await import('../src/background/index.ts')

    await module.recoverBackgroundSynchronizationOnStartup()

    expect(mocks.getBlockingPolicySnapshot).not.toHaveBeenCalled()
    expect(mocks.coordinator.refreshTabInventory).toHaveBeenCalledOnce()
    expect(mocks.synchronizationState.tabInventoryPending).toBe(false)
  })

  it('serializes concurrent retries so each pending component runs once', async () => {
    mocks.synchronizationState = {
      version: 1,
      policyPending: true,
      tabInventoryPending: true,
    }
    let releasePolicy: (() => void) | undefined
    mocks.getBlockingPolicySnapshot.mockImplementation(() => new Promise((resolve) => {
      releasePolicy = () => resolve({})
    }))

    const request = {
      type: 'TARGET_MANAGEMENT',
      operation: 'RETRY_BACKGROUND_SYNCHRONIZATION',
    } as const
    const first = dispatchTargetManagementRequest?.(request)
    const second = dispatchTargetManagementRequest?.(request)
    await vi.waitFor(() => expect(mocks.getBlockingPolicySnapshot).toHaveBeenCalledOnce())
    releasePolicy?.()

    await Promise.all([first, second])
    expect(mocks.getBlockingPolicySnapshot).toHaveBeenCalledOnce()
    expect(mocks.coordinator.refreshTabInventory).toHaveBeenCalledOnce()
    expect(mocks.synchronizationState).toEqual({
      version: 1,
      policyPending: false,
      tabInventoryPending: false,
    })
  })

  it('does not report mutation success or follow-up status when storage fails', async () => {
    mocks.service.addTarget.mockRejectedValue({ code: 'storage-write-failure', message: 'write failed' })
    mocks.getBlockingPolicySnapshot.mockResolvedValue({})

    await expect(dispatchWebsiteManagementRequest?.({
      type: 'WEBSITE_MANAGEMENT',
      operation: 'ADD_WEBSITE',
      input: { domain: 'example.com' },
    })).resolves.toMatchObject({
      ok: false,
      error: { code: 'storage-write-failure' },
    })
    expect(mocks.getBlockingPolicySnapshot).not.toHaveBeenCalled()
  })

  it('retries synchronization without repeating the committed mutation', async () => {
    mocks.getBlockingPolicySnapshot.mockRejectedValueOnce(new Error('policy refresh failed'))
    await dispatchTargetManagementRequest?.({
      type: 'TARGET_MANAGEMENT',
      operation: 'ADD_TARGET',
      input: { domains: ['example.net'] },
    })

    vi.clearAllMocks()
    mocks.getInitializedService.mockResolvedValue(mocks.service)
    mocks.getInitializedCoordinator.mockResolvedValue(mocks.coordinator)
    mocks.getBlockingPolicySnapshot.mockResolvedValue({})
    mocks.coordinator.refreshTabInventory.mockResolvedValue(undefined)

    await expect(dispatchTargetManagementRequest?.({
      type: 'TARGET_MANAGEMENT',
      operation: 'RETRY_BACKGROUND_SYNCHRONIZATION',
    })).resolves.toEqual({
      ok: true,
      type: 'TARGET_MANAGEMENT_RESPONSE',
      operation: 'RETRY_BACKGROUND_SYNCHRONIZATION',
      data: {
        mutationCommitted: false,
        synchronization: 'completed',
        retry: 'none',
        pendingStatePersisted: true,
        pending: { policy: false, tabInventory: false },
      },
    })
    expect(mocks.service.addTarget).not.toHaveBeenCalled()
  })

  it('returns the established safe V1 internal-error response for initialization failures', async () => {
    mocks.getInitializedService.mockRejectedValue(new Error('private storage detail'))

    await expect(dispatchWebsiteManagementRequest?.({
      type: 'WEBSITE_MANAGEMENT',
      operation: 'GET_WEBSITES',
    })).resolves.toEqual({
      ok: false,
      type: 'WEBSITE_MANAGEMENT_ERROR',
      error: {
        code: 'internal-error',
        message: 'The website-management operation could not be completed.',
      },
    })
  })
})

describe('target-management dispatcher', () => {
  it('preserves V2 target operations and keeps REMOVE_TARGET soft', async () => {
    const operations: TargetManagementRequest[] = [
      { type: 'TARGET_MANAGEMENT', operation: 'GET_TARGETS' },
      { type: 'TARGET_MANAGEMENT', operation: 'GET_TARGET_BY_ID', targetId: website.id },
      { type: 'TARGET_MANAGEMENT', operation: 'ADD_TARGET', input: { domains: ['example.net'] } },
      { type: 'TARGET_MANAGEMENT', operation: 'UPDATE_TARGET', targetId: website.id, input: { name: 'renamed' } },
      { type: 'TARGET_MANAGEMENT', operation: 'SET_TARGET_ENABLED', targetId: website.id, isEnabled: false },
      { type: 'TARGET_MANAGEMENT', operation: 'REMOVE_TARGET', targetId: website.id },
      { type: 'TARGET_MANAGEMENT', operation: 'ASSIGN_CATEGORY', targetId: website.id, categoryId: null },
    ]
    for (const request of operations) {
      await dispatchTargetManagementRequest?.(request)
    }

    expect(mocks.service.getTargets).toHaveBeenCalledOnce()
    expect(mocks.service.getTargetById).toHaveBeenCalledWith(website.id)
    expect(mocks.service.addTarget).toHaveBeenCalledWith({ domains: ['example.net'] })
    expect(mocks.service.updateTarget).toHaveBeenCalledWith(website.id, { name: 'renamed' })
    expect(mocks.service.setTargetEnabled).toHaveBeenCalledWith(website.id, false)
    expect(mocks.service.removeTarget).toHaveBeenCalledWith(website.id)
    expect(mocks.service.permanentlyDeleteTarget).not.toHaveBeenCalled()
    expect(mocks.service.assignCategory).toHaveBeenCalledWith(website.id, null)
    expect(mocks.getBlockingPolicySnapshot).toHaveBeenCalledTimes(5)
    expect(mocks.coordinator.refreshTabInventory).toHaveBeenCalledTimes(4)
  })
})

describe('background message listener', () => {
  it('preserves PING without initializing the manager', () => {
    let response: ExtensionResponse | WebsiteManagementResponse | TargetManagementResponse | undefined
    const keepChannelOpen = messageListener?.({ type: 'PING' }, {}, (value) => { response = value })

    expect(keepChannelOpen).toBe(false)
    expect(response).toEqual({ ok: true, type: 'PONG' })
    expect(mocks.getInitializedService).not.toHaveBeenCalled()
  })

  it('keeps V1 and V2 validation separate and rejects malformed messages synchronously', () => {
    const responses: Array<ExtensionResponse | WebsiteManagementResponse | TargetManagementResponse | undefined> = []
    for (const message of [
      { type: 'WEBSITE_MANAGEMENT', operation: 'ADD_WEBSITE', input: {} },
      { type: 'TARGET_MANAGEMENT', operation: 'ADD_TARGET', input: { domains: [123] } },
      { type: 'TARGET_MANAGEMENT', operation: 'ADD_TARGET', input: { domains: ['example.com'], legacyWebsiteHostname: 'www.example.com' } },
    ]) {
      const keepChannelOpen = messageListener?.(message, {}, (response) => {
        responses.push(response)
      })
      expect(keepChannelOpen).toBe(false)
    }

    expect(responses).toEqual([
      {
        ok: false,
        type: 'WEBSITE_MANAGEMENT_ERROR',
        error: { code: 'invalid-message', message: 'The website-management request is invalid.' },
      },
      {
        ok: false,
        type: 'TARGET_MANAGEMENT_ERROR',
        error: { code: 'invalid-message', message: 'The target-management request is invalid.' },
      },
      {
        ok: false,
        type: 'TARGET_MANAGEMENT_ERROR',
        error: { code: 'invalid-message', message: 'The target-management request is invalid.' },
      },
    ])
    expect(mocks.getInitializedService).not.toHaveBeenCalled()
  })

  it('preserves the generic ERROR response for unsupported message types', () => {
    let response: ExtensionResponse | WebsiteManagementResponse | TargetManagementResponse | undefined
    const keepChannelOpen = messageListener?.({ type: 'UNKNOWN' }, {}, (value) => { response = value })

    expect(keepChannelOpen).toBe(false)
    expect(response).toEqual({
      ok: false,
      type: 'ERROR',
      error: 'Unsupported message type',
    })
  })

  it('keeps the response channel open for asynchronous V1 and V2 requests', async () => {
    for (const message of [
      { type: 'WEBSITE_MANAGEMENT', operation: 'GET_WEBSITES' },
      { type: 'TARGET_MANAGEMENT', operation: 'GET_TARGETS' },
    ]) {
      let response: ExtensionResponse | WebsiteManagementResponse | TargetManagementResponse | undefined
      const keepChannelOpen = messageListener?.(message, {}, (value) => { response = value })
      expect(keepChannelOpen).toBe(true)
      await vi.waitFor(() => expect(response).toBeDefined())
      expect(response).toMatchObject({ ok: true })
    }
  })
})
