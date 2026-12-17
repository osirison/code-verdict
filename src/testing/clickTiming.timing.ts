/**
 * Click-timing suite (card C68 step 1b). Not part of `npm test`: run it with `npm run timing`.
 * See `clickTiming.ts` for what is real and what is a stand-in, and `docs/ARCHITECTURE.md`
 * "Click timing" for how to read the table.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
