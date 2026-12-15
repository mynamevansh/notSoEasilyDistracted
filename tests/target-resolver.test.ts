import { describe, expect, it } from 'vitest'
import type {
  BlockingTarget,
  BlockingTargetScope,
} from '../src/types/blocking-target.ts'
import {
  getTargetMatchPatterns,
  findEqualSpecificityPatternOverlaps,
  resolveTargetForUrl,
} from '../src/engines/blocking/target-resolver.ts'

function target(
  id: string,
  scope: BlockingTargetScope,
  domains: string[],
  overrides: Partial<BlockingTarget> = {},
): BlockingTarget {
  return {
    id,
    name: id,
    scope,
    domains,
    isEnabled: true,
    source: 'manual',
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }
}

describe('resolveTargetForUrl', () => {
  it('builds host query patterns from resolver scope semantics', () => {
    expect(getTargetMatchPatterns(target('host', 'hostname', ['example.com']))).toEqual([
      '*://example.com/*',
    ])
    expect(getTargetMatchPatterns(target('domain', 'registrable-domain', ['example.com']))).toEqual([
      '*://*.example.com/*',
    ])
    expect(getTargetMatchPatterns(target('service', 'service', ['api.example.com', 'shop.example.net']))).toEqual([
      '*://*.api.example.com/*',
      '*://*.shop.example.net/*',
    ])
  })

  it('matches hostname targets exactly, including no subdomains', () => {
    const exact = target('exact', 'hostname', ['www.example.com'])

    expect(resolveTargetForUrl('https://www.example.com/path', [exact])).toMatchObject({
      status: 'matched',
      match: { targetId: 'exact', matchKind: 'exact-hostname' },
    })
    expect(resolveTargetForUrl('https://sub.www.example.com', [exact])).toMatchObject({
      status: 'unmatched',
    })
  })

  it('matches registrable-domain targets at the apex and every subdomain', () => {
    const root = target('root', 'registrable-domain', ['example.com'])

    expect(resolveTargetForUrl('https://example.com', [root])).toMatchObject({ status: 'matched' })
    expect(resolveTargetForUrl('https://a.b.example.com', [root])).toMatchObject({
      status: 'matched',
      match: { targetId: 'root', matchKind: 'subtree' },
    })
  })

  it('matches each service hostname and its subdomains', () => {
    const service = target('service', 'service', ['api.example.com', 'shop.example.net'])

    expect(resolveTargetForUrl('https://v2.api.example.com', [service])).toMatchObject({
      status: 'matched',
      match: { targetId: 'service', matchedDomain: 'api.example.com' },
    })
  })

  it('uses DNS label boundaries when matching subdomains', () => {
    expect(resolveTargetForUrl('https://notexample.com', [
      target('root', 'registrable-domain', ['example.com']),
    ])).toMatchObject({ status: 'unmatched' })
  })

  it('chooses the most specific domain, then exact-only over subtree', () => {
    const result = resolveTargetForUrl('https://shop.example.com', [
      target('root', 'registrable-domain', ['example.com']),
      target('subtree', 'service', ['shop.example.com']),
      target('exact', 'hostname', ['shop.example.com']),
    ])

    expect(result).toMatchObject({ status: 'matched', match: { targetId: 'exact' } })
  })

  it('returns a conflict for equal highest-specificity matches without selecting by order', () => {
    const service = target('service', 'service', ['app.example.com'])
    const root = target('root', 'service', ['app.example.com'])

    const first = resolveTargetForUrl('https://app.example.com', [service, root])
    const reversed = resolveTargetForUrl('https://app.example.com', [root, service])

    expect(first).toMatchObject({ status: 'conflict' })
    expect(reversed).toMatchObject({ status: 'conflict' })
    if (first.status === 'conflict' && reversed.status === 'conflict') {
      expect(first.candidates.map(({ targetId }) => targetId).sort()).toEqual(['root', 'service'])
      expect(reversed.candidates.map(({ targetId }) => targetId).sort()).toEqual(['root', 'service'])
    }
  })

  it('limits an existing conflict to URLs matched by its candidates', () => {
    const existingConflict = [
      target('service', 'service', ['app.example.com']),
      target('root', 'service', ['app.example.com']),
      target('other', 'hostname', ['unrelated.example.net']),
    ]

    expect(resolveTargetForUrl('https://app.example.com', existingConflict)).toMatchObject({
      status: 'conflict',
    })
    expect(resolveTargetForUrl('https://unrelated.example.net', existingConflict)).toMatchObject({
      status: 'matched',
      match: { targetId: 'other' },
    })
  })

  it('excludes disabled targets', () => {
    expect(resolveTargetForUrl('https://example.com', [
      target('disabled', 'registrable-domain', ['example.com'], { isEnabled: false }),
    ])).toMatchObject({ status: 'unmatched' })
  })

  it('returns unmatched for an unconfigured destination', () => {
    expect(resolveTargetForUrl('https://elsewhere.net', [
      target('root', 'registrable-domain', ['example.com']),
    ])).toMatchObject({ status: 'unmatched', hostname: 'elsewhere.net' })
  })

  it.each([
    ['not a URL', 'invalid-url'],
    ['ftp://example.com', 'unsupported-protocol'],
    ['javascript:alert(1)', 'unsupported-protocol'],
    ['https://localhost/path', 'localhost-not-allowed'],
  ])('rejects invalid or unsupported URL %s', (url, code) => {
    expect(resolveTargetForUrl(url, [])).toMatchObject({ status: 'invalid-url', code })
  })

  it.each([
    'https://alice@example.com/path',
    'http://:secret@example.com/path',
    'https://alice:secret@example.com/path',
  ])('rejects URL credentials without exposing them: %s', (url) => {
    const result = resolveTargetForUrl(url, [
      target('bad-domain', 'hostname', ['not a domain']),
    ])

    expect(result).toMatchObject({
      status: 'invalid-url',
      code: 'url-credentials-not-allowed',
      message: expect.not.stringContaining('alice'),
      invalidTargets: [{ targetIndex: 0, targetId: 'bad-domain', code: 'invalid-domain' }],
    })
    expect(JSON.stringify(result)).not.toContain('secret')
  })

  it('continues to resolve ordinary HTTP and HTTPS URLs', () => {
    const configured = [target('example', 'registrable-domain', ['example.com'])]

    expect(resolveTargetForUrl('http://example.com/path', configured)).toMatchObject({
      status: 'matched',
      match: { targetId: 'example' },
    })
    expect(resolveTargetForUrl('https://example.com/path', configured)).toMatchObject({
      status: 'matched',
      match: { targetId: 'example' },
    })
  })

  it('normalizes URL case, trailing dots and ports while ignoring path components', () => {
    const result = resolveTargetForUrl(
      'HTTPS://WWW.Example.COM.:8443/a?query=1#part',
      [target('exact', 'hostname', ['www.example.com'])],
    )

    expect(result).toMatchObject({
      status: 'matched',
      hostname: 'www.example.com',
      match: { targetId: 'exact', matchedDomain: 'www.example.com' },
    })
  })

  it('normalizes Unicode and Punycode target domains to the same hostname', () => {
    const result = resolveTargetForUrl('https://xn--bcher-kva.example', [
      target('unicode', 'hostname', ['bücher.example']),
    ])

    expect(result).toMatchObject({
      status: 'matched',
      hostname: 'xn--bcher-kva.example',
      match: { targetId: 'unicode', matchedDomain: 'xn--bcher-kva.example' },
    })
  })

  it('reports an invalid target and still resolves a separate valid target', () => {
    const result = resolveTargetForUrl('https://example.com', [
      target('bad', 'hostname', ['not a domain']),
      target('good', 'hostname', ['example.com']),
    ])

    expect(result).toMatchObject({
      status: 'matched',
      match: { targetId: 'good' },
      invalidTargets: [{ targetIndex: 0, targetId: 'bad', code: 'invalid-domain' }],
    })
  })

  it('reports normalized duplicate domains within a target as invalid', () => {
    const result = resolveTargetForUrl('https://example.com', [
      target('duplicates', 'service', ['EXAMPLE.com', 'example.com.']),
    ])

    expect(result).toMatchObject({
      status: 'unmatched',
      invalidTargets: [{ targetId: 'duplicates', code: 'invalid-domain' }],
    })
  })

  it('does not mutate target data', () => {
    const targets = [
      target('service', 'service', ['BÜCHER.example', 'shop.example.com']),
      target('bad', 'hostname', ['bad domain']),
    ]
    const before = structuredClone(targets)

    resolveTargetForUrl('https://shop.example.com/path', targets)

    expect(targets).toEqual(before)
  })
})

describe('findEqualSpecificityPatternOverlaps', () => {
  it('finds a service-pattern conflict while ignoring broader and more-specific overlaps', () => {
    const existing = target('existing', 'service', ['api.example.com'])

    expect(findEqualSpecificityPatternOverlaps(
      existing,
      target('same', 'service', ['api.example.com']),
    )).toEqual([{
      leftDomain: 'api.example.com',
      rightDomain: 'api.example.com',
      hostnameLabelCount: 3,
      exactOnly: false,
    }])
    expect(findEqualSpecificityPatternOverlaps(
      existing,
      target('broader', 'registrable-domain', ['example.com']),
    )).toEqual([])
    expect(findEqualSpecificityPatternOverlaps(
      existing,
      target('exact', 'hostname', ['api.example.com']),
    )).toEqual([])
  })

  it('finds equal-specificity intersections across registrable and service scopes', () => {
    expect(findEqualSpecificityPatternOverlaps(
      target('registrable', 'registrable-domain', ['example.com']),
      target('service', 'service', ['example.com', 'shop.example.net']),
    )).toEqual([{
      leftDomain: 'example.com',
      rightDomain: 'example.com',
      hostnameLabelCount: 2,
      exactOnly: false,
    }])
  })
})
