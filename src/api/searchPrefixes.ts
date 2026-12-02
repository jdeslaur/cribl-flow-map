/**
 * Cribl Search APIs answer on two shapes depending on deployment: the Leader-level `/search/...`
 * paths and the Search worker-group context `/m/<group>/search/...`. Callers try both, in order,
 * and keep whichever prefix answered — see `searchJobs.ts` and `savedSearches.ts`.
 */
export const DEFAULT_SEARCH_WORKER_GROUP = 'default_search'

export function searchPrefixes(searchWorkerGroup?: string): string[] {
  const g = searchWorkerGroup?.trim() || DEFAULT_SEARCH_WORKER_GROUP
  return ['search', `m/${g}/search`]
}
