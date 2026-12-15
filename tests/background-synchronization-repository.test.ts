import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BACKGROUND_SYNCHRONIZATION_STORAGE_KEY,
  BackgroundSynchronizationRepository,
  type BackgroundSynchronizationState,
} from '../src/storage/background-synchronization-repository.ts'

describe('BackgroundSynchronizationRepository', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('persists independent pending state across repository instances', async () => {
    let storedValue: unknown
    const storage = {
      get: vi.fn(async (key: string) => ({
        [key]: storedValue,
      })),
      set: vi.fn(async (items: Record<string, unknown>) => {
        storedValue = items[BACKGROUND_SYNCHRONIZATION_STORAGE_KEY]
      }),
    }
    vi.stubGlobal('chrome', { storage: { local: storage } })

    const firstRepository = new BackgroundSynchronizationRepository()
    await firstRepository.updateState((state) => ({
      ...state,
      policyPending: true,
      tabInventoryPending: false,
    }))

    const restartedRepository = new BackgroundSynchronizationRepository()
    await expect(restartedRepository.getState()).resolves.toEqual({
      version: 1,
      policyPending: true,
      tabInventoryPending: false,
    })
  })

  it('serializes concurrent updates without losing independent flags', async () => {
    let storedValue: unknown
    const storage = {
      get: vi.fn(async (key: string) => ({
        [key]: storedValue,
      })),
      set: vi.fn(async (items: Record<string, unknown>) => {
        storedValue = items[BACKGROUND_SYNCHRONIZATION_STORAGE_KEY]
      }),
    }
    vi.stubGlobal('chrome', { storage: { local: storage } })
    const repository = new BackgroundSynchronizationRepository()

    await Promise.all([
      repository.updateState((state: BackgroundSynchronizationState) => ({
        ...state,
        policyPending: true,
      })),
      repository.updateState((state: BackgroundSynchronizationState) => ({
        ...state,
        tabInventoryPending: true,
      })),
    ])

    await expect(repository.getState()).resolves.toEqual({
      version: 1,
      policyPending: true,
      tabInventoryPending: true,
    })
  })
})
