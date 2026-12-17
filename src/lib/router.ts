import type { PageId } from '../types/trading.ts'

export const pageRouteSegments: Record<PageId, string> = {
  dashboard: '',
  trades: 'trades',
  funds: 'funds',
  analysis: 'analysis',
  correlation: 'correlation',
  quality: 'execution-quality',
  strategies: 'strategies',
  symbols: 'symbols',
  settings: 'settings',
}

const segmentToPage = new Map<string, PageId>([
  ['', 'dashboard'],
  ['dashboard', 'dashboard'],
  ['trades', 'trades'],
  ['funds', 'funds'],
  ['analysis', 'analysis'],
  ['correlation', 'correlation'],
  ['execution-quality', 'quality'],
  ['strategies', 'strategies'],
  ['symbols', 'symbols'],
  ['settings', 'settings'],
])

export function normalizeBase(base = '/'): string {
  if (!base) return '/'
  const leading = base.startsWith('/') ? base : '/' + base
  return leading.endsWith('/') ? leading : leading + '/'
}

export function pageToPath(id: PageId, base = '/'): string {
  const root = normalizeBase(base)
  const segment = pageRouteSegments[id]
  return segment ? root + segment : root
}

export function parsePageFromPath(pathname: string, base = '/'): PageId {
  const root = normalizeBase(base)
  let rest = pathname
  if (rest.startsWith(root)) {
    rest = rest.slice(root.length)
  } else if (root !== '/' && rest === root.slice(0, -1)) {
    rest = ''
  } else if (rest.startsWith('/')) {
    rest = rest.slice(1)
  }
  const firstSegment = rest.split('/')[0]?.trim().toLowerCase() ?? ''
  return segmentToPage.get(firstSegment) ?? 'dashboard'
}
