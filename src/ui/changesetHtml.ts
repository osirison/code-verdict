import type { Severity } from '../domain/types';
import type { CiStatus } from '../platform/types';
import { cap, countOf, repoCountOf, type Vocabulary } from './vocab';
import { escapeHtml as e, renderPage, renderWebLink, type RouteAssets } from './theme';

/** One side of a finding that only exists between repos (README §15 section 3). */
export interface ChangesetFindingSide {
  project: string;
  location: string;
  role: string;
}

export interface ChangesetFindingView {
  id: string;
  severity: Severity;
  title: string;
  confidence?: number;
  sides: ChangesetFindingSide[];
}

export interface ChangesetViewState {
  /** Platform nouns for the active pod's provider — never hardcoded here. */
  vocabulary: Vocabulary;
  id: string;
  name: string;
  /** Branch- and manual-detected groups have no linked issue — no chip. */
  linkedIssue?: string;
  /** Set only when the issue was matched to a work item in one of the members' projects (C70). */
  linkedIssueUrl?: string;
  detectionDetail: string;
  /** Manual groups can be dissolved from their own screen. */
  manual?: boolean;
  added: number;
  removed: number;
  reviewed: number;
  pipelinesPassing: number;
  crossRepoBlockers?: number;
  /** undefined → no combined run has produced findings yet. */
  findings?: ChangesetFindingView[];
  members: Array<{
    repoId: string;
    number: string;
    project: string;
    refLabel: string;
    title: string;
    ciStatus?: CiStatus;
    reviewed: boolean;
    reason?: string;
    /** Site addresses (C70); each is absent when it is unknown, and the word stays plain. */
    webUrl?: string;
    projectUrl?: string;
    ciUrl?: string;
  }>;
}

export type ChangesetMessage =
  | { type: 'openWeb'; url: string }
  | { type: 'openMember'; repoId: string; number: string }
  | { type: 'openFinding'; changesetId: string; itemId: string }
  | { type: 'reviewTogether'; changesetId: string }
  | { type: 'removeChangeset'; changesetId: string }
  | { type: 'back' }
  | { type: 'retry' };

const CSS = `
.load-error { display: flex; flex-direction: column; gap: 12px; color: var(--sev-blocker); font-size: 12.5px; }
.wrap { max-width: 900px; padding: 26px 30px; margin: 0 auto; display: flex; flex-direction: column; gap: 24px; }
.title-row { display: flex; align-items: center; gap: 10px; }
.glyph { color: var(--agent); font-size: 21px; }
h1 { color: var(--fg-max); font-size: 19px; font-weight: 600; }
.issue { color: var(--fg); background: var(--bg3); border-radius: 3px; padding: 4px 7px; font: 10.5px/1 var(--font-mono); }
.subline { color: var(--fg-dimmer); font: 12px/1.5 var(--font-mono); }
.readiness { display: grid; grid-template-columns: repeat(3, 130px) minmax(0,1fr); border: 1px solid var(--line2); border-radius: 6px; overflow: hidden; }
.metric { padding: 12px 14px; border-right: 1px solid var(--line); }
.metric-value { color: var(--sev-major); font: 600 15px/1.2 var(--font-mono); }
.metric-value.ok { color: var(--ok); }
.metric-label { margin-top: 4px; color: var(--fg-dimmer); font-size: 10.5px; }
.readiness-note { align-self: center; padding: 12px 16px; color: var(--fg-dim); font-size: 11.5px; line-height: 1.5; }
.agent-note { margin-left: 8px; color: var(--agent); font: 10.5px/1 var(--font-mono); text-transform: none; }
.empty-findings { border: 1px solid var(--agent-b); border-left: 3px solid var(--agent); background: var(--agent-f); border-radius: 6px; padding: 14px 16px; color: var(--fg-dim); font-size: 12px; }
.findings { display: flex; flex-direction: column; gap: 10px; }
.finding-card { display: block; width: 100%; border: 1px solid var(--line2); border-radius: 6px; background: var(--card); padding: 12px 14px; cursor: pointer; text-align: left; color: var(--fg); font-family: var(--font-ui); }
.finding-card:hover { border-color: var(--agent); }
.finding-head { display: flex; align-items: center; gap: 9px; }
.finding-title { flex: 1; color: var(--fg-hi); font-size: 12.5px; font-weight: 600; }
.finding-confidence { color: var(--fg-dimmer); font: 10.5px/1 var(--font-mono); }
.finding-side { display: grid; grid-template-columns: 96px minmax(0,1fr); gap: 10px; margin-top: 8px; align-items: baseline; }
.side-repo { color: var(--agent); font: 10.5px/1.4 var(--font-mono); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.side-location { color: var(--fg); font: 11.5px/1.4 var(--font-mono); }
.side-role { color: var(--fg-dimmer); font: 11px/1.4 var(--font-ui); margin-left: 8px; }
.order { display: flex; flex-direction: column; }
.member { display: grid; grid-template-columns: 24px minmax(0,1fr) 130px; gap: 10px; align-items: center; border: 0; border-bottom: 1px solid var(--row); background: none; color: var(--fg); padding: 11px 4px; cursor: pointer; text-align: left; font-family: var(--font-ui); }
.member:hover { background: var(--bg3); }
.member:focus-visible { outline: 1px solid var(--accent); outline-offset: -1px; }
.step { width: 20px; height: 20px; display: grid; place-items: center; border-radius: 50%; background: var(--bg3); color: var(--fg-dim); font: 10px/1 var(--font-mono); }
.member-title { color: var(--fg-hi); font-size: 12.5px; font-weight: 500; }
.member-meta { color: var(--fg-dimmer); font: 10.5px/1.4 var(--font-mono); }
.reason { color: var(--fg-dimmer); font-size: 11px; }
.state { text-align: right; font: 10.5px/1.5 var(--font-mono); }
.footer { display: flex; align-items: center; gap: 10px; border-top: 1px solid var(--line); padding-top: 18px; }
.footer-note { margin-left: auto; color: var(--fg-dimmer); font-size: 11px; }
.remove-link { border: 0; background: none; padding: 0; color: var(--fg-dimmer); font-size: 11px; cursor: pointer; }
.remove-link:hover { color: var(--sev-blocker); text-decoration: underline; }

/* Loading-skeleton bars for this screen's first paint (issue #39 task 7.6),
   named for the real element each stands in for and sized by a class here —
   never a style attribute, which this page's CSP silently drops (issue #45).
   Prefixed cs- (not dashboardHtml.ts's bare .skel-title etc.) so a future
   CSS union (task 8.1) cannot pair this screen's sizing with another's
   same-named class. */
.skel-cs-title { width: 220px; height: 15px; }
.skel-cs-meta { width: 60%; height: 10px; }
.skel-cs-metric { width: 46px; height: 15px; }
.skel-cs-label { width: 70px; height: 10.5px; }
.skel-cs-note { width: 70%; height: 11.5px; }
.skel-cs-line { width: 80%; height: 12px; }
.skel-cs-step { width: 12px; height: 12px; border-radius: 50%; }
.skel-cs-state { width: 60px; height: 10.5px; }
.member-title, .member-meta, .reason { display: block; }
#cs-body { display: flex; flex-direction: column; gap: 24px; }
.member:not([data-repo]) { cursor: default; }
.member:not([data-repo]):hover { background: none; }
@media (max-width: 720px) {
  & { overflow-wrap: anywhere; }
  .wrap { padding: 18px 14px; }
  .title-row, .finding-head, .footer { flex-wrap: wrap; }
  .readiness { grid-template-columns: repeat(3, minmax(0,1fr)); }
  .readiness-note { grid-column: 1 / -1; border-top: 1px solid var(--line); }
  .metric { padding: 10px; }
  .finding-side { grid-template-columns: minmax(0,1fr); gap: 2px; }
  .side-repo { white-space: normal; }
  .member { grid-template-columns: 24px minmax(0,1fr); }
  .member .state { grid-column: 2; text-align: left; }
  .footer-note { margin-left: 0; }
  .skel-cs-title { width: min(220px, 100%); }
}
`;

/**
 * The readiness strip's closing sentence names the trap (handoff §16): green
 * pipelines say nothing about failures that only exist between the repos.
 */
function readinessSentence(state: ChangesetViewState): string {
  const v = state.vocabulary;
  const failing = state.members.length - state.pipelinesPassing;
  const crossCount = state.findings?.length;
  if (failing > 0 && crossCount !== undefined) {
    return `${failing === 1 ? `One ${v.ciNoun} is` : `${failing} ${v.ciNounPlural} are`} still red. Cross-repo findings below hold regardless.`;
  }
  if (crossCount === undefined) {
    return `${failing === 0 ? `${cap(v.ciNounPlural)} are green.` : `${failing} ${failing === 1 ? v.ciNoun : v.ciNounPlural} still need attention.`} Review every diff together to expose failures that cannot be seen inside one repository.`;
  }
  if (crossCount === 0) {
    return `${cap(v.ciNounPlural)} are green. The combined run found nothing that only exists between these repos.`;
  }
  return `${cap(v.ciNounPlural)} are green, but ${crossCount} finding${crossCount === 1 ? ' only exists' : 's only exist'} between these repos — each ${v.changeRequestAbbrev} is clean on its own.`;
}

/**
 * The spec labels this section "agent read all 4 diffs together" (README §15) —
 * past tense, describing a run that happened. Before any combined run it would
 * claim one did, directly under an empty state saying none has, so the
 * pre-run label is the same sentence in the present tense.
 */
function agentNote(state: ChangesetViewState): string {
  return state.findings
    ? `agent read all ${state.members.length} diffs together`
    : `agent reads all ${state.members.length} diffs together`;
}

function renderFindings(state: ChangesetViewState): string {
  if (!state.findings) {
    return '<div class="empty-findings">No combined review has run yet. Cross-repo findings appear here only after an agent reads every member diff together.</div>';
  }
  if (state.findings.length === 0) {
    return '<div class="empty-findings">The combined run read every member diff together and found nothing that only exists between these repos.</div>';
  }
  return `<div class="findings">${state.findings.map((finding) => `<button type="button" class="finding-card" data-finding="${e(finding.id)}"><div class="finding-head"><span class="sev sev-${finding.severity}">${finding.severity}</span><span class="finding-title">${e(finding.title)}</span>${finding.confidence === undefined ? '' : `<span class="finding-confidence">confidence ${finding.confidence}%</span>`}</div>${finding.sides.map((side) => `<div class="finding-side"><span class="side-repo" title="${e(side.project)}">${e(side.project)}</span><span><span class="side-location">${e(side.location)}</span><span class="side-role">${e(side.role)}</span></span></div>`).join('')}</button>`).join('')}</div>`;
}

/**
 * Bound once on `document`, not per element (issue #39): this screen is
 * about to move to region patching (task 7.3), which replaces a container's
 * innerHTML wholesale and would drop any listener bound directly to a node
 * inside it. Delegation means the patched markup never needs re-binding, the
 * same reasoning as reviewFlowHtml.ts:1267-1274.
 *
 * `changesetId` is read from `[data-changeset-id]` at click time rather than
 * closed over at script-build time: the trap phase 1 hit (sidebarHtml.ts's
 * `data-first-changeset-id`) is a value baked into the script string when it
 * was still safe to assume the script never outlives the state it was built
 * from. Once this screen patches instead of reassigning the whole document,
 * the script survives across state changes it was not built from — a baked
 * id would keep answering with whichever changeset was current when the
 * page first painted.
 */
const SCRIPT = `
const vscode = window.verdictVscode;
const post = (m) => vscode.postMessage(m);
const on = (id, type, extra) => document.addEventListener('click', (ev) => {
  if (!ev.target.closest('#' + id)) return;
  post({ type, ...(extra ?? {}) });
});
const changesetId = () => document.querySelector('[data-changeset-id]')?.dataset.changesetId;
// Narrowed to the member row class, and cs-back rather than a bare #back
// (task 8.1): every screen's delegated listeners share one resident shell
// document, and a bare [data-repo] here also matches the dashboard's repo
// chips and the onboarding screen's picker rows, while #back is the
// onboarding wizard's Back button.
document.addEventListener('click', (ev) => {
  const row = ev.target.closest('.member[data-repo]');
  if (row) post({ type: 'openMember', repoId: row.dataset.repo, number: row.dataset.number });
});
// A member row is a box with role=button (a link cannot sit in a button): Enter
// and Space press it like the button it replaced, only when the row itself has
// focus, never a link inside it (C70).
document.addEventListener('keydown', (ev) => {
  const row = ev.target.closest('.member[data-repo]');
  if (!row || ev.target !== row || ev.repeat || (ev.key !== 'Enter' && ev.key !== ' ')) return;
  ev.preventDefault();
  row.click();
});
document.addEventListener('click', (ev) => {
  const card = ev.target.closest('[data-finding]');
  if (card) post({ type: 'openFinding', changesetId: changesetId(), itemId: card.dataset.finding });
});
document.addEventListener('click', (ev) => {
  if (ev.target.closest('#review-together')) post({ type: 'reviewTogether', changesetId: changesetId() });
});
document.addEventListener('click', (ev) => {
  if (ev.target.closest('#remove-changeset')) post({ type: 'removeChangeset', changesetId: changesetId() });
});
on('cs-back', 'back');
on('cs-retry', 'retry');
`;

/**
 * The data-dependent part of the page (issue #39 task 7.3): everything a
 * repaint can change, wrapped by both the full page and the loading page in
 * the same `id="cs-body"` container so a patch can replace either with the
 * other — one source of markup, no duplication. `data-changeset-id` stays
 * OUTSIDE this function, on the `<main>` shell in `renderChangesetHtml` below
 * — it must survive a patch unchanged, since the delegated script (task 7.1)
 * re-reads it from the DOM on every click rather than closing over it.
 */
export function renderChangesetBody(state: ChangesetViewState): string {
  const v = state.vocabulary;
  const allPipelines = state.pipelinesPassing === state.members.length;
  const allReviewed = state.reviewed === state.members.length;
  // A clickable box, not a button (C70): the number, the project and the pipeline status word are site links inside it.
  const members = state.members.map((member, index) => `<div class="member" role="button" tabindex="0" data-repo="${e(member.repoId)}" data-number="${e(member.number)}" data-busy-key="${e(`member:${member.repoId}#${member.number}`)}"><span class="step">${index + 1}</span><span><span class="member-title">${renderWebLink(member.refLabel, member.webUrl, v.platformName)} · ${e(member.title)}</span><span class="member-meta">${renderWebLink(member.project, member.projectUrl, v.platformName)}</span>${member.reason ? `<span class="reason">${e(member.reason)}</span>` : ''}</span><span class="state"><span class="${member.reviewed ? 'ok' : 'warn'}">${member.reviewed ? 'reviewed' : 'not reviewed'}</span><br><span class="${member.ciStatus === 'success' ? 'ok' : member.ciStatus === 'failed' ? 'bad' : 'dimmer'}">${e(v.ciNoun)} ${renderWebLink(member.ciStatus ?? 'none', member.ciUrl, v.platformName)}</span></span></div>`).join('');
  return `<header><div class="title-row"><span class="glyph">⧉</span><h1>${e(state.name)}</h1>${state.linkedIssue ? `<span class="issue">${renderWebLink(state.linkedIssue, state.linkedIssueUrl, v.platformName)}</span>` : ''}</div><div class="subline">${e(countOf(v, state.members.length))} · ${e(repoCountOf(v, new Set(state.members.map((member) => member.repoId)).size))} · +${state.added} −${state.removed} · detected from ${e(state.detectionDetail)}</div></header><section class="readiness"><div class="metric"><div class="metric-value ${allPipelines ? 'ok' : ''}">${state.pipelinesPassing}/${state.members.length}</div><div class="metric-label">${e(v.ciNounPlural)}</div></div><div class="metric"><div class="metric-value ${allReviewed ? 'ok' : ''}">${state.reviewed}/${state.members.length}</div><div class="metric-label">reviewed</div></div><div class="metric"><div class="metric-value ${state.crossRepoBlockers === 0 ? 'ok' : ''}">${state.crossRepoBlockers ?? '—'}</div><div class="metric-label">cross-repo blockers</div></div><div class="readiness-note">${readinessSentence(state)}</div></section><section><div class="section-label">Findings that only exist between these repos <span class="agent-note">${agentNote(state)}</span></div>${renderFindings(state)}</section><section><div class="section-label">Merge order <span class="dimmer">· derived from what each ${e(v.changeRequestAbbrev)} reads and writes</span></div><div class="order">${members}</div></section><footer class="footer"><button class="btn btn-brand" id="review-together">Review all ${state.members.length} ${e(v.changeRequestAbbrev)}s together</button><button class="btn" id="cs-back">Back to dashboard</button>${state.manual ? '<button class="remove-link" id="remove-changeset">Remove changeset</button>' : ''}<span class="footer-note">One agent run over every diff · one summary posted to all ${state.members.length} ${e(v.changeRequestAbbrev)}s</span></footer>`;
}

/**
 * The page shell both documents share.
 *
 * `data-changeset-id` sits on the `<main>`, deliberately OUTSIDE `#cs-body`:
 * the delegated handlers read it at click time (see SCRIPT), and a region
 * patch replaces the container's innerHTML, never the container itself, so an
 * id kept inside would be fine but an id kept in a script closure would go
 * stale. That only holds while EVERY document that can be the loaded page
 * carries it. The loading skeleton is such a document — it ships the same
 * SCRIPT and arms the same region handshake — and it once omitted the
 * attribute, so a cold open patched `#cs-body` and left a `<main>` that never
 * gained it, making openFinding, reviewTogether and removeChangeset all post
 * `changesetId: undefined` for the life of the screen. Hence one shell, used
 * by both, rather than two places to keep in step.
 */
function shell(changesetId: string, inner: string): string {
  return `<div class="wrap" data-changeset-id="${e(changesetId)}"><div id="cs-body">${inner}</div></div>`;
}

/** This screen's contribution to the resident shell (design D7, task 8.3). */
export const CHANGESET_ROUTE: RouteAssets = { className: 'route-changeset', css: CSS, script: SCRIPT };

export function renderChangesetHtml(state: ChangesetViewState, nonce: string): string {
  const body = shell(state.id, renderChangesetBody(state));
  return renderPage({ title: `Verdict: Changeset · ${state.name}`, nonce, css: CSS, body, script: SCRIPT, breadcrumb: { current: state.name }, routeClass: CHANGESET_ROUTE.className });
}

/**
 * First paint on navigation (issue #39 task 7.6), before `load()`'s member
 * diff fetch: the active pod's name and the changeset id are known
 * synchronously (the id is the route parameter itself), so the header shows
 * real text instead of leaving the previous screen frozen for the whole
 * fetch. `changesetLabel` is upgraded to the changeset's real name by the
 * caller when the store (task 6.2) already holds this pod's platform data —
 * `detectChangesets` runs over that synchronously — and falls back to the
 * raw id on a cold open, where nothing is held yet. Everything past the
 * header — added/removed, findings, merge order — needs the per-member diff
 * fetch `load()` always makes, held data or not, so it is a skeleton
 * regardless of which label this call got. Wrapped in the same `id="cs-body"`
 * container the data patch replaces, and carries the same `SCRIPT` as the
 * full page: this is the only document a cold open ever runs the script
 * from, and the later data patch only ever patches into it.
 */
/**
 * The load failed (C68): the header, the reason, and a Retry that loads again.
 * Replaces a pop-up plus a jump to the dashboard, which took the screen away
 * from the person who had just asked for it. Same `cs-body` container and
 * script as the loading document, so a later data patch replaces it.
 */
export function renderChangesetErrorHtml(
  podName: string,
  changesetLabel: string,
  changesetId: string,
  message: string,
  nonce: string,
): string {
  const bodyInner = `<header><div class="title-row"><span class="glyph">⧉</span><h1>${e(changesetLabel)}</h1></div><div class="subline">${e(podName)}</div></header><section class="load-error" role="alert"><div>Could not load this changeset: ${e(message)}</div><div><button class="btn" id="cs-retry" type="button">Retry</button> <button class="btn" id="cs-back">Back to dashboard</button></div></section>`;
  const body = shell(changesetId, bodyInner);
  return renderPage({ title: `Verdict: Changeset · ${changesetLabel}`, nonce, css: CSS, body, script: SCRIPT, breadcrumb: { current: changesetLabel }, routeClass: CHANGESET_ROUTE.className });
}

export function renderChangesetLoadingHtml(
  podName: string,
  changesetLabel: string,
  changesetId: string,
  nonce: string,
): string {
  const metrics = Array.from({ length: 3 })
    .map(() => `<div class="metric"><div class="metric-value"><span class="skel skel-cs-metric"></span></div><div class="metric-label"><span class="skel skel-cs-label"></span></div></div>`)
    .join('');
  const memberRows = Array.from({ length: 3 })
    .map(() => `<div class="member"><span class="step"><span class="skel skel-cs-step"></span></span><span><span class="member-title"><span class="skel skel-cs-title"></span></span><span class="member-meta"><span class="skel skel-cs-meta"></span></span></span><span class="state"><span class="skel skel-cs-state"></span></span></div>`)
    .join('');
  const bodyInner = `<header><div class="title-row"><span class="glyph">⧉</span><h1>${e(changesetLabel)}</h1></div><div class="subline">${e(podName)}</div></header><section class="readiness">${metrics}<div class="readiness-note"><span class="skel skel-cs-note"></span></div></section><section><div class="section-label">Findings that only exist between these repos</div><div class="empty-findings"><span class="skel skel-cs-line"></span></div></section><section><div class="section-label">Merge order</div><div class="order">${memberRows}</div></section><footer class="footer"><button class="btn" id="cs-back">Back to dashboard</button></footer>`;
  const body = shell(changesetId, bodyInner);
  return renderPage({ title: `Verdict: Changeset · ${changesetLabel}`, nonce, css: CSS, body, script: SCRIPT, breadcrumb: { current: changesetLabel }, routeClass: CHANGESET_ROUTE.className });
}
