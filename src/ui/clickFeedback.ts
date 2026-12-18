/**
 * The click-feedback action table (C68). No `vscode` import: the page script
 * in `theme.ts` is built from it at render time and the dispatcher in
 * `appSurface.ts` reads it per click, so both sides agree on what each click
 * is by construction.
 *
 * One entry per `<screen>:<message type>`. The screen is the route id up to the
 * first colon, so the changeset review is `changesetReview:*` here (the click
 * map calls it `csreview:*`). `appBack`, posted by the shell's own back
 * button, is `app:appBack`.
 *
 * `kind` is what the page does with the control when the click starts:
 * - `none`     no feedback: the message carries no clickId (draft saves and
 *              debounced commits ride along with a click and must not mark it);
 * - `local`    the control is marked busy;
 * - `work`     also `aria-disabled`: platform or model work;
 * - `navigate` like `work`, and the newest click wins;
 * - `external` like `work`: opens a web page, clears when the host is done.
 * `stage` is the first stage line, posted by the dispatcher before the handler
 * runs; a handler may post later ones with `AppRoute.stage`. `retryable`
 * offers Retry on the error line (the same message goes out again).
 *
 * A message type with no entry gets the default (`local`, no stage, no Retry),
 * so a screen that has not been walked yet still answers.
 */
import { toScmError } from '../platform/errors';
import { redactSecrets } from '../app/harnessActivitySanitizer';
import type { StageKey } from './vocab';

export type ClickKind = 'none' | 'local' | 'work' | 'navigate' | 'external';

export interface ClickAction {
  kind: ClickKind;
  stage?: StageKey;
  retryable?: boolean;
}

const DEFAULT_ACTION: ClickAction = { kind: 'local' };

/** Typed text the page flushes on a click or a timer: never a click of its own. */
const SILENT: ClickAction = { kind: 'none' };

/** The review screen's and the changeset review's messages are one set (they share `reviewFlowHtml.ts`). */
const REVIEW_FLOW_ACTIONS: Readonly<Record<string, ClickAction>> = {
  setInstructions: SILENT,
  commitInstructions: SILENT,
  askDraft: SILENT,
  editSummary: SILENT,
  setNote: SILENT,
  run: { kind: 'work', stage: 'preparingReview', retryable: true },
  resumeFromCheckpoint: { kind: 'work', stage: 'preparingReview', retryable: true },
  retryRun: { kind: 'work', stage: 'preparingReview', retryable: true },
  rerun: { kind: 'work', stage: 'preparingReview', retryable: true },
  retryLoad: { kind: 'work', stage: 'loadingDiff', retryable: true },
  submit: { kind: 'work', stage: 'savingDecisions' },
  retrySubmit: { kind: 'work', stage: 'savingDecisions' },
  reanchor: { kind: 'work', stage: 'loadingNewDiff', retryable: true },
  approve: { kind: 'work', stage: 'approving', retryable: true },
  ask: { kind: 'work', stage: 'thinking' },
  // A site link on the page (C70): one message for every item word.
  openWeb: { kind: 'external' },
  backToDashboard: { kind: 'navigate' },
  openTuning: { kind: 'navigate' },
  openChangeset: { kind: 'navigate' },
  trackReplies: { kind: 'navigate' },
  reviewSingle: { kind: 'navigate' },
};

export const CLICK_ACTIONS: Readonly<Record<string, ClickAction>> = {
  'app:appBack': { kind: 'navigate' },
  'dashboard:refresh': { kind: 'work', stage: 'checkingForUpdates', retryable: true },
  'dashboard:selectPod': { kind: 'work', stage: 'loadingChangeRequests', retryable: true },
  'dashboard:switchPod': { kind: 'local' },
  'dashboard:addRepos': { kind: 'local' },
  'dashboard:filters': { kind: 'local' },
  'dashboard:openCr': { kind: 'navigate' },
  'dashboard:openChangeset': { kind: 'navigate' },
  'dashboard:newChangeset': { kind: 'local' },
  'dashboard:openWeb': { kind: 'external' },
  'posted:openWeb': { kind: 'external' },
  'changeset:openWeb': { kind: 'external' },
  'posted:refresh': { kind: 'work', stage: 'loadingThreads', retryable: true },
  'posted:backToDashboard': { kind: 'navigate' },
  'posted:rerun': { kind: 'navigate' },
  'posted:toggleArchived': { kind: 'local' },
  'posted:selectReview': { kind: 'local' },
  'posted:toggleThread': { kind: 'local' },
  'posted:secondOpinion': { kind: 'local' },
  'posted:resolve': { kind: 'work', stage: 'resolvingThread', retryable: true },
  'posted:concede': { kind: 'work', stage: 'working', retryable: true },
  'posted:reply': { kind: 'work', stage: 'sendingReply' },
  'posted:replyDraft': SILENT,
  'changeset:openMember': { kind: 'navigate' },
  'changeset:openFinding': { kind: 'navigate' },
  'changeset:reviewTogether': { kind: 'navigate' },
  'changeset:removeChangeset': { kind: 'local' },
  'changeset:back': { kind: 'navigate' },
  'changeset:retry': { kind: 'work', stage: 'loadingDiff', retryable: true },
  'settings:testConnection': { kind: 'work', stage: 'checkingConnection', retryable: true },
  'settings:rotateToken': { kind: 'local' },
  'settings:openSettingsJson': { kind: 'local' },
  'settings:setNotification': { kind: 'local', stage: 'saving' },
  'settings:setQuietMode': { kind: 'local', stage: 'saving' },
  'settings:setDigestCadence': { kind: 'local', stage: 'saving' },
  'settings:setContextBudget': { kind: 'local', stage: 'saving' },
  'settings:setContextToggle': { kind: 'local', stage: 'saving' },
  'settings:setHarnessNumber': { kind: 'local', stage: 'saving' },
  'settings:setHarnessMinRisk': { kind: 'local', stage: 'saving' },
  // Choosing which layer to edit writes nothing: it only repaints.
  'settings:setEditingLayer': { kind: 'local' },
  'settings:setProfile': { kind: 'local', stage: 'saving' },
  'settings:resetProfiledSetting': { kind: 'local', stage: 'saving' },
  'settings:setSetting': { kind: 'local', stage: 'saving' },
  'settings:resetSetting': { kind: 'local', stage: 'saving' },
  'settings:addAgentLocation': { kind: 'work', stage: 'scanningAgentFolders' },
  'settings:removeAgentLocation': { kind: 'work', stage: 'scanningAgentFolders' },
  'settings:clearCache': { kind: 'work', stage: 'clearingCache' },
  'tuning:applySuggestion': { kind: 'work', stage: 'saving' },
  'onboarding:goStep': { kind: 'local' },
  'onboarding:testConnection': { kind: 'work', stage: 'checkingConnection', retryable: true },
  'onboarding:useSession': { kind: 'work', stage: 'checkingConnection', retryable: true },
  'onboarding:addSource': { kind: 'work', stage: 'lookingUp' },
  'onboarding:removeSource': { kind: 'local' },
  'onboarding:toggleProject': { kind: 'local' },
  'onboarding:createPod': { kind: 'work', stage: 'saving' },
  // Typed into the name box: rides along with a click, never a click of its own.
  'onboarding:setName': SILENT,
  ...Object.fromEntries(Object.entries(REVIEW_FLOW_ACTIONS).map(([type, action]) => [`review:${type}`, action])),
  ...Object.fromEntries(Object.entries({
    ...REVIEW_FLOW_ACTIONS,
    // A changeset has no single change request to approve: the click only goes to the dashboard.
    approve: { kind: 'navigate' },
    // "Re-anchor" on a changeset starts a whole new review (click map, csreview:reanchor).
    reanchor: { kind: 'work', stage: 'preparingReview', retryable: true },
  } satisfies Record<string, ClickAction>).map(([type, action]) => [`changesetReview:${type}`, action])),
};

/** The screen a route id belongs to: `changesetReview:abc` is `changesetReview`. */
export function screenOfRoute(routeId: string | undefined): string {
  return (routeId ?? '').split(':')[0] ?? '';
}

export function clickActionKey(routeId: string | undefined, messageType: string): string {
  return messageType === 'appBack' ? 'app:appBack' : `${screenOfRoute(routeId)}:${messageType}`;
}

/** Whether the table has an entry for this exact key (not inherited ones like `constructor`). */
export function isClickAction(key: string): boolean {
  return Object.prototype.hasOwnProperty.call(CLICK_ACTIONS, key);
}

export function clickAction(key: string): ClickAction {
  return CLICK_ACTIONS[key] ?? DEFAULT_ACTION;
}

const KIND_LETTER: Record<ClickKind, string> = { none: 'n', local: 'l', work: 'w', navigate: 'v', external: 'x' };

/**
 * The table as the page needs it: `{"review:run":"wr"}` — one letter for the
 * kind, then `r` when retryable. Compact on purpose: it rides inside the
 * shell's one script, whose size is budgeted (`appShell.test.ts`). Stage
 * wording is not sent; the host posts it.
 */
export function clickFlagsJson(): string {
  const flags: Record<string, string> = {};
  for (const [key, action] of Object.entries(CLICK_ACTIONS)) {
    flags[key] = `${KIND_LETTER[action.kind]}${action.retryable ? 'r' : ''}`;
  }
  return JSON.stringify(flags);
}

/**
 * Plain words for a failed click: the same text the review screen's error
 * panel shows (`toScmError(...).message`), with anything credential-shaped and
 * every web address taken out, collapsed to one line and capped. No stack,
 * no URL, no token ever reaches the page this way.
 */
export function clickErrorText(error: unknown): string {
  const message = toScmError(error).message;
  const words = redactSecrets(message)
    .split(/\s+/)
    .filter((word) => word !== '' && !/^[a-z][a-z0-9+.-]*:\/\//i.test(word));
  const text = words.join(' ').slice(0, 300).trim();
  return text === '' ? 'Something went wrong.' : text;
}
