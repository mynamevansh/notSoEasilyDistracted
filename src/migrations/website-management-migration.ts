import { validateBlockingTarget } from '../types/blocking-target.ts'
import type {
  TargetManagementData,
  TargetCategoryAssignment,
  Website,
  WebsiteManagementData,
} from '../types/website-management.ts'

function convertWebsite(
  website: Website,
): ReturnType<typeof validateBlockingTarget> {
  return validateBlockingTarget({
    id: website.id,
    name: website.domain,
    scope: 'registrable-domain',
    domains: [website.domain],
    isEnabled: website.isEnabled,
    source: 'manual',
    legacyWebsiteHostname: website.hostname,
    createdAt: website.createdAt,
    updatedAt: website.updatedAt,
  })
}

function convertCategoryAssignment(
  website: Website,
): TargetCategoryAssignment {
  return {
    targetId: website.id,
    categoryId: website.categoryId,
  }
}

/**
 * Converts validated V1 website-management data; callers must validate the input first.
 * The repository migration flow validates both the V1 input and converted V2 output.
 */
export function convertWebsiteManagementDataToTargetManagementData(
  value: WebsiteManagementData,
): TargetManagementData {
  return {
    version: 2,
    targets: value.websites.map(convertWebsite),
    categories: value.categories.map((category) => ({ ...category })),
    categoryAssignments: value.websites.map(convertCategoryAssignment),
  }
}
