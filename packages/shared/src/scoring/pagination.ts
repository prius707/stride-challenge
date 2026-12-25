import {
  DEFAULT_LEADERBOARD_PAGE_SIZE,
  MAX_LEADERBOARD_PAGE_SIZE,
} from '../constants.js';
import type { PaginatedRankedResult, PaginationOptions } from './types.js';

/**
 * Slices a fully ranked list into a deterministic page while ALWAYS surfacing
 * `currentUserEntry` from the full ranking so the UI can pin the logged-in user
 * regardless of which page is currently displayed.
 */
export function paginateRankedEntries<T extends { userId: string }>(
  rankedEntries: readonly T[],
  currentUserId?: string | null,
  options: PaginationOptions = {},
): PaginatedRankedResult<T> {
  const rawPageSize = options.pageSize ?? DEFAULT_LEADERBOARD_PAGE_SIZE;
  const pageSize = Math.min(
    MAX_LEADERBOARD_PAGE_SIZE,
    Math.max(1, Math.trunc(rawPageSize)),
  );
  const totalItems = rankedEntries.length;
  const totalPages = totalItems === 0 ? 0 : Math.ceil(totalItems / pageSize);

  const rawPage = options.page ?? 1;
  const page = Math.max(1, Math.trunc(rawPage));

  const startIndex = (page - 1) * pageSize;
  const items = rankedEntries.slice(startIndex, startIndex + pageSize);

  const currentUserEntry = currentUserId
    ? (rankedEntries.find((entry) => entry.userId === currentUserId) ?? null)
    : null;

  return {
    items,
    page,
    pageSize,
    totalItems,
    totalPages,
    currentUserEntry,
  };
}
