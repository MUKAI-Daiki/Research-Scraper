import type { SearchQuery } from '@/types';
import { executeSearchApi, type ExecuteSearchApiResponse } from '@/lib/api';

export async function executeSearch(query: SearchQuery): Promise<ExecuteSearchApiResponse> {
  return executeSearchApi(query);
}
