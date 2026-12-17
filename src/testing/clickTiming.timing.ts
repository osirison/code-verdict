/**
 * Click-timing suite (card C68 step 1b). Not part of `npm test`: run it with `npm run timing`.
 * See `clickTiming.ts` for what is real and what is a stand-in, and `docs/ARCHITECTURE.md`
 * "Click timing" for how to read the table.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { draftKeyFor } from '../app/retainedReview';
import { clearProviders } from '../platform/registry';
import { ChangesetPanel } from '../ui/changeset';
import { DashboardPanel } from '../ui/dashboard';
import { ReviewFlowPanel } from '../ui/reviewFlow';
import { VerdictSidebarProvider } from '../ui/sidebar';
import { COMMANDS } from '../commands';
import {
  PROFILES,
  REVIEW_REF,
  buildWorld,
  clickMessage,
  closePanel,
  commandHandlers,
  createFakeSidebarView,
  describeDelays,
  drive,
  measure,
  renderTable,
  seedRetainedReview,
  type Profile,
  type RowResult,
  type World,
} from './clickTiming';

vi.mock('vscode', async () => (await import('./clickTiming')).vscodeMock());

vi.mock('../ui/agentRefresh', async () => {
  const { BUILTIN_AGENT_DESCRIPTOR: builtin } = await import('../app/agents');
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
    dispose(): void {}
  },
  locateInWorkspace: () => Promise.resolve(undefined),
}));

const results: RowResult[] = [];

/** The wiring `extension.ts` gives each panel, over this world. */
function wire(world: World) {
  const sidebarHost = createFakeSidebarView();
  const flowDeps = {
    podStore: world.podStore,
    secrets: world.secrets,
    workspaceState: world.workspaceState,
    globalState: world.globalState,
    runs: world.runs,
  };
  const dashboardDeps = {
    submittedRefs: () => world.reviewHistory.submittedRefs(),
    reviewRuns: () => world.reviewRuns.byRef(),
    activeRuns: () => new Map([...world.runs.activeByKey()].map(([key, record]) => [key, record.projection])),
    onPodChanged: () => sidebar.refresh(),
    openCr: (ref: { repoId: string; number: string }) => void ReviewFlowPanel.open(flowDeps, ref),
  };
  const sidebar = new VerdictSidebarProvider(world.podStore, {
    appStore: world.appStore,
    extensionUri: 'file:///ext' as never,
    globalState: world.globalState,
    openCr: (ref) => void ReviewFlowPanel.open(flowDeps, ref),
  });
  commandHandlers.set(COMMANDS.openDashboard, () => DashboardPanel.show(world.podStore, world.appStore, dashboardDeps));
  const openDashboard = (): Promise<void> => DashboardPanel.show(world.podStore, world.appStore, dashboardDeps);
  return { sidebar, sidebarHost, flowDeps, dashboardDeps, openDashboard, ChangesetPanel };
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
  vi.useFakeTimers();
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
      const result = await measure('dashboard:refresh', profile, () => clickMessage({ type: 'refresh' }), { surfaces: ['panel'] });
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

    it('review:verdict (record a verdict)', async () => {
      const { ids } = await reviewReady(profile);
      results.push(
        await measure('review:verdict (record a verdict)', profile, () => clickMessage({ type: 'verdict', itemId: ids[0], verdict: 'accepted' }), { surfaces: ['panel'] }),
      );
    });

    it('review:generateSummary + review:submit', async () => {
      const { ids } = await reviewReady(profile);
      for (const id of ids) {
        clickMessage({ type: 'verdict', itemId: id, verdict: 'accepted' });
        await settle(5);
      }
      results.push(await measure('review:generateSummary', profile, () => clickMessage({ type: 'generateSummary' }), { surfaces: ['panel'] }));
      const submit = await measure('review:submit', profile, () => clickMessage({ type: 'submit' }), { surfaces: ['panel'] });
      results.push(submit);
      expect(submit.doneMs).toBeDefined();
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
  });
}
