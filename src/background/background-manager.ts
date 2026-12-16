import {
  WebsiteManagementRepository,
  type WebsiteManagementRepositoryApi,
  type WebsiteStorageData,
} from '../storage/website-management-repository.ts'
import {
  WebsiteService,
  type WebsiteServiceApi,
} from '../services/website-service.ts'
export class BackgroundManager {
  readonly repository: WebsiteManagementRepositoryApi
  readonly service: WebsiteServiceApi

  private initializationPromise: Promise<WebsiteStorageData> | undefined

  constructor(repository: WebsiteManagementRepositoryApi = new WebsiteManagementRepository()) {
    this.repository = repository
    this.service = new WebsiteService(repository)
  }

  initialize(): Promise<WebsiteStorageData> {
    if (this.initializationPromise) {
      return this.initializationPromise
    }

    const initializationPromise = this.repository.initialize()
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
}

export const backgroundManager = new BackgroundManager()
