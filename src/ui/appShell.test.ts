/**
 * The resident shell (design D7, tasks 8.3, 8.6, 8.7): one document carrying
 * every route's CSS and script, with routes swapped through `#app-route`.
 * These tests pin the union's composition — the navigation behaviour itself
 * (one assignment across two routes, the reload path) lives in
 * `appSurface.test.ts`, where the surface that drives it is.
 */
import { JSDOM, VirtualConsole } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { renderShellDocument, SHELL_ROUTES } from './appShell';
import { extractRouteRegions } from './theme';
import { renderDashboardHtml, type DashboardViewState } from './dashboardHtml';
import { renderPostedReviewsHtml, type PostedViewState } from './postedReviewsHtml';
import { renderSettingsHtml, type SettingsViewState } from './settingsHtml';
import { GITHUB_VOCABULARY, GITLAB_VOCABULARY } from '../testing/specFixtures';
import { plainProfileState } from '../testing/settingsProfileFixtures';

const dashboardState: DashboardViewState = {
  vocabulary: GITLAB_VOCABULARY,
  podName: 'Platform squad',
  meta: '6 repositories · 9 open changes',
  scopeCounts: { you: 3, them: 6 },
  stats: { waitingOnYou: 3, aiCoverage: { reviewed: 1, total: 2 }, pipelinesFailing: 0, projectsInPod: 6 },
  fetchedLabel: '14:32',
  projects: [{ id: '9101', label: 'core', count: 1 }],
  rows: [{
    repoId: '9101', number: '2841', refLabel: '!2841', title: 'Refactor token refresh',
    author: 'kai', branch: 'feat/auth-refresh', project: 'core', scope: 'you',
    ai: { label: 'no findings', cls: 'pill-ok' }, submitted: false, ciStatus: 'success', age: '2d',
  }],
  issues: [],
  activity: [],
  pipelines: [],
};

const settingsState: SettingsViewState = {
  vocabulary: GITHUB_VOCABULARY,
  instanceUrl: 'https://github.example',
  connectionStatus: 'connected as @you · api scope',
  context: {
    sectionBudget: 4_000,
    totalBudget: 12_000,
    maxLinkedItems: 5,
    includeTitle: true,
    includeDescription: true,
    includeLinkedItems: true,
    usageEnabled: true,
  },
  harness: {
    maxElapsedSecondsPerAttempt: 1_800,
    maxModelTurnsPerAttempt: 64,
    maxToolRequestsPerAttempt: 256,
    maxPromptKilobytesPerTurn: 192,
  maxEvidenceMegabytesPerAttempt: 8,
    highRiskReservePercent: 20,
    verificationReservePercent: 15,
    transientRetriesPerOperation: 3,
    checkpointCadenceToolCalls: 10,
    retainedCheckpointsPerLineage: 3,
    maxActivityEventsPerAttempt: 1_000,
    terminalAttemptHistoryCount: 5,
    terminalAttemptHistoryMaxAgeDays: 30,
    requireInspectionMinRisk: 'low',
  },
  connected: true,
  hasToken: true,
  quietMode: false,
  digestCadence: 'End of day',
  notifications: [{ key: 'reviewReplies', label: 'Replies to your reviews', hint: 'Author replied', mode: 'Badge' }],
  agentLocations: [],
  cache: { busy: false },
  ...plainProfileState(),
};

/** A route's content re-hosted in the shell, the way AppSurface does it. */
function shellShowing(routeHtml: string): string {
  const regions = extractRouteRegions(routeHtml);
  expect(regions).toBeDefined();
  return renderShellDocument({ title: 'Verdict', nonce: 'nonce123', regions: regions! });
}

describe('the union (task 8.3)', () => {
  it('carries every route exactly once, CSS scoped and scripts isolated', () => {
    const doc = renderShellDocument({
      title: 'Verdict',
      nonce: 'nonce123',
      regions: { crumb: '', route: '<div class="route-dashboard"></div>' },
    });
    for (const route of SHELL_ROUTES) {
      // Scoped, not bare: an unscoped union is where the dashboard's and the
      // posted screen's `.thead`, or tuning's and onboarding's `h1`, collide.
      expect(doc.match(new RegExp(`\\.${route.className} \\{`, 'g'))).toHaveLength(1);
    }
    // One IIFE per route: the screens' scripts declare same-named top-level
    // consts, so concatenated bare they would be a SyntaxError that kills
    // the whole bootstrap.
    expect(doc.match(/;\(\(\) => \{/g)?.length).toBeGreaterThanOrEqual(SHELL_ROUTES.length);
    // Still a single nonce'd script tag — the CSP admits nothing else.
    expect(doc.match(/<script/g)).toHaveLength(1);
    expect(doc).toContain('<script nonce="nonce123">');
    // The shell's swap points and the armed-page handshake.
    expect(doc).toContain('id="app-route"');
    expect(doc).toContain('id="app-breadcrumb"');
    expect(doc).toContain("verdictVscode.postMessage({ type: 'verdictReady' })");
  });

  it('gives every route a distinct ancestor class', () => {
    const names = new Set(SHELL_ROUTES.map((route) => route.className));
    expect(names.size).toBe(SHELL_ROUTES.length);
  });

  /**
   * A tripwire for ui-responsiveness's "Every screen behaves this way"
   * scenario (`screenRedrawCoverage.test.ts`): that test's table is not
   * derived from `SHELL_ROUTES` at runtime (the sidebar and the shared
   * review/changeset-review route need their own rows regardless), so this
   * pin is what forces a maintainer to notice — a new screen joining the
   * union without a redraw-coverage row would otherwise pass silently.
   */
  it('pins the route count — a new screen here needs a row in screenRedrawCoverage.test.ts', () => {
    expect(SHELL_ROUTES.length).toBe(7);
  });
});

describe('two routes rendered into one document (task 8.6)', () => {
  it('the dashboard, hosted in the shell, keeps its own markup while every other route rides along', () => {
    const doc = shellShowing(renderDashboardHtml(dashboardState, 'nonce123'));
    // The screen's own assertions, unchanged by the union.
    expect(doc).toContain('id="db-body"');
    expect(doc).toContain('Platform squad');
    expect(doc).toContain('Refactor token refresh');
    expect(doc).toContain('<div class="route-dashboard">');
    // And the other routes' assets are present in the same document.
    expect(doc).toContain('.route-settings {');
    expect(doc).toContain('.route-flow {');
    expect(doc).toContain("on('test-connection', 'testConnection')");
  });

  it('the settings screen, hosted in the shell, keeps its regions and breadcrumb while the dashboard rides along', () => {
    const doc = shellShowing(renderSettingsHtml(settingsState, 'nonce123'));
    expect(doc).toContain('id="set-connection"');
    expect(doc).toContain('connected as @you');
    expect(doc).toContain('id="app-crumb-current"');
    expect(doc).toContain('Settings');
    expect(doc).toContain('<div class="route-settings">');
    expect(doc).toContain('.route-dashboard {');
    expect(doc).toContain("closest('#pr-refresh')");
  });
});

describe('every screen\'s script armed at once (tasks 8.1, 8.3)', () => {
  const postedState: PostedViewState = {
    vocabulary: GITLAB_VOCABULARY,
    podName: 'Platform squad',
    now: 0,
    waitingOnYouTotal: 0,
    rows: [],
    showArchived: false,
    archivedCount: 0,
    opinions: {},
    replyDrafts: {},
    loading: true,
    pendingRows: [],
  };

  /** The shell running in jsdom — all seven route scripts live, like the real panel. */
  function loadShell(routeHtml: string): { dom: JSDOM; posted: unknown[] } {
    const posted: unknown[] = [];
    const virtualConsole = new VirtualConsole();
    const dom = new JSDOM(shellShowing(routeHtml), {
      runScripts: 'dangerously',
      virtualConsole,
      beforeParse(window) {
        (window as unknown as { acquireVsCodeApi: () => unknown }).acquireVsCodeApi = () => ({
          postMessage: (message: unknown) => posted.push(message),
        });
      },
    });
    return { dom, posted };
  }

  it('one click posts exactly one message — no other screen\'s listener double-fires it', () => {
    // Before the pr- prefix (task 8.1), the dashboard's and the posted
    // screen's delegated listeners both matched #refresh, and both panels
    // understand 'refresh' — every click of ⟳ would have fetched twice.
    const dashboard = loadShell(renderDashboardHtml(dashboardState, 'nonce123'));
    dashboard.dom.window.document.getElementById('refresh')!
      .dispatchEvent(new dashboard.dom.window.MouseEvent('click', { bubbles: true }));
    expect(dashboard.posted.filter((m) => (m as { type: string }).type === 'refresh')).toHaveLength(1);

    const postedReviews = loadShell(renderPostedReviewsHtml(postedState, 'nonce123'));
    postedReviews.dom.window.document.getElementById('pr-refresh')!
      .dispatchEvent(new postedReviews.dom.window.MouseEvent('click', { bubbles: true }));
    expect(postedReviews.posted.filter((m) => (m as { type: string }).type === 'refresh')).toHaveLength(1);
  });

  it('the review flow\'s keyboard map is inert while another screen is showing', () => {
    const { dom, posted } = loadShell(renderDashboardHtml(dashboardState, 'nonce123'));
    posted.length = 0;
    dom.window.document.body.dispatchEvent(
      new dom.window.KeyboardEvent('keydown', { key: 'j', bubbles: true }),
    );
    // Without the .route-flow guard, j would post {type:'move'} into the
    // dashboard panel from a screen that is not even loaded.
    expect(posted.filter((m) => (m as { type: string }).type === 'move')).toHaveLength(0);
  });

  /**
   * The positive counterpart, in the union rather than in the review flow's own
   * document: seven route scripts are live at once here, so this is what proves
   * none of the other six swallows the key first. The route markup is written by
   * hand because building a whole `FlowViewState` in this file would duplicate
   * `reviewFlowHtml.test.ts`; that the real renderer emits this marker for every
   * screen is pinned there, in "every screen stamps its own marker".
   */
  function loadShellRoute(routeMarkup: string): { dom: JSDOM; posted: unknown[] } {
    const posted: unknown[] = [];
    const virtualConsole = new VirtualConsole();
    const dom = new JSDOM(
      renderShellDocument({ title: 'Verdict', nonce: 'nonce123', regions: { crumb: '', route: routeMarkup } }),
      {
        runScripts: 'dangerously',
        virtualConsole,
        beforeParse(window) {
          (window as unknown as { acquireVsCodeApi: () => unknown }).acquireVsCodeApi = () => ({
            postMessage: (message: unknown) => posted.push(message),
          });
        },
      },
    );
    posted.length = 0;
    return { dom, posted };
  }

  it('the review flow\'s keyboard map still answers on the triage screen, and only there', () => {
    const onTriage = loadShellRoute('<div class="route-flow"><span hidden data-flow-screen="triage"></span></div>');
    onTriage.dom.window.document.body.dispatchEvent(
      new onTriage.dom.window.KeyboardEvent('keydown', { key: 'j', bubbles: true }),
    );
    expect(onTriage.posted.filter((m) => (m as { type: string }).type === 'move')).toHaveLength(1);

    const onSummary = loadShellRoute('<div class="route-flow"><span hidden data-flow-screen="summary"></span></div>');
    onSummary.dom.window.document.body.dispatchEvent(
      new onSummary.dom.window.KeyboardEvent('keydown', { key: 'j', bubbles: true }),
    );
    expect(onSummary.posted.filter((m) => (m as { type: string }).type === 'move')).toHaveLength(0);
  });
});

describe('the first-paint size bound (task 8.7)', () => {
  /**
   * Raised from 108,000 when the context-controls change (#62/#63) landed on
   * main: it added ~300 lines to the review flow's renderer and ~70 to
   * settings, and the union carries both. That is this bound working as
   * intended — growth is allowed, but it has to be noticed and restated.
   *
   * Measured 110,234 characters when set (union of seven routes' CSS and
   * scripts plus tokens, base CSS and the keys overlay); 103,011 after
   * REGIONS_SCRIPT grew the view-state snapshot/restore and the per-route
   * retention (design D8, tasks 9.1/9.4) — that growth is the mechanism and
   * its shipped rationale, accepted deliberately. The margin is kept
   * deliberately thin — about 5% — because this budget's one job is to make
   * growth deliberate: ordinary edits to an existing screen fit, while a new
   * screen joining the union (5–15k of CSS and script) must trip this test
   * and raise the number consciously, with the cost stated. The shell is
   * paid once per panel lifetime; before D7 every navigation paid ~40k.
   *
   * Raised again to 122,000 when the agentic review harness merged with main:
   * measured 116,754, i.e. 754 over, and neither side alone crossed it. The
   * union carries main's screen-scoped triage keys (the hidden per-screen
   * marker and the widened typing-surface guard) plus the harness's own run
   * screen — lifecycle and action lines, progress bar, coverage, plan block,
   * limitations, activity feed and the retained-details/conclusion blocks —
   * where before there was a percentage and a step list. That is a screen's
   * worth of new rendering, which is precisely the case this bound is written
   * to make someone state out loud rather than absorb. The ~5% margin is
   * restored so the next addition trips it too.
   *
   * NOT raised for the lagging-value fix, which grew REGIONS_SCRIPT again (the
   * 'typed' map that holds a control's live value against a patch carrying the
   * debounced one): 118,370 → 122,710 as first written, over the bound, then
   * trimmed to 121,578 by cutting comment prose that said the same thing at
   * two sites. The bound did its job — the cost was paid down rather than
   * absorbed — but the headroom is now ~420 characters, not the usual ~5%, so
   * the next addition of any size trips this and must raise the number with
   * its own cost stated.
   *
   * Tripped exactly as warned by the very next addition: releasing the typed
   * hold for a page-initiated send (Enter in the reply box, postedReviewsHtml.ts
   * + the exported `verdictForgetTypedId` in REGIONS_SCRIPT) measured 122,401
   * as first written, over the bound by 401. Trimmed comment prose at both
   * call sites down to 121,980 rather than raise the number. Headroom is now
   * ~20 characters — effectively none — so the next addition of any size
   * WILL trip this and must raise the number with its own cost stated;
   * trimming further is no longer realistic.
   *
   * Raised to 129,000 by that next addition: 121,980 → 123,182, i.e. 1,182
   * over. The growth is `submitReply` (postedReviewsHtml.ts) committing the
   * text it is about to send as this thread's held draft before posting the
   * reply, plus the rationale for why both that commit and the cancel that
   * follows it are needed. Releasing the typed hold on Enter (the entry above)
   * handed the field back to host state while the send was still unresolved,
   * so any patch of #pr-detail from another thread's activity in that window
   * blanked an unsent reply — the held draft is now the copy that survives
   * the round trip. The two trims above were the honest end of trimming: this
   * is explanatory prose for a defect that shipped twice, and cutting it to
   * fit an arbitrary line is how the next round loses the reasoning. Headroom
   * is restored to 5,818 characters (4.5%), the usual ~5% margin, so the
   * next addition trips this test and states its own cost the same way.
   *
   * Raised to 141,000 by the shared click feedback (C68): about 123,200 before
   * it (the last entry above), 133,690 after, so about 10,500 more. The growth
   * is one script every page carries (the wrapper around the host API, the
   * pressed and busy marks, the stage line's timers and its error state), the
   * action table serialized into it (one short code per message type), and the
   * stage line's markup and CSS plus the shared pressed and busy styles.
   * Paid once per panel lifetime, like the rest of the shell.
   * Every screen the next builder adds to the table grows the JSON by a few
   * dozen characters; the ~5% margin (7,300) is restored for that.
   *
   * Raised to 150,000 by the All settings section (C74): the settings route's own script and CSS
   * ride in the shell, and the section adds the generic row controls' handlers, the filter box and
   * the observer that re-applies it after a patch (about 3,000 characters of script) and the
   * section's CSS (about 1,000). 142,865 after, so the ~5% margin (7,100) is restored.
   *
   * Set to 150,700 after review of that change: the observer now starts on first typing and watches
   * only the All settings section instead of the whole body from load, which costs about 700 more
   * characters of script. 143,597 measured, plus the same 7,100 margin the previous limit had over
   * its measured size, so the limit is a measure plus a margin, not a round number left standing.
   *
   * Set to 160,900 by the narrow-panel and keyboard work (C135): 158,282 measured, about 14,700
   * more. The growth is the narrow-width CSS of all seven routes, and the scripts for focus kept
   * after a patch, filters kept after a patch, Escape and outside clicks on menus, Enter and Space
   * on rows, and the setup form's held text, with their comments. The margin is under 2%.
   */
  const BUDGET_CHARS = 160_900;

  it(`the shell document stays under ${BUDGET_CHARS} characters`, () => {
    const doc = renderShellDocument({
      title: 'Verdict',
      nonce: 'n'.repeat(32),
      regions: { crumb: '', route: '<div class="route-dashboard"></div>' },
    });
    expect(doc.length).toBeLessThan(BUDGET_CHARS);
  });
});
