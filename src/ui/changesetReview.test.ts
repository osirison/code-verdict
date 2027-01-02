/**
 * The changeset review screen patches in place (tasks 7.2, 7.7): it shares
 * `renderReviewFlowBody` and the `flow-body` region with the migrated single-CR
 * flow, so a verdict or a screen transition patches that region instead of
 * rebuilding the document, with `setHtml` kept as the first-paint and reload
 * fallback.
 *
 * Driven through the real `ChangesetReviewPanel` on the real `AppSurface`
 * against a fake connection that counts calls — the sibling harness to
 * `appStoreWiring.test.ts`, which drives `ChangesetPanel` the same way.
 */
import { JSDOM, VirtualConsole } from 'jsdom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BUILTIN_AGENT_DESCRIPTOR } from '../app/agents';
import { changesetDraftKeyFor, changesetPartialDraftKeyFor, retainedFromRun, runKeyForChangeset, type ChangesetDraft } from '../app/retainedReview';
import { deriveRunControls, type ReviewRunManager, type RunControls, type RunRecord } from '../app/reviewRunManager';
import type { PodStore } from '../app/pods';
import type { KeyValueStore } from '../app/storage';
import { DEFAULT_CRITERIA } from '../domain/criteria';
import type { Pod, Review } from '../domain/types';
import type { ReviewedDiff, ReviewedDiffReader } from '../app/reviewedDiff';
import type { ChangeRequest, ChangeRequestDiff, ChangeRequestRef, ReviewSubmission } from '../platform/types';

const world = vi.hoisted(() => ({
  calls: { changeRequests: 0, workItems: 0, ciRuns: 0, diffs: 0 },
  crs: [] as ChangeRequest[],
  submissions: [] as Array<{ ref: ChangeRequestRef; submission: ReviewSubmission }>,
  agentSourcesChanged: undefined as (() => void) | undefined,
  /** C68: set to make every connection attempt fail, and to hold the platform's submit reply. */
  connectionError: undefined as Error | undefined,
  submitGate: undefined as Promise<void> | undefined,
  /** What the forge says a member's diff is right now, by change request number, when a test needs it to differ from the default empty one. */
  forgeDiffs: {} as Record<string, ChangeRequestDiff>,
  /** C74: the model's input limit; absent by default, which keeps the size meter off for every other test. */
  modelTokens: undefined as number | undefined,
  countPromptTokens: vi.fn(),
}));

/** The one `AppSurface` panel, with every full `webview.html` assignment logged. */
const panel = vi.hoisted(() => {
  const state = {
    htmlLog: [] as string[],
    messageHandler: undefined as ((message: unknown) => unknown) | undefined,
  };
  return {
    state,
    title: '',
    active: true,
    reveal: (): void => undefined,
    webview: {
      get html(): string {
        return state.htmlLog.at(-1) ?? '';
      },
      set html(value: string) {
        state.htmlLog.push(value);
      },
      postMessage: vi.fn(),
      onDidReceiveMessage: (handler: (message: unknown) => unknown) => {
        state.messageHandler = handler;
        return { dispose: (): void => undefined };
      },
    },
    onDidDispose: () => ({ dispose: (): void => undefined }),
  };
});

vi.mock('vscode', () => ({
  ViewColumn: { One: 1 },
  window: {
    createWebviewPanel: () => panel,
    showInformationMessage: vi.fn(() => Promise.resolve(undefined)),
    showWarningMessage: vi.fn(() => Promise.resolve(undefined)),
    showErrorMessage: vi.fn(() => Promise.resolve(undefined)),
    onDidChangeWindowState: () => ({ dispose: (): void => undefined }),
  },
  workspace: {
    getConfiguration: () => ({ get: (_key: string, fallback?: unknown) => fallback }),
    onDidChangeConfiguration: () => ({ dispose: vi.fn() }),
    workspaceFolders: [],
  },
  commands: { executeCommand: vi.fn(() => Promise.resolve(undefined)) },
  env: { openExternal: vi.fn(), clipboard: { writeText: vi.fn(() => Promise.resolve(undefined)) } },
  Uri: { joinPath: (...segments: unknown[]) => segments, parse: (value: string) => value },
}));

vi.mock('../app/connections', () => ({
  connectionForPod: () =>
    world.connectionError ? Promise.reject(world.connectionError) : Promise.resolve({
      listOpenChangeRequests: async () => {
        world.calls.changeRequests += 1;
        return [...world.crs];
      },
      listWorkItems: async () => {
        world.calls.workItems += 1;
        return [];
      },
      listCiRuns: async () => {
        world.calls.ciRuns += 1;
        return [];
      },
      getChangeRequestDiff: async (ref: { repoId: string; number: string }) => {
        world.calls.diffs += 1;
        return world.forgeDiffs[ref.number] ?? { ref, headSha: 'head', files: [], anchorRefs: undefined };
      },
      submitReview: async (ref: ChangeRequestRef, submission: ReviewSubmission) => {
        world.submissions.push({ ref, submission });
        await world.submitGate;
        return {
          comments: submission.comments.map((comment) => ({ key: comment.key, ok: true, threadId: `thread-${comment.key}` })),
          summaryPosted: true,
          requestChangesApplied: submission.requestChanges ? true : undefined,
        };
      },
    }),
}));

// Token counting asks `vscode.lm`; the C74 tests read what the screen asked it to count.
vi.mock('../app/lmAgent', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, countPromptTokens: world.countPromptTokens };
});

// Discovery walks the filesystem and `vscode.lm`; a fixed selection is enough.
vi.mock('./agentRefresh', () => ({
  loadAgentSelection: () =>
    Promise.resolve({
      agents: [BUILTIN_AGENT_DESCRIPTOR],
      models: [{ id: 'lm:acme/turbo', label: 'Turbo', ...(world.modelTokens ? { maxInputTokens: world.modelTokens } : {}) }],
      skippedAgents: [],
      agentId: BUILTIN_AGENT_DESCRIPTOR.id,
      modelId: 'lm:acme/turbo',
      selectionNotices: [],
    }),
  // Kept rather than dropped: the callback is the only way into
  // `refreshAgents`, which is what a saved agent file, a changed model list or
  // a toggled `codeVerdict.showDemoAgent` reaches while the panel is open.
  watchAgentSources: (onChange: () => void) => {
    world.agentSourcesChanged = onChange;
    return [];
  },
}));

const CHANGESET_ID = 'manual:tenant1';
const MEMBER_REFS = [
  { repoId: 'acme/repo', number: '7' },
  { repoId: 'acme/repo', number: '8' },
];

function changeRequest(number: string, title: string): ChangeRequest {
  return {
    ref: { repoId: 'acme/repo', number },
    title,
    state: 'open',
    sourceBranch: `feat/${number}`,
    targetBranch: 'main',
    author: { username: 'author' },
    reviewers: [],
    webUrl: `https://github.example/acme/repo/pull/${number}`,
    updatedAt: '2026-08-20T09:00:00Z',
    headSha: 'aaaa',
  };
}

function pod(): Pod {
  return {
    id: 'pod-1',
    name: 'Platform squad',
    providerId: 'github',
    instanceUrl: 'https://github.example',
    sources: [{ kind: 'repository', repoId: 'acme/repo' }],
    criteria: structuredClone(DEFAULT_CRITERIA),
    agentId: '',
    repos: [{ id: 'acme/repo', path: 'acme/repo', name: 'repo' }],
    username: 'me',
  };
}

function memoryKv(seed: Record<string, unknown> = {}): KeyValueStore {
  const map = new Map<string, unknown>(Object.entries(seed));
  return {
    get: <T>(key: string) => map.get(key) as T | undefined,
    update: async (key, value) => {
      map.set(key, value);
    },
  };
}

/** A finished changeset run's record, as the run manager writes it. */
function retainedChangesetRecord(): ChangesetDraft {
  const review: Review = {
    repoId: 'changeset',
    crNumber: CHANGESET_ID,
    agentId: BUILTIN_AGENT_DESCRIPTOR.id,
    modelId: 'lm:acme/turbo',
    criteria: structuredClone(DEFAULT_CRITERIA),
    // The composite head the members will read back as, so the restored
    // draft is not marked stale.
    headSha: 'acme/repo!7:head|acme/repo!8:head',
    items: [
      {
        id: 'i1',
        anchored: true,
        file: 'src/limits.ts',
        line: 3,
        severity: 'major',
        category: 'security',
        confidence: 90,
        title: 'Rate limit window is per instance',
        body: 'Body',
        code: 'const w = 1;',
        repoId: 'acme/repo',
        crNumber: '7',
      },
      {
        id: 'i2',
        anchored: true,
        file: 'src/gateway.ts',
        line: 9,
        severity: 'minor',
        category: 'style',
        confidence: 80,
        title: 'Gateway retries without jitter',
        body: 'Body',
        code: 'retry()',
        repoId: 'acme/repo',
        crNumber: '8',
      },
    ],
    verdicts: {},
    summary: '',
  };
  return retainedFromRun({
    review,
    ranAt: '2026-09-01T10:14:00.000Z',
    agentId: BUILTIN_AGENT_DESCRIPTOR.id,
    agentLabel: 'Security Reviewer',
    modelId: 'lm:acme/turbo',
  });
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function fakeRuns(): ReviewRunManager {
  return {
    subscribe: () => ({ dispose: (): void => undefined }),
    get: () => undefined,
    acknowledge: vi.fn(),
    cancel: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    trigger: vi.fn(),
    // The changeset-panel-no-live-controls fix's own read on every render — `deriveRunControls`
    // itself (`reviewRunManager.ts`), never reimplemented here, mirroring `reviewFlow.test.ts`'s own
    // `fakeRuns`.
    controlsFor: vi.fn((): RunControls => deriveRunControls(undefined, undefined)),
  } as unknown as ReviewRunManager;
}

/**
 * A stand-in for `ReviewRunManager` with the surface the panel touches for a live run — the same
 * shape `reviewFlow.test.ts`'s own `fakeRuns` uses, so `settle()` can drive a run through to a
 * `failed` status with a real `partialResult` and notify the panel's subscription, in the
 * one-writer order the real manager keeps (write the retained record, then notify).
 */
function controllableRuns() {
  const listeners = new Set<(record: RunRecord) => void>();
  // The one record `controlsFor` derives from below — kept in step with whatever the test last
  // `settle()`d, the same stand-in `reviewFlow.test.ts`'s own `fakeRuns` uses for its live manager.
  let current: RunRecord | undefined;
  return {
    subscribe(listener: (record: RunRecord) => void) {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
    get: () => undefined,
    acknowledge: vi.fn(),
    cancel: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    trigger: vi.fn(),
    controlsFor: vi.fn((): RunControls => deriveRunControls(current, undefined)),
    settle(record: Partial<RunRecord>): void {
      current = record as RunRecord;
      for (const listener of [...listeners]) listener(record as RunRecord);
    },
  };
}

/**
 * The reviewed-diff dependency, stubbed (there is no git here), by `<number>@<head>`.
 * Unlisted pairs read as an empty but ready diff, so every test that is not
 * about this behaviour sees the screen it always saw.
 */
const reviewedByMember = new Map<string, ReviewedDiff>();
const reviewedReleases: string[] = [];
const reviewedDiffs = vi.fn<ReviewedDiffReader>((request) =>
  Promise.resolve({
    diff: reviewedByMember.get(`${request.ref.number}@${request.headSha}`) ?? { state: 'ready', baseSha: 'base', headSha: request.headSha, files: [] },
    release: () => void reviewedReleases.push(`${request.ref.number}@${request.headSha}`),
  }),
);

async function openPanel(
  seed: ChangesetDraft = retainedChangesetRecord(),
  runs: ReviewRunManager = fakeRuns(),
  openDashboard: () => void = () => undefined,
) {
  const activePod = pod();
  const podStore = { activePod, list: () => [activePod], upsert: vi.fn(() => Promise.resolve()) } as unknown as PodStore;
  const { AppStore } = await import('../app/appStore.js');
  const appStore = new AppStore({
    podStore,
    secrets: {} as never,
    reviewHistory: { list: () => [] } as never,
    baseSeconds: () => 60,
  });
  const workspaceState = memoryKv({ [changesetDraftKeyFor(CHANGESET_ID)]: seed });
  const globalState = memoryKv({
    'codeVerdict.manualChangesets': {
      'pod-1': [{ id: CHANGESET_ID, name: 'Tenant limits', members: MEMBER_REFS }],
    },
  });
  const { ChangesetReviewPanel } = await import('./changesetReview.js');
  await ChangesetReviewPanel.open(
    {
      podStore,
      appStore,
      secrets: {} as never,
      workspaceState,
      globalState,
      runs,
      reviewedDiffs,
      openSingle: () => undefined,
      openDashboard,
    },
    CHANGESET_ID,
  );
  await flush();
  return { workspaceState, podStore: podStore as unknown as { activePod: Pod | undefined; upsert: ReturnType<typeof vi.fn> } };
}

function lastPosted(): { type: string; regions: Record<string, string> } {
  return panel.webview.postMessage.mock.calls.at(-1)?.[0] as { type: string; regions: Record<string, string> };
}

beforeEach(async () => {
  vi.resetModules();
  const { clearProviders } = await import('../platform/registry.js');
  const { registerBuiltInProviders } = await import('../registry.js');
  clearProviders();
  registerBuiltInProviders();
  world.calls = { changeRequests: 0, workItems: 0, ciRuns: 0, diffs: 0 };
  world.forgeDiffs = {};
  reviewedByMember.clear();
  reviewedReleases.length = 0;
  reviewedDiffs.mockClear();
  world.submissions = [];
  world.crs = [
    changeRequest('7', 'Add per-tenant rate limiting'),
    changeRequest('8', 'Enforce the limit at the gateway'),
  ];
  panel.state.htmlLog.length = 0;
  panel.state.messageHandler = undefined;
  panel.webview.postMessage.mockClear();
  world.agentSourcesChanged = undefined;
  world.connectionError = undefined;
  world.submitGate = undefined;
  world.modelTokens = undefined;
  world.countPromptTokens.mockReset().mockResolvedValue(undefined);
});

/**
 * The twin of `reviewFlow.test.ts`'s "the agent-source watch outlives the last
 * pod". `loadAgentSelection` needs the pod now — it is what decides whether the
 * demo agent is listed — and `pod()` throws once the last pod is deleted, which
 * "Verdict: Delete pod" allows with this panel still open. The watch dispatches
 * `refreshAgents` with `void`, so that throw is an unhandled rejection nobody
 * reports and the pickers stop updating for the rest of the session.
 */
describe('the agent-source watch outlives the last pod', () => {
  it('re-reads nothing instead of rejecting when the pod is gone, because the watch callback is void-dispatched and nothing would catch the throw', async () => {
    const rejections: unknown[] = [];
    const record = (reason: unknown): void => { rejections.push(reason); };
    process.on('unhandledRejection', record);
    try {
      const opened = await openPanel();
      opened.podStore.activePod = undefined;

      world.agentSourcesChanged?.();
      // Two macrotask turns: one for the rejected promise to settle, one for
      // Node to decide nobody handled it and emit `unhandledRejection`.
      for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));

      expect(rejections.map(String)).toEqual([]);
    } finally {
      process.off('unhandledRejection', record);
    }
  });
});

describe('ChangesetReviewPanel.isOpen: codeVerdict.showRunDiagnostics\'s side-effect-free "is a panel open" count', () => {
  it('is false with no panel open, true once one is', async () => {
    const { ChangesetReviewPanel } = await import('./changesetReview.js');
    expect(ChangesetReviewPanel.isOpen()).toBe(false);

    await openPanel();
    expect(ChangesetReviewPanel.isOpen()).toBe(true);
  });
});

describe('the changeset review screen patches in place (tasks 7.2, 7.7)', () => {
  it('opens on a loading paint, then the retained triage, both as full documents before the page is armed', async () => {
    await openPanel();

    // First paint (task 7.6): the loading document, named after the
    // changeset, assigned before the store read and the member diffs.
    expect(panel.state.htmlLog.length).toBe(2 + MEMBER_REFS.length);
    expect(panel.state.htmlLog[0]).toContain(CHANGESET_ID);
    expect(panel.state.htmlLog[0]).toContain('Platform squad');
    // Then the retained review, still a full assignment — the page has not
    // signalled `verdictReady`, so a patch has nothing armed to receive it.
    expect(panel.state.htmlLog[1]).toContain('Rate limit window is per instance');
    // And one repaint more for each member's reviewed diff landing (issue #70):
    // the screen is drawn first, with no counts or diff lines, and again once
    // each member's reviewed revision has been read.
    expect(panel.state.htmlLog.slice(2)).toHaveLength(MEMBER_REFS.length);
    // One pod fetch plus one diff per member.
    expect(world.calls).toEqual({ changeRequests: 1, workItems: 1, ciRuns: 1, diffs: 2 });
  });

  it('once armed, a verdict patches flow-body — no document reassignment, no platform call', async () => {
    await openPanel();
    panel.state.messageHandler?.({ type: 'verdictReady' });
    const assignmentsBefore = panel.state.htmlLog.length;
    const callsBefore = { ...world.calls };
    panel.webview.postMessage.mockClear();

    panel.state.messageHandler?.({ type: 'verdict', itemId: 'i1', verdict: 'accepted' });
    await flush();

    const posted = lastPosted();
    expect(posted.type).toBe('verdict:regions');
    expect(Object.keys(posted.regions).sort()).toEqual(['app-crumb-current', 'flow-body']);
    // The patched body carries the recorded verdict (1 of 2 decided) — the
    // next finding is selected, and the progress indicator (spec: "the
    // finding list, the current finding and the progress indicators
    // update") counts the same decision.
    expect(posted.regions['flow-body']).toContain('Gateway retries without jitter');
    expect(posted.regions['flow-body']).toContain('1 of 2 triaged');
    expect(posted.regions['flow-body']).not.toContain('0 of 2 triaged');
    // Patched, not rebuilt; and a verdict is local state — nothing fetched.
    expect(panel.state.htmlLog.length).toBe(assignmentsBefore);
    expect(world.calls).toEqual(callsBefore);
  });

  it('moving between findings patches the same way, immediately and without any fetch', async () => {
    await openPanel();
    panel.state.messageHandler?.({ type: 'verdictReady' });
    const assignmentsBefore = panel.state.htmlLog.length;
    const callsBefore = { ...world.calls };
    panel.webview.postMessage.mockClear();

    panel.state.messageHandler?.({ type: 'move', delta: 1 });
    await flush();

    expect(lastPosted().type).toBe('verdict:regions');
    expect(panel.state.htmlLog.length).toBe(assignmentsBefore);
    expect(world.calls).toEqual(callsBefore);
  });

  it('a webview reload falls back to a full setHtml, restoring the triage already in memory', async () => {
    await openPanel();
    panel.state.messageHandler?.({ type: 'verdictReady' });
    const assignmentsBefore = panel.state.htmlLog.length;
    const callsBefore = { ...world.calls };

    // A second `verdictReady` while armed is the recreated-document signal
    // (see AppSurface): readiness resets and the panel's re-render must
    // reassign the document rather than patch a DOM that no longer exists.
    panel.state.messageHandler?.({ type: 'verdictReady' });
    await flush();

    expect(panel.state.htmlLog.length).toBe(assignmentsBefore + 1);
    expect(panel.state.htmlLog.at(-1)).toContain('Rate limit window is per instance');
    // Restored from memory — no reload-triggered refetch.
    expect(world.calls).toEqual(callsBefore);
  });
});

// ---- triage-only messages are refused once `this.review` outlives triage ------

describe('triage-only messages are refused off the triage screen (this.review outlives triage)', () => {
  it('a verdict, undo, move and severity jump on the summary screen change nothing', async () => {
    await openPanel();
    // i1 is severity 'major', i2 is severity 'minor' (retainedChangesetRecord).
    panel.state.messageHandler?.({ type: 'verdict', itemId: 'i1', verdict: 'accepted' });
    await flush();
    panel.state.messageHandler?.({ type: 'verdict', itemId: 'i2', verdict: 'rejected' });
    await flush();
    panel.state.messageHandler?.({ type: 'generateSummary' });
    await flush();
    // The summary screen's counts are computed from live state on every
    // render, so this line is the baseline the guarded attempts must not move.
    expect(panel.state.htmlLog.at(-1)).toContain('1 accepted, 1 rejected, 0 skipped');

    const htmlLogBefore = panel.state.htmlLog.length;
    panel.webview.postMessage.mockClear();

    // Selection is i2, the last decided finding — delta:-1 and severity:'major'
    // would both move it to i1 (the only major item) if either message
    // reached the switch.
    panel.state.messageHandler?.({ type: 'verdict', itemId: 'i1', verdict: 'rejected' });
    panel.state.messageHandler?.({ type: 'undo', itemId: 'i1' });
    panel.state.messageHandler?.({ type: 'move', delta: -1 });
    panel.state.messageHandler?.({ type: 'jumpSeverity', severity: 'major' });
    await flush();

    // None of the four reached the switch: no repaint at all, patched or
    // full — a full assignment always carries a fresh nonce, so even a no-op
    // render would have grown the log.
    expect(panel.webview.postMessage).not.toHaveBeenCalled();
    expect(panel.state.htmlLog.length).toBe(htmlLogBefore);

    // A harmless, unguarded message forces a fresh render off live state: if
    // the blocked verdict/undo had actually landed this would now read
    // "2 accepted, 0 rejected".
    panel.state.messageHandler?.({ type: 'dismissNotices' });
    await flush();
    expect(panel.state.htmlLog.at(-1)).toContain('1 accepted, 1 rejected, 0 skipped');

    // And the selection the blocked move/jumpSeverity tried to change is
    // still i2, not i1: back on triage, both remain decided and the deck
    // still shows i2 selected.
    panel.state.messageHandler?.({ type: 'backToTriage' });
    await flush();
    const html = panel.state.htmlLog.at(-1) ?? '';
    expect(html).toContain('2 of 2 triaged');
    expect(html).toContain('data-item="i2"');
  });

  it('the same four are refused on the agent screen, where newRun keeps this.review from the retained triage', async () => {
    await openPanel();
    panel.state.messageHandler?.({ type: 'verdict', itemId: 'i1', verdict: 'accepted' });
    await flush();
    // "Run a new review" over a retained result: the pickers open, but the
    // result stays retained until a new run actually succeeds.
    panel.state.messageHandler?.({ type: 'newRun' });
    await flush();

    const htmlLogBefore = panel.state.htmlLog.length;
    panel.webview.postMessage.mockClear();

    panel.state.messageHandler?.({ type: 'verdict', itemId: 'i1', verdict: 'rejected' });
    panel.state.messageHandler?.({ type: 'undo', itemId: 'i1' });
    panel.state.messageHandler?.({ type: 'move', delta: -1 });
    panel.state.messageHandler?.({ type: 'jumpSeverity', severity: 'minor' });
    await flush();

    expect(panel.webview.postMessage).not.toHaveBeenCalled();
    expect(panel.state.htmlLog.length).toBe(htmlLogBefore);
  });

  it('the same four are refused on the done screen', async () => {
    const base = retainedChangesetRecord();
    const submitted: ChangesetDraft = {
      ...base,
      review: {
        ...base.review,
        verdicts: {
          i1: { verdict: 'accepted', applyFix: false },
          i2: { verdict: 'rejected', applyFix: false },
        },
      },
      // Set by a successful submit — screenForRetained selects 'done' over
      // 'triage' whenever this is present.
      submittedAt: '2026-09-01T11:00:00.000Z',
    };
    await openPanel(submitted);

    const htmlLogBefore = panel.state.htmlLog.length;
    panel.webview.postMessage.mockClear();

    panel.state.messageHandler?.({ type: 'verdict', itemId: 'i1', verdict: 'rejected' });
    panel.state.messageHandler?.({ type: 'undo', itemId: 'i1' });
    panel.state.messageHandler?.({ type: 'move', delta: -1 });
    panel.state.messageHandler?.({ type: 'jumpSeverity', severity: 'minor' });
    await flush();

    expect(panel.webview.postMessage).not.toHaveBeenCalled();
    expect(panel.state.htmlLog.length).toBe(htmlLogBefore);
  });

  it('on the triage screen itself, all four still take effect — the guard is scoped, not a kill switch', async () => {
    await openPanel();
    panel.state.messageHandler?.({ type: 'verdictReady' });
    await flush();
    panel.webview.postMessage.mockClear();

    panel.state.messageHandler?.({ type: 'verdict', itemId: 'i1', verdict: 'accepted' });
    await flush();
    panel.state.messageHandler?.({ type: 'undo', itemId: 'i1' });
    await flush();
    panel.state.messageHandler?.({ type: 'move', delta: 1 });
    await flush();
    panel.state.messageHandler?.({ type: 'jumpSeverity', severity: 'major' });
    await flush();

    const patches = panel.webview.postMessage.mock.calls
      .map((call) => call[0] as { type: string; regions?: Record<string, string> })
      .filter((message) => message.type === 'verdict:regions');
    expect(patches).toHaveLength(4);
    // undo really cleared i1's verdict, and the severity jump really landed
    // on i1 (the only major item, undecided again after the undo).
    expect(patches.at(-1)?.regions?.['flow-body']).toContain('0 of 2 triaged');
    expect(patches.at(-1)?.regions?.['flow-body']).toContain('Rate limit window is per instance');
  });

  it('refuses the palette path the same way: codeVerdict.acceptItem on the summary screen changes nothing', async () => {
    await openPanel();
    panel.state.messageHandler?.({ type: 'verdict', itemId: 'i1', verdict: 'accepted' });
    await flush();
    panel.state.messageHandler?.({ type: 'verdict', itemId: 'i2', verdict: 'rejected' });
    await flush();
    panel.state.messageHandler?.({ type: 'generateSummary' });
    await flush();
    expect(panel.state.htmlLog.at(-1)).toContain('1 accepted, 1 rejected, 0 skipped');

    const htmlLogBefore = panel.state.htmlLog.length;
    panel.webview.postMessage.mockClear();

    // `codeVerdict.acceptItem` has no screen condition of its own — it is a
    // palette entry, reachable however the reviewer got here.
    const { ChangesetReviewPanel } = await import('./changesetReview.js');
    const vscode = await import('vscode');
    vi.mocked(vscode.window.showInformationMessage).mockClear();
    const dispatched = ChangesetReviewPanel.handleCommand('codeVerdict.acceptItem');
    await flush();

    expect(dispatched).toBe(true);
    // The palette is never silent: the reviewer is told, once.
    expect(
      vi.mocked(vscode.window.showInformationMessage).mock.calls.filter((c) => c[0] === 'Verdict: this works on the triage screen only.'),
    ).toHaveLength(1);
    // Nothing is patched into the page, and nothing is dispatched at all.
    const posted = panel.webview.postMessage.mock.calls.map((call) => (call[0] as { type: string }).type);
    expect(posted.filter((type) => type === 'verdict:regions')).toEqual([]);
    expect(posted).toEqual([]);
    expect(panel.state.htmlLog.length).toBe(htmlLogBefore);

    // A harmless, unguarded message forces a fresh render off live state: if
    // the command's verdict had actually landed this would now read
    // "2 accepted, 0 rejected".
    panel.state.messageHandler?.({ type: 'dismissNotices' });
    await flush();
    expect(panel.state.htmlLog.at(-1)).toContain('1 accepted, 1 rejected, 0 skipped');
  });
});

describe('submit posts each member\'s shared prose once, never its own findings twice', () => {
  it('does not embed the whole-changeset summary into a member\'s own posted summary', async () => {
    // Both members' only finding is unanchored (not in the — empty — fake
    // diff), so each is routed through `composeSummaryBody`'s "outside the
    // diff" section rather than through an inline comment. That is exactly
    // the section a pre-baked, whole-review `summary` string used to
    // duplicate: once from the outer call across every member, once more
    // from the per-member call `buildChangesetSubmitPlans` makes.
    const review: Review = {
      repoId: 'changeset',
      crNumber: CHANGESET_ID,
      agentId: BUILTIN_AGENT_DESCRIPTOR.id,
      modelId: 'lm:acme/turbo',
      criteria: structuredClone(DEFAULT_CRITERIA),
      headSha: 'acme/repo!7:head|acme/repo!8:head',
      items: [
        {
          id: 'i1', anchored: false, file: 'docs/notes-7.md', line: 3, severity: 'minor', category: 'docs',
          confidence: 70, title: 'Member 7 unanchored finding', body: 'Body one.', code: 'note',
          repoId: 'acme/repo', crNumber: '7',
        },
        {
          id: 'i2', anchored: false, file: 'docs/notes-8.md', line: 4, severity: 'minor', category: 'docs',
          confidence: 65, title: 'Member 8 unanchored finding', body: 'Body two.', code: 'note',
          repoId: 'acme/repo', crNumber: '8',
        },
      ],
      verdicts: {
        i1: { verdict: 'accepted', applyFix: false },
        i2: { verdict: 'accepted', applyFix: false },
      },
      summary: '',
    };
    const seed: ChangesetDraft = {
      ...retainedFromRun({
        review,
        ranAt: '2026-09-12T10:00:00.000Z',
        agentId: BUILTIN_AGENT_DESCRIPTOR.id,
        agentLabel: 'Security Reviewer',
        modelId: 'lm:acme/turbo',
      }),
      summaryText: 'Shared human summary.',
    };

    await openPanel(seed);
    panel.state.messageHandler?.({ type: 'generateSummary' });
    await flush();
    // Overwrite the auto-generated text with a known constant — the seeded
    // `summaryText` above is what `generateSummary` replaces on the way to
    // the summary screen, not what `submit` reads.
    panel.state.messageHandler?.({ type: 'editSummary', text: 'Shared human summary.' });
    await flush();
    panel.state.messageHandler?.({ type: 'submit' });
    await flush();

    expect(world.submissions).toHaveLength(2);
    const member7 = world.submissions.find((s) => s.ref.number === '7');
    const member8 = world.submissions.find((s) => s.ref.number === '8');
    const summary7 = member7?.submission.summary ?? '';
    const summary8 = member8?.submission.summary ?? '';

    // The shared prose lands exactly once in each member's own summary.
    expect(summary7.match(/Shared human summary\./g)).toHaveLength(1);
    expect(summary8.match(/Shared human summary\./g)).toHaveLength(1);
    // So does that member's own finding — never doubled by an outer,
    // whole-changeset composition baked into the shared text beforehand.
    expect(summary7.match(/Member 7 unanchored finding/g)).toHaveLength(1);
    expect(summary8.match(/Member 8 unanchored finding/g)).toHaveLength(1);
    // And never the OTHER member's finding at all.
    expect(summary7).not.toContain('Member 8 unanchored finding');
    expect(summary8).not.toContain('Member 7 unanchored finding');
  });
});

describe('budget-exhausted resume (feature) mirrored for changesets: the failure card shows the true finding count, and "Use N partial findings" opens the durable partial record', () => {
  it('runError.partialCount reflects RunRecord.partialResult\'s real item count, never a hardcoded 0 (mirrors ReviewFlowPanel\'s own fix)', async () => {
    const runs = controllableRuns();
    await openPanel(undefined as unknown as ChangesetDraft, runs as unknown as ReviewRunManager);

    // `renderRunning`'s failure card only renders on the `'running'` screen (`reviewFlowHtml.ts`) —
    // the same `run()` transition `reviewFlow.test.ts`'s own equivalent test drives through `'run'`.
    panel.state.messageHandler?.({ type: 'run' });
    await flush();

    runs.settle({
      key: runKeyForChangeset(CHANGESET_ID),
      status: 'failed',
      lifecycle: 'failed',
      failure: { message: 'Budget exhausted.', requestId: 'r1', code: 'harness.budgetExhausted' },
      partialResult: {
        schemaVersion: '1',
        agentId: BUILTIN_AGENT_DESCRIPTOR.id,
        agentLabel: 'Default review',
        headSha: 'head-1',
        items: [
          { id: 'i0', file: 'src/a.ts', anchored: true, line: 1, severity: 'major', category: 'security', confidence: 90, title: 'Finding 0', body: 'Body', code: '', repoId: 'acme/repo', crNumber: '7' },
          { id: 'i1', file: 'src/a.ts', anchored: true, line: 2, severity: 'minor', category: 'style', confidence: 80, title: 'Finding 1', body: 'Body', code: '', repoId: 'acme/repo', crNumber: '7' },
        ],
        candidates: [],
      },
    });
    await flush();

    expect(panel.webview.html).toContain('2 findings arrived before it stopped.');
    expect(panel.webview.html).toContain('Use 2 partial findings');
  });

  it('usePartial reads the durable changeset partial record under changesetPartialDraftKeyFor, never the changeset\'s complete-review key — mirrors the same enterRetained(source) fix ReviewFlowPanel got', async () => {
    const runs = controllableRuns();
    const { workspaceState } = await openPanel(undefined as unknown as ChangesetDraft, runs as unknown as ReviewRunManager);

    const partialReview: Review = {
      repoId: 'changeset',
      crNumber: CHANGESET_ID,
      agentId: BUILTIN_AGENT_DESCRIPTOR.id,
      modelId: 'lm:acme/turbo',
      criteria: structuredClone(DEFAULT_CRITERIA),
      headSha: 'acme/repo!7:head|acme/repo!8:head',
      items: [
        { id: 'partial-1', file: 'src/a.ts', anchored: true, line: 1, severity: 'major', category: 'security', confidence: 90, title: 'The true partial finding from the failed run', body: 'Body', code: '', repoId: 'acme/repo', crNumber: '7' },
      ],
      verdicts: {},
      summary: '',
    };
    const partialSeed = retainedFromRun({
      review: partialReview,
      ranAt: '2026-09-01T10:14:00.000Z',
      agentId: BUILTIN_AGENT_DESCRIPTOR.id,
      agentLabel: 'Default review',
      modelId: 'lm:acme/turbo',
      completeness: 'partial',
      limitations: [{ code: 'harness.budgetExhausted', message: 'Budget exhausted.' }],
    });
    await workspaceState.update(changesetPartialDraftKeyFor(CHANGESET_ID), partialSeed);

    panel.state.messageHandler?.({ type: 'run' });
    await flush();

    runs.settle({
      key: runKeyForChangeset(CHANGESET_ID),
      status: 'failed',
      lifecycle: 'failed',
      failure: { message: 'Budget exhausted.', requestId: 'r1', code: 'harness.budgetExhausted' },
      partialResult: { schemaVersion: '1', agentId: BUILTIN_AGENT_DESCRIPTOR.id, agentLabel: 'Default review', headSha: 'head-1', items: partialReview.items, candidates: [] },
    });
    await flush();

    panel.state.messageHandler?.({ type: 'usePartial' });
    await flush();

    expect(panel.webview.html).toContain('The true partial finding from the failed run');
  });
});

describe('linked items switched off on the changeset Run screen reach the run as removed numbers (review-context-controls)', () => {
  async function runAfter(switchedOff: readonly string[]) {
    world.crs = [
      { ...changeRequest('7', 'Add per-tenant rate limiting'), description: 'Part-of: #11\nPart-of: #12' },
      { ...changeRequest('8', 'Enforce the limit at the gateway'), description: 'Part-of: #21' },
    ];
    const runs = controllableRuns();
    runs.trigger.mockReturnValue({ key: runKeyForChangeset(CHANGESET_ID), status: 'queued', lifecycle: 'queued' });
    await openPanel(undefined as unknown as ChangesetDraft, runs as unknown as ReviewRunManager);
    for (const itemId of switchedOff) await panel.state.messageHandler?.({ type: 'toggleAutoContextItem', itemId });
    await panel.state.messageHandler?.({ type: 'run' });
    await flush();
    expect(runs.trigger).toHaveBeenCalled();
    return (runs.trigger.mock.calls[0]?.[0] as { target: { members: Array<{ ref: { number: string }; context?: { linkedItems: Array<{ number: string }> }; removedLinkedItemNumbers?: string[] }> } }).target.members;
  }

  it('an item off on one member is recorded on that member only', async () => {
    const members = await runAfter(['auto:acme/repo!7:linked:0:11']);
    expect(members.find((member) => member.ref.number === '7')?.removedLinkedItemNumbers).toEqual(['11']);
    expect(members.find((member) => member.ref.number === '7')?.context?.linkedItems.map((item) => item.number)).toEqual(['12']);
    expect(members.find((member) => member.ref.number === '8')?.removedLinkedItemNumbers ?? []).toEqual([]);
  });

  it('every item off for a member, so it sends no context: its removed numbers are still recorded', async () => {
    const members = await runAfter(['auto:acme/repo!8:title', 'auto:acme/repo!8:description', 'auto:acme/repo!8:linked:0:21']);
    const eight = members.find((member) => member.ref.number === '8');
    expect(eight?.context).toBeUndefined();
    expect(eight?.removedLinkedItemNumbers).toEqual(['21']);
  });
});

describe('changeset-panel-no-live-controls / changeset-missing-live-counts-line: the running changeset screen gets the same live surfaces the single-CR flow has', () => {
  it('shows pause/cancel controls for a running changeset review, not only while it is still queued', async () => {
    const runs = controllableRuns();
    await openPanel(undefined as unknown as ChangesetDraft, runs as unknown as ReviewRunManager);

    panel.state.messageHandler?.({ type: 'run' });
    await flush();

    runs.settle({
      key: runKeyForChangeset(CHANGESET_ID),
      status: 'running',
      lifecycle: 'investigating',
      projection: {
        runId: 'r1', lineageId: 'l1', attempt: 1, lifecycle: 'investigating', completeness: 'none',
        phase: 'investigating', elapsedMs: 1_000, progressMode: 'indeterminate', attention: 'none', limitations: [],
      },
    } as unknown as Partial<RunRecord>);
    await flush();

    // `id="pause-run"` only ever comes from `runControlsRow` (the queued screen's own cancel button
    // has no pause counterpart) — its presence here proves `FlowViewState.runControls` reached the
    // renderer.
    expect(panel.webview.html).toContain('id="pause-run"');
    expect(panel.webview.html).toContain('id="cancel-run"');
  });

  it('shows the live findings/model-turns line once a checkpoint has landed, mirroring ReviewFlowPanel\'s own fix for the identical incident', async () => {
    const runs = controllableRuns();
    await openPanel(undefined as unknown as ChangesetDraft, runs as unknown as ReviewRunManager);

    panel.state.messageHandler?.({ type: 'run' });
    await flush();

    runs.settle({
      key: runKeyForChangeset(CHANGESET_ID),
      status: 'running',
      lifecycle: 'verifying',
      projection: {
        runId: 'r1', lineageId: 'l1', attempt: 1, lifecycle: 'verifying', completeness: 'none',
        phase: 'verifying', elapsedMs: 1_000, progressMode: 'indeterminate', attention: 'none', limitations: [],
      },
      checkpoint: {
        candidates: [
          { candidateId: 'c1', state: 'accepted', repairs: 0, reasons: [] },
          { candidateId: 'c2', state: 'unresolved', repairs: 0, reasons: [] },
        ],
        budget: { modelTurnsUsed: 5, toolCallsUsed: 0, evidenceBytesUsed: 0, elapsedMs: 0, highRiskReserveUsed: 0, verificationReserveUsed: 0 },
        activityLog: { runId: 'r1', lineageId: 'l1', attempt: 1, events: [] },
      },
    } as unknown as Partial<RunRecord>);
    await flush();

    // Only the one accepted candidate counts — the unresolved one does not.
    expect(panel.webview.html).toContain('1 finding so far');
    expect(panel.webview.html).toContain('5 model turns used');
  });
});

// ---- C68 — every click answers at once, and a load error shows in place ----------

describe('click feedback on the changeset review (C68)', () => {
  /** What the page would be told, in order, with the document at the moment of each done. */
  function record(): { events: string[]; htmlAtDone: string[] } {
    const events: string[] = [];
    const htmlAtDone: string[] = [];
    panel.webview.postMessage.mockImplementation((m: Record<string, unknown>) => {
      if (m.type === 'verdict:stage') events.push(`stage:${String(m.stage)}`);
      if (m.type === 'verdict:done') {
        events.push(m.ok === true ? 'done' : 'done:failed');
        htmlAtDone.push(panel.webview.html);
      }
      return Promise.resolve(true);
    });
    return { events, htmlAtDone };
  }

  const send = (message: Record<string, unknown>): Promise<void> =>
    panel.state.messageHandler?.(message) as Promise<void>;

  afterEach(() => {
    panel.webview.postMessage.mockReset();
  });

  /** A changeset run that the manager accepts: the panel then shows its Running screen. */
  function runsThatStart() {
    const runs = controllableRuns();
    runs.trigger.mockReturnValue({ key: runKeyForChangeset(CHANGESET_ID), status: 'queued', lifecycle: 'queued' });
    return runs;
  }

  it('reanchor from a page painted before an update starts no run and just repaints', async () => {
    const runs = runsThatStart();
    const opened = await openPanel(undefined as unknown as ChangesetDraft, runs as unknown as ReviewRunManager);
    runs.trigger.mockClear();
    opened.podStore.upsert.mockClear();
    const log = record();

    await send({ type: 'reanchor', clickId: 'c9' });

    expect(runs.trigger).not.toHaveBeenCalled();
    expect(opened.podStore.upsert).not.toHaveBeenCalled();
    expect(panel.webview.html).not.toContain('data-flow-screen="running"');
    expect(log.events).not.toContain('stage:Preparing the review…');
    expect(log.events.at(-1)).toBe('done');
  });

  it.each(['run', 'rerun', 'retryRun'])(
    '%s: the stage is posted before the held reply lands, and done only once the Running screen shows',
    async (type) => {
      const runs = runsThatStart();
      const opened = await openPanel(undefined as unknown as ChangesetDraft, runs as unknown as ReviewRunManager);
      const log = record();
      let releaseUpsert!: () => void;
      opened.podStore.upsert.mockImplementationOnce(() => new Promise<void>((resolve) => { releaseUpsert = resolve; }));

      const dispatched = send({ type, clickId: 'c1' });
      await vi.waitFor(() => expect(releaseUpsert).toBeTypeOf('function'));
      expect(log.events).toEqual(['stage:Preparing the review…']);
      releaseUpsert();
      await dispatched;
      expect(log.events).toEqual(['stage:Preparing the review…', 'done']);
      expect(log.htmlAtDone[0]).toContain('data-flow-screen="running"');
    },
  );

  /** Both members' findings accepted and the summary screen showing, with the platform's reply held. */
  async function onSummary() {
    await openPanel();
    send({ type: 'verdict', itemId: 'i1', verdict: 'accepted', applyFix: false });
    await flush();
    send({ type: 'verdict', itemId: 'i2', verdict: 'accepted', applyFix: false });
    await flush();
    send({ type: 'generateSummary' });
    await flush();
    expect(panel.webview.html).toContain('data-flow-screen="summary"');
  }

  it.each(['submit', 'retrySubmit'])(
    '%s: the stage comes first, and — with no Submitting screen to switch to — done comes when the posting ends',
    async (type) => {
      await onSummary();
      const log = record();
      let releasePost!: () => void;
      world.submitGate = new Promise<void>((resolve) => { releasePost = resolve; });

      const dispatched = send({ type, clickId: 'c2' });
      await vi.waitFor(() => expect(world.submissions.length).toBeGreaterThan(0));
      expect(log.events).toEqual(['stage:Saving your decisions…']);
      releasePost();
      await dispatched;
      expect(log.events).toEqual(['stage:Saving your decisions…', 'done']);
    },
  );

  it('a palette command on the open changeset review (Run review) shows the stage line like a click: host-made id, stage first, done when the Running screen shows', async () => {
    const runs = runsThatStart();
    const opened = await openPanel(undefined as unknown as ChangesetDraft, runs as unknown as ReviewRunManager);
    const log = record();
    const stages: Array<Record<string, unknown>> = [];
    const inner = panel.webview.postMessage.getMockImplementation()!;
    panel.webview.postMessage.mockImplementation((m: Record<string, unknown>) => {
      if (m.type === 'verdict:stage') stages.push(m);
      return inner(m);
    });
    let releaseUpsert!: () => void;
    opened.podStore.upsert.mockImplementationOnce(() => new Promise<void>((resolve) => { releaseUpsert = resolve; }));
    const { ChangesetReviewPanel } = await import('./changesetReview.js');

    expect(ChangesetReviewPanel.handleCommand('codeVerdict.runReview')).toBe(true);
    await vi.waitFor(() => expect(releaseUpsert).toBeTypeOf('function'));
    expect(log.events).toEqual(['stage:Preparing the review…']);
    expect(stages.every((m) => String(m.clickId).startsWith('h:'))).toBe(true);

    releaseUpsert();
    await vi.waitFor(() => expect(log.events.at(-1)).toBe('done'));
    expect(log.htmlAtDone[0]).toContain('data-flow-screen="running"');
  });

  it('openWeb: done waits for openExternal, and a page that could not open is said so on the stage line (C70)', async () => {
    await openPanel();
    const { env } = await import('vscode');
    let settle!: (opened: boolean) => void;
    vi.mocked(env.openExternal).mockImplementationOnce(() => new Promise<boolean>((resolve) => { settle = resolve; }));
    const sent: Array<Record<string, unknown>> = [];
    panel.webview.postMessage.mockImplementation((m: Record<string, unknown>) => {
      if (m.type === 'verdict:done') sent.push(m);
      return Promise.resolve(true);
    });

    const dispatched = send({ type: 'openWeb', url: 'https://github.example/acme/repo/pull/1', clickId: 'c20' });
    await vi.waitFor(() => expect(settle).toBeTypeOf('function'));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(sent).toEqual([]);

    settle(false);
    await dispatched;
    expect(sent).toEqual([{ type: 'verdict:done', clickId: 'c20', ok: false, error: 'Could not open the page' }]);
  });

  it('openWeb on another host never reaches VS Code and ends with the error on the stage line (C70)', async () => {
    await openPanel();
    const { env } = await import('vscode');
    vi.mocked(env.openExternal).mockClear();
    const sent: Array<Record<string, unknown>> = [];
    panel.webview.postMessage.mockImplementation((m: Record<string, unknown>) => {
      if (m.type === 'verdict:done') sent.push(m);
      return Promise.resolve(true);
    });

    await send({ type: 'openWeb', url: 'https://github.example.evil.example/acme/repo/pull/1', clickId: 'c22' });
    expect(env.openExternal).not.toHaveBeenCalled();
    expect(sent).toEqual([{ type: 'verdict:done', clickId: 'c22', ok: false, error: 'Could not open the page' }]);
  });

  it('openWeb that opens is done with ok (C70)', async () => {
    await openPanel();
    const { env } = await import('vscode');
    vi.mocked(env.openExternal).mockImplementationOnce(() => Promise.resolve(true));
    const sent: Array<Record<string, unknown>> = [];
    panel.webview.postMessage.mockImplementation((m: Record<string, unknown>) => {
      if (m.type === 'verdict:done') sent.push(m);
      return Promise.resolve(true);
    });

    await send({ type: 'openWeb', url: 'https://github.example/acme/repo/pull/1', clickId: 'c21' });
    expect(sent).toEqual([{ type: 'verdict:done', clickId: 'c21', ok: true }]);
  });

  it('a load error shows in place with the error panel and Retry: no pop-up, no jump to the dashboard', async () => {
    world.connectionError = new Error('The platform could not be reached');
    const openDashboard = vi.fn();
    await openPanel(undefined as unknown as ChangesetDraft, fakeRuns(), openDashboard);

    const vscode = await import('vscode');
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
    expect(openDashboard).not.toHaveBeenCalled();
    expect(panel.webview.html).toContain('The platform could not be reached');
    expect(panel.webview.html).toContain('id="retry-load"');
    expect(panel.webview.html).toContain('Could not load this review');
  });

  it('Retry after a load error loads again, and its click is answered once the screen has loaded', async () => {
    world.connectionError = new Error('The platform could not be reached');
    await openPanel(undefined as unknown as ChangesetDraft);
    expect(panel.webview.html).toContain('id="retry-load"');
    const log = record();

    world.connectionError = undefined;
    await send({ type: 'retryLoad', clickId: 'c3' });
    expect(log.events).toEqual(['stage:Loading the diff…', 'done']);
    expect(panel.webview.html).not.toContain('id="retry-load"');
    // The retained review the draft holds is what it opens on.
    expect(panel.webview.html).toContain('data-flow-screen="triage"');
  });

  it('a handler that fails is caught: the pop-up shows, the screen repaints, and the click is still answered', async () => {
    const opened = await openPanel(undefined as unknown as ChangesetDraft);
    const log = record();
    opened.podStore.upsert.mockImplementationOnce(() => Promise.reject(new Error('could not save')));

    await send({ type: 'run', clickId: 'c4' });

    const vscode = await import('vscode');
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(expect.stringContaining('could not save'));
    expect(log.events).toEqual(['stage:Preparing the review…', 'done']);
  });

  it('the palette path cannot leave a rejection nobody catches', async () => {
    const opened = await openPanel(retainedChangesetRecord());
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown): void => { rejections.push(reason); };
    process.on('unhandledRejection', onRejection);
    try {
      opened.podStore.upsert.mockImplementationOnce(() => Promise.reject(new Error('could not save')));
      const { ChangesetReviewPanel } = await import('./changesetReview.js');
      // `lowerBar` saves the pod before it repaints; the palette dispatches with `void`.
      panel.state.messageHandler?.({ type: 'lowerBar' });
      expect(ChangesetReviewPanel.isCommandTargetActive()).toBe(true);
      await flush();
      await flush();
    } finally {
      process.off('unhandledRejection', onRejection);
    }
    expect(rejections).toEqual([]);
  });
});

describe('the combined review header is not one change request (C70)', () => {
  const send = (message: Record<string, unknown>): Promise<void> =>
    panel.state.messageHandler?.(message) as Promise<void>;
  const doc = (): Document => new JSDOM(panel.webview.html, { virtualConsole: new VirtualConsole() }).window.document;
  const headerLinks = (selector: string): number => doc().querySelectorAll(`${selector} a.web-link`).length;

  it('the triage header has no site link while each finding label links its member', async () => {
    await openPanel();
    expect(panel.webview.html).toContain('data-flow-screen="triage"');
    expect(headerLinks('.tri-meta')).toBe(0);
    const owners = [...doc().querySelectorAll('.detail-meta a.web-link')].map((a) => a.getAttribute('href'));
    expect(owners.length).toBeGreaterThan(0);
    expect(owners.every((href) => href?.startsWith('https://github.example/acme/repo/pull/'))).toBe(true);
  });

  it('the run step header has no site link', async () => {
    await openPanel();
    await send({ type: 'newRun' });
    await flush();
    expect(panel.webview.html).toContain('data-flow-screen="agent"');
    expect(headerLinks('.subline')).toBe(0);
  });

  it('the summary header has no site link', async () => {
    await openPanel();
    await send({ type: 'verdict', itemId: 'i1', verdict: 'accepted', applyFix: false });
    await send({ type: 'verdict', itemId: 'i2', verdict: 'accepted', applyFix: false });
    await send({ type: 'generateSummary' });
    await flush();
    expect(panel.webview.html).toContain('data-flow-screen="summary"');
    expect(headerLinks('.subline')).toBe(0);
  });
});

// ---- #70: each member draws the revision that was reviewed ---------------------
//
// The composite head on the retained review says which head each member was read
// at. The forge is still asked for its current diff, for staleness and for where
// a comment lands; what the screen draws and sums comes from the reviewed diffs.

const UNAVAILABLE_LINE = "The reviewed version of this change isn't available on this computer, so its diff can't be shown.";

/** Member 8 was force-pushed: the forge now says head `bbbb` with other lines, while the review read it at `head`. */
function forcePushMemberEight(): void {
  world.forgeDiffs['8'] = {
    ref: { repoId: 'acme/repo', number: '8' },
    baseSha: 'base-b',
    headSha: 'bbbb',
    files: [{ oldPath: 'src/gateway.ts', newPath: 'src/gateway.ts', diff: '@@ -1 +1,2 @@\n+const FORGE_ONLY = 1;\n+retry()' }],
    anchorRefs: { commitId: 'bbbb' },
  };
  reviewedByMember.set('7@head', {
    state: 'ready',
    baseSha: 'base-a',
    headSha: 'head',
    files: [{ oldPath: 'src/limits.ts', newPath: 'src/limits.ts', diff: '@@ -1 +1,3 @@\n+const first = 1;\n+const second = 2;\n+const w = 1;' }],
  });
  reviewedByMember.set('8@head', {
    state: 'ready',
    baseSha: 'base-b',
    headSha: 'head',
    files: [{ oldPath: 'src/gateway.ts', newPath: 'src/gateway.ts', diff: '@@ -1 +1,2 @@\n+retry()\n+const REVIEWED_GATEWAY = 1;' }],
  });
}

async function showMemberEightDiff(): Promise<void> {
  panel.state.messageHandler?.({ type: 'select', itemId: 'i2' });
  await flush();
  panel.state.messageHandler?.({ type: 'setMode', mode: 'diff' });
  await flush();
}

/** The summary screen is where the header's file count and line totals are drawn. */
async function toSummary(): Promise<void> {
  for (const itemId of ['i1', 'i2']) {
    panel.state.messageHandler?.({ type: 'verdict', itemId, verdict: 'accepted' });
    await flush();
  }
  panel.state.messageHandler?.({ type: 'generateSummary' });
  await flush();
}

describe('the changeset review screen draws each member at the head it was reviewed at', () => {
  it('with one member force-pushed, drawing and summed stats come from the reviewed diffs, and that member is still flagged stale', async () => {
    forcePushMemberEight();
    await openPanel();
    await showMemberEightDiff();

    expect(reviewedDiffs.mock.calls.map(([request]) => `${request.ref.number}@${request.headSha}`).sort()).toEqual(['7@head', '8@head']);
    const html = panel.webview.html;
    expect(html).toContain('<span class="diff-text">const REVIEWED_GATEWAY = 1;</span>');
    expect(html).not.toContain('FORGE_ONLY');
    // Staleness stays the forge's question: member 8's head moved.
    expect(html).toContain('New commits on');
    // The summed header is on the summary screen: two files and +5 across the
    // members as reviewed, where the forge would say one file and +2.
    await toSummary();
    expect(panel.webview.html).toContain('2 files, +5 −0');
    expect(panel.webview.html).not.toContain('FORGE_ONLY');
  });

  it('when one member’s reviewed revision cannot be read it shows no counts, says so once, and never draws that member from the forge', async () => {
    forcePushMemberEight();
    reviewedByMember.set('8@head', { state: 'unavailable', reason: 'The commit is not in the local store.' });
    await openPanel();
    await showMemberEightDiff();

    const html = panel.webview.html;
    expect(html.split(UNAVAILABLE_LINE).length - 1).toBe(1);
    expect(html).toContain('data-reviewed-diff="unavailable"');
    expect(html).not.toContain('FORGE_ONLY');
    expect(html).not.toContain('<div class="diff-line');
    expect(html).toContain('Gateway retries without jitter');
    // No summed total with one member unreadable: a partial sum would be a wrong claim.
    await toSummary();
    expect(panel.webview.html.split(UNAVAILABLE_LINE).length - 1).toBe(1);
    expect(panel.webview.html).not.toMatch(/\d+ files?, \+\d+/);
  });

  it('reads nothing from the forge for drawing: its diff is fetched once per member, at open, and never again for a verdict', async () => {
    forcePushMemberEight();
    await openPanel();
    const callsBefore = { ...world.calls };
    const reviewedBefore = reviewedDiffs.mock.calls.length;

    panel.state.messageHandler?.({ type: 'verdict', itemId: 'i1', verdict: 'accepted' });
    await flush();

    expect(world.calls).toEqual(callsBefore);
    expect(reviewedDiffs.mock.calls.length).toBe(reviewedBefore);
  });
});

describe('C74: the changeset size meter counts what a run sends at start', () => {
  it('large member diffs with short descriptions read small: the diffs are not in what is counted', async () => {
    world.modelTokens = 100_000;
    world.crs = [
      { ...changeRequest('7', 'Add per-tenant rate limiting'), description: 'Short note for seven.' },
      { ...changeRequest('8', 'Enforce the limit at the gateway'), description: 'Short note for eight.' },
    ];
    for (const number of ['7', '8']) {
      world.forgeDiffs[number] = {
        ref: { repoId: 'acme/repo', number },
        headSha: 'head',
        files: [{ oldPath: 'src/big.ts', newPath: 'src/big.ts', diff: `@@ -1 +1 @@\n${'+BIGDIFFLINE\n'.repeat(1_500)}` }],
        anchorRefs: undefined,
      } as unknown as ChangeRequestDiff;
    }
    const counted: string[] = [];
    world.countPromptTokens.mockImplementation(async (_modelId: string, prompt: string) => {
      counted.push(prompt);
      return Math.ceil(prompt.length / 4);
    });
    await openPanel(undefined as unknown as ChangesetDraft);
    await panel.state.messageHandler?.({ type: 'newRun' });
    await vi.waitFor(() => expect(counted.length).toBeGreaterThan(0), { timeout: 3_000 });
    const sent = counted.at(-1)!;
    expect(sent).not.toContain('BIGDIFFLINE');
    expect(sent).toContain('Short note for seven.');
    expect(sent).toContain('Short note for eight.');
    expect(sent.length).toBeLessThan(60_000);
  });
});

describe('C74: the changeset "shortened copy" hint reports what the run did, not a guess from the context budgets', () => {
  const LONG = 'a long description. '.repeat(400);
  const CHIP = 'agent saw a shortened copy';

  async function openWith(contextSent: ChangesetDraft['contextSent'], description: string, descriptionOf8?: string): Promise<void> {
    world.crs = [
      { ...changeRequest('7', 'Add per-tenant rate limiting'), description },
      { ...changeRequest('8', 'Enforce the limit at the gateway'), ...(descriptionOf8 !== undefined ? { description: descriptionOf8 } : {}) },
    ];
    await openPanel({ ...retainedChangesetRecord(), ...(contextSent ? { contextSent } : {}) });
    expect(panel.webview.html).toContain('What these changes are for');
  }

  it('a description over 4,000 characters that the run sent whole shows no chip', async () => {
    await openWith([{ memberId: 'acme/repo!7', detailsState: 'complete', descriptionCut: false }], LONG);
    expect(panel.webview.html).not.toContain(CHIP);
  });

  it('a run that cut a member\'s description shows the chip', async () => {
    await openWith([
      { memberId: 'acme/repo!7', detailsState: 'complete', descriptionCut: false },
      { memberId: 'acme/repo!8', detailsState: 'truncated', descriptionCut: true },
    ], 'short', 'The gateway rejects calls over the limit.');
    expect(panel.webview.html).toContain(CHIP);
  });

  it('a cut recorded for a member with no description shows no chip: the run could not fetch its details, and nothing was cut', async () => {
    await openWith([
      { memberId: 'acme/repo!7', detailsState: 'complete', descriptionCut: false },
      { memberId: 'acme/repo!8', detailsState: 'truncated', descriptionCut: true },
    ], 'short');
    expect(panel.webview.html).not.toContain(CHIP);
  });

  it('a run saved before the record existed shows no chip, never a guess from the budgets', async () => {
    await openWith(undefined, LONG);
    expect(panel.webview.html).not.toContain(CHIP);
  });
});
