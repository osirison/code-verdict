/**
 * The review-flow screens (spec/README.md §3–§8) as pure renderers:
 * Run review → Running (with the failure card) → Triage (split / queue / in-diff)
 * → Clean bill → Summary (with the submit-failure banner) → Submitted.
 */
import type { CandidateBucket } from '../domain/agentResponse';
import { DEFAULT_EFFORT_LEVEL, EFFORT_LEVELS, type EffortLevel } from '../domain/effort';
import { isReviewItemAnchored, type Category, type Criteria, type ReviewItem, type Severity, type Verdict } from '../domain/types';
import type { AgentDescriptor, ModelDescriptor } from '../app/agents';
import type { AttachmentWarning } from '../app/attachments';
import type { Attachment } from '../app/reviewContext';
import type { HunkLine } from '../domain/diffHunks';
import type { LinkedWorkItem, ReviewContextEntry } from '../app/reviewContext';
import type { ActivityEvent, CoverageProgress, Limitation, PlanItem, RunProjection } from '../domain/harnessActivity';
import type { AttemptNumber, LineageId, ResultCompleteness, RunLifecycle } from '../domain/harnessLifecycle';
import type { ProtocolProvenance } from '../domain/harnessEvidence';
import type { CompletionBlockerDetail } from '../app/harnessCompletion';
import { planHistory } from '../app/harnessActivityPlan';
import { lifecycleForPhase, orderActivity, reduceActivity } from '../app/harnessActivityProjection';
import type { Vocabulary } from './vocab';
import { cap, countOf, elapsedClock, runLifecycleLabel } from './vocab';
import { escapeHtml as e } from './dashboardHtml';
import { renderPage, renderWebLink, type RouteAssets } from './theme';
import { MARKDOWN_CSS, renderMarkdown } from './markdown';

export type FlowScreen = 'agent' | 'running' | 'triage' | 'clean' | 'summary' | 'submitting' | 'done';

/**
 * What the submit is doing, mirrored from the provider. Submitting is the
 * longest operation in the product and used to run behind an unchanged summary
 * screen, so it looked like the panel had frozen (#42).
 */
export interface SubmitProgressView {
  stage: 'comments' | 'summary' | 'verdict';
  posted: number;
  total: number;
}

export interface FlowHeaderInfo {
  refLabel: string;
  projectPath: string;
  branch: string;
  fileCount: number;
  added: number;
  removed: number;
  /**
   * Set while the diff of the revision that was reviewed is still being read
   * (`loading`) or cannot be read (`unavailable`). The counts above are then not
   * shown: the forge's would describe a different change and a zero would be a
   * claim. Absent when the counts are the reviewed revision's own.
   */
  reviewedDiff?: 'loading' | 'unavailable';
  title: string;
}

export interface TriageItemView {
  item: ReviewItem;
  verdict?: Verdict;
  applyFix?: boolean;
  thread: Array<{ label: string; text: string }>;
  projectLabel?: string;
  refLabel?: string;
  /** The member's address on the site (C70); absent in the demo pod and for an off-site address, and the label stays plain. */
  refUrl?: string;
  /** New commits moved this finding off the line the agent read (spec §5). */
  lineMoved?: boolean;
  /**
   * The sides of a cross finding its comment may be re-targeted to
   * (handoff §16: "spans[0] by convention, overridable in the UI").
   * Only sides that resolve to a real added-line anchor appear here.
   */
  crossTargets?: Array<{ repoId: string; number: string; location: string; active: boolean }>;
  /**
   * The finding's in-progress ask text, held by the panel (task 9.3): a
   * flow-body patch re-renders #ask, and the panel used to hold no copy of
   * its text at all, so the half-typed question was wiped — REGIONS_SCRIPT
   * restores focus and selection, never `value` (design D8).
   */
  askDraft?: string;
}

/**
 * What the agent was told this change is for, as the triage screen shows it.
 * `entries` are the same `ReviewContext` values `renderReviewContextPrompt`
 * was built from — never a second derivation, which could disagree with what
 * was actually reviewed.
 */
export interface ReviewContextView {
  /**
   * Open or collapsed. Kept in the panel rather than in a `<details>` element
   * because the region patch (#39) replaces `#flow-body` wholesale on every
   * verdict, which would slam an open box shut mid-triage.
   */
  open: boolean;
  /**
   * The run sent less than what follows — it capped or summarized a description
   * to fit. The panel answers this from the record the run saved with its result
   * (`runCutTheDescription`), never from a guess at what the run would do; a run
   * saved before that record existed answers `false`.
   */
  truncated: boolean;
  /** One block per change request under review; `label` names the member in changeset scope. */
  entries: readonly ReviewContextEntry[];
  /**
   * Site addresses of the read linked items (C70), keyed `<entry index>:<number>`.
   * Apart from `entries` so the prompt's own values are not touched; an item
   * with no key here stays plain text.
   */
  itemUrls?: Readonly<Record<string, string>>;
}

export interface ChangesetReviewScope {
  id: string;
  name: string;
  /** Branch- and manual-detected changesets have no linked issue. */
  linkedIssue?: string;
  /** Set only when the linked issue was matched to a work item in one of the members' projects (C70). */
  linkedIssueUrl?: string;
  /** Each member for the done screen (C70): its label, and its address when it has one. */
  members?: Array<{ label: string; url?: string }>;
  memberCount: number;
  projectCount: number;
  refs: string[];
  repoLabels?: Record<string, string>;
}

export interface AutoContextItemView {
  id: string;
  kind: 'title' | 'description' | 'linkedItem';
  label: string;
  detail?: string;
  enabled: boolean;
}

export interface ContextUsageView {
  usedTokens: number;
  totalTokens: number;
}

export interface FlowViewState {
  /** Platform nouns for the active pod's provider — never hardcoded here. */
  vocabulary: Vocabulary;
  screen: FlowScreen;
  /** Set only while `screen` is 'submitting'. */
  submitProgress?: SubmitProgressView;
  header: FlowHeaderInfo;
  agents: AgentDescriptor[];
  agentId: string;
  agentOpen: boolean;
  /** Copilot chat models. Empty when Copilot is absent — the screen says so rather than showing an empty picker. */
  models: ModelDescriptor[];
  /** Unset when no model is available, and whenever the demo agent is selected. */
  modelId?: string;
  modelOpen: boolean;
  effort: EffortLevel;
  effortOpen: boolean;
  /** A retained finding set makes a differently instructed re-run non-comparable. */
  effortComparisonDisclosure: boolean;
  /** What reconciliation silently changed — a stale agent or model. Rendered on the screen, not as a toast. */
  selectionNotices: string[];
  /** Agent files that could not be parsed. Reported as a count with the detail behind it. */
  skippedAgents: Array<{ path: string; reason: string }>;
  criteria: Criteria;
  /** Explicit and typed-reference attachments that will be sent with this run. */
  attachments: readonly Attachment[];
  /** One independently enabled item per auto-derived source value. */
  autoContextItems: readonly AutoContextItemView[];
  /** Absent when disabled, unavailable, unknown, or the selected agent uses no model. */
  contextUsage?: ContextUsageView;
  /** Typed references that currently name no unique workspace target. */
  unresolvedContextReferences: readonly string[];
  /** "56% accepted in this pod" — undefined hides the tuning link. */
  acceptRate?: number;
  /**
   * The signed-in user opened this change request. Optional because the answer
   * can be genuinely unknown — `Pod.username` is optional, so a pod that has
   * not resolved one yet cannot tell. Unknown must render as *not* the author:
   * the platform's own refusal (`verdictRefused`, platform/errors.ts) is the
   * backstop, and hiding the controls on a guess would strip a reviewer of the
   * verdict they are entitled to give.
   */
  selfAuthored?: boolean;
  // running
  /**
   * The shared reducer's own projection for this run (task 14.1, design.md
   * D14) — the *only* source the running screen's lifecycle, current
   * action, elapsed time, and progress render from. No second, screen-local
   * notion of "how far along is this" exists: a fixed step list and a
   * fragment/character counter both used to answer that question their own
   * way, which is exactly how a healthy multi-minute review and a hung one
   * used to look identical (issue behind #42/#45's own running-screen
   * history). Absent only before the manager has admitted the run at all.
   */
  runProjection?: RunProjection;
  /**
   * The attempt's own full ordered sanitized activity (task 14.1, design.md
   * D5/D14) — `RunProjection` carries only the *current* plan item and
   * coverage snapshot, not the plan's revision history or the ordered feed
   * a reviewer can scroll. Sourced from `RunRecord.checkpoint`'s own
   * `activityLog` while a run is live; `[]`/absent before the first
   * checkpoint (a legacy-adapted run, still the only shipped runner ahead
   * of task 15.7, reports none at all — the screen shows no plan for it
   * rather than a fabricated one, exactly as D16 requires for retained
   * legacy results).
   */
  runActivity?: readonly ActivityEvent[];
  /**
   * Live counts a reviewer can glance at to tell a healthy run in `verifying`
   * from a hung one — the incident this was built for: a run doing real
   * verification work read as "looping" because nothing on screen said how
   * far it had actually got. Sourced from `RunRecord.checkpoint`'s own
   * `candidates` (accepted count) and `budget.modelTurnsUsed`, so absent on
   * exactly the same schedule `runActivity` is — before the first checkpoint,
   * or for a legacy-adapted run.
   *
   * `modelTurnsUsed` carries no denominator on purpose: the resolved
   * `maxModelTurnsPerAttempt` a run is actually bound by is not plumbed to
   * any UI surface today — `harnessDiagnostics.ts`'s own turn-budget report
   * has the identical gap (a bare "model turns used: N", no "of M"). A
   * render-time re-read of the setting would answer a different question
   * ("what is configured now") than this field does ("what did this attempt
   * resolve"), which is the exact ambiguity `harnessPolicyTrace.ts` exists to
   * kill for the trace log — inventing a denominator here would reopen it on
   * screen instead.
   */
  runCounts?: { findings: number; modelTurnsUsed: number };
  /** Epoch ms the request actually started, so the page can tick its own elapsed clock between repaints — `RunRecord.startedAt`, independent of anything fragment-related. */
  runStartedAt?: number;
  /**
   * `blockerDetails` is `RunFailure.blockerDetails` verbatim (task: "say which files, not just
   * that some files") — the per-file reasons behind `message`'s generic sentence, already bounded
   * per clause by `evaluateCompletion` and already public-safe deterministic host text. Absent for
   * a clean complete result or a genuine crash the manager never ran a completion decision for;
   * `message` alone still renders in either case, unchanged.
   *
   * `freshAttempt` (budget-exhausted resume feature): `RunControls.canStartFreshAttempt`/
   * `.freshAttemptReasons` for this same failed run, read fresh at render time — never a
   * render-time snapshot of what the manager decided when the run first failed. Present only when
   * the manager has a stored checkpoint it actually checked. `resumable: true` renders the
   * new-attempt offer and `reasons`, if any, render alongside it as an informational note (a
   * moved head — `reviewRunManager.ts`'s `headMovedNotes` — never degrades this offer);
   * `resumable: false` renders `reasons` instead of the offer, the same "degrade to the reasons
   * list" shape `interruptedPrior` already uses. Deliberately its own field, never folded into
   * `interruptedPrior`: that field's own renderer speaks only of an *interrupted* (crashed) prior
   * attempt, on the `'agent'` picker screen; this one speaks of a *failed* (most commonly
   * budget-exhausted) one, on this same failure card, in wording that says so honestly — see
   * `renderRunning`'s own no-reconnect comment on the fail-card notice.
   */
  runError?: {
    message: string;
    requestId: string;
    partialCount: number;
    code: string;
    blockerDetails?: readonly CompletionBlockerDetail[];
    freshAttempt?: { resumable: boolean; reasons?: readonly Limitation[] };
  };
  /** Waiting for a concurrency slot: accepted and held, not failed. */
  runQueued?: boolean;
  /**
   * Task 14.6: which of pause/resume/cancel the manager will actually
   * accept for this run right now — derived from its own transition
   * validity (`isLegalRunTransition`), never a hand-listed set of
   * lifecycles. Absent before the manager has admitted the run at all,
   * same as `runProjection`.
   */
  runControls?: { canPause: boolean; canResume: boolean; canCancel: boolean };
  /**
   * Task 14.6: an earlier attempt on this target ended `interrupted` and
   * nothing is running now — shown only by the `'agent'` picker screen,
   * before the reviewer starts anything new. `resumable` mirrors
   * `RunControls.canResumeFromCheckpoint`; `reasons` mirrors
   * `RunControls.resumeReasons` — present alongside `resumable: false` for a
   * genuine incompatibility, and also, informationally, alongside
   * `resumable: true` for a moved-head disclosure only
   * (`reviewRunManager.ts`'s `headMovedNotes`), which never degrades this
   * offer. Absent whenever the target's last outcome was not `interrupted` (the
   * ordinary case). Wording here is pinned by
   * `reviewFlowHtml.test.ts`'s own no-reconnect check, mirroring
   * `harnessResume.test.ts`'s: a resumed run is always a new attempt from
   * the checkpoint, never a reconnection — neither this field's renderer
   * nor its button label may say "resume", "reconnect", or imply the lost
   * session picked back up.
   */
  interruptedPrior?: { resumable: boolean; reasons?: readonly Limitation[] };
  /**
   * A completed review is still held for this target and is reachable from the
   * screen currently showing. True only where the two coexist — the pickers
   * opened over a result, and a re-run in flight that has not replaced it yet.
   */
  retainedAvailable?: boolean;
  /** When the shown review ran, and what produced it. Absent while none is retained. */
  retainedMeta?: { ranAt?: string; agentLabel?: string; modelLabel?: string; effortLabel?: string };
  /**
   * Task 14.2 (design.md D14/D16): what the retained/completed run actually
   * did — plan history, ordered activity, coverage, and lineage — read from
   * the *same* typed activity union the running screen reads, never a
   * second retained-details shape. `protocolProvenance` gates everything
   * else: a `'legacy-one-shot'` result renders its provenance and nothing
   * fabricated, per D16 ("does not invent plan, evidence, or coverage data
   * for them"). Absent exactly when `retainedMeta` is.
   */
  retainedDetails?: {
    completeness: ResultCompleteness;
    protocolProvenance: ProtocolProvenance;
    lineageId?: LineageId;
    attempt?: AttemptNumber;
    limitations: readonly Limitation[];
    activity: readonly ActivityEvent[];
    /** The model's own closing statement — see `RetainedResult.conclusion`. Rendered as the
     * headline on a clean run, where it is the only thing on the page that says what was checked. */
    conclusion?: string;
  };
  /** Context omitted after its run-start filesystem revalidation failed. */
  attachmentWarnings: readonly AttachmentWarning[];
  // triage
  mode: 'split' | 'queue' | 'diff';
  items: TriageItemView[];
  selectedId?: string;
  diffLines?: HunkLine[];
  counts: { accepted: number; rejected: number; skipped: number; undecided: number };
  /**
   * The model that produced the findings currently in triage, resolved from
   * the *stored* review rather than the live picker — reopening a review must
   * say what ran it, not what happens to be selected now. Undefined for a
   * review stored before models were separate, and for a demo review.
   */
  reviewModelLabel?: string;
  reviewEffortLabel?: string;
  /** Absent until the change request's own fetch returns — the box renders nothing at all rather than a shell. */
  context?: ReviewContextView;
  stale?: { newHead: string; affected: number; affectedAccepted?: number };
  changeset?: ChangesetReviewScope;
  /** Set on a single-CR review whose MR belongs to a detected changeset (§15 entry point "a member MR"). */
  memberOfChangeset?: { id: string; name: string; memberCount: number };
  // clean
  candidates: CandidateBucket[];
  filesRead?: number;
  // summary
  summaryText: string;
  /** Accepted changed-file findings that cannot be proven on a line currently in the diff. */
  withheldInlineItemIds?: readonly string[];
  finalNote: string;
  postThread: boolean;
  requestChanges: boolean;
  supportsRequestChanges: boolean;
  submitError?: string;
  username: string;
  // done
  doneSentence: string;
  /** The change request's address on the site, or '' when it has none to show (C70). */
  crWebUrl: string;
  /** The project's page on the site (C70); absent when it cannot be built. */
  projectUrl?: string;
}

export type FlowMessage =
  | { type: 'toggleAgentOpen' }
  | { type: 'selectAgent'; agentId: string }
  | { type: 'toggleModelOpen' }
  | { type: 'selectModel'; modelId: string }
  | { type: 'toggleEffortOpen' }
  | { type: 'selectEffort'; effort: EffortLevel }
  | { type: 'dismissNotices' }
  | { type: 'showSkippedAgents' }
  | { type: 'setFloor'; floor: Severity }
  | { type: 'setConfidence'; value: number }
  | { type: 'toggleCategory'; category: Category }
  | { type: 'setInstructions'; text: string }
  /**
   * Blur on #extra (task 9.3). `setInstructions` above is the per-keystroke
   * (debounced input) commit and updates the in-memory criteria only; this is
   * the one `podStore.upsert` the whole edit costs — per keystroke it would be
   * one uncoalesced read-modify-write per character (task 4.5).
   */
  | { type: 'commitInstructions'; text: string }
  | { type: 'addContext' }
  | { type: 'removeContextItem'; itemId: string }
  | { type: 'toggleAutoContextItem'; itemId: string }
  | { type: 'run'; instructions?: string }
  /**
   * Task 14.6 (extended for the budget-exhausted resume feature): start a
   * new attempt seeded from an earlier attempt's checkpoint
   * (`ReviewRunManager.resumeRun`), never the plain `run`/`trigger()` path —
   * dispatched from the identically-labelled button in two places: the
   * `'agent'` picker screen when `interruptedPrior.resumable` is true (a
   * crashed prior attempt, carried-forward budget), and this same failure
   * card when `runError.freshAttempt.resumable` is true (a live `failed`
   * prior attempt, fresh budget). One message either way — `resumeRun`
   * itself, not this message, is what tells the two cases apart (`stored.
   * outcome`, via `harnessResume.ts`'s `resumeBudgetModeFor`). Carries the
   * same `instructions` shape as `run` because it goes through the identical
   * context-reference resolution before building the `RunInput`
   * (`reviewFlow.ts`'s `run()`, parameterized by which manager call it ends
   * in).
   */
  | { type: 'resumeFromCheckpoint'; instructions?: string }
  | { type: 'cancel' }
  | { type: 'pauseRun' }
  | { type: 'resumeRun' }
  | { type: 'usePartial' }
  | { type: 'retryRun' }
  | { type: 'toggleReviewContext' }
  | { type: 'setMode'; mode: 'split' | 'queue' | 'diff' }
  | { type: 'select'; itemId: string }
  | { type: 'verdict'; itemId: string; verdict: Verdict; applyFix: boolean }
  | { type: 'undo'; itemId: string }
  | { type: 'move'; delta: 1 | -1 }
  | { type: 'jumpSeverity'; severity: Severity }
  | { type: 'ask'; itemId: string; preset: 'explain' | 'fix' | 'similar' | 'why' | 'freeform'; text?: string }
  /**
   * Debounced input on #ask (task 9.3) — the panel's per-finding copy of the
   * question being typed, rendered back into the field on the next patch. The
   * handler stores it and never renders: a per-keystroke commit re-rendering
   * the region holding the field would fight the caret it exists to protect.
   */
  | { type: 'askDraft'; itemId: string; text: string }
  | { type: 'openInEditor'; file: string; line: number }
  | { type: 'reanchor' }
  | { type: 'rerun' }
  /** Open the pickers over a retained review, without disturbing it (D7b). */
  | { type: 'newRun' }
  /** Back from the pickers, or from a run in flight, to the review still held. */
  | { type: 'backToResult' }
  | { type: 'generateSummary' }
  | { type: 'editSummary'; text: string }
  | { type: 'regenerate' }
  | { type: 'setNote'; text: string }
  | { type: 'toggleOption'; option: 'postThread' | 'requestChanges' }
  | { type: 'submit' }
  | { type: 'copyMarkdown' }
  | { type: 'retrySubmit' }
  | { type: 'reconnect' }
  | { type: 'backToTriage' }
  | { type: 'approve' }
  | { type: 'lowerBar' }
  | { type: 'backToDashboard' }
  | { type: 'openWeb'; url: string }
  | { type: 'trackReplies' }
  | { type: 'openTuning' }
  | { type: 'reviewSingle'; repoId: string; number: string }
  | { type: 'setCrossTarget'; itemId: string; repoId: string; location: string }
  | { type: 'openChangeset'; changesetId: string }
  | { type: 'retryLoad' };

export const SEVERITIES: readonly Severity[] = ['nit', 'minor', 'major', 'blocker'];

export const ALL_CATEGORY_LABELS: Record<Category, string> = {
  security: 'Security',
  concurrency: 'Concurrency',
  errorHandling: 'Error handling',
  performance: 'Performance',
  craftsmanship: 'Craftsmanship',
  apiContract: 'API contract',
  tests: 'Tests',
  docs: 'Docs & comments',
  style: 'Style',
};

const CATEGORY_COLOR: Record<Category, string> = {
  security: 'var(--sev-blocker)',
  concurrency: 'var(--agent)',
  errorHandling: 'var(--sev-major)',
  performance: 'var(--sev-minor)',
  craftsmanship: 'var(--ok)',
  apiContract: 'var(--brand-fg)',
  tests: 'var(--ok-strong)',
  docs: 'var(--fg-dim)',
  style: 'var(--fg-dimmer)',
};

const FLOOR_HINTS: Record<Severity, string> = {
  nit: 'Everything, nits included — noisy on large diffs.',
  minor: 'Balanced: minor, major, blocker.',
  major: 'Major and blocker only — quieter, misses smaller gaps.',
  blocker: 'Blockers only — fastest pass, misses test gaps.',
};

/**
 * One rule per category — a closed set (`Category`) — generated from
 * `CATEGORY_COLOR` rather than hand-listed a second time, so the two cannot
 * drift. Replaces the `style="color:…;background:…"` attribute `catPill`
 * and the criteria screen's category toggle used to write directly: the
 * page CSP (`style-src 'nonce-…'`) drops a style attribute silently, a
 * nonce covering only the `<style>` element (issue #45).
 */
const CATEGORY_PILL_CSS = (Object.keys(CATEGORY_COLOR) as Category[])
  .map((c) => `.pill-cat-${c} { color: ${CATEGORY_COLOR[c]}; background: color-mix(in srgb, ${CATEGORY_COLOR[c]} 13%, transparent); }`)
  .join('\n');
/** The same colours, plus the transparent border the "on" toggle chip needs — kept apart from `CATEGORY_PILL_CSS` because a pill never carries a border to clear. */
const CATEGORY_TOGGLE_CSS = (Object.keys(CATEGORY_COLOR) as Category[])
  .map((c) => `.cat.cat-on-${c} { color: ${CATEGORY_COLOR[c]}; background: color-mix(in srgb, ${CATEGORY_COLOR[c]} 13%, transparent); border-color: transparent; }`)
  .join('\n');

/**
 * One rule per severity — a closed set (`Severity`) — generated from
 * `SEVERITIES`, setting the `--item-sev` custom property the in-diff
 * triage view reads for its border colour. Replaces a
 * `style="--item-sev:…"` attribute, dropped by the same CSP (issue #45).
 */
const ITEM_SEV_CSS = SEVERITIES
  .map((sev) => `.item-sev-${sev} { --item-sev: ${sev === 'nit' ? 'var(--fg-dim)' : `var(--sev-${sev})`}; }`)
  .join('\n');

/**
 * A continuous value (submit/run progress here) cannot each get a named
 * class, so it is quantised to the nearest 5% instead — the only width a
 * data-driven bar can take under this CSP, which drops the `style="width:…"`
 * attribute these bars used to carry (issue #45). 5 points is under what a
 * 4-6px bar can show; the cost lands at the edges — a true value under 2.5%
 * rounds down to an invisible 0%-wide bar instead of a hairline sliver.
 */
const WIDTH_STEP = 5;
function widthClass(pct: number): string {
  return `w-${Math.max(0, Math.min(100, Math.round(pct / WIDTH_STEP) * WIDTH_STEP))}`;
}
const WIDTH_CSS = Array.from({ length: 100 / WIDTH_STEP + 1 }, (_, i) => `.w-${i * WIDTH_STEP} { width: ${i * WIDTH_STEP}%; }`).join('\n');

const CSS = `
.wrap { max-width: 760px; margin: 0 auto; padding: 26px 30px; display: flex; flex-direction: column; gap: 22px; }
.wrap-wide { max-width: 840px; }
.subline { font-family: var(--font-mono); font-size: 11px; color: var(--fg-dimmer); }
h1 { font-size: 19px; font-weight: 600; color: var(--fg-max); }
.lede { font-size: 12.5px; line-height: 1.6; color: var(--fg-dim); }
/* The model's closing statement. Deliberately louder than the lede beneath it: on a clean run this
   is the only sentence on the page that says what was actually checked, and burying it at the same
   weight as a file count is how it went unread in the first place. */
.conclusion {
  font-size: 13.5px;
  line-height: 1.65;
  color: var(--fg);
  max-width: 62ch;
  margin: 10px auto 4px;
  padding: 10px 14px;
  border-left: 2px solid var(--accent);
  background: var(--card);
  text-align: left;
}

.agent-select { position: relative; }
.agent-row { display: flex; align-items: center; gap: 9px; border: 1px solid var(--line2); border-radius: 5px; background: var(--bg2); padding: 9px 11px; cursor: pointer; width: 100%; color: var(--fg); font-family: var(--font-ui); }
.agent-row:hover { border-color: var(--accent); }
.agent-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--agent); flex: none; }
.agent-name { font-size: 12.5px; font-weight: 600; color: var(--fg-hi); }
.agent-badge { font-family: var(--font-mono); font-size: 9.5px; color: var(--agent); border: 1px solid var(--agent-b); border-radius: 3px; padding: 2px 6px; }
.agent-caret { margin-left: auto; color: var(--fg-dimmer); font-size: 9px; }
.agent-menu { position: absolute; top: calc(100% + 4px); left: 0; right: 0; background: var(--bg3); border: 1px solid var(--line2); border-radius: 6px; box-shadow: 0 10px 28px rgba(0,0,0,.5); z-index: 30; }
.agent-menu-head { padding: 8px 12px 4px; font-size: 9.5px; text-transform: uppercase; letter-spacing: .09em; color: var(--fg-dimmer); }
.agent-option { display: flex; align-items: center; gap: 9px; padding: 8px 12px; cursor: pointer; }
.agent-option:hover { background: var(--hover); }
.agent-option.active { background: var(--sel); }
.agent-option .desc { font-size: 11px; color: var(--fg-dim); }
.agent-menu-foot { border-top: 1px solid var(--line2); padding: 8px 12px; font-size: 11px; color: var(--link); }
.agent-sub { font-size: 11.5px; color: var(--fg-dim); margin-top: 8px; }
.agent-sub a { margin-left: 8px; }
.agent-origin { font-family: var(--font-mono); font-size: 9.5px; color: var(--fg-dimmer); margin-left: auto; }
.agent-row.inert { cursor: default; opacity: .6; }
.agent-row.inert:hover { border-color: var(--line2); }
.model-picker-split { display: flex; align-items: stretch; }
.model-picker-split .model-picker-name { flex: 1; min-width: 0; border-radius: 5px 0 0 5px; }
.model-picker-config { flex: none; min-width: 86px; border: 1px solid var(--line2); border-left: 0; border-radius: 0 5px 5px 0; background: var(--bg2); color: var(--fg-hi); padding: 9px 11px; cursor: pointer; font: 600 11.5px/1 var(--font-ui); }
.model-picker-config:hover { border-color: var(--accent); background: var(--hover); }
.model-picker-config-hidden { display: none; }
.model-picker-split.effort-hidden .model-picker-name { border-radius: 5px; }
.effort-menu { left: auto; width: min(460px, 100%); }
.effort-option { width: 100%; border: 0; background: none; color: var(--fg); font-family: var(--font-ui); text-align: left; }
.effort-option-check { width: 14px; flex: none; color: var(--agent); }
.effort-option-copy { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.effort-option-title { display: flex; align-items: center; gap: 7px; }
.effort-default { border: 1px solid var(--line2); border-radius: 3px; padding: 1px 5px; color: var(--fg-dimmer); font: 9px/1.2 var(--font-mono); }
.effort-disclosure { border-top: 1px solid var(--line2); padding: 8px 12px; color: var(--fg-dim); font-size: 10.5px; line-height: 1.45; }
.picker-stack { display: flex; flex-direction: column; gap: 10px; }
.picker-label { font-size: 11px; color: var(--fg-dim); margin-bottom: 5px; }
.notice { display: flex; align-items: flex-start; gap: 8px; border: 1px solid var(--line2); border-left: 2px solid var(--agent); border-radius: 4px; background: var(--bg2); padding: 8px 11px; font-size: 11.5px; color: var(--fg-dim); }
.notice .dismiss { flex: none; margin-left: auto; color: var(--fg-dimmer); cursor: pointer; background: none; border: none; font-family: var(--font-ui); font-size: 11.5px; }

.crit-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
.crit-label { font-size: 11px; color: var(--fg-dim); margin-bottom: 6px; }
.floor { display: grid; grid-template-columns: repeat(4, 1fr); gap: 2px; background: var(--bg3); border-radius: 5px; padding: 2px; }
.floor button { border: none; background: none; color: var(--fg-dim); font-family: var(--font-mono); font-size: 11px; padding: 6px 0; border-radius: 4px; cursor: pointer; }
.floor button.active { background: var(--accent); color: var(--accent-fg); }
.hint { font-size: 11px; color: var(--fg-dimmer); margin-top: 6px; }
input[type=range] { width: 100%; accent-color: var(--accent); }
.cats { display: flex; flex-wrap: wrap; gap: 8px; }
.cat { font-size: 11px; padding: 6px 11px; border-radius: 14px; border: 1px solid var(--line2); color: var(--fg-dimmer); background: none; cursor: pointer; font-family: var(--font-ui); }
${CATEGORY_TOGGLE_CSS}
textarea.extra { width: 100%; min-height: 74px; font-family: var(--font-mono); font-size: 12px; line-height: 1.7; background: var(--bg2); color: var(--fg); border: 1px solid var(--line2); border-radius: 5px; padding: 10px 12px; resize: vertical; outline: none; }
.context-area { display: flex; flex-direction: column; gap: 9px; }
.context-toolbar { display: flex; align-items: center; gap: 10px; }
.context-add { display: inline-flex; align-items: center; gap: 6px; }
.context-items { display: flex; flex-wrap: wrap; gap: 7px; }
.context-chip { min-width: 0; max-width: 100%; display: inline-flex; align-items: center; gap: 6px; border: 1px solid var(--line2); border-radius: 5px; background: var(--bg2); color: var(--fg); padding: 4px 6px 4px 8px; font: 11px/1.35 var(--font-ui); }
.context-chip:hover, .context-chip:focus { border-color: var(--accent); outline: none; }
.context-chip-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.context-chip-origin { color: var(--fg-dimmer); font-family: var(--font-mono); font-size: 9.5px; }
.context-chip-disabled { border-style: dashed; color: var(--fg-dimmer); background: none; }
.context-chip-cut { color: var(--sev-major); font-family: var(--font-mono); font-size: 9.5px; }
.context-remove { display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; flex: none; border: none; border-radius: 3px; background: none; color: var(--fg-dimmer); cursor: pointer; }
.context-remove:hover, .context-remove:focus { color: var(--fg-hi); background: var(--hover); outline: none; }
.context-empty, .context-reference-status { color: var(--fg-dimmer); font-size: 11px; line-height: 1.5; }
.context-reference-status { color: var(--sev-major); }
.context-usage { margin-left: auto; display: inline-flex; align-items: center; gap: 6px; color: var(--fg-dim); font: 10.5px/1 var(--font-mono); }
.context-usage svg { width: 20px; height: 20px; flex: none; }
.context-usage-track { fill: var(--line2); }
.context-usage-fill { fill: var(--ok); }
.context-usage-warning .context-usage-fill { fill: var(--sev-major); }
.context-usage-error .context-usage-fill { fill: var(--sev-blocker); }
.context-usage-copy { color: var(--sev-major); font-family: var(--font-ui); font-size: 10.5px; }
.footer-row { display: flex; align-items: center; gap: 10px; border-top: 1px solid var(--line); padding-top: 18px; }
.footer-hint { margin-left: auto; font-size: 11px; color: var(--fg-dimmer); }

.run-col { max-width: 420px; margin: 60px auto; text-align: center; display: flex; flex-direction: column; gap: 16px; }
.spinner { width: 14px; height: 14px; border: 2px solid var(--agent); border-top-color: transparent; border-radius: 50%; animation: spin .8s linear infinite; margin: 0 auto; }
.progress { height: 4px; background: var(--bg3); border-radius: 2px; overflow: hidden; }
.progress > div { height: 100%; background: var(--agent); transition: width .5s ease; }
${WIDTH_CSS}
.runlog { text-align: left; display: flex; flex-direction: column; gap: 7px; font-size: 12px; }
.runlog .done { color: var(--fg-dimmer); }
/* A step not yet reached, dimmed under its "done" colour. A second class
   rather than folding into '.runlog .done' above: that rule is shared with
   the completed steps' checkmark line, which must stay at full opacity. */
.runlog .step-future { opacity: .4; }
.runlog .now { color: var(--fg); }
/* The live counters under the bar. Monospace so the ticking clock and the
   growing character count do not shuffle the line sideways every second. */
.run-live { display: flex; align-items: center; justify-content: center; gap: 8px; font-family: var(--font-mono); font-size: 11px; color: var(--fg-dimmer); }
.run-live b { color: var(--fg); font-weight: 600; }
.run-live .sep { opacity: .45; }
.run-phase { font-size: 12.5px; color: var(--fg-dim); }
.run-action { font-size: 11px; color: var(--fg-dimmer); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* Determinate progress (task 14.1, D10): the fill is an SVG rect's width
   attribute, not an inline style attribute — this page's CSP authorises
   nonce'd style elements only, so an inline style is silently dropped
   (issue #45). */
.progress-det { width: 100%; height: 4px; display: block; border-radius: 2px; overflow: hidden; }
.progress-det-track { fill: var(--bg3); }
.progress-det-fill { fill: var(--agent); }
/* Indeterminate progress (D10: a denominator may never be guessed) — a
   sweep with no computed value in the markup at all, visually distinct from
   the determinate bar rather than the same bar wearing a fabricated number. */
.progress-indeterminate { height: 4px; border-radius: 2px; overflow: hidden; background: var(--bg3); position: relative; }
.progress-indeterminate::after { content: ''; position: absolute; top: 0; bottom: 0; width: 40%; background: var(--agent); border-radius: 2px; animation: progress-sweep 1.4s ease-in-out infinite; }
@keyframes progress-sweep { 0% { left: -40%; } 100% { left: 100%; } }
.coverage-line { font-family: var(--font-mono); font-size: 10.5px; color: var(--fg-dimmer); }
.plan-block, .retained-details { text-align: left; display: flex; flex-direction: column; gap: 8px; }
.plan-block { border: 1px solid var(--line2); border-radius: 6px; background: var(--bg2); padding: 10px 12px; }
.plan-block-head { font-size: 10px; text-transform: uppercase; letter-spacing: .08em; color: var(--fg-dimmer); }
.plan-rationale { font-size: 11px; color: var(--fg-dim); }
.plan-list { display: flex; flex-direction: column; gap: 4px; }
.plan-item { display: flex; align-items: baseline; gap: 8px; font-size: 12px; }
.plan-item-glyph { flex: none; width: 14px; color: var(--fg-dimmer); font-family: var(--font-mono); }
.plan-item-active .plan-item-glyph { color: var(--agent); }
.plan-item-completed .plan-item-glyph { color: var(--ok); }
.plan-item-failed .plan-item-glyph { color: var(--sev-blocker); }
.plan-item-desc { color: var(--fg); }
.plan-item-completed .plan-item-desc, .plan-item-skipped .plan-item-desc { color: var(--fg-dimmer); }
.phase-rail { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; }
.rail-stage { display: inline-flex; align-items: center; gap: 4px; padding: 2px 6px; border-radius: 10px; font-size: 11px; }
.rail-glyph { font-family: var(--font-mono); }
.rail-sep { color: var(--fg-dimmer); font-size: 11px; }
.rail-stage-pending, .rail-stage-pending .rail-glyph { color: var(--fg-dimmer); }
.rail-stage-current { color: var(--agent); font-weight: 600; }
.rail-stage-current .rail-glyph { color: var(--agent); }
.rail-stage-passed { color: var(--fg-dim); }
.rail-stage-passed .rail-glyph { color: var(--ok); }
.rail-stage-failed { color: var(--sev-blocker); font-weight: 600; }
.rail-stage-failed .rail-glyph { color: var(--sev-blocker); }
.rail-stage-cancelled { color: var(--fg-dim); font-weight: 600; }
.rail-stage-cancelled .rail-glyph { color: var(--fg-dimmer); }
.rail-terminal { margin-left: 4px; padding: 2px 8px; border-radius: 10px; font-size: 11px; font-weight: 600; }
.rail-terminal-succeeded { color: var(--ok); background: var(--ok-t); }
.rail-terminal-failed { color: var(--sev-blocker); background: var(--sev-blocker-t); }
.rail-terminal-cancelled { color: var(--fg-dim); background: var(--bg3); }
.limitations { text-align: left; display: flex; flex-direction: column; gap: 4px; }
.limitation-chip { font-size: 11px; color: var(--sev-major); background: var(--sev-major-t); border-radius: 4px; padding: 5px 9px; }
.activity-log { text-align: left; max-height: 220px; overflow-y: auto; border: 1px solid var(--line2); border-radius: 6px; display: flex; flex-direction: column; }
.activity-row { padding: 5px 10px; font-size: 11px; color: var(--fg-dim); border-bottom: 1px solid var(--line2); }
.activity-row:last-child { border-bottom: none; }
.activity-row-more { color: var(--fg-dimmer); font-style: italic; }
.legacy-notice { text-align: left; border: 1px dashed var(--line2); border-radius: 6px; padding: 10px 12px; font-size: 11.5px; color: var(--fg-dimmer); }
.lineage-line { font-family: var(--font-mono); font-size: 10.5px; color: var(--fg-dimmer); }
.fail-card { text-align: left; border: 1px solid var(--sev-blocker-b); border-left: 3px solid var(--sev-blocker); background: var(--card); border-radius: 6px; padding: 16px 18px; display: flex; flex-direction: column; gap: 10px; }
.fail-title { font-size: 13.5px; font-weight: 600; color: var(--fg-hi); }
.fail-meta { font-family: var(--font-mono); font-size: 10.5px; color: var(--fg-dimmer); }
.fail-detail { display: flex; flex-direction: column; gap: 3px; }
.fail-detail-row { font-size: 11px; color: var(--fg-dim); }
.fail-detail-more { color: var(--fg-dimmer); font-style: italic; }
/* Loading-page skeleton bars (issue #39), sized by a class rather than a
   style attribute — this page's CSP authorises nonce'd style elements
   only, and a nonce never covers a style attribute, so the bars rendered at
   zero height (issue #45). */
.skel-title { width: 220px; height: 16px; margin: 0 auto; }
.skel-meta { width: 320px; height: 12px; margin: 0 auto; }

.tri-head { display: flex; align-items: center; gap: 12px; padding: 14px 20px; border-bottom: 1px solid var(--line); }
.tri-title { font-size: 14px; font-weight: 600; color: var(--fg-hi); }
.tri-meta { font-family: var(--font-mono); font-size: 11px; color: var(--fg-dimmer); }
.tallies { display: flex; gap: 6px; }
.mode { margin-left: auto; }
.stale { display: flex; align-items: center; gap: 12px; background: var(--sev-major-t); padding: 10px 20px; font-size: 11.5px; color: var(--fg); }
.stale b { font-size: 12px; font-weight: 600; display: block; }
.stale .grow { flex: 1; }
.changeset-scope { display: flex; align-items: center; gap: 10px; padding: 9px 20px; border-bottom: 1px solid var(--agent-b); background: var(--agent-f); color: var(--fg); font-size: 11.5px; }
.changeset-scope .glyph { color: var(--agent); font-size: 14px; }
.changeset-scope strong { color: var(--fg-hi); font-weight: 600; }
.changeset-scope a { margin-left: auto; }
/* What the change is for. Collapsed it is one row; open it scrolls inside its
   own height so the selected finding stays where it was. The pre-wrap that
   keeps an author's line breaks lives here rather than on the element: this
   page's CSP authorises nonce'd style elements only, so a style attribute
   silently never applies (issue #45). */
.ctx { border-bottom: 1px solid var(--line); background: var(--bg2); }
.ctx-head { display: flex; align-items: center; gap: 9px; width: 100%; padding: 9px 20px; border: none; background: none; color: var(--fg-dim); font-family: var(--font-ui); font-size: 11.5px; text-align: left; cursor: pointer; }
.ctx-head:hover { color: var(--fg); }
.ctx-caret { color: var(--fg-dimmer); font-size: 9px; }
.ctx-label { color: var(--fg-hi); font-weight: 600; }
.ctx-meta { font-family: var(--font-mono); font-size: 10.5px; color: var(--fg-dimmer); }
.ctx-chip { margin-left: auto; border: 1px solid var(--sev-major); border-radius: 10px; padding: 2px 8px; font-size: 10px; color: var(--sev-major); }
.ctx-body { max-height: 260px; overflow-y: auto; padding: 0 20px 14px; display: flex; flex-direction: column; gap: 12px; }
.ctx-note { font-size: 11px; line-height: 1.5; color: var(--fg-dimmer); }
.ctx-cut { background: var(--sev-major-t); border-radius: 4px; padding: 7px 10px; font-size: 11.5px; line-height: 1.5; color: var(--fg); }
.ctx-block { display: flex; flex-direction: column; gap: 7px; }
.ctx-block-head { font-size: 12.5px; font-weight: 600; color: var(--fg-hi); overflow-wrap: anywhere; }
.ctx-text { font-size: 12px; line-height: 1.6; color: var(--fg); white-space: pre-wrap; overflow-wrap: anywhere; }
.ctx-none { font-size: 11.5px; line-height: 1.5; color: var(--fg-dimmer); }
.ctx-item { display: flex; flex-direction: column; gap: 5px; border-left: 2px solid var(--line2); padding-left: 11px; }
.ctx-item-head { font-family: var(--font-mono); font-size: 11px; color: var(--fg-dim); overflow-wrap: anywhere; }

.detail { max-width: 820px; margin: 0 auto; padding: 24px 30px 120px; display: flex; flex-direction: column; gap: 16px; }
.detail-title { font-size: 15.5px; font-weight: 600; color: var(--fg-max); }
.detail-meta { font-family: var(--font-mono); font-size: 11px; color: var(--fg-dimmer); }
.detail-meta .agent-fg { color: var(--agent); }
.prose { font-size: 13px; line-height: 1.65; max-width: 70ch; text-wrap: pretty; color: var(--fg); }
.code-card { border: 1px solid var(--line); border-radius: 6px; background: var(--code); overflow: hidden; }
.code-head { display: flex; justify-content: space-between; padding: 7px 12px; background: var(--bg2); font-family: var(--font-mono); font-size: 10.5px; color: var(--fg-dim); }
.code-body { padding: 10px 12px; font-family: var(--font-mono); font-size: 12px; line-height: 1.75; white-space: pre-wrap; color: var(--fg); }
.sugg-head { padding: 7px 12px; background: var(--bg2); font-family: var(--font-mono); font-size: 10.5px; color: var(--fg-dim); }
.sugg-del { background: var(--del-bg); color: var(--del-fg); padding: 4px 12px; font-family: var(--font-mono); font-size: 12px; white-space: pre-wrap; }
.sugg-add { background: var(--add-bg); color: var(--add-fg); padding: 4px 12px; font-family: var(--font-mono); font-size: 12px; white-space: pre-wrap; }
.presets { display: flex; flex-wrap: wrap; gap: 8px; }
.preset:hover { border-color: var(--agent); }
${CATEGORY_PILL_CSS}
/* Only the final-note presets sit directly under a textarea with no other
   gap — the other two '.presets' rows follow an element that already
   carries space below it. A modifier rather than folding into '.presets'
   itself, which those two would then also pick up. */
.note-presets { margin-top: 8px; }
/* Was style="align-self:center;font-size:11px" on #clear-note — dropped
   silently by the same CSP (issue #45); one instance, so a modifier class
   beside '.dimmer' rather than a second selector list to keep in sync. */
.clear-note { align-self: center; font-size: 11px; }
.thread-entry { border-left: 2px solid var(--agent); background: var(--agent-f); padding: 10px 14px; }
.thread-label { font-size: 9.5px; text-transform: uppercase; letter-spacing: .07em; color: var(--agent); margin-bottom: 4px; font-family: var(--font-mono); }
.thread-text { font-size: 12.5px; line-height: 1.6; color: var(--fg); }
.cross-card { border: 1px solid var(--agent-b); border-left: 3px solid var(--agent); border-radius: 6px; background: var(--agent-f); overflow: hidden; }
.cross-head { padding: 8px 12px; color: var(--agent); font: 600 10px/1.2 var(--font-mono); text-transform: uppercase; }
.cross-side { display: grid; grid-template-columns: 90px 190px minmax(0,1fr) auto; gap: 8px; padding: 7px 12px; border-top: 1px solid var(--agent-b); font-size: 11.5px; align-items: baseline; }
.cross-repo { color: var(--agent); font-family: var(--font-mono); }
.cross-location { color: var(--fg); font-family: var(--font-mono); }
.cross-role { color: var(--fg-dimmer); }
.cross-target { border: 1px solid var(--agent-b); border-radius: 10px; background: none; color: var(--agent); font: 10px/1 var(--font-ui); padding: 3px 8px; cursor: pointer; }
.cross-target:hover { border-color: var(--agent); }
.cross-target-active { white-space: nowrap; }
.cs-note { color: var(--agent); font-size: 11.5px; line-height: 1.5; }
.ask-row { display: flex; gap: 8px; align-items: center; }
.ask-row .prompt { color: var(--fg-dimmer); font-family: var(--font-mono); }
.action-bar { position: fixed; left: 0; right: 0; bottom: 0; display: flex; align-items: center; gap: 10px; padding: 13px 22px; background: var(--bg2); border-top: 1px solid var(--line); }
.key { font-family: var(--font-mono); font-size: 10px; margin-left: 6px; }
.bar-count { margin-left: auto; font-size: 11.5px; color: var(--fg-dim); }

.deck { max-width: 720px; margin: 24px auto 120px; padding: 0 20px; }
.pips { display: flex; gap: 4px; margin-bottom: 10px; }
.pip { width: 16px; height: 4px; border-radius: 2px; background: var(--line2); border: none; padding: 0; cursor: pointer; }
.pip.acc { background: var(--ok); } .pip.rej { background: var(--sev-blocker); } .pip.skp { background: var(--fg-dimmer); } .pip.cur { background: var(--fg-hi); }
.peek { height: 16px; background: var(--bg3); border-radius: 8px 8px 0 0; margin: 0 14px; }
.qcard { background: var(--card); border: 1px solid var(--line2); border-radius: 8px; padding: 20px 22px; display: flex; flex-direction: column; gap: 12px; animation: tin .18s ease-out; }
.qtitle { font-size: 18px; font-weight: 600; color: var(--fg-max); }
.qrow { display: flex; gap: 8px; align-items: center; }
.deck-actions { display: flex; gap: 10px; margin-top: 14px; }
.deck-actions .grow { flex: 1; }
.deck-foot { display: flex; justify-content: space-between; margin-top: 12px; font-size: 11.5px; color: var(--fg-dim); }

.diff-wrap { max-width: 1040px; margin: 0 auto 100px; padding: 20px 30px; }
.diff-file-head { display: flex; align-items: center; gap: 10px; padding: 9px 12px; background: var(--bg2); border: 1px solid var(--line); border-radius: 6px 6px 0 0; }
.diff-file-path { color: var(--fg-hi); font: 500 11.5px/1.3 var(--font-mono); }
.diff-file-count { margin-left: auto; color: var(--fg-dimmer); font: 10.5px/1 var(--font-mono); }
.diff-nav { border: 0; background: none; color: var(--fg-dim); cursor: pointer; }
.diff-code { border: 1px solid var(--line); border-top: 0; background: var(--code); overflow: hidden; }
.diff-line { display: grid; grid-template-columns: 56px 22px minmax(0,1fr); min-height: 24px; font: 12.5px/1.9 var(--font-mono); }
.diff-line.add { background: var(--add-bg); color: var(--add-fg); }
.diff-line.del { background: var(--del-bg); color: var(--del-fg); }
.diff-line.diff-flagged { border-left: 2px solid var(--item-sev); background: var(--del-bg); }
.diff-gutter { padding-right: 9px; color: var(--gutter); text-align: right; user-select: none; }
.diff-prefix { color: var(--gutter); text-align: center; user-select: none; }
.diff-text { white-space: pre-wrap; overflow-wrap: anywhere; }
.peek-widget { margin: 8px 40px 8px 56px; border: 1px solid var(--line2); border-radius: 6px; background: var(--card); animation: tin .18s ease-out; overflow: hidden; }
.peek-head { display: flex; align-items: center; gap: 8px; border-left: 3px solid var(--item-sev); padding: 9px 12px; background: var(--bg2); }
.peek-title { min-width: 0; color: var(--fg-hi); font-size: 12.5px; font-weight: 600; }
.peek-count { margin-left: auto; color: var(--fg-dimmer); font: 10.5px/1 var(--font-mono); }
.peek-body { display: flex; flex-direction: column; gap: 12px; padding: 12px 14px; }
.peek-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
${ITEM_SEV_CSS}
.ask-link { margin-left: auto; color: var(--agent); }

.clean-col { max-width: 660px; margin: 0 auto; padding: 40px 30px; display: flex; flex-direction: column; gap: 18px; text-align: center; }
.ok-circle { width: 44px; height: 44px; border-radius: 50%; background: var(--ok-strong-t); color: var(--ok); display: flex; align-items: center; justify-content: center; font-size: 18px; margin: 0 auto; }
.filtered { text-align: left; }
.filtered .bucket { display: flex; justify-content: space-between; padding: 10px 14px; border-bottom: 1px solid var(--row); font-size: 12.5px; }
.filtered .why { font-family: var(--font-mono); font-size: 11px; color: var(--fg-dimmer); }
.self-note { border: 1px dashed var(--line2); border-radius: 6px; padding: 12px 14px; font-size: 12px; line-height: 1.6; color: var(--fg-dim); }

.tally-blocks { display: flex; gap: 10px; }
.tally { flex: 1; border-radius: 6px; padding: 12px 14px; text-align: center; font-size: 12px; }
.tally b { display: block; font-family: var(--font-mono); font-size: 22px; font-weight: 600; }
.tally-acc { background: var(--ok-strong); color: #fff; }
.tally-rej { background: var(--line); border: 1px solid var(--sev-blocker); color: var(--sev-blocker); }
.tally-skip { background: var(--line); border: 1px solid var(--line2); color: var(--fg-dim); }
.sum-card-head { display: flex; justify-content: space-between; padding: 9px 14px; background: var(--bg2); border-bottom: 1px solid var(--line); font-size: 11px; color: var(--fg-dim); }
textarea.summary { width: 100%; min-height: 96px; border: none; background: var(--card); color: var(--fg); font-size: 12.5px; line-height: 1.7; padding: 12px 14px; resize: vertical; outline: none; font-family: var(--font-ui); }
.comment-row { display: grid; grid-template-columns: 20px 148px minmax(0,1fr) 90px; gap: 10px; padding: 9px 14px; border-bottom: 1px solid var(--row); font-size: 12px; align-items: center; }
.comment-loc { min-width: 0; font-family: var(--font-mono); font-size: 10.5px; color: var(--fg-dim); overflow-wrap: anywhere; }
.comment-title { font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sugg-mark { color: var(--agent); font-family: var(--font-mono); font-size: 10.5px; text-align: right; }
.rejected-row { color: var(--fg-dimmer); font-size: 12px; padding: 7px 14px; border-bottom: 1px solid var(--row); }
.empty-comments { border: 1px dashed var(--line2); border-radius: 6px; padding: 18px; text-align: center; font-size: 12px; color: var(--fg-dimmer); }
.options-row { display: flex; gap: 20px; font-size: 12px; color: var(--fg); align-items: center; flex-wrap: wrap; }
.options-row .opt-off { color: var(--fg-dimmer); }
.options-row .opt-why { font-size: 11px; color: var(--fg-dimmer); }
.submit-fail { border: 1px solid var(--sev-blocker-b); border-left: 3px solid var(--sev-blocker); background: var(--card); border-radius: 6px; padding: 14px 16px; display: flex; flex-direction: column; gap: 8px; }
.actions-row { display: flex; gap: 10px; align-items: center; }
/* Was style="justify-content:center" on the clean screen's row, which the page
   CSP silently dropped — a nonce authorises <style>, never a style attribute (#45). */
.actions-center { justify-content: center; }
.posts-as { margin-left: auto; font-size: 11px; color: var(--fg-dimmer); }

.done-col { max-width: 560px; margin: 80px auto; text-align: center; display: flex; flex-direction: column; gap: 16px; }
.pips { flex-wrap: wrap; }
.pip { flex: none; }
.agent-option { flex-wrap: wrap; width: 100%; border: 0; background: none; color: var(--fg); font: inherit; text-align: left; }
.agent-option.active { background: var(--sel); }
.picker-menu-note { margin: 0; }
.bar-left { color: var(--fg-dim); }
.actions-row { flex-wrap: wrap; }
.lower-bar-hint { flex-basis: 100%; text-align: center; margin: 0; }
.run-gate { margin: 0; padding: 6px 12px; font-size: 11.5px; color: var(--sev-major); }
@media (max-width: 700px) {
  & { overflow-wrap: anywhere; }
  .wrap { padding: 18px 14px; gap: 16px; }
  .crit-grid { grid-template-columns: minmax(0,1fr); }
  .footer-row, .actions-row, .deck-actions, .options-row, .context-toolbar, .peek-actions { flex-wrap: wrap; }
  .footer-hint, .posts-as { margin-left: 0; }
  .context-usage { margin-left: 0; }
  .tri-head { flex-wrap: wrap; padding: 12px 14px; }
  .tri-head > div:first-child { flex: 1 1 100%; min-width: 0; }
  .mode { margin-left: 0; }
  .tallies { flex-wrap: wrap; }
  .stale, .changeset-scope { flex-wrap: wrap; padding: 9px 14px; }
  .stale .grow { flex: 1 1 100%; }
  .agent-row { flex-wrap: wrap; row-gap: 4px; }
  .qrow { flex-wrap: wrap; }
  .ask-row .input { min-width: 0; }
  .ask-row .kbd { flex: none; white-space: nowrap; }
  .changeset-scope a { margin-left: 0; }
  .ctx-head { flex-wrap: wrap; padding: 9px 14px; }
  .ctx-chip { margin-left: 0; }
  .ctx-body { padding: 0 14px 14px; }
  .detail { padding: 18px 14px 220px; }
  .action-bar { flex-wrap: wrap; padding: 10px 12px; }
  .bar-count { margin-left: 0; flex-basis: 100%; }
  .cross-side { grid-template-columns: minmax(0,1fr); gap: 2px; }
  .comment-row { grid-template-columns: 20px minmax(0,1fr); }
  .comment-title { white-space: normal; grid-column: 2; }
  .sugg-mark { grid-column: 2; text-align: left; }
  .deck { padding: 0 12px; margin-bottom: 220px; }
  .qcard { padding: 14px; }
  .diff-wrap { padding: 14px 10px; margin-bottom: 220px; }
  .diff-file-head { flex-wrap: wrap; }
  .diff-file-count { margin-left: 0; }
  .diff-line { grid-template-columns: 40px 16px minmax(0,1fr); }
  .peek-widget { margin: 8px 6px 8px 10px; }
  .peek-head { flex-wrap: wrap; }
  .peek-count { margin-left: 0; }
  .tally-blocks { flex-wrap: wrap; }
  .tally { min-width: 88px; }
  .clean-col, .done-col { padding: 24px 14px; margin: 24px auto; }
  .run-col { margin: 24px auto; width: 100%; }
  .filtered .bucket { flex-direction: column; gap: 2px; }
  .sum-card-head { flex-wrap: wrap; gap: 4px 10px; }
  .code-head { flex-wrap: wrap; gap: 4px 10px; }
  .agent-badge, .agent-origin { margin-left: 0; }
  .skel-title, .skel-meta { max-width: 100%; }
  .context-chip { flex-wrap: wrap; }
  .context-chip-label { flex: 1 1 100%; white-space: normal; }
  .context-chip-cut { flex: none; }
}
${MARKDOWN_CSS}
`;

/**
 * The ask chord, in the notation of the platform the page runs on. The host
 * guesses from its own platform; theme.ts's KEYS_SCRIPT swaps it (and again
 * after every patch) when the client differs, the way the keys overlay does.
 */
function askHint(): string {
  const mac = process.platform === 'darwin';
  return `<span class="kbd" data-hint data-mac="${mac}" data-alt="${mac ? 'Ctrl+↩' : '⌘↩'}">${mac ? '⌘↩' : 'Ctrl+↩'}</span>`;
}

/** What the clean screen's "Lower the bar" button does, said where it is. */
const LOWER_BAR_HINT = 'Lowers the severity floor and the minimum confidence for the whole pod, then opens a new run setup.';

/** Why "Generate summary" is greyed out: how many findings are still undecided. */
function leftToDecide(undecided: number): string {
  return `${undecided} ${undecided === 1 ? 'finding' : 'findings'} left to decide`;
}

function sevChip(severity: Severity): string {
  return `<span class="sev sev-${severity}">${severity}</span>`;
}

function catPill(category: Category): string {
  return `<span class="pill pill-cat-${category}">${e(ALL_CATEGORY_LABELS[category])}</span>`;
}

/** "!42 · group/project" with the number and the project as site links when their addresses are known (C70). */
function refAndProject(s: FlowViewState): string {
  const platform = s.vocabulary.platformName;
  return `${renderWebLink(s.header.refLabel, s.crWebUrl, platform)} · ${renderWebLink(s.header.projectPath, s.projectUrl, platform)}`;
}

/** "project · !42" on a finding of a combined review; the number links to that member's address (C70). */
function findingOwner(view: TriageItemView, platformName: string): string {
  return `${e(view.projectLabel ?? '')} · ${renderWebLink(view.refLabel ?? '', view.refUrl, platformName)}`;
}

/** Said once, under the header, when the diff of the reviewed revision cannot be shown (issue #70). */
export const REVIEWED_DIFF_UNAVAILABLE_LINE = "The reviewed version of this change isn't available on this computer, so its diff can't be shown.";

/** Marks the header as drawn while the reviewed diff is still loading, so a test (and a reader of the page) can tell. */
function reviewedDiffLoadingMark(h: FlowHeaderInfo): string {
  return h.reviewedDiff === 'loading' ? ' data-reviewed-diff="loading"' : '';
}

/** The one sentence, under the header, for a reviewed diff that cannot be shown. Empty in every other state. */
function reviewedDiffUnavailableNote(h: FlowHeaderInfo): string {
  return h.reviewedDiff === 'unavailable'
    ? `<div class="subline" data-reviewed-diff="unavailable">${e(REVIEWED_DIFF_UNAVAILABLE_LINE)}</div>`
    : '';
}

function subline(s: FlowViewState): string {
  const h = s.header;
  // No counts while the reviewed diff loads or cannot be read: the forge's would describe another change.
  const counts = h.reviewedDiff ? '' : ` · ${h.fileCount} files, +${h.added} −${h.removed}`;
  return `<div class="subline"${reviewedDiffLoadingMark(h)}>${refAndProject(s)} · ${e(h.branch)}${counts}</div>${reviewedDiffUnavailableNote(h)}`;
}

// ---- §3 Run review ---------------------------------------------------------

/** The origin badge on a picker row — where this agent came from. */
function agentOrigin(a: AgentDescriptor): string {
  if (a.source === 'builtin') return 'built-in';
  if (a.source === 'demo') return 'demo';
  return a.origin ?? a.source;
}

function agentPicker(s: FlowViewState, agent: AgentDescriptor | undefined): string {
  return `<div class="agent-select">
      <div class="picker-label">Agent</div>
      <button class="agent-row" id="agent-toggle" type="button" aria-haspopup="menu" aria-expanded="${s.agentOpen}">
        <span class="agent-dot"></span>
        <span class="agent-name">${e(agent?.label ?? 'Select an agent')}</span>
        <span class="agent-badge">${e(agentOrigin(agent ?? BUILTIN_FALLBACK))}</span>
        <span class="agent-caret">${s.agentOpen ? '▲' : '▼'}</span>
      </button>
      ${
        s.agentOpen
          ? `<div class="agent-menu" role="menu" aria-label="Agents">
        <div class="agent-menu-head">Agents</div>
        ${s.agents
          .map(
            (a) => `<button type="button" role="menuitemradio" aria-checked="${a.id === s.agentId}" class="agent-option ${a.id === s.agentId ? 'active' : ''}" data-agent="${e(a.id)}">
            <span>${a.id === s.agentId ? '✓' : '&nbsp;'}</span>
            <span class="agent-name">${e(a.label)}</span>
            <span class="desc">${e(a.description)}</span>
            <span class="agent-origin">${e(agentOrigin(a))}</span>
          </button>`,
          )
          .join('')}
        <div class="agent-menu-foot">Agents are <code>*.agent.md</code> files — add more locations in Settings.</div>
      </div>`
          : ''
      }
      <div class="agent-sub">${e(agent?.description ?? '')}${s.acceptRate !== undefined ? `<a href="#" id="tuning-link">${s.acceptRate}% accepted in this pod →</a>` : ''}</div>
    </div>`;
}

/**
 * The model half. Hidden behaviour differs from the agent picker in two ways
 * the spec calls for: the demo agent neutralises it (it calls no model), and
 * an empty model list states why rather than offering an empty menu.
 */
function modelPicker(s: FlowViewState, agent: AgentDescriptor | undefined): string {
  const effort = EFFORT_LEVELS.find((level) => level.id === s.effort)
    ?? EFFORT_LEVELS.find((level) => level.id === DEFAULT_EFFORT_LEVEL)!;
  const effortSegment = (hidden: boolean): string => `<button class="model-picker-config${hidden ? ' model-picker-config-hidden' : ''}" id="effort-toggle" type="button" title="Configure Model" aria-label="Configure Model, Thinking Effort: ${e(effort.label)}" aria-haspopup="menu" aria-expanded="${!hidden && s.effortOpen}">${e(effort.label)}</button>`;
  if (agent?.source === 'demo') {
    return `<div class="agent-select">
      <div class="picker-label">Model</div>
      <div class="model-picker-split effort-hidden">
        <button class="agent-row model-picker-name inert" id="model-inert" disabled>
          <span class="agent-name">Not used by this agent</span>
          <span class="agent-origin">the demo agent generates findings from the diff</span>
        </button>
        ${effortSegment(true)}
      </div>
    </div>`;
  }
  if (s.models.length === 0) {
    // Only name the demo agent as a way out when it is in `s.agents` — since
    // `builtInAgents` put it behind `codeVerdict.showDemoAgent`, a real pod
    // with the setting off has no demo row to pick, and this line telling the
    // reviewer to pick one would send them looking for something the picker
    // beside it does not list. Keyed off the list rather than off the setting
    // so it stays right for the sample-data pod and for a pod that already
    // holds the demo agent, both of which are offered it regardless.
    const demoOffered = s.agents.some((candidate) => candidate.source === 'demo');
    return `<div class="agent-select">
      <div class="picker-label">Model</div>
      <div class="model-picker-split effort-hidden">
        <button class="agent-row model-picker-name inert" id="model-inert" disabled>
          <span class="agent-name">No model available</span>
          <span class="agent-origin">${demoOffered ? 'sign in to Copilot, or pick the demo agent' : 'sign in to Copilot — every agent offered here needs a model'}</span>
        </button>
        ${effortSegment(true)}
      </div>
    </div>`;
  }
  const model = s.models.find((m) => m.id === s.modelId) ?? s.models[0];
  return `<div class="agent-select">
      <div class="picker-label">Model</div>
      <div class="model-picker-split">
        <button class="agent-row model-picker-name" id="model-toggle" type="button" aria-haspopup="menu" aria-expanded="${s.modelOpen}">
          <span class="agent-name">${e(model?.label ?? 'Select a model')}</span>
          <span class="agent-badge">copilot</span>
          <span class="agent-caret">${s.modelOpen ? '▲' : '▼'}</span>
        </button>
        ${effortSegment(false)}
      </div>
      ${
        s.modelOpen
          ? `<div class="agent-menu" role="menu" aria-label="Copilot models in this workspace">
        <div class="agent-menu-head">Copilot models in this workspace</div>
        ${s.models
          .map(
            (m) => `<button type="button" role="menuitemradio" aria-checked="${m.id === s.modelId}" class="agent-option ${m.id === s.modelId ? 'active' : ''}" data-model="${e(m.id)}">
            <span>${m.id === s.modelId ? '✓' : '&nbsp;'}</span>
            <span class="agent-name">${e(m.label)}</span>
            <span class="desc">${e(m.description)}</span>
          </button>`,
          )
          .join('')}
      </div>`
          : ''
      }
      ${
        s.effortOpen
          ? `<div class="agent-menu effort-menu" role="menu" aria-label="Thinking Effort">
        <div class="agent-menu-head">Thinking Effort</div>
        ${EFFORT_LEVELS.map((level) => `<button class="agent-option effort-option ${level.id === s.effort ? 'active' : ''}" type="button" role="menuitemradio" aria-checked="${level.id === s.effort}" data-effort="${level.id}" title="${e(level.description)}">
          <span class="effort-option-check" aria-hidden="true">${level.id === s.effort ? '✓' : ''}</span>
          <span class="effort-option-copy">
            <span class="effort-option-title"><span class="agent-name">${e(level.label)}</span>${level.id === DEFAULT_EFFORT_LEVEL ? '<span class="effort-default">Default</span>' : ''}</span>
            <span class="desc">${e(level.description)}</span>
          </span>
        </button>`).join('')}
        <div class="effort-disclosure">Applied as review instructions in the prompt, not as the model's own reasoning configuration.</div>
        ${s.effortComparisonDisclosure ? '<div class="effort-disclosure">Changing the level now makes the next run not comparable with the findings already in hand.</div>' : ''}
      </div>`
          : ''
      }
    </div>`;
}

function usagePiePath(percentage: number): string {
  const value = Math.max(0, Math.min(100, percentage));
  if (value <= 0) return '';
  if (value >= 100) return '<circle class="context-usage-fill" cx="10" cy="10" r="9"></circle>';
  const angle = (value / 100) * Math.PI * 2;
  const x = 10 + 9 * Math.sin(angle);
  const y = 10 - 9 * Math.cos(angle);
  return `<path class="context-usage-fill" d="M 10 10 L 10 1 A 9 9 0 ${value > 50 ? 1 : 0} 1 ${x.toFixed(3)} ${y.toFixed(3)} Z"></path>`;
}

function contextUsageIndicator(usage: ContextUsageView | undefined): string {
  if (!usage || usage.totalTokens <= 0) return '';
  const percentage = Math.max(0, Math.round((usage.usedTokens / usage.totalTokens) * 100));
  const level = percentage >= 90 ? 'error' : percentage >= 75 ? 'warning' : 'normal';
  return `<div class="context-usage context-usage-${level}" role="img" aria-label="Context window usage: ${percentage}%" title="${usage.usedTokens} / ${usage.totalTokens} tokens">
    <svg viewBox="0 0 20 20" aria-hidden="true"><circle class="context-usage-track" cx="10" cy="10" r="9"></circle>${usagePiePath(percentage)}</svg>
    <span>${percentage}%</span>
    ${percentage >= 75 ? '<span class="context-usage-copy">Quality may decline as limit nears.</span>' : ''}
  </div>`;
}

function contextArea(s: FlowViewState): string {
  const automatic = s.autoContextItems.map((item) => `<button class="context-chip context-auto${item.enabled ? '' : ' context-chip-disabled'}" type="button" role="button" tabindex="0" data-auto-context="${e(item.id)}" aria-pressed="${item.enabled}" title="${item.enabled ? 'Remove from this run' : 'Include in this run'}">
    <span class="context-chip-label">${e(item.label)}</span>
    ${item.detail ? `<span class="context-chip-origin">${e(item.detail)}</span>` : ''}
    <span class="context-chip-origin">Automatically derived</span>
  </button>`).join('');
  const attachments = s.attachments.map((attachment) => `<div class="context-chip context-attachment" role="button" tabindex="0" data-context-item="${e(attachment.id)}" title="${e(attachment.label)}">
    <span class="context-chip-label">${e(attachment.label)}</span>
    ${attachment.truncated ? '<span class="context-chip-cut">Part sent</span>' : ''}
    <button class="context-remove" type="button" data-remove-context="${e(attachment.id)}" title="Remove from context" aria-label="Remove from context"><span class="codicon codicon-close" aria-hidden="true"></span></button>
  </div>`).join('');
  const empty = automatic || attachments
    ? ''
    : '<div class="context-empty">No context will be sent beyond the changed-file diffs.</div>';
  const unresolved = s.unresolvedContextReferences.length > 0
    ? `<div class="context-reference-status" role="status">${s.unresolvedContextReferences.map((reference) => `${e(reference)} did not resolve.`).join(' ')}</div>`
    : '';
  const selectedAgent = s.agents.find((agent) => agent.id === s.agentId);
  const selectedModel = s.models.find((model) => model.id === s.modelId);
  const usage = selectedAgent?.source !== 'demo' && selectedModel?.maxInputTokens
    ? s.contextUsage
    : undefined;
  return `<div class="context-area" aria-label="Review context">
    <div class="context-toolbar">
      <button class="btn context-add" id="add-context" type="button"><span class="codicon codicon-add" aria-hidden="true"></span><span>Add Context…</span></button>
      ${contextUsageIndicator(usage)}
    </div>
    <div class="context-items">${automatic}${attachments}${empty}</div>
    ${unresolved}
  </div>`;
}

/** Only reached when `s.agents` is somehow empty; keeps `agentOrigin` total. */
const BUILTIN_FALLBACK: AgentDescriptor = {
  id: '', label: '', description: '', source: 'builtin', instructions: '',
};

function renderRunReview(s: FlowViewState): string {
  const agent = s.agents.find((a) => a.id === s.agentId) ?? s.agents[0];
  const needsModel = agent !== undefined && agent.source !== 'demo';
  const runBlocked = needsModel && s.models.length === 0;
  const catHint = (() => {
    const on = s.criteria.categories;
    if (on.length === 0) return 'Pick at least one category — the agent has nothing to look for.';
    const first = ALL_CATEGORY_LABELS[on[0] as Category];
    const last = ALL_CATEGORY_LABELS[on[on.length - 1] as Category];
    return `${on.length} categories active — from ${first} to ${last}.`;
  })();

  return `<div class="wrap">
    ${subline(s)}
    ${
      s.memberOfChangeset
        ? `<div class="cs-note">⧉ Part of ${e(s.memberOfChangeset.name)} · ${s.memberOfChangeset.memberCount} ${e(s.vocabulary.changeRequestAbbrev)}s ship together — <a href="#" id="open-changeset" data-changeset="${e(s.memberOfChangeset.id)}">open the changeset</a></div>`
        : ''
    }
    <div>
      <h1>Run an AI review</h1>
      <p class="lede">The agent is what to look for; the model is what runs it. Criteria are saved per ${e(s.vocabulary.repoNoun)} and follow every run.</p>
    </div>
    ${
      s.selectionNotices.length > 0
        ? `<div class="notice"><span>${s.selectionNotices.map((n) => e(n)).join(' ')}</span><button class="dismiss" id="dismiss-notices">Dismiss</button></div>`
        : ''
    }
    ${
      s.skippedAgents.length > 0
        ? `<div class="notice"><span>${s.skippedAgents.length} agent ${s.skippedAgents.length === 1 ? 'file was' : 'files were'} skipped because ${s.skippedAgents.length === 1 ? 'it could' : 'they could'} not be read.</span><button class="dismiss" id="show-skipped">Show which</button></div>`
        : ''
    }
    ${interruptedPriorNotice(s.interruptedPrior)}
    <div class="picker-stack">
      ${agentPicker(s, agent)}
      ${modelPicker(s, agent)}
    </div>
    ${s.effortComparisonDisclosure ? '<div class="notice"><span>Changing the effort level now makes the next run not comparable with the findings already in hand.</span></div>' : ''}
    <div class="crit-grid">
      <div>
        <div class="crit-label">Report at or above</div>
        <div class="floor" id="floor">
          ${SEVERITIES.map((sev) => `<button type="button" data-floor="${sev}" aria-pressed="${s.criteria.severityFloor === sev}" class="${s.criteria.severityFloor === sev ? 'active' : ''}">${sev}</button>`).join('')}
        </div>
        <div class="hint">${e(FLOOR_HINTS[s.criteria.severityFloor])}</div>
      </div>
      <div>
        <div class="crit-label">Minimum confidence · <span id="conf-val">${s.criteria.minConfidence}%</span></div>
        <input type="range" id="conf" aria-label="Minimum confidence" min="0" max="100" step="5" value="${s.criteria.minConfidence}">
      </div>
    </div>
    <div>
      <div class="crit-label">Categories</div>
      <div class="cats" id="cats">
        ${(Object.keys(ALL_CATEGORY_LABELS) as Category[])
          .map((c) => {
            const on = s.criteria.categories.includes(c);
            // A class per category (a closed set), not the style="…" this used to
            // write directly — the page CSP drops a style attribute silently (#45).
            return `<button type="button" class="cat ${on ? `cat-on-${c}` : ''}" data-cat="${c}" aria-pressed="${on}">${e(ALL_CATEGORY_LABELS[c])}${on ? ' ✓' : ''}</button>`;
          })
          .join('')}
      </div>
      <div class="hint">${e(catHint)}</div>
    </div>
    <div>
      <div class="crit-label">Extra instructions</div>
      <textarea class="extra" id="extra" aria-label="Extra instructions" placeholder="Terse. No praise. Cite the rule or CVE class.">${e(s.criteria.extraInstructions)}</textarea>
    </div>
    ${contextArea(s)}
    <div class="footer-row">
      ${s.interruptedPrior?.resumable ? '<button class="btn btn-accent" id="resume-from-checkpoint">Start new attempt from checkpoint</button>' : ''}
      <button class="btn btn-brand" id="run"${runBlocked ? ' disabled' : ''}>Run review</button>
      <button class="btn" id="cancel">Cancel</button>
      <span class="footer-hint">${
        runBlocked
          ? e(`${agent?.label ?? 'This agent'} needs a Copilot model, and none is available.`)
          : `${s.header.fileCount} changed files + ${s.attachments.length} attachments go to the agent.`
      }</span>
    </div>
  </div>`;
}

// ---- §4 Running -------------------------------------------------------------

function renderSubmitting(s: FlowViewState): string {
  const p = s.submitProgress;
  const total = p?.total ?? 0;
  // The verdict and summary are single requests with nothing to count, so the
  // bar only tracks comments; it holds at full while the last two go out.
  const pct = p?.stage === 'comments' && total > 0
    ? Math.round((p.posted / total) * 100)
    : total > 0 ? 100 : 0;
  const line = p === undefined
    ? 'Starting…'
    : p.stage === 'comments'
      ? `Posting ${p.posted} of ${total} inline ${total === 1 ? 'comment' : 'comments'}…`
      : p.stage === 'summary'
        ? 'Posting the summary…'
        : 'Applying the verdict…';
  return `<div class="run-col">
    <div class="spinner"></div>
    <div class="agent-name">Submitting your review</div>
    <div class="dim">${pct}%</div>
    <div class="progress"><div class="${widthClass(pct)}"></div></div>
    <div class="runlog"><div class="now">· ${e(line)}</div></div>
    <div class="dim">Leave this open — closing it will not stop what has already been posted.</div>
  </div>`;
}

// ---- shared plan / activity / coverage rendering (tasks 14.1/14.2) --------
//
// One set of renderers for both the live running screen and retained/
// completed run details: both read the same ordered `ActivityEvent[]` (D14),
// so a plan, a coverage figure, or an activity line can never be described
// two different ways depending on which screen happens to show it.

const PLAN_ITEM_GLYPH: Record<PlanItem['state'], string> = {
  pending: '○',
  active: '●',
  completed: '✓',
  skipped: '⤼',
  blocked: '⏸',
  failed: '✕',
};

function planItemLine(item: PlanItem): string {
  return `<div class="plan-item plan-item-${item.state}"><span class="plan-item-glyph">${PLAN_ITEM_GLYPH[item.state]}</span><span class="plan-item-desc">${e(item.description)}</span></div>`;
}

/**
 * The public plan and its revision history (task 14.1, design.md D5: "the
 * plan is public operational intent, never hidden reasoning"). Reads
 * straight off ordered activity via `planHistory` — never a second
 * plan-tracking structure — so retained details (14.2) render identically
 * from the identical events once a run has settled. Prior item identifiers
 * stay stable across a revision (D5), so a reviewer who watched an item
 * through a revision sees the same row, not a new one.
 */
const RAIL_PHASES = ['planning', 'investigating', 'verifying', 'completing'] as const;

/** The only three lifecycle values that ever end a run; the rail borrows each one's own name as a CSS/state suffix. */
const RAIL_TERMINALS = ['succeeded', 'failed', 'cancelled'] as const;

type RailTerminal = (typeof RAIL_TERMINALS)[number];

function isRailTerminal(lifecycle: RunLifecycle): lifecycle is RailTerminal {
  return (RAIL_TERMINALS as readonly RunLifecycle[]).includes(lifecycle);
}

const RAIL_TERMINAL_LABEL: Record<RailTerminal, string> = { succeeded: 'Succeeded', failed: 'Failed', cancelled: 'Cancelled' };
const RAIL_TERMINAL_GLYPH: Record<RailTerminal, string> = { succeeded: '✓', failed: '✕', cancelled: '⊘' };

/**
 * One rail stage. `index < currentIndex` is "already behind us" regardless of
 * how the run ends; a `succeeded` terminal additionally promotes the current
 * stage itself to passed (the run finished cleanly, so `completing` is done
 * too) — but `failed`/`cancelled` never do, because the stage the run ended
 * in did not finish; it is exactly where the run stopped, and that stage
 * alone carries the terminal's own color and glyph. A stage past the current
 * one stays `pending` no matter how the run ends: D14's own rule ("never
 * contradict") forbids a rail that shows `verifying`/`completing` as passed
 * for a run that failed while still `investigating`.
 */
function railStage(phase: (typeof RAIL_PHASES)[number], index: number, currentIndex: number, terminal: RailTerminal | undefined): string {
  let stateClass: string;
  let glyph: string;
  if (index < currentIndex || (terminal === 'succeeded' && index === currentIndex)) {
    stateClass = 'rail-stage-passed';
    glyph = '✓';
  } else if (index === currentIndex && terminal) {
    stateClass = `rail-stage-${terminal}`;
    glyph = RAIL_TERMINAL_GLYPH[terminal];
  } else if (index === currentIndex) {
    stateClass = 'rail-stage-current';
    glyph = '●';
  } else {
    stateClass = 'rail-stage-pending';
    glyph = '○';
  }
  return `<span class="rail-stage ${stateClass}"><span class="rail-glyph" aria-hidden="true">${glyph}</span><span class="rail-label">${cap(phase)}</span></span>`;
}

/**
 * The phase rail — planning → investigating → verifying → completing — the
 * repo-owner incident asked for directly: a healthy run sitting in
 * `verifying` read as "looping" on screen because nothing said which of the
 * four phases it had reached. Reuses `lifecycleForPhase`
 * (`harnessActivityProjection.ts`) to collapse `RunProjection.phase` the
 * identical way the reducer already collapses it into `RunProjection.
 * lifecycle` — never a second, screen-local mapping that could disagree
 * about where `bootstrap`/`persisting` land.
 *
 * Color is never the only signal (accessibility): every stage carries its
 * own glyph shape and its phase name as plain text, agreeing with its color
 * rather than standing in for it — the same convention `planItemLine`
 * already uses for plan-item states.
 *
 * Absent whenever `runProjection` has no `phase` yet — before the first
 * checkpoint, or for a legacy-adapted run with no activity at all — rather
 * than guessing a starting stage.
 */
function phaseRail(projection: RunProjection | undefined): string {
  if (!projection?.phase) return '';
  const currentIndex = (RAIL_PHASES as readonly RunLifecycle[]).indexOf(lifecycleForPhase(projection.phase));
  const terminal = isRailTerminal(projection.lifecycle) ? projection.lifecycle : undefined;
  const stages = RAIL_PHASES.map((phase, index) => railStage(phase, index, currentIndex, terminal)).join(
    '<span class="rail-sep" aria-hidden="true">→</span>',
  );
  const chip = terminal
    ? `<span class="rail-terminal rail-terminal-${terminal}">${RAIL_TERMINAL_LABEL[terminal]}</span>`
    : '';
  return `<div class="phase-rail" role="list" aria-label="Review phases">${stages}${chip}</div>`;
}

function planBlock(activity: readonly ActivityEvent[]): string {
  const revisions = planHistory(activity);
  const latest = revisions[revisions.length - 1];
  if (!latest) return '';
  return `<div class="plan-block">
    <div class="plan-block-head">Plan${revisions.length > 1 ? ` · revision ${latest.revision} of ${revisions.length}` : ''}</div>
    ${latest.rationale ? `<div class="plan-rationale">${e(latest.rationale)}</div>` : ''}
    <div class="plan-list">${latest.items.map(planItemLine).join('')}</div>
  </div>`;
}

/**
 * "12 of 20 files classified" (D10) — never a percentage of remaining model
 * time. Two independent denominators, shown side by side rather than
 * collapsed into one number because they answer different questions: the
 * changed-file inventory (`classified`/`total`) and, once configured
 * coverage rules require it, how many of the files that must be inspected
 * have been (`requiredInspected`/`requiredTotal`).
 *
 * `requiredTotal` is what makes the second denominator honest: it is the
 * count of files already classified into the required-risk set, regardless
 * of inspection state — the true "of Y", not the inspected subset of it.
 * `requiredTotal === 0` reads as "no files required inspection", never as
 * "0 of 0" — a rule that mandates nothing is not a coverage gap.
 *
 * `requiredInspected` without `requiredTotal` is a checkpoint persisted
 * before this field existed: the true denominator was never recorded, so
 * the fallback names only what is actually known rather than fabricating
 * one.
 */
function coverageParts(coverage: CoverageProgress): string[] {
  const parts: string[] = [
    coverage.total !== undefined
      ? `${coverage.classified} of ${coverage.total} changed files classified`
      : `${coverage.classified} changed files classified so far`,
  ];
  if (coverage.requiredTotal !== undefined) {
    parts.push(`${coverage.inspected} inspected`);
    parts.push(
      coverage.requiredTotal === 0
        ? 'no files required inspection'
        : `${coverage.requiredInspected ?? 0} of ${coverage.requiredTotal} required files inspected`,
    );
  } else if (coverage.requiredInspected !== undefined) {
    parts.push(`${coverage.inspected} inspected (${coverage.requiredInspected} of them required)`);
  } else if (coverage.inspected > 0) {
    parts.push(`${coverage.inspected} files inspected`);
  }
  return parts;
}

function coverageLine(coverage: CoverageProgress | undefined): string {
  if (!coverage) return '';
  return `<div class="coverage-line">${coverageParts(coverage).map(e).join(' · ')}</div>`;
}

/**
 * The compact live counts line the repo-owner incident asked for: findings
 * validated so far and model turns spent, next to coverage's own two
 * denominators — a reviewer glances at one line to tell a healthy long run
 * from a stuck one. Shares `coverageParts` with `coverageLine` rather than
 * re-deriving coverage's own text, so the two can never disagree about what
 * "12 of 20 files classified" means; `runCounts`'s own doc comment
 * (`FlowViewState`) explains why `modelTurnsUsed` carries no denominator.
 */
function liveCountsLine(coverage: CoverageProgress | undefined, counts: FlowViewState['runCounts']): string {
  const parts: string[] = coverage ? coverageParts(coverage) : [];
  if (counts) {
    parts.push(`${counts.findings} ${counts.findings === 1 ? 'finding' : 'findings'} so far`);
    parts.push(`${counts.modelTurnsUsed} model ${counts.modelTurnsUsed === 1 ? 'turn' : 'turns'} used`);
  }
  return parts.length > 0 ? `<div class="coverage-line">${parts.map(e).join(' · ')}</div>` : '';
}

/**
 * "Where the time went" — the repo-owner's follow-up once an external trace analysis found that
 * roughly 96% of a run's wall clock is the model's first-byte wait: the phase rail says which phase a
 * run is in, `liveCountsLine` says how much it has done, but neither says what it is actually waiting
 * *on*. `model`/`tools` are exact sums of every `toolCompleted`/`toolFailed` fact's own `durationMs` —
 * split on `tool === 'modelTurn'` versus every other tool, the same convention `ActivityCallMetadata`'s
 * own doc comment (`../domain/harnessActivity.ts`) documents. A fact carrying no `durationMs`
 * contributes nothing to either sum, never a fabricated zero passed off as a measurement.
 *
 * **Not a compaction undercount.** `harnessActivityCompaction.ts` only ever folds a *consecutive* run
 * of same-tool `toolCompleted` events, and it folds by *summing* `durationMs` across the run
 * (`sumOptional`), never by keeping just one event's value — so a folded run and its unfolded events
 * report the identical total. And neither source read here is ever that compacted, on-disk copy in the
 * first place: `FlowViewState.runActivity` is the attempt's live in-memory log (`RunRecord.checkpoint`
 * is the raw `CheckpointInfo` `applyCheckpoint` was handed, not the compacted `PersistedCheckpoint`
 * `harnessRunStore` writes), and `retainedDetails.activity` is that same in-memory log at attempt end
 * (`result.activityLog.events`). The on-disk compacted copy exists solely so a lost attempt can
 * resume, and a resumed attempt starts its own log fresh at sequence 1 rather than inheriting the old
 * one's facts — so this line's sums are exact for the attempt they describe, never a lower bound.
 *
 * **What this line does not, and must not, claim.** The first-byte-vs-streaming split *inside* one
 * model turn's own `durationMs` is measured only on the trace channel (`agentTrace.ts`), never written
 * into a checkpoint fact — inventing that split here from data that cannot support it is exactly what
 * D10's truthful-progress rule forbids, so `model` stays one number, not two.
 *
 * `elapsed` is `RunProjection.elapsedMs` — the same field the `run-elapsed` stopwatch above already
 * renders via `elapsedClock` at every repaint — never a second, independently sourced elapsed figure
 * such as `BudgetConsumption.elapsedMs` (which `retainedDetails` does not even carry). Both read the
 * same source at the same repaint; the stopwatch alone keeps ticking client-side between repaints (the
 * `setInterval` client script below, driven by `run-elapsed`'s `data-started`), so the two can drift
 * apart by up to one checkpoint interval without ever disagreeing about where either number came from.
 * `elapsedClock`'s own doc comment is the reason to reuse it rather than write a second one: one
 * spelling for a run's elapsed time, not two formatters that could read one run's age differently.
 *
 * Absent entirely before the first checkpoint (`activity` undefined or empty) — the same "nothing to
 * report yet" gate `phaseRail`/`liveCountsLine` already use — never a placeholder row of zeroes.
 */
function timeLine(activity: readonly ActivityEvent[] | undefined, elapsedMs: number | undefined): string {
  if (!activity || activity.length === 0) return '';
  let modelMs = 0;
  let toolsMs = 0;
  for (const event of activity) {
    if ((event.kind !== 'toolCompleted' && event.kind !== 'toolFailed') || event.durationMs === undefined) continue;
    if (event.tool === 'modelTurn') modelMs += event.durationMs;
    else toolsMs += event.durationMs;
  }
  const parts = [`model ${elapsedClock(modelMs)}`, `tools ${elapsedClock(toolsMs)}`, `elapsed ${elapsedClock(elapsedMs ?? 0)}`];
  return `<div class="coverage-line">time: ${parts.map(e).join(' · ')}</div>`;
}

/**
 * Below this many same-code, same-candidate-attributed limitations, each still renders its own full
 * chip (task: banner aggregation) — the wall this collapses is a *streak* of near-identical
 * paragraphs, not the ordinary case of one or two unrelated ones.
 */
const LIMITATION_AGGREGATE_THRESHOLD = 3;

/**
 * The one-line summary for `code`, naming every candidate id compactly, or `undefined` for any code
 * this function does not know how to describe truthfully for every member of the group — those
 * codes are never aggregated (`limitationsList` below), no matter how many share the run, rather
 * than risk misdescribing one of them with a sentence written for a different code.
 */
function limitationAggregateSummary(code: string, candidateIds: readonly string[]): string | undefined {
  if (code !== 'unverifiableCitation') return undefined;
  return `${candidateIds.length} findings could not be checked for contradiction: citations wider than the excerpt budget (list: ${candidateIds.join(', ')})`;
}

/**
 * Task: banner aggregation — an incident where a single run's twelve near-identical
 * `unverifiableCitation` paragraphs made this card an unreadable wall (each one repeats the same
 * boilerplate sentence; only the candidate id differs). Three or more limitations that share both a
 * `code` `limitationAggregateSummary` knows how to describe and a `candidateId` collapse into that
 * one summary line, which still lists every id — the ids are what a reviewer might act on, the
 * repeated boilerplate is not. Every other limitation — a different code, an under-threshold count,
 * or one with no `candidateId` to attribute it to — renders its own chip exactly as before this
 * change.
 */
function limitationsList(limitations: readonly Limitation[]): string {
  if (limitations.length === 0) return '';
  const idsByCode = new Map<string, string[]>();
  for (const limitation of limitations) {
    if (limitation.candidateId === undefined) continue;
    const ids = idsByCode.get(limitation.code);
    if (ids) ids.push(limitation.candidateId);
    else idsByCode.set(limitation.code, [limitation.candidateId]);
  }
  const summarizedCodes = new Set<string>();
  const chips: string[] = [];
  for (const limitation of limitations) {
    const ids = limitation.candidateId !== undefined ? idsByCode.get(limitation.code) : undefined;
    const summary = ids && ids.length >= LIMITATION_AGGREGATE_THRESHOLD ? limitationAggregateSummary(limitation.code, ids) : undefined;
    if (summary !== undefined) {
      if (summarizedCodes.has(limitation.code)) continue;
      summarizedCodes.add(limitation.code);
      chips.push(`<div class="limitation-chip">${e(summary)}</div>`);
      continue;
    }
    chips.push(`<div class="limitation-chip">${e(limitation.message)}</div>`);
  }
  return `<div class="limitations">${chips.join('')}</div>`;
}

/** Bounded so one changeset with hundreds of uninspected files cannot turn the fail card into a wall of text. */
const MAX_FAIL_DETAILS_SHOWN = 8;

/**
 * The specific files behind `runError.message`'s generic summary sentence ("say which files, not
 * just that some files"). Each `detail.message` is already a complete, deterministic host sentence
 * (`evaluateCompletion`, `harnessCompletion.ts`) naming its own file and reason — rendered
 * verbatim, never re-derived here. Absent entirely (returns `''`) rather than an empty block when
 * there is nothing to add under the summary line.
 */
function failDetailsList(details: readonly CompletionBlockerDetail[] | undefined): string {
  if (!details || details.length === 0) return '';
  const shown = details.slice(0, MAX_FAIL_DETAILS_SHOWN);
  const remaining = details.length - shown.length;
  const rows = shown.map((detail) => `<div class="fail-detail-row">${e(detail.message)}</div>`).join('');
  const more = remaining > 0 ? `<div class="fail-detail-row fail-detail-more">and ${remaining} more</div>` : '';
  return `<div class="fail-detail">${rows}${more}</div>`;
}

/**
 * Task 14.6: the `'agent'` picker screen's own banner for a target whose
 * last attempt was `interrupted` — the plain-English fact of what
 * happened, the "Start new attempt from checkpoint" offer (rendered as the
 * footer-row button, gated on `s.interruptedPrior.resumable`), and every
 * reason attached to that offer: a genuine incompatibility when it is
 * refused, or an informational disclosure (a moved head —
 * `reviewRunManager.ts`'s `headMovedNotes`) alongside an offer that still
 * stands. `limitationsList` renders unconditionally for exactly that reason
 * — a resumable offer can still carry a note, never a refusal reason (one
 * of those would already have forced `resumable: false`). D13's rule
 * applies here exactly as it does to `harnessResume.ts`'s own narrative
 * strings: an attempt boundary is public and the old attempt stays closed,
 * so nothing below may say "resume", "reconnect", or otherwise imply the
 * reviewer is picking the same session back up rather than starting
 * attempt N+1 from a checkpoint.
 */
function interruptedPriorNotice(prior: FlowViewState['interruptedPrior']): string {
  if (!prior) return '';
  const sentence = prior.resumable
    ? 'An earlier attempt on this change request was interrupted. Its plan, findings, and coverage so far are available to carry into a new attempt.'
    : 'An earlier attempt on this change request was interrupted, and its checkpoint cannot be carried into a new attempt.';
  return `<div class="notice"><span>${e(sentence)}</span>${limitationsList(prior.reasons ?? [])}</div>`;
}

/**
 * The failure card's own banner (budget-exhausted resume feature) for a live `failed` run whose
 * stored checkpoint the manager already checked for integrity (`FlowViewState.runError.
 * freshAttempt`) — the plain-English fact of what carries over, and either the "Start new attempt
 * from checkpoint" offer (the actions-row button, gated on the same `offer.resumable`) or every
 * reason the checkpoint itself cannot back one, the identical "degrade to the reasons list" shape
 * `interruptedPriorNotice` uses — reasons render unconditionally there for the identical reason:
 * a resumable offer can still carry an informational moved-head note (`headMovedNotes`), never a
 * refusal reason. Deliberately different wording from that function: this attempt did not crash,
 * it ended on its own (most commonly a budget-exhaustion blocker), so nothing here may call it
 * "interrupted" any more than it may say "resume" or "reconnect" — D13's rule applies to both
 * false statements equally.
 */
function freshAttemptNotice(offer: NonNullable<FlowViewState['runError']>['freshAttempt'], findingCount: number): string {
  if (!offer) return '';
  const carried = findingCount > 0 ? `The ${findingCount} finding${findingCount === 1 ? '' : 's'}, plan, and coverage` : 'The plan and coverage so far';
  const sentence = offer.resumable ? `${carried} carry over into a new attempt with a fresh budget.` : 'A new attempt could not be started from this checkpoint.';
  return `<div class="notice"><span>${e(sentence)}</span>${limitationsList(offer.reasons ?? [])}</div>`;
}

/**
 * Determinate progress fills an SVG `<rect>` whose `width` is a plain
 * geometry attribute, never a `style="width:…"` attribute — this page's CSP
 * authorises nonce'd `<style>` elements only, so an inline style is silently
 * dropped rather than erroring (issue #45). Indeterminate progress (D10: a
 * denominator may never be guessed) is a CSS-animated sweep with no computed
 * value in the markup at all — the two states are visually distinct, not
 * the same bar with a fabricated number.
 */
function progressBar(projection: RunProjection | undefined): string {
  if (projection?.progressMode === 'determinate' && (projection.progressUnits?.total ?? 0) > 0) {
    const total = projection.progressUnits!.total!;
    const pct = Math.max(0, Math.min(100, Math.round((projection.progressUnits!.completed / total) * 100)));
    return `<svg class="progress-det" viewBox="0 0 100 4" preserveAspectRatio="none" role="img" aria-label="${pct}% of coverage complete"><rect class="progress-det-track" width="100" height="4"></rect><rect class="progress-det-fill" width="${pct}" height="4"></rect></svg>`;
  }
  return '<div class="progress-indeterminate" role="img" aria-label="progress not yet measurable"></div>';
}

/** One line of public activity — the coding-agent-style feed (spec `review-run-activity`), never raw model text. */
function activityEventLine(event: ActivityEvent): string {
  switch (event.kind) {
    case 'planCreated':
      return `Plan created — ${event.plan.items.length} ${event.plan.items.length === 1 ? 'item' : 'items'}`;
    case 'planRevised':
      return event.plan.rationale ? `Plan revised — ${event.plan.rationale}` : 'Plan revised';
    case 'planItemStateChanged':
      return `Plan item marked ${event.state}`;
    case 'actionStarted':
      return event.target ? `${event.action} — ${event.target}` : event.action;
    case 'toolCompleted':
      return event.target ? `${event.tool} — ${event.target}: ${event.summary}` : `${event.tool}: ${event.summary}`;
    case 'toolFailed':
      return event.target ? `${event.tool} — ${event.target} failed: ${event.reason}` : `${event.tool} failed: ${event.reason}`;
    case 'coverageChanged':
      return event.coverage.total !== undefined
        ? `Coverage — ${event.coverage.classified} of ${event.coverage.total} files classified`
        : `Coverage — ${event.coverage.classified} files classified so far`;
    case 'checkpoint':
      return 'Checkpoint saved';
    case 'waiting':
      return `Waiting — ${event.reason}`;
    case 'paused':
      return `Paused — ${event.reason}`;
    case 'resuming':
      return 'Resuming';
    case 'cancelling':
      return 'Cancelling';
    case 'cancelled':
      return 'Cancelled';
    case 'partialResult':
      return 'Partial result recorded';
    case 'terminalResult':
      return `Finished — ${event.completeness}`;
    default: {
      const exhaustive: never = event;
      return exhaustive;
    }
  }
}

/**
 * Bounded the same way `failDetailsList` bounds the blocker list: a long-
 * running review can dispatch thousands of tool calls, and rendering every
 * one would bloat the webview payload without helping a reviewer, who cares
 * most about what just happened. Unlike the blocker list — where order
 * carries no meaning — the feed is chronological, so the elided count is a
 * leading "and N earlier" row rather than a trailing one: the newest work is
 * what stays visible.
 */
const MAX_ACTIVITY_ROWS_SHOWN = 50;

function activityFeed(activity: readonly ActivityEvent[]): string {
  if (activity.length === 0) return '';
  // Ordered by protocol sequence, not arrival order (spec
  // `review-run-activity`) — the same normalization `reduceActivity` and
  // `planHistory` apply, so a redelivered or reordered event cannot appear
  // twice or out of order in the one place a reviewer reads the full feed.
  const ordered = orderActivity(activity);
  const shown = ordered.slice(-MAX_ACTIVITY_ROWS_SHOWN);
  const remaining = ordered.length - shown.length;
  const more = remaining > 0 ? `<div class="activity-row activity-row-more">and ${remaining} earlier</div>` : '';
  const rows = shown.map((event) => `<div class="activity-row">${e(activityEventLine(event))}</div>`).join('');
  return `<div class="activity-log" id="activity-log">${more}${rows}</div>`;
}

function renderRunning(s: FlowViewState): string {
  const agent = s.agents.find((a) => a.id === s.agentId);
  if (s.runError) {
    return `<div class="run-col">
      <div class="fail-card">
        <div class="fail-title">Agent stopped · ${e(s.runError.message)}</div>
        <div>The run did not complete. ${s.runError.partialCount > 0 ? `${s.runError.partialCount} findings arrived before it stopped.` : 'No findings arrived before it stopped.'}</div>
        ${failDetailsList(s.runError.blockerDetails)}
        ${freshAttemptNotice(s.runError.freshAttempt, s.runError.partialCount)}
        <div class="actions-row">
          ${s.runError.freshAttempt?.resumable ? '<button class="btn btn-accent" id="resume-from-checkpoint">Start new attempt from checkpoint</button>' : ''}
          ${s.runError.partialCount > 0 ? `<button class="btn btn-accent" id="use-partial">Use ${s.runError.partialCount} partial findings</button>` : ''}
          <button class="btn" id="retry-run">Retry</button>
          <button class="btn" id="switch-agent">Switch to Fast Diff Review</button>
        </div>
        <div class="fail-meta">${e(s.runError.code)} · request id ${e(s.runError.requestId)}</div>
      </div>
    </div>`;
  }
  if (s.runQueued) {
    return `<div class="run-col">
      <div class="spinner"></div>
      <div class="agent-name">${e(agent?.label ?? '')}</div>
      <div class="dim">Waiting for a free slot — this review starts as soon as an earlier one finishes.</div>
      ${retainedRow(s)}
      <div class="actions-row actions-center"><button class="btn" id="cancel-run">Cancel</button></div>
    </div>`;
  }
  const projection = s.runProjection;
  const activity = s.runActivity ?? [];
  const lifecycleText = projection ? runLifecycleLabel(projection.lifecycle) : 'Starting';
  const actionText = projection?.currentAction
    ? `${e(projection.currentAction)}${projection.currentTarget ? ` — ${e(projection.currentTarget)}` : ''}`
    : '';
  // A run in progress is `completeness: 'none'` until a checkpoint reports
  // otherwise (D2: completeness is independent of lifecycle) — shown only
  // once it stops being that default, so a healthy run says nothing extra.
  const completenessNote = projection && projection.completeness !== 'none'
    ? `<div class="lineage-line">Validated findings so far: ${e(projection.completeness)}</div>`
    : '';
  return `<div class="run-col">
    <div class="spinner"></div>
    <div class="agent-name">${e(agent?.label ?? '')}</div>
    <div class="run-phase">${e(lifecycleText)}</div>
    ${actionText ? `<div class="run-action" title="${actionText}">${actionText}</div>` : ''}
    ${phaseRail(projection)}
    ${progressBar(projection)}
    <div class="run-live"><span><b id="run-elapsed" data-started="${s.runStartedAt ?? ''}">${e(elapsedClock(projection?.elapsedMs ?? 0))}</b> elapsed</span></div>
    ${liveCountsLine(projection?.coverage, s.runCounts)}
    ${timeLine(s.runActivity, projection?.elapsedMs)}
    ${completenessNote}
    ${planBlock(activity)}
    ${limitationsList(projection?.limitations ?? [])}
    ${activityFeed(activity)}
    ${runControlsRow(s.runControls)}
    ${retainedRow(s)}
  </div>`;
}

/**
 * Pause/resume/cancel, gated entirely by `FlowViewState.runControls` (task
 * 14.6) — computed in `reviewFlow.ts` from the manager's own transition
 * validity (`isLegalRunTransition`), never a hand-listed set of lifecycles
 * this renderer would have to keep in sync on its own. A control this run's
 * current lifecycle does not accept is not rendered at all, rather than
 * rendered disabled: there is nothing here for a reviewer to be told "no"
 * about that the manager itself will not already refuse as a silent no-op.
 */
function runControlsRow(controls: FlowViewState['runControls']): string {
  if (!controls) return '';
  const buttons = [
    controls.canPause ? '<button class="btn" id="pause-run">Pause</button>' : '',
    controls.canResume ? '<button class="btn btn-accent" id="resume-run">Resume</button>' : '',
    controls.canCancel ? '<button class="btn" id="cancel-run">Cancel</button>' : '',
  ]
    .filter(Boolean)
    .join('');
  return buttons ? `<div class="actions-row actions-center">${buttons}</div>` : '';
}

/**
 * The way back to a review this run may replace but has not yet. Rendered only
 * where both exist, which is the point: a re-run must not hide the findings it
 * is re-running, because it might fail and leave them as the only answer there
 * is.
 */
function retainedRow(s: FlowViewState): string {
  if (!s.retainedAvailable) return '';
  return `<div class="actions-row actions-center">
    <button class="btn" id="back-to-result">Back to the review you have</button>
  </div>`;
}

/** "This ran at 10:14 with Security Reviewer" — what a re-opened result says about itself. */
function retainedMetaLine(s: FlowViewState): string {
  const meta = s.retainedMeta;
  if (!meta) return '';
  const parts = [
    meta.ranAt ? `Ran ${e(formatRanAt(meta.ranAt))}` : '',
    meta.agentLabel ? e(meta.agentLabel) : '',
    meta.modelLabel ? e(meta.modelLabel) : '',
    meta.effortLabel ? `effort ${e(meta.effortLabel)}` : '',
  ].filter((part) => part !== '');
  return parts.length > 0 ? `<p class="dim">${parts.join(' · ')}</p>` : '';
}

function formatRanAt(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  return at.toLocaleString();
}

/**
 * What actually happened, for a retained/completed run (task 14.2, design.md
 * D14/D16). `reduceActivity` — the same reducer the live running screen's
 * `RunProjection` comes from — folds the retained activity to read a final
 * coverage figure, so a coverage number shown here can never disagree with
 * what the same activity produced while the run was still in progress.
 *
 * A legacy result (`protocolProvenance: 'legacy-one-shot'`) states its
 * provenance and nothing else: D16 is explicit that the UI must not invent a
 * plan, evidence, or coverage report for a review the harness never
 * produced.
 */
/**
 * The model's own closing statement, given the most prominent place on the page after the headline.
 *
 * A clean run used to render a tick, "No findings above your criteria", a count of files read and
 * an Approve button — and nothing at all about what the model actually looked at. The sentence
 * that says why was parsed, sanitized, and dropped. A real review of a dependency bump concluded
 * "the direct Astro 7.2.10 version satisfies the updated Starlight peer requirement, and
 * package-lock resolutions are aligned", which is precisely the reasoning a reviewer needs in
 * order to trust an approval, and none of it reached the screen.
 *
 * Unlike the legacy notice below, this survives `protocolProvenance: 'legacy-one-shot'`: it is the
 * model's own words, not a plan/coverage/evidence report the harness never produced, so D16's
 * "must not invent detail for a review the harness never ran" does not apply to it.
 */
function conclusionBlock(s: FlowViewState): string {
  const conclusion = s.retainedDetails?.conclusion?.trim();
  if (!conclusion) return '';
  return `<p class="conclusion">${e(conclusion)}</p>`;
}

function retainedDetailsBlock(s: FlowViewState): string {
  const details = s.retainedDetails;
  if (!details) return '';
  // The clean screen renders the conclusion as its own headline, directly under the h1, so it must
  // not appear a second time here. Every other screen that shows retained detail gets it at the
  // top of the block — a review that *did* find something still benefits from the model's own
  // account of what it looked at, and that account is not a plan/coverage report D16 forbids
  // inventing, so it is emitted before the legacy check rather than after it.
  const conclusion = s.screen === 'clean' ? '' : conclusionBlock(s);
  if (details.protocolProvenance === 'legacy-one-shot') {
    return `${conclusion}<div class="legacy-notice">Legacy review — it ran before this change recorded plan, activity, and coverage detail. None of that detail is available for it.</div>`;
  }
  const finalProjection = details.activity.length > 0
    ? reduceActivity({
        runId: details.lineageId ?? 'retained',
        lineageId: details.lineageId ?? 'retained',
        attempt: details.attempt ?? 1,
        events: details.activity,
      })
    : undefined;
  const lineageBits: string[] = [];
  if (details.attempt !== undefined) lineageBits.push(`Attempt ${details.attempt}`);
  // An attempt number greater than 1 exists in a lineage only once a prior
  // attempt in it closed as `interrupted` (D2/D13: a new attempt number is
  // minted exclusively by a checkpoint-based resume of a lost attempt).
  if ((details.attempt ?? 1) > 1) lineageBits.push('an earlier attempt in this lineage was interrupted');
  if (details.completeness !== 'complete') lineageBits.push(`result is ${details.completeness}`);
  const lineageLine = lineageBits.length > 0 ? `<div class="lineage-line">${lineageBits.map(e).join(' · ')}</div>` : '';
  return `<div class="retained-details">
    ${conclusion}
    ${lineageLine}
    ${phaseRail(finalProjection)}
    ${coverageLine(finalProjection?.coverage)}
    ${timeLine(details.activity, finalProjection?.elapsedMs)}
    ${planBlock(details.activity)}
    ${limitationsList(details.limitations)}
    ${activityFeed(details.activity)}
  </div>`;
}

function attachmentWarningNotice(s: FlowViewState): string {
  if (s.attachmentWarnings.length === 0) return '';
  const failures = [...new Map(s.attachmentWarnings.map((warning) => [
    `${warning.label}\0${warning.reason}`,
    `${warning.label} (${warning.reason})`,
  ])).values()];
  return `<div class="notice attachment-warning"><span>Some attached context could not be read at run start and was excluded: ${failures.map(e).join(', ')}.</span></div>`;
}

// ---- §5 Triage ---------------------------------------------------------------

/**
 * Task 14.2: a one-line, honest suffix for the triage header's meta line —
 * legacy provenance or an interrupted-earlier-attempt fact, never the full
 * activity feed. Triage is the busiest screen in the product (item
 * navigation, keyboard shortcuts, the diff pane); the full plan/coverage/
 * activity detail belongs on the clean and done screens, where
 * `retainedDetailsBlock` already renders it, not stacked above triage's own
 * dense layout.
 */
function retainedTriageNote(s: FlowViewState): string {
  const details = s.retainedDetails;
  if (!details) return '';
  if (details.protocolProvenance === 'legacy-one-shot') return ' · legacy review, no coverage detail';
  if ((details.attempt ?? 1) > 1) return ` · attempt ${details.attempt} — an earlier attempt was interrupted`;
  if (details.completeness !== 'complete') return ` · ${details.completeness}`;
  return '';
}

function triageHeader(s: FlowViewState): string {
  const bySev = (sev: Severity) => s.items.filter((i) => i.item.severity === sev).length;
  const tallies = (['blocker', 'major', 'minor', 'nit'] as Severity[])
    .filter((sev) => bySev(sev) > 0)
    .map((sev) => `<span class="sev sev-${sev}">${bySev(sev)} ${sev}</span>`)
    .join('');
  const scope = s.changeset
    ? `<div class="changeset-scope"><span class="glyph">⧉</span><span><strong>Reviewing ${e(s.changeset.name)} · ${s.changeset.memberCount} ${e(s.vocabulary.changeRequestAbbrev)}s</strong> · findings are labelled with the repo they land in</span><a href="#" id="review-single">Review this ${e(s.vocabulary.changeRequestAbbrev)} alone</a></div>`
    : '';
  return `${scope}${attachmentWarningNotice(s)}<div class="tri-head">
    <div>
      <div class="tri-title">${e(s.header.title)}</div>
      <div class="tri-meta"${reviewedDiffLoadingMark(s.header)}>${refAndProject(s)}${s.reviewEffortLabel ? ` · effort ${e(s.reviewEffortLabel)}` : ''}${e(retainedTriageNote(s))}</div>${reviewedDiffUnavailableNote(s.header)}
    </div>
    <div class="tallies">${tallies}</div>
    <div class="seg mode" id="mode">
      ${(['split', 'queue', 'diff'] as const).map((m) => `<button type="button" data-mode="${m}" aria-pressed="${s.mode === m}" class="${s.mode === m ? 'active' : ''}">${m === 'diff' ? 'In diff' : cap(m)}</button>`).join('')}
    </div>
    <button class="btn" id="new-run" title="Pick a different agent or model and review again. These findings stay until the new run succeeds.">Run a new review</button>
  </div>
  ${s.stale ? staleBanner(s, s.stale) : ''}${reviewContextPanel(s)}`;
}

/**
 * What the change is for, on the screen where the human decides whether to
 * keep each finding. `state.context` carries the very `ReviewContext` values
 * the prompt was assembled from (`app/reviewContext.ts`), so the two cannot
 * disagree: a screen showing more than the agent read, or less, would be
 * describing a review that did not happen.
 *
 * Collapsed by default and height-capped when open, because findings are what
 * this screen is for — a description the length of a design doc would push the
 * selected one under the fold at any editor width.
 */
function reviewContextPanel(s: FlowViewState): string {
  const view = s.context;
  if (!view || view.entries.length === 0) return '';
  const vocabulary = s.vocabulary;
  const linked = view.entries.flatMap((entry) => entry.context.linkedItems);
  const linkSummary =
    linked.length === 0
      ? `no ${vocabulary.workItemNoun} linked`
      : `${linked.length} ${linked.length === 1 ? vocabulary.workItemNoun : vocabulary.workItemNounPlural} linked`;
  // In changeset scope the count of blocks is what the row has to say; a
  // single review has one block, so it can say whether that block has prose.
  const scopeSummary =
    view.entries.length === 1
      ? view.entries[0]?.context.description
        ? `${cap(vocabulary.changeRequestNoun)} description`
        : `no ${vocabulary.changeRequestNoun} description`
      : countOf(vocabulary, view.entries.length);

  const linkedItem = (item: LinkedWorkItem, entryIndex: number): string => {
    if (!item.resolved) {
      // Both providers list open items only, so a closed one lands here too —
      // the reference is genuinely all that is known here.
      return `<div class="ctx-item"><div class="ctx-item-head">#${e(item.number)}</div>
        <div class="ctx-none">Only the reference is known — the ${e(vocabulary.workItemNoun)} itself could not be read.</div></div>`;
    }
    const body = item.description
      ? `<div class="ctx-text">${e(item.description)}</div>`
      : `<div class="ctx-none">This ${e(vocabulary.workItemNoun)} has no description.</div>`;
    // Joined from what is there: `resolved` guarantees the number alone.
    // Only a read item can have an address; one known by number alone stays plain (C70).
    const number = renderWebLink(`#${item.number}`, view.itemUrls?.[`${entryIndex}:${item.number}`], vocabulary.platformName);
    const head = [number, item.state ? e(item.state) : '', item.title ? e(item.title) : '']
      .filter((part) => part !== '')
      .join(' · ');
    return `<div class="ctx-item"><div class="ctx-item-head">${head}</div>${body}</div>`;
  };

  const block = (entry: ReviewContextEntry, entryIndex: number): string => {
    const { context, label } = entry;
    const description = context.description
      ? `<div class="ctx-text">${e(context.description)}</div>`
      : `<div class="ctx-none">No description on this ${e(vocabulary.changeRequestNoun)} — the agent was given the title alone.</div>`;
    const items =
      context.linkedItems.length === 0
        ? `<div class="ctx-none">No ${e(vocabulary.workItemNoun)} is linked from the description.</div>`
        : context.linkedItems.map((item) => linkedItem(item, entryIndex)).join('');
    return `<div class="ctx-block">
      <div class="ctx-block-head">${label ? `${e(label)} · ` : ''}${e(context.title)}</div>
      ${description}${items}
    </div>`;
  };

  return `<div class="ctx">
    <button class="ctx-head" id="ctx-toggle">
      <span class="ctx-caret">${view.open ? '▾' : '▸'}</span>
      <span class="ctx-label">What ${view.entries.length === 1 ? 'this change is' : 'these changes are'} for</span>
      <span class="ctx-meta">${e(scopeSummary)} · ${e(linkSummary)}</span>
      ${view.truncated ? '<span class="ctx-chip">agent saw a shortened copy</span>' : ''}
    </button>
    ${
      view.open
        ? `<div class="ctx-body" id="ctx-body">
      <div class="ctx-note">The title and description are sent to the agent when the review starts, as intent, not as evidence — a finding still has to point at a line the diff changed. Linked items are shown here for you; their text is not sent when the review starts, but the agent can look an item up itself unless you removed it on the Run screen.</div>
      ${view.truncated ? '<div class="ctx-cut">The run cut the description it sent: some of the text below did not reach the agent. Judge what it missed against the whole of it.</div>' : ''}
      ${view.entries.map(block).join('')}
    </div>`
        : ''
    }
  </div>`;
}

/**
 * The banner names exactly what moved (spec §5). "N findings" when the anchors
 * really shifted, and a quieter line when the push left every anchor intact —
 * claiming work that is not there would train the reviewer to ignore it.
 */
function staleBanner(s: FlowViewState, stale: NonNullable<FlowViewState['stale']>): string {
  const accepted = stale.affectedAccepted ?? 0;
  const detail =
    stale.affected === 0
      ? `Every finding still sits on the line the agent read — re-run only if the new commits changed the ground under them.`
      : `${stale.affected} ${stale.affected === 1 ? 'finding' : 'findings'}${
          accepted > 0
            ? ` — including ${accepted === 1 ? 'one you accepted' : `${accepted} you accepted`} —`
            : ''
        } no longer ${stale.affected === 1 ? 'sits' : 'sit'} on the ${stale.affected === 1 ? 'line' : 'lines'} the agent read.`;
  // A changeset has no re-anchor of its own: it would start a whole new agent run and
  // replace the reviewer's decisions, which is what "Re-run agent" already says.
  const reanchor = s.changeset ? '' : '<button class="btn btn-accent" id="reanchor">Re-anchor to HEAD</button>\n     ';
  return `<div class="stale">⚠ <div class="grow"><b>New commits on ${e(s.header.branch)} while you were reviewing</b>
     ${detail}</div>
     ${reanchor}<button class="btn" id="rerun">Re-run agent</button></div>`;
}

/** Spec §5: an item whose anchor drifted carries a "line moved" chip. */
function movedChip(view?: TriageItemView): string {
  return view?.lineMoved ? '<span class="pill pill-warn">⚠ line moved</span>' : '';
}

function canApplyFix(view: TriageItemView | undefined): boolean {
  return Boolean(view?.item.suggestion) && Boolean(view && isReviewItemAnchored(view.item));
}

function summaryOnlyNotice(view: TriageItemView): string {
  if (isReviewItemAnchored(view.item)) return '';
  const suggestionReason = view.item.suggestion
    ? ' There is no diff line for a suggestion block to attach to, so accepting cannot apply the fix.'
    : '';
  return `<div class="ctx-note">This finding is outside the diff. If accepted, it will be included in the summary rather than posted inline.${suggestionReason}</div>`;
}

function itemDetail(view: TriageItemView, agentLabel: string, vocabulary: Vocabulary, repoLabels?: Record<string, string>, modelLabel?: string): string {
  const item = view.item;
  const owner = view.projectLabel && view.refLabel ? `<span class="agent-fg">${findingOwner(view, vocabulary.platformName)}</span> · ` : '';
  const targetControl = (span: NonNullable<ReviewItem['spans']>[number]): string => {
    const target = view.crossTargets?.find((candidate) => candidate.repoId === span.repoId && candidate.location === span.location);
    if (!target) return '';
    return target.active
      ? '<span class="pill pill-agent cross-target-active">comment posts here</span>'
      : `<button class="cross-target" data-cross-target="${e(item.id)}" data-target-repo="${e(target.repoId)}" data-target-location="${e(target.location)}">post here instead</button>`;
  };
  const cross = item.cross && item.spans?.length
    ? `<div class="cross-card"><div class="cross-head">⧉ spans two repositories</div>${item.spans.map((span) => `<div class="cross-side"><span class="cross-repo">${e(repoLabels?.[span.repoId] ?? span.repoId)}</span><span class="cross-location">${e(span.location)}</span><span class="cross-role">${e(span.role)}</span>${targetControl(span)}</div>`).join('')}</div>`
    : '';
  return `
    <div>${sevChip(item.severity)}${item.cross ? '<span class="pill pill-agent">⧉ cross-repo</span>' : ''}${!isReviewItemAnchored(item) ? '<span class="pill pill-agent">summary only</span>' : ''}${movedChip(view)}</div>
    <div class="detail-title">${e(item.title)}</div>
    <div class="detail-meta">${owner}${e(item.file)}:${item.line} · ${e(ALL_CATEGORY_LABELS[item.category].toLowerCase())} · confidence ${item.confidence}% · <span class="agent-fg">${e(agentLabel)}</span> · ${e(modelLabel ?? 'model unknown')}</div>
    ${cross}
    <div class="prose md">${renderMarkdown(item.body)}</div>
    ${summaryOnlyNotice(view)}
    <div class="code-card">
      <div class="code-head"><span>${e(item.file)}:${item.line}</span><a href="#" id="open-editor" data-file="${e(item.file)}" data-line="${item.line}">Open in editor</a></div>
      <div class="code-body">${e(item.code)}</div>
    </div>
    ${
      item.suggestion
        ? `<div class="code-card">
        <div class="sugg-head">${isReviewItemAnchored(item) ? `Suggested change · posts as a ${e(vocabulary.platformName)} suggestion` : 'Suggested fix · summary-only finding'}</div>
        <div class="sugg-del">- ${e(item.suggestion.old)}</div>
        <div class="sugg-add">+ ${e(item.suggestion.new)}</div>
      </div>`
        : ''
    }
    <div class="presets">
      <button class="chip preset" data-preset="explain">Explain the risk</button>
      <button class="chip preset" data-preset="fix">Show me a fix</button>
      <button class="chip preset" data-preset="similar">Find similar in repo</button>
      <button class="chip preset" data-preset="why">Why flagged?</button>
    </div>
    <div class="thread-list" data-thread-for="${e(view.item.id)}">${view.thread
      .map(
        (t) => `<div class="thread-entry"><div class="thread-label">${e(t.label)}</div><div class="thread-text md">${renderMarkdown(t.text)}</div></div>`,
      )
      .join('')}</div>
    <div class="ask-row">
      <span class="prompt">▸</span>
      <input class="input" id="ask" aria-label="Ask the agent about this finding" placeholder="Ask the agent about this finding…" value="${e(view.askDraft ?? '')}">
      ${askHint()}
    </div>`;
}

function renderTriageSplit(s: FlowViewState, agentLabel: string): string {
  const selected = s.items.find((v) => v.item.id === s.selectedId) ?? s.items[0];
  const decided = s.items.length - s.counts.undecided;
  const all = s.counts.undecided === 0;
  return `${triageHeader(s)}
  <div class="detail" data-item="${e(selected?.item.id ?? '')}" data-repo-id="${e(selected?.item.repoId ?? '')}" data-cr-number="${e(selected?.item.crNumber ?? '')}">
    ${selected ? itemDetail(selected, agentLabel, s.vocabulary, s.changeset?.repoLabels, s.reviewModelLabel) : '<p class="prose">No review items.</p>'}
  </div>
  <div class="action-bar">
    <button class="btn btn-ok" id="accept" data-apply-fix="${canApplyFix(selected)}">Accept<span class="key">A</span></button>
    <button class="btn btn-danger" id="reject">Reject<span class="key">R</span></button>
    <button class="btn" id="skip">Skip<span class="key">S</span></button>
    <span class="bar-count">${decided} of ${s.items.length} triaged${all ? '' : ` · <span class="bar-left" id="bar-left">${leftToDecide(s.counts.undecided)}</span>`}</span>
    <button class="btn ${all ? 'btn-brand' : 'btn-inert'}" id="gen-summary" ${all ? '' : `disabled aria-describedby="bar-left"`}>Generate summary →</button>
  </div>`;
}

function renderTriageQueue(s: FlowViewState, _agentLabel: string): string {
  const selected = s.items.find((v) => v.item.id === s.selectedId) ?? s.items[0];
  const decided = s.items.length - s.counts.undecided;
  const all = s.counts.undecided === 0;
  const pips = s.items
    .map((v) => {
      const cls =
        v.item.id === selected?.item.id
          ? 'cur'
          : v.verdict === 'accepted'
            ? 'acc'
            : v.verdict === 'rejected'
              ? 'rej'
              : v.verdict === 'skipped'
                ? 'skp'
                : '';
      return `<button type="button" class="pip ${cls}" data-select="${e(v.item.id)}" title="${e(v.item.title)}" aria-label="${e(v.item.title)}"${cls === 'cur' ? ' aria-current="true"' : ''}></button>`;
    })
    .join('');
  return `${triageHeader(s)}
  <div class="deck" data-item="${e(selected?.item.id ?? '')}" data-repo-id="${e(selected?.item.repoId ?? '')}" data-cr-number="${e(selected?.item.crNumber ?? '')}">
    <div class="pips">${pips}</div>
    <div class="peek"></div>
    <div class="qcard">
      ${
        selected
          ? `<div class="qrow">${sevChip(selected.item.severity)}${selected.item.cross ? '<span class="pill pill-agent">⧉ cross-repo</span>' : ''}${!isReviewItemAnchored(selected.item) ? '<span class="pill pill-agent">summary only</span>' : ''}${catPill(selected.item.category)}${movedChip(selected)}<span class="dim">confidence ${selected.item.confidence}%</span></div>
        <div class="qtitle">${e(selected.item.title)}</div>
        <div class="detail-meta">${selected.projectLabel && selected.refLabel ? `<span class="agent-fg">${findingOwner(selected, s.vocabulary.platformName)}</span> · ` : ''}${e(selected.item.file)}:${selected.item.line}</div>
        <div class="code-card"><div class="code-body">${e(selected.item.code)}</div></div>
        <div class="prose md">${renderMarkdown(selected.item.body)}</div>
        ${summaryOnlyNotice(selected)}
        <div class="presets">
          <button class="chip preset" data-preset="explain">Explain the risk</button>
          <button class="chip preset" data-preset="fix">Show me a fix</button>
          <button class="chip preset" data-preset="similar">Find similar in repo</button>
          <button class="chip preset" data-preset="why">Why flagged?</button>
        </div>
        <div class="thread-list" data-thread-for="${e(selected.item.id)}">${selected.thread
          .map(
            (t) => `<div class="thread-entry"><div class="thread-label">${e(t.label)}</div><div class="thread-text md">${renderMarkdown(t.text)}</div></div>`,
          )
          .join('')}</div>`
          : ''
      }
    </div>
    <div class="deck-actions">
      <button class="btn btn-danger grow" id="reject">← Reject</button>
      <button class="btn" id="skip">↓ Skip</button>
      <button class="btn btn-ok grow" id="accept" data-apply-fix="${canApplyFix(selected)}">Accept →</button>
    </div>
    <div class="deck-foot">
      <span>${decided} of ${s.items.length} triaged</span>
      <a href="#" id="gen-summary" class="${all ? '' : 'dimmer'}"${all ? '' : ` title="${leftToDecide(s.counts.undecided)}"`}>Generate summary →</a>
    </div>
  </div>`;
}

function renderTriageDiff(s: FlowViewState): string {
  const selected = s.items.find((view) => view.item.id === s.selectedId) ?? s.items[0];
  if (!selected) return `${triageHeader(s)}<div class="detail"><p class="prose">No review items.</p></div>`;
  const itemIndex = Math.max(0, s.items.findIndex((view) => view.item.id === selected.item.id));
  const item = selected.item;
  // A class per severity (a closed set), not the style="--item-sev:…" this
  // used to write directly — the page CSP drops a style attribute silently,
  // a nonce covering only the <style> element (#45).
  const sevClass = `item-sev-${item.severity}`;
  const suggestion = item.suggestion
    ? `<div class="code-card"><div class="sugg-head">${isReviewItemAnchored(item) ? `Suggested change · posts as a ${e(s.vocabulary.platformName)} suggestion` : 'Suggested fix · summary-only finding'}</div><div class="sugg-del">- ${e(item.suggestion.old)}</div><div class="sugg-add">+ ${e(item.suggestion.new)}</div></div>`
    : '';
  const thread = selected.thread.map((entry) => `<div class="thread-entry"><div class="thread-label">${e(entry.label)}</div><div class="thread-text md">${renderMarkdown(entry.text)}</div></div>`).join('');
  const widget = `<div class="peek-widget ${sevClass}" data-item="${e(item.id)}" data-repo-id="${e(item.repoId ?? '')}" data-cr-number="${e(item.crNumber ?? '')}">
    <div class="peek-head">${sevChip(item.severity)}${!isReviewItemAnchored(item) ? '<span class="pill pill-agent">summary only</span>' : ''}${movedChip(selected)}<span class="peek-title">${e(item.title)}</span><span class="peek-count">${item.confidence}% · ${itemIndex + 1} of ${s.items.length}</span></div>
    <div class="peek-body"><div class="prose md">${renderMarkdown(item.body)}</div>${summaryOnlyNotice(selected)}${suggestion}${thread}
      <div class="peek-actions">
        <button class="btn btn-ok" id="accept" data-apply-fix="${canApplyFix(selected)}">${canApplyFix(selected) ? 'Accept &amp; apply' : 'Accept'}</button>
        ${canApplyFix(selected) ? '<button class="btn" id="accept-comment">Accept, comment only</button>' : ''}
        <button class="btn btn-danger" id="reject">Reject</button><button class="btn" id="skip">Skip</button>
        <a href="#" class="ask-link preset" data-preset="explain">Ask agent ${askHint()}</a>
      </div>
    </div>
  </div>`;
  const lines = (s.diffLines ?? []).map((line) => {
    const lineNumber = line.newLine ?? line.oldLine;
    const flagged = line.newLine === item.line;
    const prefix = line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ' ';
    return `<div class="diff-line ${line.kind} ${flagged ? 'diff-flagged' : ''} ${sevClass}"><span class="diff-gutter">${lineNumber ?? ''}</span><span class="diff-prefix">${prefix}</span><span class="diff-text">${e(line.text)}</span></div>${flagged ? widget : ''}`;
  }).join('');
  return `${triageHeader(s)}<div class="diff-wrap">
    <div class="diff-file-head"><span class="diff-file-path">${selected.projectLabel && selected.refLabel ? `${findingOwner(selected, s.vocabulary.platformName)} · ` : ''}${e(item.file)}</span><span class="diff-file-count">${itemIndex + 1} of ${s.items.length}</span><button class="diff-nav" id="prev-item" title="Previous finding">↑ prev</button><button class="diff-nav" id="next-item" title="Next finding">↓ next</button></div>
    <div class="diff-code">${lines || widget}</div>
  </div>`;
}

// ---- §6 Clean bill -----------------------------------------------------------

/**
 * Why the author's own verdict controls are missing. Neither platform accepts
 * APPROVE or REQUEST_CHANGES from the change request's author — the refusal is
 * terminal and already classified as `verdictRefused` (platform/errors.ts), so
 * offering the control only bought the reviewer a click and an error toast.
 * `verdict` reads into the sentence: "an approval", "a request for changes".
 */
function selfAuthoredNote(s: FlowViewState, verdict: string): string {
  return `You opened this ${e(s.vocabulary.changeRequestNoun)} — ${e(s.vocabulary.platformName)} does not accept ${verdict} from its author.`;
}

function renderClean(s: FlowViewState): string {
  // Two reasons never to offer the approval. The author's own is refused by the
  // platform (see selfAuthoredNote). A changeset spans several change requests,
  // so there is no single one to approve — changesetReview.ts handles 'approve'
  // as 'backToDashboard', meaning the green button approved nothing and quietly
  // navigated away.
  const approvable = !s.selfAuthored && !s.changeset;
  const totalFiltered = s.candidates.reduce((n, c) => n + c.count, 0);
  const bucketLine = (c: CandidateBucket): { label: string; why: string } =>
    c.reason === 'belowSeverityFloor'
      ? {
          label: `${c.count} ${c.severity}s below the severity floor`,
          why: `floor is ${s.criteria.severityFloor} — raise or lower it in Run review`,
        }
      : c.reason === 'belowConfidence'
        ? {
            label: `${c.count} observations below ${s.criteria.minConfidence}% confidence`,
            why: `highest scored ${c.confidence}%`,
          }
        : {
            label: `${c.count} findings in switched-off categories`,
            why: `${c.category} is off in this pod's criteria`,
          };
  return `<div class="clean-col">
    ${attachmentWarningNotice(s)}
    <div class="ok-circle">✓</div>
    <h1>No findings above your criteria</h1>
    ${conclusionBlock(s)}
    <p class="lede">${s.filesRead === undefined ? '' : `${s.filesRead} files read, `}${totalFiltered} candidate observations scored — none cleared the ${s.criteria.severityFloor} floor at ${s.criteria.minConfidence}% confidence.</p>
    ${
      s.candidates.length > 0
        ? `<div class="card filtered">
      <div class="sum-card-head">Filtered out</div>
      ${s.candidates
        .map((c) => {
          const b = bucketLine(c);
          return `<div class="bucket"><span>${e(b.label)}</span><span class="why">${e(b.why)}</span></div>`;
        })
        .join('')}
    </div>`
        : ''
    }
    ${retainedMetaLine(s)}
    ${retainedDetailsBlock(s)}
    ${s.selfAuthored ? `<div class="self-note">${selfAuthoredNote(s, 'an approval')}</div>` : ''}
    <div class="actions-row actions-center">
      ${approvable ? `<button class="btn btn-ok" id="approve">Approve ${e(s.vocabulary.changeRequestNoun)}</button>` : ''}
      <button class="btn" id="new-run">Run a new review</button>
      <button class="btn" id="lower-bar" title="${LOWER_BAR_HINT}" aria-describedby="lower-bar-hint">Lower the bar and set up a new run</button>
      <p class="hint lower-bar-hint" id="lower-bar-hint">${LOWER_BAR_HINT}</p>
      <button class="btn" id="back-dash">Back to dashboard</button>
    </div>
  </div>`;
}

// ---- §7 Summary ---------------------------------------------------------------

function renderSummary(s: FlowViewState): string {
  const accepted = s.items.filter((v) => v.verdict === 'accepted');
  const withheldInlineItemIds = new Set(s.withheldInlineItemIds ?? []);
  const inlineAccepted = accepted.filter((view) => (
    isReviewItemAnchored(view.item) && !withheldInlineItemIds.has(view.item.id)
  ));
  const summaryAccepted = accepted.filter((view) => !isReviewItemAnchored(view.item));
  const withheldInline = accepted.filter((view) => withheldInlineItemIds.has(view.item.id));
  const rejected = s.items.filter((v) => v.verdict === 'rejected');
  return `<div class="wrap wrap-wide">
    ${subline(s)}
    <div>
      <h1>${s.changeset ? `Submit review across ${s.changeset.memberCount} ${e(s.vocabulary.changeRequestNounPlural)}` : `Submit review to ${e(s.vocabulary.platformName)}`}</h1>
      <p class="lede">${s.items.length} findings triaged — ${s.counts.accepted} accepted, ${s.counts.rejected} rejected, ${s.counts.skipped} skipped.</p>
      <p class="lede">${summaryAccepted.length} accepted ${summaryAccepted.length === 1 ? 'finding will' : 'findings will'} go to the summary rather than inline.</p>
      ${withheldInline.length === 0 ? '' : `<p class="lede">${withheldInline.length} accepted ${withheldInline.length === 1 ? 'finding no longer has' : 'findings no longer have'} matching code on a line currently in the diff; ${withheldInline.length === 1 ? 'it will be' : 'they will be'} withheld from inline submission and included in the summary.</p>`}
    </div>
    <div class="tally-blocks">
      <div class="tally tally-acc"><b>${s.counts.accepted}</b>accepted</div>
      <div class="tally tally-rej"><b>${s.counts.rejected}</b>rejected</div>
      <div class="tally tally-skip"><b>${s.counts.skipped}</b>skipped</div>
    </div>
    <div class="card">
      <div class="sum-card-head"><label for="summary-text">Summary comment · editable</label><a href="#" id="regenerate">Regenerate</a></div>
      <textarea class="summary" id="summary-text">${e(s.summaryText)}</textarea>
    </div>
    ${s.changeset ? `<div class="cs-note">⧉ Posted to all ${s.changeset.memberCount} ${e(s.vocabulary.changeRequestNounPlural)} in this changeset, each comment landing in the repo it belongs to, cross-linked to ${s.changeset.linkedIssue ? renderWebLink(s.changeset.linkedIssue, s.changeset.linkedIssueUrl, s.vocabulary.platformName) : e(s.changeset.name)}.</div>` : ''}
    <div class="card">
      <div class="sum-card-head"><span>Line comments to post (${inlineAccepted.length})</span></div>
      ${
        inlineAccepted.length === 0
          ? `<div class="empty-comments">${accepted.length === 0
              ? 'Accepted items become inline comments here — nothing is accepted yet.'
              : 'No accepted finding has a current diff-line anchor for inline submission.'}</div>`
          : inlineAccepted
              .map(
                (v) => `<div class="comment-row">
          <span>☑</span>
          <span class="comment-loc">${v.projectLabel ? `${e(v.projectLabel)} · ` : ''}${e(v.item.file.split('/').pop() ?? v.item.file)}:${v.item.line}</span>
          <span class="comment-title">${e(v.item.title)}</span>
          <span class="sugg-mark">${v.applyFix && v.item.suggestion ? '+suggestion' : ''}</span>
        </div>`,
              )
              .join('')
      }
    </div>
    ${
      rejected.length > 0
        ? `<div class="card">
      <div class="sum-card-head"><span>Rejected findings · rationale stays local</span></div>
      ${rejected.map((v) => `<div class="rejected-row">${v.projectLabel ? `${e(v.projectLabel)} · ` : ''}${e(v.item.title)} — false positive</div>`).join('')}
    </div>`
        : ''
    }
    <div>
      <div class="crit-label">Final instructions</div>
      <textarea class="extra" id="final-note" aria-label="Final instructions" placeholder="Anything the author should know before they read the comments — merge conditions, follow-up issues, what you deliberately did not review.">${e(s.finalNote)}</textarea>
      <div class="presets note-presets">
        <button class="chip" data-note="Merge once both blockers are fixed; the minor items can follow up.">Merge conditions</button>
        <button class="chip" data-note="Scope note: only the changed files were reviewed — the migration path was not.">Scope note</button>
        <button class="chip" data-note="Good change overall — pushing back only on the items above.">Thanks + push back</button>
        <a href="#" id="clear-note" class="dimmer clear-note">clear</a>
      </div>
    </div>
    <div class="options-row">
      <label><input type="checkbox" id="opt-thread" ${s.postThread ? 'checked' : ''}> Post as single review thread</label>
      ${
        s.supportsRequestChanges
          // Two different absences. A provider without the capability shows
          // nothing — there is no such verdict to explain. The author of this
          // change request has the verdict but cannot cast it, so the option
          // stays visible, off and disabled, carrying the reason.
          ? s.selfAuthored
            ? `<label class="opt-off"><input type="checkbox" id="opt-changes" disabled> Request changes</label><span class="opt-why">${selfAuthoredNote(s, 'a request for changes')}</span>`
            : `<label><input type="checkbox" id="opt-changes" ${s.requestChanges ? 'checked' : ''}> Request changes</label>`
          : ''
      }
    </div>
    ${
      s.submitError
        ? `<div class="submit-fail">
        <div class="fail-title">Could not submit to ${e(s.vocabulary.platformName)} · ${e(s.submitError)}</div>
        <div class="lede">Nothing is lost — the summary, the ${inlineAccepted.length} line comments and your final note are still here.</div>
        <div class="actions-row">
          <button class="btn btn-accent" id="reconnect">Reconnect ${e(s.vocabulary.platformName)}</button>
          <button class="btn" id="retry-submit">Retry submit</button>
        </div>
      </div>`
        : ''
    }
    <div class="actions-row">
      <button class="btn btn-brand" id="submit">${s.changeset ? `Submit across ${s.changeset.memberCount} ${e(s.vocabulary.changeRequestAbbrev)}s` : `Submit to ${e(s.vocabulary.platformName)}`}</button>
      <button class="btn" id="copy-md">Copy as markdown</button>
      <button class="btn" id="back-triage">Back to triage</button>
      <span class="posts-as">posts as @${e(s.username)}</span>
    </div>
  </div>`;
}

// ---- §8 Submitted --------------------------------------------------------------

function renderDone(s: FlowViewState): string {
  return `<div class="done-col">
    <div class="ok-circle">✓</div>
    <h1>${s.changeset ? `Review submitted across ${s.changeset.memberCount} ${e(s.vocabulary.changeRequestAbbrev)}s` : `Review submitted to ${renderWebLink(s.header.refLabel, s.crWebUrl, s.vocabulary.platformName)}`}</h1>
    ${s.changeset?.members?.length ? `<p class="lede done-members">${s.changeset.members.map((member) => renderWebLink(member.label, member.url, s.vocabulary.platformName)).join(' · ')}</p>` : ''}
    <p class="lede">${e(s.doneSentence)}</p>
    ${retainedMetaLine(s)}
    ${retainedDetailsBlock(s)}
    <div class="actions-row actions-center">
      <button class="btn btn-accent" id="track-replies">Track replies</button>
      <button class="btn" id="new-run">Run a new review</button>
      <button class="btn" id="back-dash">Back to dashboard</button>
    </div>
  </div>`;
}

// ---- dispatcher -----------------------------------------------------------------

/**
 * Bound once on \`document\` for the whole page's lifetime, not per element
 * (issue #39): a region patch replaces \`#flow-body\`'s innerHTML wholesale
 * on every screen transition — triage, summary, submitting, and so on all
 * go through the same render() — which would drop any listener bound to an
 * element inside it. Delegation means the patched markup needs no
 * re-binding at all, so \`on()\` below now delegates by id instead of binding
 * to the element directly, and every other per-element \`getElementById\` /
 * \`querySelectorAll(...).forEach\` binding does the same.
 */
const SCRIPT = `
const vscode = window.verdictVscode;
const post = (m) => vscode.postMessage(m);
const on = (id, type, extra) => document.addEventListener('click', (ev) => {
  if (!ev.target.closest('#' + id)) return;
  ev.preventDefault();
  post({ type, ...(extra ?? {}) });
});

// ---- in-progress text commits (task 9.3 / design D8) -----------------------
// Every editable's text is committed to the host on debounced input, never on
// 'change': 'change' fires on blur, so mid-typing text existed only in the
// DOM, and a flow-body patch re-rendered the last blurred value over it.
// 'editSummary', 'setNote' and 'askDraft' store the text and return without
// rendering, so a commit cannot fight the caret in the field it came from.
// 'setInstructions' is the one that must render — the context-usage estimate
// and the resolved '@file' chips answer for the instruction text — and the
// render it causes carries the DEBOUNCED value, already behind the field it
// came from. REGIONS_SCRIPT holds the live value against that patch (theme.ts);
// the flush signals below are what tells it a host-authored value may now land.
const pendingCommits = new Map();
const queueCommit = (key, fire) => {
  clearTimeout(pendingCommits.get(key)?.t);
  pendingCommits.set(key, { fire, t: setTimeout(() => { pendingCommits.delete(key); fire(); }, 300) });
};
const dropCommit = (key) => {
  clearTimeout(pendingCommits.get(key)?.t);
  pendingCommits.delete(key);
};
// Capture phase, so this runs before every delegated (bubble) handler below:
// an action that consumes a field (submit reads the summary, copy-md reads
// the note, run reads the instructions) or repaints the region (a verdict, a
// regenerate) must land AFTER the text it acts on has been committed — a
// debounce timer outliving the action that consumes it is how stale text
// resurrects (the posted-reviews reply path hit exactly this).
const flushCommits = () => {
  for (const [key, commit] of [...pendingCommits]) {
    clearTimeout(commit.t);
    pendingCommits.delete(key);
    commit.fire();
  }
};
document.addEventListener('click', flushCommits, true);
// Not every consumer of this text arrives as a click in the page. The palette
// reaches submit directly (codeVerdict.submitReview), and a keyboard verdict
// never touches the mouse — both would otherwise act on text up to the
// debounce window out of date, and submit posts that text to the platform.
// Losing focus is the one signal common to all of them: opening the palette,
// tabbing away and clicking outside the webview all blur the focused field.
document.addEventListener('blur', flushCommits, true);
window.addEventListener('blur', flushCommits);
document.addEventListener('input', (ev) => {
  const id = ev.target.id;
  const text = ev.target.value;
  if (id === 'summary-text') queueCommit(id, () => post({ type: 'editSummary', text }));
  else if (id === 'final-note') queueCommit(id, () => post({ type: 'setNote', text }));
  else if (id === 'extra') queueCommit(id, () => post({ type: 'setInstructions', text }));
  else if (id === 'ask') {
    // Keyed per finding, and the finding is resolved NOW, not when the timer
    // fires: the selection can move in between, and this draft belongs to the
    // finding that was on screen while it was typed — one shared timer would
    // let a switch mid-debounce cancel or misfile the other finding's commit.
    const item = itemId();
    if (item) queueCommit('ask:' + item, () => post({ type: 'askDraft', itemId: item, text }));
  }
});

on('agent-toggle', 'toggleAgentOpen');
document.addEventListener('click', (ev) => {
  const el = ev.target.closest('.agent-option');
  if (!el) return;
  if (el.dataset.model) post({ type: 'selectModel', modelId: el.dataset.model });
  else if (el.dataset.agent) post({ type: 'selectAgent', agentId: el.dataset.agent });
});
on('model-toggle', 'toggleModelOpen');
on('effort-toggle', 'toggleEffortOpen');
// The host owns whether a menu is open, so close by posting the same toggle, only while open.
const MENUS = [['agent-toggle', 'toggleAgentOpen'], ['model-toggle', 'toggleModelOpen'], ['effort-toggle', 'toggleEffortOpen']];
const closeMenus = (keep, refocus) => {
  for (const [id, type] of MENUS) {
    const t = document.getElementById(id);
    if (!t || t.getAttribute('aria-expanded') !== 'true' || (keep && keep.contains(t))) continue;
    if (refocus) t.focus({ preventScroll: true });
    // Said closed here too, so a second press before the host redraws does not toggle it open again.
    t.setAttribute('aria-expanded', 'false');
    post({ type });
  }
};
document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && document.querySelector('.route-flow')) closeMenus(null, true); });
document.addEventListener('click', (ev) => {
  if (document.querySelector('.route-flow') && !ev.target.closest('.agent-select')) closeMenus(null, false);
});
document.addEventListener('click', (ev) => {
  const option = ev.target.closest('[data-effort]');
  if (option) post({ type: 'selectEffort', effort: option.dataset.effort });
});
on('dismiss-notices', 'dismissNotices');
on('show-skipped', 'showSkippedAgents');
document.addEventListener('click', (ev) => { const b = ev.target.closest('button[data-floor]'); if (b) post({ type: 'setFloor', floor: b.dataset.floor }); });
document.addEventListener('change', (ev) => { if (ev.target.id === 'conf') post({ type: 'setConfidence', value: Number(ev.target.value) }); });
document.addEventListener('input', (ev) => {
  if (ev.target.id !== 'conf') return;
  const el = document.getElementById('conf-val');
  if (el) el.textContent = ev.target.value + '%';
});
document.addEventListener('click', (ev) => { const b = ev.target.closest('button[data-cat]'); if (b) post({ type: 'toggleCategory', category: b.dataset.cat }); });
// Blur is where the one podStore write lands (task 9.3): the debounced
// setInstructions commit above updates the host's in-memory criteria only.
document.addEventListener('change', (ev) => { if (ev.target.id === 'extra') post({ type: 'commitInstructions', text: ev.target.value }); });
on('add-context', 'addContext');
document.addEventListener('click', (ev) => {
  const remove = ev.target.closest('[data-remove-context]');
  if (remove) post({ type: 'removeContextItem', itemId: remove.dataset.removeContext });
});
document.addEventListener('click', (ev) => {
  const item = ev.target.closest('[data-auto-context]');
  if (item) post({ type: 'toggleAutoContextItem', itemId: item.dataset.autoContext });
});
document.addEventListener('auxclick', (ev) => {
  const item = ev.target.closest('.context-attachment[data-context-item]');
  if (item && ev.button === 1) { ev.preventDefault(); post({ type: 'removeContextItem', itemId: item.dataset.contextItem }); }
});
document.addEventListener('keydown', (ev) => {
  const attachment = ev.target.closest('.context-attachment[data-context-item]');
  if (attachment && (ev.key === 'Backspace' || ev.key === 'Delete')) {
    ev.preventDefault();
    post({ type: 'removeContextItem', itemId: attachment.dataset.contextItem });
    return;
  }
});
document.addEventListener('click', (ev) => {
  if (!ev.target.closest('#run')) return;
  ev.preventDefault();
  const instructions = document.getElementById('extra')?.value;
  post({ type: 'run', instructions });
});
document.addEventListener('click', (ev) => {
  if (!ev.target.closest('#resume-from-checkpoint')) return;
  ev.preventDefault();
  const instructions = document.getElementById('extra')?.value;
  post({ type: 'resumeFromCheckpoint', instructions });
});
on('cancel', 'cancel'); on('cancel-run', 'cancel');
on('pause-run', 'pauseRun'); on('resume-run', 'resumeRun');
on('use-partial', 'usePartial'); on('retry-run', 'retryRun'); on('switch-agent', 'cancel');
on('retry-load', 'retryLoad');
on('new-run', 'newRun'); on('back-to-result', 'backToResult');
// Anchored under #mode (task 8.1): the settings screen's notification
// buttons also carry data-mode, and every screen's listeners share one
// resident shell document — a bare button[data-mode] here would post a junk
// setMode for every notification-mode click over there.
document.addEventListener('click', (ev) => { const b = ev.target.closest('#mode button[data-mode]'); if (b) post({ type: 'setMode', mode: b.dataset.mode }); });
on('reanchor', 'reanchor'); on('rerun', 'rerun'); on('ctx-toggle', 'toggleReviewContext');

const itemId = () => document.querySelector('[data-item]')?.dataset.item;
const verdict = (v, applyFix) => { const id = itemId(); if (id) post({ type: 'verdict', itemId: id, verdict: v, applyFix }); };
const acceptCanApplyFix = () => document.querySelector('#accept')?.dataset.applyFix === 'true';
document.addEventListener('click', (ev) => { if (ev.target.closest('#accept')) verdict('accepted', acceptCanApplyFix()); });
document.addEventListener('click', (ev) => {
  if (!ev.target.closest('#accept-comment')) return;
  const id = itemId();
  if (id) post({ type: 'verdict', itemId: id, verdict: 'accepted', applyFix: false });
});
document.addEventListener('click', (ev) => { if (ev.target.closest('#reject')) verdict('rejected', false); });
document.addEventListener('click', (ev) => { if (ev.target.closest('#skip')) verdict('skipped', false); });
on('prev-item', 'move', { delta: -1 }); on('next-item', 'move', { delta: 1 });
document.addEventListener('click', (ev) => {
  const p = ev.target.closest('.pip[data-select]');
  if (p) post({ type: 'select', itemId: p.dataset.select });
});
document.addEventListener('click', (ev) => {
  const p = ev.target.closest('.preset');
  if (!p) return;
  const id = itemId();
  if (id) post({ type: 'ask', itemId: id, preset: p.dataset.preset });
});
// The running screen ticks its own clock. Driving it from the host would only
// move the number when the projection repaints, and the gap between two
// repaints is precisely when a frozen screen reads as a dead run. Format must
// match elapsedClock() (./vocab.ts) — the guard is that the element does not
// exist off the running screen.
setInterval(() => {
  const el = document.getElementById('run-elapsed');
  const started = Number(el && el.dataset.started);
  if (!el || !started) return;
  const total = Math.max(0, Math.floor((Date.now() - started) / 1000));
  el.textContent = Math.floor(total / 60) + ':' + String(total % 60).padStart(2, '0');
}, 1000);
// The agent's answer arrives as a message and is patched into place. Rendering
// the whole document instead would rebuild the ask box mid-question: focus
// falls back to <body>, and A/R/S then land on the triage handler as verdicts.
window.addEventListener('message', (ev) => {
  const data = ev.data;
  if (!data || data.type !== 'verdict:thread') return;
  // CSS.escape, not a hand-rolled strip: item ids come straight from the
  // agent's JSON. Stripping quotes changed the value, so an id containing one
  // stopped matching its own element, and an id ending in a backslash escaped
  // the closing quote and made querySelector throw — killing the very handler
  // that delivers the answer.
  const host = document.querySelector('[data-thread-for="' + CSS.escape(String(data.itemId)) + '"]');
  if (!host) return;
  host.replaceChildren(...(data.thread || []).map((t) => {
    const entry = document.createElement('div');
    entry.className = 'thread-entry';
    const label = document.createElement('div');
    label.className = 'thread-label';
    label.textContent = t.label;
    const text = document.createElement('div');
    text.className = 'thread-text md';
    // innerHTML, and only because the host sent HTML that renderMarkdown had
    // already produced: it escapes every character of the model's answer
    // before generating a tag, so nothing here can carry live markup. The
    // raw text is the fallback if an older host sends no html field.
    if (typeof t.html === 'string') text.innerHTML = t.html;
    else text.textContent = t.text;
    entry.append(label, text);
    return entry;
  }));
});
document.addEventListener('keydown', (ev) => {
  if (ev.target.id !== 'ask') return;
  if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) {
    const id = itemId();
    if (id && ev.target.value.trim()) {
      // Drop the pending draft commit before sending (task 9.3): a commit
      // firing after the host clears this finding's draft on send would write
      // the already-sent question back, and the next patch would replay it
      // into the field as though it were never asked.
      dropCommit('ask:' + id);
      post({ type: 'ask', itemId: id, preset: 'freeform', text: ev.target.value });
      ev.target.value = '';
    }
  }
});
document.addEventListener('click', (ev) => {
  const el = ev.target.closest('#open-editor');
  if (!el) return;
  ev.preventDefault();
  post({ type: 'openInEditor', file: el.dataset.file, line: Number(el.dataset.line) });
});
on('gen-summary', 'generateSummary');

// #summary-text and #final-note commit through the debounced input listener
// above (task 9.3) — 'change' fires on blur, which left mid-typing text
// nowhere but the DOM for a flow-body patch to paint over.
on('regenerate', 'regenerate');
document.addEventListener('click', (ev) => {
  const c = ev.target.closest('[data-note]');
  if (!c) return;
  const t = document.getElementById('final-note');
  if (t) { t.value = c.dataset.note; post({ type: 'setNote', text: c.dataset.note }); }
});
document.addEventListener('click', (ev) => {
  if (!ev.target.closest('#clear-note')) return;
  ev.preventDefault();
  const t = document.getElementById('final-note');
  if (t) t.value = '';
  post({ type: 'setNote', text: '' });
});
document.addEventListener('change', (ev) => { if (ev.target.id === 'opt-thread') post({ type: 'toggleOption', option: 'postThread' }); });
document.addEventListener('change', (ev) => { if (ev.target.id === 'opt-changes') post({ type: 'toggleOption', option: 'requestChanges' }); });
on('submit', 'submit'); on('retry-submit', 'retrySubmit'); on('reconnect', 'reconnect'); on('back-triage', 'backToTriage'); on('copy-md', 'copyMarkdown');
on('approve', 'approve'); on('lower-bar', 'lowerBar'); on('back-dash', 'backToDashboard');
on('track-replies', 'trackReplies'); on('tuning-link', 'openTuning');
document.addEventListener('click', (ev) => {
  if (!ev.target.closest('#review-single')) return;
  ev.preventDefault();
  const el = document.querySelector('[data-item]');
  if (el) post({ type: 'reviewSingle', repoId: el.dataset.repoId, number: el.dataset.crNumber });
});
document.addEventListener('click', (ev) => {
  const el = ev.target.closest('#open-changeset');
  if (!el) return;
  ev.preventDefault();
  post({ type: 'openChangeset', changesetId: el.dataset.changeset });
});
document.addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-cross-target]');
  if (b) post({ type: 'setCrossTarget', itemId: b.dataset.crossTarget, repoId: b.dataset.targetRepo, location: b.dataset.targetLocation });
});

// Keyboard (spec §12 Triage group) — active while the review tab has focus.
document.addEventListener('keydown', (ev) => {
  // Checked at keydown time, not registration time: this script lives in the
  // resident shell for the panel's whole lifetime (task 8.3) while routes
  // swap through #app-route. Without the guard, j/k and 1-4 would post
  // move/jumpSeverity from every other screen and swallow those keys there.
  if (!document.querySelector('.route-flow')) return;
  // The triage keys mean nothing on the run-config, running, submitting,
  // clean, summary or done screens, which all render inside this same
  // container. The marker comes from renderReviewFlowBody, so a region patch
  // carries it as well as a full render.
  if (document.querySelector('[data-flow-screen]')?.dataset.flowScreen !== 'triage') return;
  // Matches the overlay's guard (theme.ts): a <select> and an editable region
  // are typing surfaces too, not just <input> and <textarea>.
  const t = ev.target;
  if (t instanceof HTMLElement && t.closest('input, textarea, select, [contenteditable]')) return;
  if (ev.ctrlKey || ev.metaKey || ev.altKey) return; // the chords belong to the editor layer
  const map = { a: () => verdict('accepted', !ev.shiftKey && acceptCanApplyFix()), r: () => verdict('rejected', false), s: () => verdict('skipped', false), j: () => post({ type: 'move', delta: 1 }), k: () => post({ type: 'move', delta: -1 }), u: () => { const id = itemId(); if (id) post({ type: 'undo', itemId: id }); } };
  const jump = { '1': 'blocker', '2': 'major', '3': 'minor', '4': 'nit' };
  const key = ev.key.toLowerCase();
  // A held key repeats: only j and k may, or one press would record many verdicts.
  if (ev.repeat && key !== 'j' && key !== 'k') return;
  if (map[key]) { ev.preventDefault(); map[key](); }
  else if (jump[ev.key]) { ev.preventDefault(); post({ type: 'jumpSeverity', severity: jump[ev.key] }); }
});
`;

/**
 * The screen-dependent part of the page (issue #39), shared by the full page
 * and the region patch — one source of markup, no duplication. Wrapped by
 * both in the same `id="flow-body"` container.
 */
/**
 * This screen's contribution to the resident shell (design D7, task 8.3).
 * Shared by the review flow and the changeset-review routes — both render
 * through this module, so they are one entry in the union, not two.
 */
export const REVIEW_FLOW_ROUTE: RouteAssets = { className: 'route-flow', css: CSS, script: SCRIPT };

export function renderReviewFlowBody(s: FlowViewState, agentLabel: string): string {
  // The screen this region was rendered for, stamped inside the region rather
  // than on its container. `postRegions({'flow-body': ...})` replaces
  // `#flow-body`'s *contents*, so an attribute on the container would be
  // written once by the full render and then go stale on every patch — leaving
  // the plain triage keys armed after the reviewer left triage. `hidden` keeps
  // the marker out of layout entirely.
  return `<span hidden data-flow-screen="${s.screen}"></span>` + (s.screen === 'agent'
    ? renderRunReview(s)
    : s.screen === 'running'
      ? renderRunning(s)
      : s.screen === 'submitting'
        ? renderSubmitting(s)
        : s.screen === 'triage'
          ? s.mode === 'queue'
            ? renderTriageQueue(s, agentLabel)
            : s.mode === 'diff'
              ? renderTriageDiff(s)
              : renderTriageSplit(s, agentLabel)
          : s.screen === 'clean'
            ? renderClean(s)
            : s.screen === 'summary'
              ? renderSummary(s)
              : renderDone(s));
}

/** The breadcrumb's current-crumb text — shared so the region patch can update it without a full page's worth of markup. */
export function reviewFlowCrumb(s: Pick<FlowViewState, 'changeset' | 'header'>): string {
  return s.changeset ? s.changeset.name : `${s.header.refLabel} · ${s.header.title}`;
}

function reviewFlowTitle(s: FlowViewState): string {
  return s.changeset && s.screen !== 'done'
    ? `Verdict: Review · ${s.changeset.memberCount} ${s.vocabulary.changeRequestAbbrev}s`
    : s.screen === 'agent'
      ? `Verdict: Run review · ${s.header.refLabel}`
      : s.screen === 'done'
        ? `Verdict: Posted · ${s.header.refLabel}`
        : `Verdict: Review · ${s.header.refLabel}`;
}

export function renderReviewFlowHtml(s: FlowViewState, agentLabel: string, nonce: string): string {
  const body = `<div id="flow-body">${renderReviewFlowBody(s, agentLabel)}</div>`;
  return renderPage({
    title: reviewFlowTitle(s),
    nonce,
    css: CSS,
    body,
    script: SCRIPT,
    breadcrumb: { current: reviewFlowCrumb(s) },
    routeClass: REVIEW_FLOW_ROUTE.className,
  });
}

/**
 * First paint on navigation, before the fetch (issue #39): only `refLabel`
 * and `projectPath` are known synchronously — `this.cr` is not yet assigned,
 * so a full `FlowViewState` cannot be constructed. Wrapped in the same
 * `id="flow-body"` container so the data patch that lands later can replace
 * it wholesale, and ships the same script so delegated listeners are already
 * armed by the time that patch arrives.
 */
export function renderReviewFlowLoadingHtml(header: { refLabel: string; projectPath: string }, nonce: string): string {
  const body = `<div id="flow-body"><div class="wrap">
    <div class="subline">${e(header.refLabel)} · ${e(header.projectPath)}</div>
    <div class="run-col">
      <div class="spinner"></div>
      <div class="skel skel-title"></div>
      <div class="skel skel-meta"></div>
    </div>
  </div></div>`;
  return renderPage({
    title: `Verdict: Run review · ${header.refLabel}`,
    nonce,
    css: CSS,
    body,
    script: SCRIPT,
    breadcrumb: { current: header.refLabel },
    routeClass: REVIEW_FLOW_ROUTE.className,
  });
}

/**
 * The fetch inside `load()` rejected (issue #39): before this screen existed,
 * a rejection there left the reviewer parked on the loading skeleton
 * forever, with nothing but an extension-host toast to explain it. Reuses
 * the running screen's `.fail-card` styling and the loading page's
 * breadcrumb — its ‹ Dashboard button is wired by `AppSurface` itself, so it
 * works here unchanged — plus a Retry that re-issues the same load.
 */
export function renderReviewFlowErrorHtml(
  header: { refLabel: string; projectPath: string },
  message: string,
  nonce: string,
): string {
  const body = `<div id="flow-body"><div class="wrap">
    <div class="subline">${e(header.refLabel)} · ${e(header.projectPath)}</div>
    <div class="run-col">
      <div class="fail-card">
        <div class="fail-title">Could not load this review</div>
        <div>${e(message)}</div>
        <div class="actions-row">
          <button class="btn btn-accent" id="retry-load">Retry</button>
        </div>
      </div>
    </div>
  </div></div>`;
  return renderPage({
    title: `Verdict: Run review · ${header.refLabel}`,
    nonce,
    css: CSS,
    body,
    script: SCRIPT,
    breadcrumb: { current: header.refLabel },
    routeClass: REVIEW_FLOW_ROUTE.className,
  });
}
