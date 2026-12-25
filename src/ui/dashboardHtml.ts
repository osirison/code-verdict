/**
 * Pod dashboard (spec/README.md §2) — pure HTML, no `vscode` import.
 * Layout, spacing, type scale and copy follow the POC exactly; colors are
 * the design-system tokens (theme variables with Dark+ fallbacks).
 *
 * Glyph note: the POC's few Unicode glyphs (◈ ✕ ✓ ⚑ ◔ ▼ ⟳) are kept inside
 * webviews as designed — native chrome (sidebar, status bar) uses Codicons.
 */
import type { CiStatus } from '../platform/types';
import { isScmError } from '../platform/errors';
import { escapeHtml, renderPage, renderWebLink, type RouteAssets } from './theme';
import { approxDelay, cap, repoCountOf, type Vocabulary } from './vocab';

export { escapeHtml };

export type RowScope = 'you' | 'them' | 'none';

export interface DashboardRow {
  repoId: string;
  number: string;
  refLabel: string;
  title: string;
  author: string;
  branch: string;
  project: string;
  scope: RowScope;
  ai: {
    label: string;
    cls: 'pill-warn' | 'pill-bad' | 'pill-ok' | 'pill-agent' | 'pill';
    /** A native hover tooltip — why a partial stopped short, or why an interrupted run cannot resume (task 14.4/14.6). Never truncated: unlike the pill's own label, a tooltip has no fixed-width column to break. */
    title?: string;
    /** "prev: 8 findings" — the retained review a live rerun (task 14.4) might replace, kept visible and distinct from the rerun's own current status rather than hidden behind it. */
    note?: string;
  };
  submitted: boolean;
  ciStatus?: CiStatus;
  age: string;
  /**
   * Site addresses (C70). Absent means plain text: no address at hand, or the
   * demo pod, whose addresses point at a host that does not exist.
   */
  webUrl?: string;
  projectUrl?: string;
  /** The row's pipeline page, for the status word. */
  ciUrl?: string;
}

export interface DashboardIssueRow {
  title: string;
  project: string;
  assignee: string;
  milestone: string;
  age: string;
  webUrl?: string;
  projectUrl?: string;
}

export interface ActivityEntry {
  glyph: '✕' | '◈' | '✓' | '⚑';
  cls: 'bad' | 'agent-fg' | 'ok' | 'warn';
  /** The whole sentence as plain text. */
  text: string;
  /**
   * The same sentence in three parts, so one word in it can be a site link
   * (C70): `before + label + after` is `text`. No `url` leaves it plain.
   */
  ref?: { before: string; label: string; url?: string; after: string };
  meta: string;
}

export interface DashboardPipelineRow {
  id: string;
  status: CiStatus;
  job: string;
  age: string;
  webUrl?: string;
}

export interface DashboardViewState {
  /** Platform nouns for the active pod's provider — never hardcoded here. */
  vocabulary: Vocabulary;
  podName: string;
  meta: string;
  scopeCounts: { you: number; them: number };
  stats: {
    waitingOnYou: number;
    aiCoverage: { reviewed: number; total: number };
    pipelinesFailing: number;
    projectsInPod: number;
  };
  /**
   * When this data was fetched, as a wall clock — not an age. The age was
   * computed from a `fetchedAt` stamped milliseconds earlier in the same
   * refresh, so it always read "0m ago" and never moved, which is what made
   * the ⟳ button look dead. See `formatClock` in dashboardState.ts.
   */
  fetchedLabel: string;
  podOptions?: Array<{ id: string; name: string; active: boolean; meta: string }>;
  projects: Array<{ id: string; label: string; count: number }>;
  changesets?: Array<{
    id: string;
    name: string;
    memberCount: number;
    projectCount: number;
    state: string;
    stateClass: 'pill-bad' | 'pill-warn' | 'pill-ok';
  }>;
  rows: DashboardRow[];
  issues: DashboardIssueRow[];
  activity: ActivityEntry[];
  pipelines: DashboardPipelineRow[];
}

/** The webview → extension message contract. */
export type DashboardMessage =
  | { type: 'refresh' }
  | { type: 'openCr'; repoId: string; number: string; submitted: boolean }
  | { type: 'openChangeset'; changesetId: string }
  | { type: 'openWeb'; url: string }
  | { type: 'newChangeset' }
  | { type: 'switchPod' }
  | { type: 'selectPod'; podId: string }
  | { type: 'addRepos' }
  | { type: 'filters' };

/**
 * Why a pod would not load, in the product's own words.
 *
 * A rate limit gets its own copy because relaying the platform's prose was
 * actively misleading: the 403 body names the numeric user id and points at a
 * scraping policy, and a user who saw it concluded the extension was scraping
 * when it was spending an ordinary authenticated budget. What they need is
 * what happened and when it clears; the raw text stays one disclosure away,
 * because that is what a bug report needs.
 *
 * Every noun here comes from the active provider's `Vocabulary` — this file
 * never learns which platform it is talking to.
 */
export function renderLoadFailure(error: unknown, vocabulary: Vocabulary): string {
  const raw = error instanceof Error ? error.message : String(error);
  if (isScmError(error) && error.kind === 'rateLimited') {
    return [
      `<p>${escapeHtml(cap(vocabulary.platformName))} is rate limiting this account${clearsIn(error.retryAfterSeconds)}.`,
      ' No data was lost. Refresh once it clears.</p>',
      `<details><summary>What ${escapeHtml(vocabulary.platformName)} sent</summary>`,
      `<p><code>${escapeHtml(raw)}</code></p></details>`,
    ].join('');
  }
  return `<p>Could not load the pod: ${escapeHtml(raw)}</p>`
    + `<p>Check your connection and the ${escapeHtml(vocabulary.platformName)} address in Settings, then press Retry.</p>`;
}

/**
 * " — it clears in about 12 minutes", from the reset the platform reported.
 * Silent when it reported none: a made-up wait is worse than no wait, since
 * the user schedules their retry around it.
 */
function clearsIn(seconds: number | undefined): string {
  const phrase = approxDelay(seconds);
  return phrase === undefined ? '' : ` — it clears in ${phrase}`;
}

/** Script-free page for error / no-pod states, with the same strict CSP. */
export function renderFallbackHtml(messageHtml: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';">
<title>Verdict: Dashboard</title>
</head>
<body>${messageHtml}</body>
</html>`;
}

const CI_TEXT: Record<CiStatus, { label: string; cls: string }> = {
  success: { label: 'passed', cls: 'ok' },
  failed: { label: 'failed', cls: 'bad' },
  running: { label: 'running', cls: 'info' },
  pending: { label: 'pending', cls: 'dimmer' },
  canceled: { label: 'canceled', cls: 'dimmer' },
  none: { label: '—', cls: 'dimmer' },
};

const CSS = `
header { position: relative; display: flex; align-items: center; gap: 14px; padding: 14px 20px; border-bottom: 1px solid var(--line); }
.pod-wrap { position: relative; display: inline-flex; align-items: center; }
.pod-switch { display: flex; align-items: baseline; gap: 8px; cursor: pointer; background: none; border: none; color: var(--fg); font-family: var(--font-ui); padding: 0; }
.pod-switch h1 { font-size: 14px; font-weight: 600; color: var(--fg-hi); }
.pod-switch .meta { font-size: 11px; color: var(--fg-dim); }
.pod-switch .caret { font-size: 9px; color: var(--fg-dimmer); }
.pod-menu { position: absolute; top: calc(100% + 8px); left: 0; min-width: 260px; background: var(--bg3); border: 1px solid var(--line2); border-radius: 6px; box-shadow: 0 10px 28px rgba(0,0,0,.5); padding: 6px; z-index: 25; }
.pod-menu[hidden] { display: none; }
.pod-option { width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 10px; border: none; background: none; color: var(--fg); font-family: var(--font-ui); font-size: 12px; border-radius: 4px; cursor: pointer; text-align: left; }
.pod-option:hover { background: var(--hover); }
.pod-option.active { background: var(--sel); color: var(--fg-hi); }
.pod-option .meta { font-family: var(--font-mono); font-size: 10.5px; color: var(--fg-dim); }
.pod-option .check { color: var(--accent); font-size: 11px; width: 12px; text-align: center; }
.scope { display: inline-flex; background: var(--bg3); border-radius: 5px; padding: 2px; gap: 2px; }
.scope button { border: none; background: none; color: var(--fg-dim); font-size: 11px; font-family: var(--font-ui); padding: 4px 10px; border-radius: 4px; cursor: pointer; }
.scope button.active { background: var(--accent); color: var(--accent-fg); }
.head-right { margin-left: auto; display: flex; gap: 8px; align-items: center; }
.head-right .tool { font-family: var(--font-mono); font-size: 11px; color: var(--fg-dim); border: 1px solid var(--line2); border-radius: 4px; background: none; padding: 4px 9px; cursor: pointer; }
.head-right .tool:hover { background: var(--hover); }
/* Refresh acknowledgement (bug 5): the click has to show something before
   the fetch returns, or a repaint that lands on identical data is
   indistinguishable from a dead button. Class toggle only — a style
   attribute is silently dropped by this page's CSP (issue #45) — and the
   spin keyframes come from the shared base CSS. Nothing clears "busy": the
   repaint replaces #db-body (or the whole document), and the fresh markup
   simply has no such class. */
.head-right .tool.busy { color: var(--fg-dimmer); border-color: var(--line); }
.refresh-glyph { display: inline-block; }
.db-waiting { margin: 0; padding: 10px 20px 0; font-size: 12px; color: var(--fg-dim); }
.db-error { padding: 16px 20px; max-width: 640px; }
.db-error .tool { font-family: var(--font-mono); font-size: 11px; color: var(--fg-dim); border: 1px solid var(--line2); border-radius: 4px; background: none; padding: 4px 9px; cursor: pointer; }
.head-right .tool.busy .refresh-glyph { animation: spin .9s linear infinite; }

.stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 1px; background: var(--line); border-bottom: 1px solid var(--line); }
.stat { background: var(--bg); padding: 14px 20px; }
.stat-label { font-size: 11px; color: var(--fg-dim); }
.stat-value { font-size: 27px; font-weight: 600; font-family: var(--font-mono); color: var(--fg-hi); margin: 2px 0; }
.stat-note { font-size: 11px; color: var(--fg-dimmer); }

.split { display: grid; grid-template-columns: 2.4fr 1fr; align-items: start; }
.col-right { border-left: 1px solid var(--line); min-height: 100%; }
section { padding: 16px 0 6px; }
.section-pad { padding: 0 20px 8px; }
.chips { display: flex; gap: 6px; flex-wrap: wrap; padding: 0 20px 10px; }
.chips .chip { padding: 4px 10px; }
.changeset-grid { display: grid; grid-template-columns: repeat(2, minmax(0,1fr)); gap: 10px; padding: 0 20px 12px; }
.changeset-card { display: grid; grid-template-columns: 22px minmax(0,1fr) auto; gap: 9px; align-items: center; border: 1px solid var(--line2); border-radius: 6px; background: var(--card); padding: 11px 12px; color: var(--fg); cursor: pointer; text-align: left; font-family: var(--font-ui); }
.changeset-card:hover { border-color: var(--agent); background: var(--bg3); }
.changeset-glyph { color: var(--agent); font-size: 16px; }
.changeset-card .row-title, .changeset-card .row-meta { display: block; }
.new-changeset { float: right; border: 0; background: none; color: var(--fg-dimmer); font: 10.5px/1 var(--font-mono); cursor: pointer; padding: 0; }
.new-changeset:hover { color: var(--accent); }
.changeset-empty { padding: 0 20px 12px; color: var(--fg-dimmer); font-size: 11.5px; }

.thead, .mr-row, .issue-row { display: grid; grid-template-columns: minmax(0,1fr) 108px 104px 84px 58px; gap: 10px; padding: 0 20px; align-items: center; }
.thead { font-size: 10px; font-weight: 500; text-transform: uppercase; letter-spacing: .09em; color: var(--fg-dimmer); padding-bottom: 6px; }
.mr-row, .issue-row { padding-top: 12px; padding-bottom: 12px; border-bottom: 1px solid var(--row); }
.mr-row { cursor: pointer; }
.mr-row:hover, .mr-row:focus { background: var(--bg3); outline: none; }
.mr-row[hidden], .chip[hidden] { display: none; }
.issue-empty { color: var(--fg-dim); font-size: 12px; }
.row-title { font-size: 12.5px; font-weight: 500; color: var(--fg-hi); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.row-meta { font-family: var(--font-mono); font-size: 10.5px; color: var(--fg-dimmer); margin-top: 3px; }
/* The AI review cell (task 14.4): a live run's lifecycle label
   (runLifecycleLabel, e.g. "Investigating") can run longer than a plain
   outcome pill ("no findings") — truncated with an ellipsis on its own
   line, in its 104px column, rather than shortened or reworded away from
   the shared label every other surface renders (D14). The "prev: …" note
   stacks under it the same way .row-meta stacks under .row-title, keeping
   a retained complete review visible and distinct from whatever the pill
   above says the rerun is doing right now, never merged into one string. */
.ai-cell { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.pill-ai { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ai-note { font-family: var(--font-mono); font-size: 9.5px; color: var(--fg-dimmer); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cell-repo { font-family: var(--font-mono); font-size: 11px; color: var(--fg-dim); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.cell-ci { font-family: var(--font-mono); font-size: 11px; font-weight: 500; }
.cell-age { font-family: var(--font-mono); font-size: 10.5px; color: var(--fg-dimmer); }

.activity-row { display: flex; gap: 10px; padding: 8px 20px; align-items: flex-start; }
.activity-glyph { font-family: var(--font-mono); font-size: 13px; flex: none; }
.activity-text { font-size: 12px; line-height: 1.45; color: var(--fg); }
.activity-meta { font-family: var(--font-mono); font-size: 10.5px; color: var(--fg-dimmer); margin-top: 2px; }
.pipe-row { display: flex; gap: 12px; padding: 7px 20px; align-items: baseline; font-family: var(--font-mono); font-size: 11px; }

.empty { text-align: center; padding: 70px 20px; }
.empty h2 { font-size: 16px; font-weight: 600; color: var(--fg-hi); margin-bottom: 8px; }
.empty p { font-size: 12.5px; color: var(--fg-dim); margin-bottom: 18px; }
.empty .btn { margin: 0 4px; }

/* Loading-skeleton sizes (issue #39), each named for the real element it
   stands in for — sized by a class here, not a style attribute: this
   page's CSP authorises nonce'd style elements only, and a nonce never
   covers a style attribute, so the bars rendered at zero size (issue #45). */
.skel-badge { width: 90px; height: 24px; }
.skel-stat-label { width: 70%; height: 13px; }
.skel-stat-value { width: 50%; height: 27px; }
.skel-stat-note { width: 80%; height: 13px; }
.skel-title { width: 60%; height: 13px; }
.skel-meta { width: 40%; height: 10px; }
.skel-cell { width: 70%; height: 13px; }
.skel-pill { width: 56px; height: 18px; }
.pod-static { cursor: default; }
.mr-skel { cursor: default; }
.mr-skel:hover { background: none; }
@media (max-width: 720px) {
  & { overflow-wrap: anywhere; }
  header { flex-wrap: wrap; padding: 12px 14px; gap: 8px 12px; }
  .pod-wrap { max-width: 100%; }
  .pod-switch { flex-wrap: wrap; text-align: left; }
  .pod-menu { min-width: 0; width: 260px; max-width: calc(100vw - 28px); }
  .scope { flex-wrap: wrap; }
  .head-right { margin-left: 0; flex-wrap: wrap; }
  .stats { grid-template-columns: repeat(2, minmax(0,1fr)); }
  .stat { padding: 12px 14px; }
  .split { grid-template-columns: minmax(0,1fr); }
  .col-right { border-left: 0; border-top: 1px solid var(--line); }
  .section-pad { padding: 0 14px 8px; }
  .chips { padding: 0 14px 10px; }
  .changeset-grid { grid-template-columns: minmax(0,1fr); padding: 0 14px 12px; }
  .changeset-empty { padding: 0 14px 12px; }
  .thead { display: none; }
  .mr-row, .issue-row { grid-template-columns: minmax(0,1fr); gap: 4px; padding-left: 14px; padding-right: 14px; }
  .row-title { white-space: normal; }
  .cell-repo, .ai-note { white-space: normal; }
  .activity-row, .pipe-row { padding-left: 14px; padding-right: 14px; }
  .pipe-row { flex-wrap: wrap; }
  .empty { padding: 40px 14px; }
  .db-error, .db-waiting { padding-left: 14px; padding-right: 14px; }
}
`;

/**
 * The data-dependent part of the page (issue #39): everything that needs
 * `podStore.list()`/the fetch, wrapped by both the full page and the loading
 * page in the same `id="db-body"` container so a patch can replace either
 * with the other — one source of markup, no duplication.
 */
export function renderDashboardBody(state: DashboardViewState): string {
  const e = escapeHtml;
  const v = state.vocabulary;
  const empty = state.rows.length === 0;

  const podOptions = (state.podOptions ?? []).map((pod) => `
      <button class="pod-option ${pod.active ? 'active' : ''}" type="button" role="menuitemradio" aria-checked="${pod.active}" data-pod-id="${e(pod.id)}" data-busy-key="${e(`pod:${pod.id}`)}">
        <span>${e(pod.name)}</span>
        <span class="meta">${e(pod.meta)}</span>
        <span class="check">${pod.active ? '✓' : ''}</span>
      </button>`).join('');

  const header = `
  <header>
    <div class="pod-wrap">
      <button class="pod-switch" id="pod-switch" title="Switch pod" type="button" aria-haspopup="menu" aria-expanded="false">
        <h1>${e(state.podName)}</h1>
        <span class="meta">${e(state.meta)}</span>
        <span class="caret">▼</span>
      </button>
      <div class="pod-menu" data-pod-menu role="menu" aria-label="Pods" hidden>
        ${podOptions}
      </div>
    </div>
    ${
      empty
        ? ''
        : `<div class="scope" id="scope">
      <button type="button" class="active" data-scope="all" aria-pressed="true">All</button>
      <button type="button" data-scope="you" aria-pressed="false">Waiting on you · ${state.scopeCounts.you}</button>
      <button type="button" data-scope="them" aria-pressed="false">Waiting on them · ${state.scopeCounts.them}</button>
    </div>`
    }
    <div class="head-right">
      <button class="tool" id="refresh" type="button" title="Refresh"><span class="refresh-glyph">⟳</span> <span>${e(state.fetchedLabel)}</span></button>
      <button class="tool" id="filters" type="button">Filters</button>
    </div>
  </header>`;

  const statCards = [
    {
      label: 'Waiting on you',
      value: String(state.stats.waitingOnYou),
      valueCls: '',
      note: state.stats.waitingOnYou > 0 ? `${state.stats.waitingOnYou} need your reply` : 'all clear',
      noteCls: state.stats.waitingOnYou > 0 ? 'warn' : 'dimmer',
    },
    {
      label: 'AI review coverage',
      value: `${state.stats.aiCoverage.reviewed}/${state.stats.aiCoverage.total}`,
      valueCls: 'ok',
      note: `open ${v.changeRequestAbbrev}s reviewed`,
      noteCls: 'dimmer',
    },
    {
      label: `${cap(v.ciNounPlural)} failing`,
      value: String(state.stats.pipelinesFailing),
      valueCls: state.stats.pipelinesFailing > 0 ? 'bad' : '',
      note: state.stats.pipelinesFailing > 0 ? 'blocking merges' : 'all green',
      noteCls: state.stats.pipelinesFailing > 0 ? 'bad' : 'dimmer',
    },
    { label: `${cap(v.repoNounPlural)} in pod`, value: String(state.stats.projectsInPod), valueCls: '', note: 'watched', noteCls: 'dimmer' },
  ]
    .map(
      (c) => `<div class="stat">
        <div class="stat-label">${e(c.label)}</div>
        <div class="stat-value ${c.valueCls}">${e(c.value)}</div>
        <div class="stat-note ${c.noteCls}">${e(c.note)}</div>
      </div>`,
    )
    .join('');

  const chips = [
    `<button type="button" class="chip active" data-repo="*" aria-pressed="true">All ${e(v.repoNounPlural)} · ${state.rows.length}</button>`,
    ...state.projects
      .filter((p) => p.count > 0)
      .map((p) => `<button type="button" class="chip" data-repo="${e(p.id)}" aria-pressed="false">${e(p.label)} · ${p.count}</button>`),
  ].join('');

  const changesetCards = (state.changesets ?? []).map((changeset) => `
    <button type="button" class="changeset-card" data-changeset="${e(changeset.id)}">
      <span class="changeset-glyph">⧉</span>
      <span><span class="row-title">${e(changeset.name)}</span><span class="row-meta">${changeset.memberCount} ${e(v.changeRequestAbbrev)}s · ${e(repoCountOf(v, changeset.projectCount))}</span></span>
      <span class="pill ${changeset.stateClass}">${e(changeset.state)}</span>
    </button>`).join('');

  const mrRows = state.rows
    .map(
      (r) => `
      <div class="mr-row" data-repo="${e(r.repoId)}" data-scope="${r.scope}" data-number="${e(r.number)}" data-submitted="${r.submitted}" role="button" tabindex="0">
        <div>
          <div class="row-title">${e(r.title)}</div>
          <div class="row-meta">${renderWebLink(r.refLabel, r.webUrl, v.platformName)} · @${e(r.author)} · ${e(r.branch)}</div>
        </div>
        <div class="cell-repo">${renderWebLink(r.project, r.projectUrl, v.platformName)}</div>
        <div class="ai-cell">
          <span class="pill pill-ai ${r.ai.cls}"${r.ai.title ? ` title="${e(r.ai.title)}"` : ''}>${e(r.ai.label)}</span>
          ${r.ai.note ? `<span class="ai-note">${e(r.ai.note)}</span>` : ''}
        </div>
        <div class="cell-ci ${r.ciStatus ? CI_TEXT[r.ciStatus].cls : 'dimmer'}">${r.ciStatus ? renderWebLink(CI_TEXT[r.ciStatus].label, r.ciUrl, v.platformName) : '—'}</div>
        <div class="cell-age">${e(r.age)}</div>
      </div>`,
    )
    .join('');

  const issueRows = state.issues
    .map(
      (i) => `
      <div class="issue-row">
        <div class="row-title">${renderWebLink(i.title, i.webUrl, v.platformName)}</div>
        <div class="cell-repo">${renderWebLink(i.project, i.projectUrl, v.platformName)}</div>
        <div class="cell-repo">${e(i.assignee)}</div>
        <div class="cell-repo">${e(i.milestone)}</div>
        <div class="cell-age">${e(i.age)}</div>
      </div>`,
    )
    .join('');

  const activityRows = state.activity
    .map(
      (a) => `
      <div class="activity-row">
        <span class="activity-glyph ${a.cls}">${a.glyph}</span>
        <div>
          <div class="activity-text">${a.ref ? `${e(a.ref.before)}${renderWebLink(a.ref.label, a.ref.url, v.platformName)}${e(a.ref.after)}` : e(a.text)}</div>
          <div class="activity-meta">${e(a.meta)}</div>
        </div>
      </div>`,
    )
    .join('');

  const pipelineRows = state.pipelines
    .map(
      (p) => `
      <div class="pipe-row">
        <span class="${CI_TEXT[p.status].cls}">${p.status === 'failed' ? '✕' : p.status === 'success' ? '✓' : '◔'}</span>
        <span>${renderWebLink(`#${p.id}`, p.webUrl, v.platformName)}</span>
        <span class="dimmer">${e(p.job)}</span>
        <span class="dimmer">${e(p.age)}</span>
      </div>`,
    )
    .join('');

  return empty
    ? `${header}
       <div class="empty">
         <h2>Nothing waiting on you</h2>
         <p>${e(state.podName)} watches ${e(repoCountOf(v, state.stats.projectsInPod))} and none of them have open ${e(v.changeRequestNounPlural)}.</p>
         <button class="btn btn-accent" id="add-repos">Add ${e(v.repoNounPlural)} to this pod</button>
         <button class="btn" id="switch-pod-empty">Switch pod</button>
       </div>`
    : `${header}
       <div class="stats">${statCards}</div>
       <div class="split">
         <div>
           <section><div class="section-label section-pad">Changesets <span class="dimmer">· ${e(v.changeRequestNounPlural)} that ship together</span><button class="new-changeset" id="new-changeset">+ new</button></div>${changesetCards ? `<div class="changeset-grid">${changesetCards}</div>` : `<div class="changeset-empty">Nothing detected — group ${e(v.changeRequestNounPlural)} with a shared trailer or branch, or pick them by hand.</div>`}</section>
           <section>
             <div class="section-label section-pad">${e(cap(v.changeRequestNounPlural))}</div>
             <div class="chips">${chips}</div>
             <div class="thead"><div>Title</div><div>${e(cap(v.repoNoun))}</div><div>AI review</div><div>${e(cap(v.ciNoun))}</div><div>Age</div></div>
             ${mrRows}
           </section>
           <section>
             <div class="section-label section-pad">Issues · in progress</div>
             ${state.issues.length > 0 ? issueRows : '<div class="issue-row issue-empty">No issues in progress</div>'}
           </section>
         </div>
         <div class="col-right">
           ${
             state.activity.length > 0
               ? `<section><div class="section-label section-pad">Activity</div>${activityRows}</section>`
               : ''
           }
           ${
             state.pipelines.length > 0
               ? `<section><div class="section-label section-pad">${e(cap(v.ciNounPlural))} · last 3</div>${pipelineRows}</section>`
               : ''
           }
         </div>
       </div>`;
}

/**
 * Bound once on `document` for the whole page's lifetime, not per element
 * (issue #39): a region patch replaces `#db-body`'s innerHTML wholesale,
 * which would silently drop any listener bound to an element inside it.
 * Delegation means the patched markup needs no re-binding at all. Every DOM
 * reference below is looked up fresh at use time for the same reason — a
 * cached reference (the old `podMenu` const) would go stale the moment a
 * patch replaces the node it pointed to.
 */
const SCRIPT = `
  const vscode = window.verdictVscode;
  const post = (m) => vscode.postMessage(m);
  const podMenuEl = () => document.querySelector('[data-pod-menu]');
  const togglePodMenu = () => {
    const menu = podMenuEl();
    if (!menu) return;
    const open = menu.hasAttribute('hidden');
    menu.toggleAttribute('hidden', !open);
    document.getElementById('pod-switch')?.setAttribute('aria-expanded', String(open));
  };
  document.addEventListener('keydown', (ev) => {
    const menu = podMenuEl();
    if (ev.key !== 'Escape' || !menu || menu.hasAttribute('hidden')) return;
    menu.setAttribute('hidden', '');
    const toggle = document.getElementById('pod-switch');
    if (toggle) { toggle.setAttribute('aria-expanded', 'false'); toggle.focus(); }
  });

  // Mark the button busy before posting, never after the reply: the whole
  // complaint about ⟳ was that pressing it appeared to do nothing, and the
  // reply may repaint identical data. The class needs no clearing — the
  // repaint rebuilds this button from scratch.
  document.addEventListener('click', (ev) => {
    const btn = ev.target.closest('#refresh');
    if (!btn) return;
    btn.classList.add('busy');
    post({ type: 'refresh' });
  });
  document.addEventListener('click', (ev) => { if (ev.target.closest('#db-retry')) post({ type: 'refresh' }); });
  document.addEventListener('click', (ev) => { if (ev.target.closest('#filters')) post({ type: 'filters' }); });
  document.addEventListener('click', (ev) => {
    if (!ev.target.closest('#pod-switch')) return;
    ev.stopPropagation();
    togglePodMenu();
  });
  document.addEventListener('click', (ev) => { if (ev.target.closest('#switch-pod-empty')) post({ type: 'switchPod' }); });
  document.addEventListener('click', (ev) => { if (ev.target.closest('#add-repos')) post({ type: 'addRepos' }); });
  document.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-pod-id]');
    if (!btn) return;
    const podId = btn.dataset.podId;
    if (podId) post({ type: 'selectPod', podId });
    const menu = podMenuEl();
    if (menu) menu.setAttribute('hidden', '');
    document.getElementById('pod-switch')?.setAttribute('aria-expanded', 'false');
  });
  document.addEventListener('click', (ev) => {
    const menu = podMenuEl();
    if (!menu || menu.hasAttribute('hidden')) return;
    if (ev.target instanceof Node && !ev.target.closest('.pod-wrap')) {
      menu.setAttribute('hidden', '');
      document.getElementById('pod-switch')?.setAttribute('aria-expanded', 'false');
    }
  });

  let scopeSel = 'all';
  let repoSel = '*';
  const markFilters = () => {
    for (const b of document.querySelectorAll('#scope button[data-scope]')) {
      b.classList.toggle('active', b.dataset.scope === scopeSel);
      b.setAttribute('aria-pressed', String(b.dataset.scope === scopeSel));
    }
    for (const c of document.querySelectorAll('.chip[data-repo]')) {
      c.classList.toggle('active', c.dataset.repo === repoSel);
      c.setAttribute('aria-pressed', String(c.dataset.repo === repoSel));
    }
  };
  const applyFilters = () => {
    const counts = new Map();
    for (const row of document.querySelectorAll('.mr-row')) {
      const scopeOk = scopeSel === 'all' || row.dataset.scope === scopeSel;
      if (scopeOk) counts.set(row.dataset.repo, (counts.get(row.dataset.repo) ?? 0) + 1);
      row.hidden = !(scopeOk && (repoSel === '*' || row.dataset.repo === repoSel));
    }
    for (const chip of document.querySelectorAll('.chip[data-repo]')) {
      if (chip.dataset.repo === '*') continue;
      chip.hidden = scopeSel !== 'all' && !counts.has(chip.dataset.repo);
    }
  };
  const syncFilters = () => {
    if (!document.querySelector('#scope button[data-scope="' + scopeSel + '"]')) scopeSel = 'all';
    applyFilters();
    const chip = [...document.querySelectorAll('.chip[data-repo]')].find((c) => c.dataset.repo === repoSel);
    if (repoSel !== '*' && (!chip || chip.hidden)) { repoSel = '*'; applyFilters(); }
    markFilters();
  };
  document.addEventListener('click', (ev) => {
    const btn = ev.target.closest('button[data-scope]');
    if (!btn) return;
    scopeSel = btn.dataset.scope;
    syncFilters();
  });
  document.addEventListener('click', (ev) => {
    const chip = ev.target.closest('.chip[data-repo]');
    if (!chip) return;
    repoSel = chip.dataset.repo;
    syncFilters();
  });
  // The loading skeleton's rows are .mr-row too, so they look clickable
  // (and are, for the whole fetch window) — but they carry no data-number,
  // so guard against posting an openCr for a non-existent CR (#39).
  const openMrRow = (row) => {
    if (row.dataset.number === undefined) return;
    post({ type: 'openCr', repoId: row.dataset.repo, number: row.dataset.number, submitted: row.dataset.submitted === 'true' });
  };
  document.addEventListener('click', (ev) => { const row = ev.target.closest('.mr-row'); if (row) openMrRow(row); });
  document.addEventListener('keydown', (ev) => {
    if ((ev.key !== 'Enter' && ev.key !== ' ') || ev.repeat) return;
    const row = ev.target.closest('.mr-row');
    if (!row || row !== ev.target) return;
    ev.preventDefault();
    openMrRow(row);
  });
  // Narrowed to the card class (task 8.1): the review flow's "open the
  // changeset" link also carries data-changeset, and once every screen's
  // script lives in one resident shell a bare [data-changeset] here would
  // fire alongside the flow's own handler — two openChangeset messages, one
  // click.
  document.addEventListener('click', (ev) => {
    const card = ev.target.closest('.changeset-card[data-changeset]');
    if (card) post({ type: 'openChangeset', changesetId: card.dataset.changeset });
  });
  document.addEventListener('click', (ev) => { if (ev.target.closest('#new-changeset')) post({ type: 'newChangeset' }); });

  // A region patch rebuilds #db-body (or, on a return to this screen,
  // #app-route) from the fetched state alone, which has no notion of these
  // client-only filters. The chosen scope and project are kept and painted
  // onto the fresh rows once the patch has landed (REGIONS_SCRIPT announces it
  // with 'verdict:patched'); a project that is gone, or has no rows, falls back
  // to All. Nothing happens while no loaded dashboard is on screen, so a patch
  // for another screen, or the loading skeleton, leaves the choice alone.
  document.addEventListener('verdict:patched', () => {
    if (document.querySelector('#scope, .chip[data-repo]')) syncFilters();
  });
`;

/** This screen's contribution to the resident shell (design D7, task 8.3). */
export const DASHBOARD_ROUTE: RouteAssets = { className: 'route-dashboard', css: CSS, script: SCRIPT };

export function renderDashboardHtml(state: DashboardViewState, nonce: string): string {
  const body = `<div id="db-body">${renderDashboardBody(state)}</div>`;
  return renderPage({ title: 'Verdict: Dashboard', nonce, css: CSS, body, script: SCRIPT, routeClass: DASHBOARD_ROUTE.className });
}

/**
 * First paint on navigation, before the fetch (issue #39): the pod name and
 * meta are known synchronously from `podStore.activePod`, so the header
 * renders for real; everything the fetch would supply — stats, rows,
 * changesets — is a skeleton. Wrapped in the same `id="db-body"` container
 * so the data patch that lands later can replace it wholesale.
 */
export function renderDashboardLoadingHtml(podName: string, meta: string, nonce: string, waitingFor?: string): string {
  const header = `
  <header>
    <div class="pod-wrap">
      <button class="pod-switch" id="pod-switch" title="Switch pod" type="button">
        <h1>${escapeHtml(podName)}</h1>
        <span class="meta">${escapeHtml(meta)}</span>
        <span class="caret">▼</span>
      </button>
      <div class="pod-menu" data-pod-menu hidden></div>
    </div>
    <div class="head-right"><span class="skel skel-badge"></span></div>
  </header>`;
  const statCards = Array.from({ length: 4 })
    .map(
      () => `<div class="stat">
        <div class="stat-label"><span class="skel skel-stat-label"></span></div>
        <div class="stat-value"><span class="skel skel-stat-value"></span></div>
        <div class="stat-note"><span class="skel skel-stat-note"></span></div>
      </div>`,
    )
    .join('');
  const skelRows = Array.from({ length: 4 })
    .map(
      () => `<div class="mr-row mr-skel">
        <div>
          <div class="row-title"><span class="skel skel-title"></span></div>
          <div class="row-meta"><span class="skel skel-meta"></span></div>
        </div>
        <div class="cell-repo"><span class="skel skel-cell"></span></div>
        <div><span class="skel skel-pill"></span></div>
        <div class="cell-ci"><span class="skel skel-cell"></span></div>
        <div class="cell-age"><span class="skel skel-cell"></span></div>
      </div>`,
    )
    .join('');
  // The skeleton says what it waits for (C68): bars alone never named it.
  const waiting = waitingFor === undefined ? '' : `<p class="db-waiting" role="status">${escapeHtml(waitingFor)}</p>`;
  const body = `<div id="db-body">${header}${waiting}
    <div class="stats">${statCards}</div>
    <div class="split">
      <div>
        <section>${skelRows}</section>
      </div>
      <div class="col-right"></div>
    </div>
  </div>`;
  return renderPage({ title: 'Verdict: Dashboard', nonce, css: CSS, body, script: SCRIPT, routeClass: DASHBOARD_ROUTE.className });
}

/**
 * The load failed (C68): the real header, the failure in the product's own
 * words, and a Retry that posts the same `refresh` the ⟳ button does. Same
 * `#db-body` container as the skeleton and the data, so a later patch
 * replaces it wholesale. Replaces the bare, script-free fallback page, which
 * had no styles, no way back and no retry.
 */
export function renderDashboardErrorHtml(podName: string, meta: string, failureHtml: string, nonce: string): string {
  const body = `<div id="db-body">
  <header>
    <div class="pod-wrap">
      <div class="pod-switch pod-static"><h1>${escapeHtml(podName)}</h1><span class="meta">${escapeHtml(meta)}</span></div>
    </div>
  </header>
  <div class="db-error" role="alert">
    ${failureHtml}
    <button class="tool" id="db-retry" type="button">Retry</button>
  </div>
</div>`;
  return renderPage({ title: 'Verdict: Dashboard', nonce, css: CSS, body, script: SCRIPT, routeClass: DASHBOARD_ROUTE.className });
}
