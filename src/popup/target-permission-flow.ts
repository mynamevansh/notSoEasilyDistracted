import { getTargetMatchPatterns } from '../engines/blocking/target-resolver.ts'
import type { AddTargetInput } from '../services/target-management-service.ts'
import type { BlockingTarget } from '../types/blocking-target.ts'

export type PermissionRequest = (origins: string[]) => Promise<boolean>

export async function requestTargetPermissionThenAdd(
  input: AddTargetInput,
  requestPermission: PermissionRequest,
  addTarget: () => Promise<unknown>,
): Promise<'added' | 'denied'> {
  const target: BlockingTarget = {
    id: 'permission-preview',
    name: input.name?.trim() || input.domains[0] || 'Target',
    scope: input.scope ?? 'registrable-domain',
    domains: input.domains,
    isEnabled: true,
    source: input.source ?? 'manual',
    ...(input.catalogueId === undefined ? {} : { catalogueId: input.catalogueId }),
    createdAt: 0,
    updatedAt: 0,
  }
  const origins = getTargetMatchPatterns(target).map((pattern) => pattern.replace(/\/\*$/, '/'))
  const permissionPromise = requestPermission([...new Set(origins)])
  if (!(await permissionPromise)) return 'denied'
  await addTarget()
  return 'added'
}
