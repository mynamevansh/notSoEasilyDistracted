import { validateBlockingTarget } from '../types/blocking-target.ts'
import type {
  TargetManagementData,
  TargetCategoryAssignment,
  Website,
} from '../types/website-management.ts'
import { validateWebsiteManagementData } from '../storage/website-management-repository.ts'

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

export function convertWebsiteManagementDataToTargetManagementData(
  value: unknown,
): TargetManagementData {
  const validated = validateWebsiteManagementData(value)

  return {
    version: 2,
    targets: validated.websites.map(convertWebsite),
    categories: validated.categories.map((category) => ({ ...category })),
    categoryAssignments: validated.websites.map(convertCategoryAssignment),
  }
}
