/**
 * Click-timing suite (card C68 step 1b). Not part of `npm test`: run it with `npm run timing`.
 * See `clickTiming.ts` for what is real and what is a stand-in, and `docs/ARCHITECTURE.md`
 * "Click timing" for how to read the table.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { changesetDraftKeyFor, draftKeyFor } from '../app/retainedReview';
import type { PodData } from '../app/podQuery';
import type { ReviewedDiffReader } from '../app/reviewedDiff';
import type { Pod } from '../domain/types';
import { clearProviders } from '../platform/registry';
import { renderShellDocument } from '../ui/appShell';
import { renderDashboardBody, renderDashboardHtml } from '../ui/dashboardHtml';
import { toViewState } from '../ui/dashboardState';
import { extractRouteRegions } from '../ui/theme';
import { ChangesetPanel } from '../ui/changeset';
import { ChangesetReviewPanel } from '../ui/changesetReview';
import { DashboardPanel } from '../ui/dashboard';
import { PostedReviewsPanel } from '../ui/postedReviews';
import { ReviewFlowPanel } from '../ui/reviewFlow';
import { SettingsPanel } from '../ui/settings';
import { VerdictSidebarProvider } from '../ui/sidebar';
import { TuningPanel } from '../ui/tuning';
import { COMMANDS } from '../commands';
import {
  POSTED_REF,
  PROFILES,
  REVIEW_REF,
  timingPod,
  buildWorld,
  clickMessage,
  closePanel,
  cpuMs,
  commandHandlers,
  createFakeSidebarView,
  describeDelays,
  drive,
  measure,
  renderTable,
  seedPostedReview,
  seedRetainedReview,
  type Profile,
  type RowResult,
  type World,
} from './clickTiming';

vi.mock('vscode', async () => (await import('./clickTiming.js')).vscodeMock());

vi.mock('../ui/agentRefresh', async () => {
  const { BUILTIN_AGENT_DESCRIPTOR: builtin } = await import('../app/agents.js');
  return {
    loadAgentSelection: () =>
      Promise.resolve({
        agents: [builtin],
        models: [{ id: 'lm:acme/turbo', label: 'Turbo' }],
        skippedAgents: [],
        agentId: builtin.id,
        modelId: 'lm:acme/turbo',
        selectionNotices: [],
      }),
    watchAgentSources: () => [],
  };
});

vi.mock('../app/lmAgent', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, discoverModels: () => Promise.resolve([{ id: 'lm:acme/turbo', label: 'Turbo' }]) };
});

vi.mock('../ui/contextAttachmentPicker', () => ({
  attachmentFileTarget: vi.fn(),
  attachmentRange: vi.fn(),
  findReferenceFile: vi.fn(),
  modelVisibleWorkspaceRoots: vi.fn(() => []),
  pickContextAttachment: vi.fn(),
}));

vi.mock('../ui/inDiffEditor', () => ({
  InDiffEditor: class {
    show(): Promise<boolean> {
      return Promise.resolve(false);
    }
    // No thread is ever shown here, so no command argument is one.
    itemIdForThread(): string | undefined {
      return undefined;
    }
    dispose(): void {}
  },
  locateInWorkspace: () => Promise.resolve(undefined),
}));

const results: RowResult[] = [];
const cpuResults: Array<{ what: string; size: string; bytes: number; medianMs: number; maxMs: number }> = [];

/** The Settings screen's cache dependency; no timed click clears the cache, so reaching it is a bug in a row. */
const noObjectCache = (): never => {
  throw new Error('the click timing suite never clears the cache');
};

/** The reviewed-diff dependency, stubbed as in the screen tests: the world has no git, and the rows time clicks, not a clone (#70). */
const reviewedDiffs: ReviewedDiffReader = (request) =>
  Promise.resolve({ diff: { state: 'ready', baseSha: 'base', headSha: request.headSha, files: [] }, release: () => undefined });

/** The wiring `extension.ts` gives each panel, over this world. */
function wire(world: World) {
  const sidebarHost = createFakeSidebarView();
  const flowDeps = {
    podStore: world.podStore,
    secrets: world.secrets,
    workspaceState: world.workspaceState,
    globalState: world.globalState,
    runs: world.runs,
    appStore: world.appStore,
    reviewedDiffs,
  };
  const dashboardDeps = {
    submittedRefs: () => world.reviewHistory.submittedRefs(),
    reviewRuns: () => world.reviewRuns.byRef(),
    activeRuns: () => new Map([...world.runs.activeByKey()].map(([key, record]) => [key, record.projection])),
    onPodChanged: () => sidebar.refresh(),
    openCr: (ref: { repoId: string; number: string }) => void ReviewFlowPanel.open(flowDeps, ref),
    openChangeset: (changesetId: string) => void ChangesetPanel.show(changesetPanelDeps, changesetId),
  };
  const sidebar = new VerdictSidebarProvider(world.podStore, {
    appStore: world.appStore,
    extensionUri: 'file:///ext' as never,
    globalState: world.globalState,
    openCr: (ref) => void ReviewFlowPanel.open(flowDeps, ref),
    openChangeset: (changesetId) => void ChangesetPanel.show(changesetPanelDeps, changesetId),
    onPodChanged: () => {
      void DashboardPanel.refreshIfOpen();
      ChangesetPanel.refreshIfOpen();
    },
  });
  const postedDeps = {
    podStore: world.podStore,
    secrets: world.secrets,
    globalState: world.globalState,
    openReviewFlow: (ref: { repoId: string; number: string }) => void ReviewFlowPanel.open(flowDeps, ref),
  };
  const changesetReviewDeps = {
    podStore: world.podStore,
    appStore: world.appStore,
    secrets: world.secrets,
    workspaceState: world.workspaceState,
    globalState: world.globalState,
    runs: world.runs,
    reviewedDiffs,
    openSingle: (ref: { repoId: string; number: string }) => void ReviewFlowPanel.open(flowDeps, ref),
    openDashboard: () => void openDashboard(),
  };
  const changesetPanelDeps = {
    podStore: world.podStore,
    appStore: world.appStore,
    secrets: world.secrets,
    globalState: world.globalState,
    workspaceState: world.workspaceState,
    openCr: (ref: { repoId: string; number: string }) => void ReviewFlowPanel.open(flowDeps, ref),
    openReview: (id: string, selectItemId?: string) => void ChangesetReviewPanel.open(changesetReviewDeps, id, selectItemId),
    openDashboard: () => void openDashboard(),
  };
  const openDashboard = (): Promise<void> => DashboardPanel.show(world.podStore, world.appStore, dashboardDeps);
  commandHandlers.set(COMMANDS.openDashboard, openDashboard);
  return { sidebar, sidebarHost, flowDeps, dashboardDeps, postedDeps, changesetPanelDeps, changesetReviewDeps, openDashboard };
}

/** Lets the freshly assigned document echo `verdictReady`, so the next click can patch. */
async function settle(ms = 50): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
}

/** A review screen open on a retained review with findings, armed and idle. */
async function reviewReady(profile: Profile) {
  const world = await buildWorld(profile);
  const ids = await seedRetainedReview(world);
  const app = wire(world);
  await drive(ReviewFlowPanel.open(app.flowDeps, REVIEW_REF));
  await settle(200);
  return { world, app, ids };
}

beforeEach(() => {
  // Not `hrtime`/`performance`: the CPU-cost block below reads the real clock.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'Date'] });
  vi.setSystemTime(new Date('2026-09-01T10:00:00.000Z'));
});

afterEach(() => {
  closePanel();
  clearProviders();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

afterAll(() => {
  const out = [
    '',
    'Click timing (simulated delays, vitest fake timers; times are fake-clock milliseconds)',
    describeDelays(PROFILES),
    '',
    renderTable(results),
    '',
    'Visible changes after each click, normal profile (fake-clock ms after the click):',
    ...results
      .filter((r) => r.profile === PROFILES[0]?.name)
      .flatMap((r) => [`- ${r.row}`, ...r.timeline.slice(0, 14).map((line) => `    ${line}`), ...(r.timeline.length > 14 ? [`    ... ${r.timeline.length - 14} more`] : [])]),
    '',
    'Local rendering CPU cost on the real clock (median and worst of 20 runs; not simulated):',
    '',
    '| work | input | output bytes | median ms | worst ms |',
    '| --- | --- | --- | --- | --- |',
    ...cpuResults.map((r) => `| ${r.what} | ${r.size} | ${r.bytes || 'n/a'} | ${r.medianMs.toFixed(2)} | ${r.maxMs.toFixed(2)} |`),
    '',
  ].join('\n');
  process.stdout.write(out);
});

for (const profile of PROFILES) {
  describe(`${profile.name} profile (platform ${profile.platformMs} ms)`, () => {
    it('cmd:codeVerdict.openDashboard, cold store', async () => {
      const world = await buildWorld(profile);
      const app = wire(world);
      const result = await measure('cmd:codeVerdict.openDashboard (cold)', profile, () => app.openDashboard(), { surfaces: ['panel'] });
      results.push(result);
      expect(result.doneMs).toBeDefined();
    });

    it('dashboard:refresh', async () => {
      const world = await buildWorld(profile);
      const app = wire(world);
      await drive(app.openDashboard());
      await settle();
      const result = await measure('dashboard:refresh', profile, () => clickMessage({ type: 'refresh' }), {
        surfaces: ['panel'],
        notes: ['page script marks the button busy at the click; not run here'],
      });
      results.push(result);
      expect(result.doneMs).toBeDefined();
    });

    it('review:run (start an AI review, to done)', async () => {
      const world = await buildWorld(profile);
      const app = wire(world);
      await drive(ReviewFlowPanel.open(app.flowDeps, REVIEW_REF));
      await settle(200);
      let started = false;
      const finished = (): boolean => {
        if (world.runs.active().length > 0) started = true;
        return started && world.runs.active().length === 0;
      };
      const result = await measure('review:run (to done)', profile, () => clickMessage({ type: 'run' }), {
        surfaces: ['panel'],
        isDone: finished,
        notes: [`model turns: see below`],
      });
      result.notes = [`model turns ${world.model.turns()}`, ...result.notes.filter((n) => !n.startsWith('model turns'))];
      results.push(result);
      expect(result.doneMs).toBeDefined();
      // A failed run would look fast: make sure a review was actually retained.
      expect(world.workspaceState.get(draftKeyFor(REVIEW_REF))).toBeDefined();
    });

    it('review:move (next finding)', async () => {
      await reviewReady(profile);
      results.push(await measure('review:move (next finding)', profile, () => clickMessage({ type: 'move', delta: 1 }), { surfaces: ['panel'] }));
    });

    it('cmd:codeVerdict.nextItem / acceptItem (keyboard commands)', async () => {
      await reviewReady(profile);
      const next = await measure('cmd:codeVerdict.nextItem', profile, () => ReviewFlowPanel.handleCommand(COMMANDS.nextItem), { surfaces: ['panel'] });
      const accept = await measure('cmd:codeVerdict.acceptItem', profile, () => ReviewFlowPanel.handleCommand(COMMANDS.acceptItem), { surfaces: ['panel'] });
      results.push(next, accept);
      // A row whose click threw measured nothing; the table must not carry it as a number.
      for (const row of [next, accept]) expect(row.notes.filter((note) => note.startsWith('click threw'))).toEqual([]);
    });

    it('review:verdict (record a verdict)', async () => {
      const { ids } = await reviewReady(profile);
      results.push(
        await measure('review:verdict (record a verdict)', profile, () => clickMessage({ type: 'verdict', itemId: ids[0], verdict: 'accepted' }), { surfaces: ['panel'] }),
      );
    });

    it('review:generateSummary + review:submit', async () => {
      const { world, ids } = await reviewReady(profile);
      for (const id of ids) {
        clickMessage({ type: 'verdict', itemId: id, verdict: 'accepted' });
        await settle(5);
      }
      results.push(await measure('review:generateSummary', profile, () => clickMessage({ type: 'generateSummary' }), { surfaces: ['panel'] }));
      const submit = await measure('review:submit', profile, () => clickMessage({ type: 'submit' }), { surfaces: ['panel'] });
      results.push(submit);
      expect(submit.doneMs).toBeDefined();
      // A failed submit would look fast: the review must be in the history, and on the emulator.
      expect(world.reviewHistory.list()).toHaveLength(1);
    });

    it('cmd:codeVerdict.openDashboard (warm: data already held)', async () => {
      const world = await buildWorld(profile);
      const app = wire(world);
      await drive(app.openDashboard());
      await drive(SettingsPanel.show({ podStore: world.podStore, secrets: world.secrets, objectCache: noObjectCache }));
      await settle(200);
      results.push(await measure('cmd:codeVerdict.openDashboard (warm, from settings)', profile, () => app.openDashboard(), { surfaces: ['panel'] }));
    });

    it('sidebar:refresh (the sidebar refresh button)', async () => {
      const world = await buildWorld(profile);
      const app = wire(world);
      app.sidebar.resolveWebviewView(app.sidebarHost.view as never);
      await settle(5000);
      results.push(await measure('sidebar:refresh (store fresh)', profile, () => app.sidebarHost.deliver({ type: 'refresh' }), { surfaces: ['sidebar'] }));
    });

    it('dashboard:openCr', async () => {
      const world = await buildWorld(profile);
      const app = wire(world);
      await drive(app.openDashboard());
      await settle();
      const result = await measure(
        'dashboard:openCr',
        profile,
        () => clickMessage({ type: 'openCr', repoId: REVIEW_REF.repoId, number: REVIEW_REF.number, submitted: false }),
        { surfaces: ['panel'] },
      );
      results.push(result);
      expect(result.doneMs).toBeDefined();
    });

    it('dashboard:selectPod (switch pod)', async () => {
      const world = await buildWorld(profile);
      await world.podStore.upsert({ ...timingPod(), id: 'pod-other', name: 'Web squad', sources: [{ kind: 'repository', repoId: '9210' }] });
      const app = wire(world);
      await drive(app.openDashboard());
      await drive(Promise.resolve(app.sidebar.resolveWebviewView(app.sidebarHost.view as never)));
      await settle(2000);
      const result = await measure('dashboard:selectPod (switch pod)', profile, () => clickMessage({ type: 'selectPod', podId: 'pod-other' }), {
        notes: ['sidebar repaints too'],
      });
      results.push(result);
      expect(result.doneMs).toBeDefined();
    });

    it('cmd:codeVerdict.refresh (sidebar + open dashboard, fresh store)', async () => {
      const world = await buildWorld(profile);
      const app = wire(world);
      await drive(app.openDashboard());
      app.sidebar.resolveWebviewView(app.sidebarHost.view as never);
      await settle(2000);
      const result = await measure('cmd:codeVerdict.refresh', profile, async () => {
        // What the palette command does: one forced fetch, shared by the screens that repaint.
        const forced = world.appStore.forceRefresh(world.podStore.activePod!);
        app.sidebar.refresh();
        await DashboardPanel.refreshIfOpen();
        await forced;
      });
      result.notes.push('store fresh, but an explicit Refresh always fetches: one pod fetch');
      results.push(result);
    });

    it('sidebar:resolve (cold store)', async () => {
      const world = await buildWorld(profile);
      const app = wire(world);
      const cold = await measure('sidebar:resolve (open the sidebar, cold)', profile, () => app.sidebar.resolveWebviewView(app.sidebarHost.view as never), {
        surfaces: ['sidebar'],
      });
      results.push(cold);
      // The script-free first document, the "Loading…" placeholder, and the data
      // landing once (C75: it used to land three times, two of them identical).
      // The placeholder is painted once: a page that never ran a script said
      // nothing that could make the sidebar paint it again.
      expect(cold.htmlRenders).toBe(3);
      expect(cold.identical).toBe(0);
    });

    it('posted:open, toggleThread, reply', async () => {
      const world = await buildWorld(profile);
      const threadIds = await seedPostedReview(world);
      const app = wire(world);
      results.push(
        await measure('cmd:codeVerdict.internal.postedReviews (open posted reviews)', profile, () => PostedReviewsPanel.show(app.postedDeps, POSTED_REF), {
          surfaces: ['panel'],
        }),
      );
      await settle(200);
      results.push(await measure('posted:toggleThread (open a thread)', profile, () => clickMessage({ type: 'toggleThread', threadId: threadIds[1] }), { surfaces: ['panel'] }));
      const reply = await measure('posted:reply (send a reply)', profile, () => clickMessage({ type: 'reply', threadId: threadIds[1], text: 'Done, thanks.' }), {
        surfaces: ['panel'],
      });
      results.push(reply);
      // A failed send would look fast: the page must have been told it went through.
      expect(reply.timeline.some((line) => line.includes('verdict:replySettled ok=true'))).toBe(true);
    });

    it('dashboard:openChangeset, changeset:reviewTogether, changesetReview:run', async () => {
      const world = await buildWorld(profile);
      const app = wire(world);
      await drive(app.openDashboard());
      await settle();
      results.push(
        await measure('dashboard:openChangeset (open the changeset screen)', profile, () => clickMessage({ type: 'openChangeset', changesetId: world.changesetId }), {
          surfaces: ['panel'],
        }),
      );
      await settle(200);
      results.push(
        await measure('changeset:reviewTogether (open the changeset review)', profile, () => clickMessage({ type: 'reviewTogether', changesetId: world.changesetId }), {
          surfaces: ['panel'],
        }),
      );
      await settle(200);
      world.model.useModelFor('changeset');
      let started = false;
      const finished = (): boolean => {
        if (world.runs.active().length > 0) started = true;
        return started && world.runs.active().length === 0;
      };
      const run = await measure('changesetReview:run (start a changeset review, to done)', profile, () => clickMessage({ type: 'run' }), {
        surfaces: ['panel'],
        isDone: finished,
      });
      run.notes.unshift(`model turns ${world.model.turns()}`, `${world.changesetRefs.length} members`);
      results.push(run);
      expect(run.doneMs).toBeDefined();
      // A failed run would look fast: a changeset review must have been retained.
      expect(world.workspaceState.get(changesetDraftKeyFor(world.changesetId))).toBeDefined();
    });

    it('settings:open, settings:setQuietMode', async () => {
      const world = await buildWorld(profile);
      const deps = { podStore: world.podStore, secrets: world.secrets, objectCache: noObjectCache };
      results.push(await measure('cmd:codeVerdict.editCriteria (open settings)', profile, () => SettingsPanel.show(deps), { surfaces: ['panel'] }));
      await settle(200);
      results.push(await measure('settings:setQuietMode (change a setting)', profile, () => clickMessage({ type: 'setQuietMode', value: true }), { surfaces: ['panel'] }));
    });

    if (profile === PROFILES[0]) {
      it('local rendering CPU cost (real clock)', async () => {
        const world = await buildWorld(profile);
        const pod = world.podStore.activePod as Pod;
        const data = await drive(world.appStore.read(pod).fetch as Promise<PodData>);
        for (const copies of [1, 25, 125]) {
          const changeRequests = Array.from({ length: copies }, (_, k) => data.changeRequests.map((cr) => ({ ...cr, ref: { ...cr.ref, number: `${cr.ref.number}${k}` } }))).flat();
          const state = toViewState({ ...data, changeRequests, podOptions: [] }, Date.now(), new Set());
          const body = renderDashboardBody(state);
          const page = renderDashboardHtml(state, 'nonce');
          const shell = renderShellDocument({ title: 'Verdict', nonce: 'nonce', regions: { route: body, crumb: '' } });
          const size = `${changeRequests.length} change requests`;
          const time = (what: string, bytes: number, work: () => unknown): void => {
            const { medianMs, maxMs } = cpuMs(work);
            cpuResults.push({ what, size, bytes, medianMs, maxMs });
          };
          time('toViewState', 0, () => toViewState({ ...data, changeRequests, podOptions: [] }, Date.now(), new Set()));
          time('renderDashboardBody (the patch)', body.length, () => renderDashboardBody(state));
          time('renderDashboardHtml', page.length, () => renderDashboardHtml(state, 'nonce'));
          time('extractRouteRegions(page)', page.length, () => extractRouteRegions(page));
          time('renderShellDocument (first paint)', shell.length, () => renderShellDocument({ title: 'Verdict', nonce: 'nonce', regions: { route: body, crumb: '' } }));
        }
        expect(cpuResults.length).toBeGreaterThan(0);
      });
    }

    it('tuning:open', async () => {
      const world = await buildWorld(profile);
      results.push(
        await measure('cmd:codeVerdict.selectAgent (open tuning)', profile, () => TuningPanel.show({ podStore: world.podStore, globalState: world.globalState }), {
          surfaces: ['panel'],
        }),
      );
    });
  });
}
