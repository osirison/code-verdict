/**
 * Wording helpers for the renderers. The nouns themselves always come from the
 * active provider (`platform/provider.ts` `Vocabulary`); this file only shapes
 * them for the position they appear in, plus the one phrase that is not a noun
 * and still has to read the same everywhere it appears.
 */
import type { Vocabulary } from '../platform/provider';
import type { RunLifecycle } from '../domain/harnessLifecycle';

export type { Vocabulary };

/** Sentence-case a noun for a heading: "merge requests" → "Merge requests". */
export function cap(noun: string): string {
  return noun.charAt(0).toUpperCase() + noun.slice(1);
}

/** `1 merge request` / `3 merge requests` — the count decides the form. */
export function countOf(vocabulary: Vocabulary, count: number): string {
  return `${count} ${count === 1 ? vocabulary.changeRequestNoun : vocabulary.changeRequestNounPlural}`;
}

/** `1 project` / `4 projects`. */
export function repoCountOf(vocabulary: Vocabulary, count: number): string {
  return `${count} ${count === 1 ? vocabulary.repoNoun : vocabulary.repoNounPlural}`;
}

/**
 * "under a minute" / "about 12 minutes" / "about an hour" — a wait, rounded to
 * what a person would say. `undefined` when the platform reported no wait: a
 * made-up number is worse than none, because the user schedules around it.
 *
 * One spelling, because two surfaces show the same wait — the dashboard's
 * load failure and the status bar's paused segment — and two roundings of one
 * number read as two different facts.
 */
export function approxDelay(seconds: number | undefined): string | undefined {
  if (seconds === undefined || !Number.isFinite(seconds)) return undefined;
  if (seconds <= 90) return 'under a minute';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `about ${minutes} minutes`;
  const hours = Math.round(minutes / 60);
  return hours === 1 ? 'about an hour' : `about ${hours} hours`;
}

/**
 * `0:42`, `12:07` — a stopwatch, not a duration phrase. One spelling for
 * every surface that ticks a run's elapsed time (the active review screen
 * and the sidebar's active-run list, design.md D14: "every surface projects
 * the same current truth") — two independent formatters over the same
 * millisecond count is exactly how they could read a run's age differently.
 */
export function elapsedClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/**
 * How long the `upToDate` stage stays up after a refresh that found nothing
 * new (C68). One value for the dashboard, the sidebar and the palette.
 */
export const UP_TO_DATE_MS = 700;

/**
 * The stage line's wording (C68): what a click is waiting for, in one place so
 * every screen and the action table in `clickFeedback.ts` say the same thing.
 * Keys, not strings, in the table — and the platform noun, where a stage has
 * one, comes from the active `Vocabulary` (the vocabulary test bans literals).
 * With no vocabulary given the neutral contract's own words are used; the
 * dispatcher gets one from the screen (`AppRoute.onStageVocabulary`).
 */
export type StageKey =
  | 'working'
  | 'preparingReview'
  | 'checkingModel'
  | 'loadingChangeRequests'
  | 'loadingDiff'
  | 'loadingNewDiff'
  | 'savingDecisions'
  | 'approving'
  | 'thinking'
  | 'checkingForUpdates'
  | 'loadingThreads'
  | 'resolvingThread'
  | 'reopening'
  | 'sendingReply'
  | 'checkingConnection'
  | 'scanningAgentFolders'
  | 'clearingCache'
  | 'lookingUp'
  | 'saving'
  | 'upToDate'
  | 'couldNotOpenPage';

export function stageText(key: StageKey, vocabulary?: Vocabulary): string {
  switch (key) {
    case 'working':
      return 'Working…';
    case 'preparingReview':
      return 'Preparing the review…';
    case 'checkingModel':
      return 'Checking the model…';
    case 'loadingChangeRequests':
      return `Loading ${vocabulary?.changeRequestNounPlural ?? 'change requests'}…`;
    case 'loadingDiff':
      return 'Loading the diff…';
    case 'loadingNewDiff':
      return 'Loading the new diff…';
    case 'savingDecisions':
      return 'Saving your decisions…';
    case 'approving':
      return 'Approving…';
    case 'thinking':
      return 'Thinking…';
    case 'checkingForUpdates':
      return 'Checking for updates…';
    case 'loadingThreads':
      return 'Loading threads…';
    case 'resolvingThread':
      return 'Resolving the thread…';
    case 'reopening':
      return 'Reopening…';
    case 'sendingReply':
      return 'Sending reply…';
    case 'checkingConnection':
      return 'Checking the connection…';
    case 'scanningAgentFolders':
      return 'Scanning agent folders…';
    case 'clearingCache':
      return 'Clearing the cache…';
    case 'lookingUp':
      return 'Looking up…';
    case 'saving':
      return 'Saving…';
    // What a refresh that found nothing new says for a moment before it is done.
    case 'upToDate':
      return 'Up to date';
    // Not a stage but the answer when the browser did not open a link; kept
    // here so every click's wording lives in one place.
    case 'couldNotOpenPage':
      return 'Could not open the page';
    default: {
      const exhaustive: never = key;
      return exhaustive;
    }
  }
}

/**
 * The compact, public label for a `RunProjection.lifecycle` value (task
 * 14.1/14.3, design.md D14). One spelling shared by the active review
 * screen and the sidebar's active-run list — two label maps over the same
 * lifecycle value is exactly how the two could disagree about what a run is
 * doing right now.
 */
export function runLifecycleLabel(lifecycle: RunLifecycle): string {
  switch (lifecycle) {
    case 'queued':
      return 'Queued';
    case 'planning':
      return 'Planning';
    case 'investigating':
      return 'Investigating';
    case 'verifying':
      return 'Verifying';
    case 'completing':
      return 'Completing';
    case 'waiting':
      return 'Waiting';
    case 'paused':
      return 'Paused';
    case 'resuming':
      return 'Resuming';
    case 'cancelling':
      return 'Cancelling';
    case 'cancelled':
      return 'Cancelled';
    case 'succeeded':
      return 'Succeeded';
    case 'failed':
      return 'Failed';
    case 'interrupted':
      return 'Interrupted';
    default: {
      const exhaustive: never = lifecycle;
      return exhaustive;
    }
  }
}
