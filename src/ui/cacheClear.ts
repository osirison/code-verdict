/**
 * "Clear cache" in Settings (OpenSpec change add-clear-object-cache): the
 * confirm, the words, and the call.
 *
 * What is cleared is the downloaded repository history the reviews read from,
 * and nothing else. Settings live in settings.json, pods in the editor's own
 * state and sign-in in the secret store; none of them is under the cache folder,
 * and nothing here reaches any of them.
 *
 * The page posts one bare message. Whether anything is removed is decided here,
 * by the modal's answer, so a page that claims it was confirmed changes nothing.
 *
 * Self-contained on purpose: Settings gives it a cache and a way to say "working
 * now", and a later card can move the whole thing without touching the rest.
 */
import * as vscode from 'vscode';
import type { LocalGitPolicy } from '../localgit/localGitPolicy';
import { clearObjectCache, type ObjectCacheClearOutcome } from '../localgit/objectCache';

export const CLEAR_CACHE_TITLE = 'Clear the local cache?';
export const CLEAR_CACHE_DETAIL =
  'This removes the copies of repository history downloaded for reviews. Your settings, pods and sign-in are kept. A review that is running keeps its copy.';
export const CLEAR_BUTTON = 'Clear cache';
export const CLEARING_TEXT = 'Clearing the cache…';
export const CLEAR_FAILED_TEXT = 'The cache could not be cleared. Nothing else was changed.';

/** The cache to clear: its folder, and the policy its locks and leases are judged by. */
export interface ClearableCache {
  readonly root: string;
  readonly policy: LocalGitPolicy;
}

/**
 * Bytes as a person reads them: steps of 1024, whole bytes below 1 KB and one
 * decimal from there up. The size it is given is apparent size, not disk blocks,
 * so callers say "about".
 */
export function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 bytes';
  if (bytes < 1024) return bytes === 1 ? '1 byte' : String(Math.round(bytes)) + ' bytes';
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  // 1,048,575 bytes is 1024.0 KB when rounded, and reads as 1.0 MB.
  while (unit < units.length - 1 && Math.round(value * 10) / 10 >= 1024) {
    value /= 1024;
    unit += 1;
  }
  return value.toFixed(1) + ' ' + (units[unit] ?? 'GB');
}

function count(n: number, one: string, many: string): string {
  return String(n) + ' ' + (n === 1 ? one : many);
}

/** One plain sentence or two: what was freed, and anything that was kept or left. */
export function describeClearOutcome(outcome: ObjectCacheClearOutcome): string {
  if (outcome.refused === 'rootIsLink') return 'The cache folder is a link to another place, so nothing was removed.';
  if (outcome.refused === 'unreadable') return 'The cache folder could not be read, so nothing was removed.';
  const { removed, inUse, failed, leftAlone } = outcome;
  if (removed + inUse + failed + leftAlone === 0) return 'The cache was already empty.';
  const parts: string[] = [];
  parts.push(
    removed > 0
      ? 'Freed about ' + formatSize(outcome.bytesFreed) + '. Removed ' + count(removed, 'repository', 'repositories') + '.'
      : 'Nothing was removed.',
  );
  if (inUse > 0) {
    parts.push(
      inUse === 1
        ? 'Kept 1 repository that a running review is using.'
        : 'Kept ' + String(inUse) + ' repositories that running reviews are using.',
    );
  }
  if (failed > 0) parts.push('Could not remove ' + count(failed, 'repository', 'repositories') + '.');
  if (leftAlone > 0) parts.push('Left ' + count(leftAlone, 'folder', 'folders') + ' it could not identify.');
  return parts.join(' ');
}

export type CacheClearResult = { readonly confirmed: false } | { readonly confirmed: true; readonly line: string };

/**
 * Ask, and clear only if the answer is exactly the button. `onClearing` runs
 * once, after the answer and before the work, so the page can show it.
 */
export async function clearCacheAfterConfirm(cache: () => ClearableCache, onClearing: () => void): Promise<CacheClearResult> {
  // One at a time in this window, across Settings screens: a second clear from a
  // screen that was closed and reopened would otherwise find the first one's
  // locks and report those repositories as in use by a review.
  if (clearInFlight) return { confirmed: false };
  clearInFlight = true;
  try {
    const choice = await vscode.window.showWarningMessage(CLEAR_CACHE_TITLE, { modal: true, detail: CLEAR_CACHE_DETAIL }, CLEAR_BUTTON);
    if (choice !== CLEAR_BUTTON) return { confirmed: false };
    onClearing();
    // Asked for only now: a dismissed modal must not build the cache.
    const target = cache();
    const outcome = await clearObjectCache(target.root, target.policy);
    return { confirmed: true, line: describeClearOutcome(outcome) };
  } finally {
    clearInFlight = false;
  }
}

let clearInFlight = false;
