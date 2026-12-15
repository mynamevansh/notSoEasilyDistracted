import { describe, expect, it, vi } from 'vitest'
import { requestTargetPermissionThenAdd } from '../src/popup/target-permission-flow.ts'

describe('requestTargetPermissionThenAdd', () => {
  it('requests only selected target origins before adding from the popup flow', async () => {
    const order: string[] = []
    const requestPermission = vi.fn(async (origins: string[]) => {
      order.push('permission')
      expect(origins).toEqual(['*://*.example.com/'])
      return true
    })
    const addTarget = vi.fn(async () => {
      order.push('add')
    })

    const resultPromise = requestTargetPermissionThenAdd(
      { domains: ['example.com'], scope: 'registrable-domain' },
      requestPermission,
      addTarget,
    )
    expect(requestPermission).toHaveBeenCalledOnce()
    expect(addTarget).not.toHaveBeenCalled()
    const result = await resultPromise

    expect(result).toBe('added')
    expect(order).toEqual(['permission', 'add'])
  })

  it('does not add the target when host permission is denied', async () => {
    const requestPermission = vi.fn(async () => false)
    const addTarget = vi.fn(async () => undefined)

    const result = await requestTargetPermissionThenAdd(
      { domains: ['example.com'], scope: 'hostname' },
      requestPermission,
      addTarget,
    )

    expect(result).toBe('denied')
    expect(requestPermission).toHaveBeenCalledWith(['*://example.com/'])
    expect(addTarget).not.toHaveBeenCalled()
  })
})
