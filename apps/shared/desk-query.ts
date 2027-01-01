export type ClaimTotals = {
  pending: number
  progress: number
  returns: number
  amountCents: number
  units: number
  stages: number[]
  missingTodo: number
  missingProgress: number
}
export type SearchBatch = { groups: Record<string, unknown[]> }

export function searchPath(text: string, types: string[]) {
  const keys = [...new Set(types.map(key => key === 'schedule' ? 'task' : key))]
  if (!keys.length) throw new Error('请选择搜索范围')
  return 'workbench?view=search&types=' + keys.join(',') + '&q=' + encodeURIComponent(text.trim())
}

// A plain workbench is returned by the previous API which ignores unknown query parameters.
export function isSearchBatch(value: unknown): value is SearchBatch {
  return !!value && typeof value === 'object' && 'groups' in value &&
    !!value.groups && typeof value.groups === 'object' && !Array.isArray(value.groups) &&
    Object.values(value.groups).every(Array.isArray)
}

export function expandClaims<T extends { pending: unknown[]; mine: unknown[] }>(desk: T, response?: SearchBatch): T {
  if (!response?.groups.pending || !response.groups.mine) return desk
  return { ...desk, pending: response.groups.pending, mine: response.groups.mine }
}

export function withMissing(count: number, totals?: ClaimTotals | null, progress = false) {
  return count + (progress ? totals?.missingProgress ?? 0 : totals?.missingTodo ?? 0)
}
