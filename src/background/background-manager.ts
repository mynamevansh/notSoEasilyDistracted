import {
  DnrOwnershipRegistryRepository,
  type DnrOwnershipRegistryRepositoryApi,
} from '../storage/dnr-ownership-registry-repository.ts'
import {
  WebsiteManagementRepository,
  type WebsiteManagementRepositoryApi,
} from '../storage/website-management-repository.ts'
import {
  UsageDataRepository,
  type UsageDataRepositoryApi,
} from '../storage/usage-data-repository.ts'
import {
  TargetManagementService,
  type TargetManagementServiceApi,
} from '../services/target-management-service.ts'
import {
  BlockingPolicyProvider,
  type BlockingPolicyProviderApi,
  type BlockingPolicySnapshot,
} from '../services/blocking-policy-provider.ts'
import { convertWebsiteManagementDataToTargetManagementData } from '../migrations/website-management-migration.ts'
import type { TargetManagementData } from '../types/website-management.ts'
import { chromeEventCoordinator, type ChromeEventCoordinator } from './chrome-event-coordinator.ts'

type BackgroundCoordinatorApi = Pick<
  ChromeEventCoordinator,
  'start' | 'refreshTabInventory'
>

export class BackgroundManager {
  readonly repository: WebsiteManagementRepositoryApi
  readonly service: TargetManagementServiceApi

  private readonly usageRepository: UsageDataRepositoryApi
  private readonly coordinator: BackgroundCoordinatorApi
  private readonly blockingPolicyProvider: BlockingPolicyProviderApi
  private initializationPromise: Promise<TargetManagementData> | undefined

  constructor(
    repository: WebsiteManagementRepositoryApi = new WebsiteManagementRepository(),
    dnrRegistryRepository: DnrOwnershipRegistryRepositoryApi = new DnrOwnershipRegistryRepository(),
    usageRepository: UsageDataRepositoryApi = new UsageDataRepository(),
    coordinator: BackgroundCoordinatorApi = chromeEventCoordinator,
    blockingPolicyProvider?: BlockingPolicyProviderApi,
  ) {
    this.repository = repository
    this.usageRepository = usageRepository
    this.service = new TargetManagementService(repository, dnrRegistryRepository)
    this.coordinator = coordinator
    this.blockingPolicyProvider = blockingPolicyProvider ?? new BlockingPolicyProvider(
      this.service,
      usageRepository,
      dnrRegistryRepository,
    )
  }

  initialize(): Promise<TargetManagementData> {
    if (this.initializationPromise) {
      return this.initializationPromise
    }

    const initializationPromise = this.initializeOnce()
    this.initializationPromise = initializationPromise
    void initializationPromise.then(
      () => undefined,
      () => {
        if (this.initializationPromise === initializationPromise) {
          this.initializationPromise = undefined
        }
      },
    )
    return initializationPromise
  }

  async getInitializedService(): Promise<TargetManagementServiceApi> {
    await this.initialize()
    return this.service
  }

  async getInitializedCoordinator(): Promise<BackgroundCoordinatorApi> {
    await this.initialize()
    return this.coordinator
  }

  async getBlockingPolicySnapshot(nowMs?: number): Promise<BlockingPolicySnapshot> {
    await this.initialize()
    return this.blockingPolicyProvider.getSnapshot(nowMs)
  }

  private async initializeOnce(): Promise<TargetManagementData> {
    const storedData = await this.repository.initialize()
    let targetData: TargetManagementData

    if (storedData.version === 2) {
      targetData = storedData
    } else {
      targetData = convertWebsiteManagementDataToTargetManagementData(storedData)
      await this.repository.saveData(targetData)
    }

    await this.service.reconcileDnrOwnershipRegistry()
    await this.coordinator.start(this.usageRepository, this.service)
    return targetData
  }
}

export const backgroundManager = new BackgroundManager()
