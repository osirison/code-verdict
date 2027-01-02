/**
 * The review-flow panel's navigation race guards and draft persistence: run
 * preparation cannot land on a newer target, while coalesced writes retain
 * result fields and cannot overwrite a newer run's review (design D9).
 *
 * Everything here drives the real panel through its message handler against an
 * in-memory `KeyValueStore`, the way the reviewer does — the writer is never
 * poked directly.
 */
import { JSDOM, VirtualConsole } from 'jsdom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppStore } from '../app/appStore';
import { DEMO_POD_ID } from '../app/demoPod';
import { BUILTIN_AGENT_DESCRIPTOR } from '../app/agents';
import { COMMANDS } from '../commands';
import { DRAFT_WRITE_WINDOW_MS } from '../app/draftWriter';
import {
  draftKeyFor,
  partialDraftKeyFor,
  retainedFromRun,
  runKeyForCr,
  type SessionDraft,
} from '../app/retainedReview';
import { deriveRunControls, type ReviewRunManager, type RunControls, type RunRecord } from '../app/reviewRunManager';
import type { KeyValueStore } from '../app/storage';
import { DEFAULT_CRITERIA } from '../domain/criteria';
import type { Review } from '../domain/types';
import type { ScmProvider } from '../platform/provider';
import { clearProviders, registerProvider } from '../platform/registry';
import type { ChangeRequestDiff, ChangeRequestRef, ReviewCommentDraft, ReviewSubmission, SubmitResult, WorkItem } from '../platform/types';
import { GITHUB_VOCABULARY } from '../testing/specFixtures';
import type { ReviewedDiff, ReviewedDiffReader } from '../app/reviewedDiff';
import type { ReviewFlowDeps } from './reviewFlow';
import { VerdictSidebarProvider, VerdictStatusBar } from './sidebar';

// ---- vscode and module mocks ---------------------------------------------------

const handlers = vi.hoisted(() => ({
  message: undefined as ((message: unknown) => unknown) | undefined,
  dispose: undefined as (() => void) | undefined,
  viewState: undefined as ((event: { webviewPanel: { active: boolean; visible: boolean } }) => void) | undefined,
  windowState: undefined as ((state: { focused: boolean }) => void) | undefined,
}));

/** `VerdictStatusBar`'s segments, in creation order (verdict, agent, keys, …) — see statusBar.test.ts's own `segments()`. */
const statusBarItems = vi.hoisted(() => [] as Array<Record<string, unknown>>);

/** Hoisted so tests can read what was published to `setContext` — the triage keys' arming condition. */
const executeCommand = vi.hoisted(() => vi.fn((..._args: unknown[]) => Promise.resolve(undefined)));

const panel = vi.hoisted(() => ({
  title: '',
  active: true,
  reveal: vi.fn(),
  webview: {
    html: '',
    postMessage: vi.fn(),
    onDidReceiveMessage: (handler: (message: unknown) => unknown) => {
      handlers.message = handler;
      return { dispose: vi.fn() };
    },
  },
  onDidChangeViewState: (handler: (event: { webviewPanel: { active: boolean; visible: boolean } }) => void) => {
    handlers.viewState = handler;
    return { dispose: vi.fn() };
  },
  onDidDispose: (handler: () => void) => {
    handlers.dispose = handler;
    return { dispose: vi.fn() };
  },
}));

vi.mock('vscode', () => ({
  ViewColumn: { One: 1, Beside: -2 },
  TextEditorRevealType: { InCenterIfOutsideViewport: 2 },
  StatusBarAlignment: { Left: 1 },
  window: {
    createWebviewPanel: () => panel,
    showInformationMessage: vi.fn(() => Promise.resolve(undefined)),
    showWarningMessage: vi.fn(() => Promise.resolve(undefined)),
    showErrorMessage: vi.fn(() => Promise.resolve(undefined)),
    onDidChangeWindowState: (handler: (state: { focused: boolean }) => void) => {
      handlers.windowState = handler;
      return { dispose: vi.fn() };
    },
    // Only the gap-3 propagation test (task 10.1) builds a real
    // `VerdictStatusBar` — every other test here never touches this.
    createStatusBarItem: vi.fn((_alignment: number, priority: number) => {
      const item = {
        priority,
        text: '',
        tooltip: '',
        command: '',
        visible: false,
        show(): void {
          item.visible = true;
        },
        hide(): void {
          item.visible = false;
        },
        dispose: vi.fn(),
      };
      statusBarItems.push(item as unknown as Record<string, unknown>);
      return item;
    }),
  },
  workspace: {
    getConfiguration: () => ({ get: (_key: string, fallback?: unknown) => fallback }),
    workspaceFolders: [],
    onDidChangeConfiguration: () => ({ dispose: vi.fn() }),
  },
  commands: { executeCommand },
  env: {
    clipboard: { writeText: vi.fn(() => Promise.resolve(undefined)) },
    openExternal: vi.fn(),
  },
  // `joinPath` backs the sidebar's codicon asset lookup (sidebar.ts's
  // `codicons()`), evaluated unconditionally even when nothing reads it.
  Uri: { parse: () => ({}), joinPath: (...segments: unknown[]) => segments },
}));

vi.mock('./agentRefresh', () => ({
  loadAgentSelection: (...args: unknown[]) => world.loadAgentSelection(...args),
  // The callback is kept rather than dropped: it is the only way into
  // `refreshAgents`, which is what a saved agent file, a changed Copilot model
  // list or a toggled `codeVerdict.showDemoAgent` actually reaches.
  watchAgentSources: (onChange: () => void) => {
    world.agentSourcesChanged = onChange;
    return [];
  },
}));

vi.mock('../app/lmAgent', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, discoverModels: world.discoverModels, countPromptTokens: world.countPromptTokens };
});

vi.mock('./contextAttachmentPicker', () => ({
  attachmentFileTarget: vi.fn(),
  attachmentRange: vi.fn(),
  findReferenceFile: world.findReferenceFile,
  modelVisibleWorkspaceRoots: vi.fn(() => []),
  pickContextAttachment: vi.fn(),
}));

vi.mock('../app/attachments', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, resolveAttachment: world.resolveAttachment };
});

vi.mock('./inDiffEditor', () => ({
  InDiffEditor: class {
    constructor(private readonly locate?: (anchor: unknown) => Promise<unknown>) {}
    show(target?: { item: unknown }): Promise<boolean> {
      // The real editor asks its locator for the flagged item; the flow's locator is the thing under test.
      if (target) void this.locate?.(target.item);
      return Promise.resolve(false);
    }
    /** Same contract as the real one: only the thread on screen maps to its finding. */
    itemIdForThread(thread: unknown): string | undefined {
      return thread !== undefined && thread === world.shownThread?.thread ? world.shownThread.itemId : undefined;
    }
    dispose(): void {}
  },
  locateInWorkspace: () => Promise.resolve(undefined),
}));

// The locator the flow builds for the editor: what it asks of the flow (which head, which path) is
// recorded, and nothing here touches an editor.
vi.mock('./reviewedRevisionDocument', () => ({
  reviewedRevisions: {},
  reviewedRevisionLocator: (
    _documents: unknown,
    head: () => { repoId: string; headSha: string } | undefined,
    read: (headSha: string, path: string) => Promise<string | undefined>,
    providerPath: (path: string) => string = (path) => path,
  ) => async (anchor: { file: string }) => {
    const at = head();
    const path = providerPath(anchor.file);
    const text = at ? await read(at.headSha, path) : undefined;
    world.headFileAsked.push({ repoId: at?.repoId, headSha: at?.headSha, path, text });
    return undefined;
  },
}));

const world = vi.hoisted(() => ({
  /** The comment thread the in-diff editor is showing, and the finding it shows. */
  shownThread: undefined as { thread: object; itemId: string } | undefined,
  submitReview: undefined as ((submission: { comments: Array<{ key: string }>; requestChanges: boolean }) => Promise<unknown>) | undefined,
  submitCalls: [] as Array<{ storedAtCall: unknown }>,
  approve: undefined as ((ref: ChangeRequestRef) => Promise<void>) | undefined,
  diffGate: undefined as Promise<void> | undefined,
  workspaceState: undefined as (KeyValueStore & { updates: number }) | undefined,
  /** Every platform call, so triage actions can be asserted to make none. */
  calls: { changeRequests: 0, diffs: 0, workItems: 0, submits: 0 },
  changeRequests: [] as ReturnType<typeof changeRequest>[],
  workItems: [] as WorkItem[],
  /** What the forge says the diff is right now, when a test needs it to differ from `DIFF` (a force-push, a patch-less file). */
  forgeDiff: undefined as ((ref: ChangeRequestRef) => ChangeRequestDiff) | undefined,
  /** Every file the in-editor view asked the reviewed revision for: at which head, which path, and the text it got. */
  headFileAsked: [] as Array<{ repoId?: string; headSha?: string; path: string; text?: string }>,
  agentSourcesChanged: undefined as (() => void) | undefined,
  loadAgentSelection: vi.fn(),
  discoverModels: vi.fn(),
  countPromptTokens: vi.fn(),
  findReferenceFile: vi.fn(),
  resolveAttachment: vi.fn(),
}));

vi.mock('../app/connections', () => ({
  connectionForPod: () =>
    Promise.resolve({
      // Counted, so a triage action can be asserted to issue none; the
      // bodies are main's, which serve per-ref diffs and a settable CR list.
      listOpenChangeRequests: () => {
        world.calls.changeRequests += 1;
        return Promise.resolve([...world.changeRequests]);
      },
      getChangeRequestDiff: (ref: ChangeRequestRef) => {
        world.calls.diffs += 1;
        // A test that wants the diff reply held sets a gate; with none the
        // reply is as immediate as it always was.
        const reply = () => world.forgeDiff?.(ref) ?? diffFor(ref);
        return world.diffGate ? world.diffGate.then(reply) : Promise.resolve(reply());
      },
      listWorkItems: (repoIds: readonly string[]) => {
        world.calls.workItems += 1;
        return Promise.resolve(world.workItems.filter((item) => repoIds.includes(item.repoId)));
      },
      // Only the gap-3 propagation test (task 10.1) builds a real `AppStore`
      // for the sidebar to read through — `fetchPodData` calls this too.
      listCiRuns: () => Promise.resolve([]),
      approve: (ref: ChangeRequestRef) => (world.approve ?? (() => Promise.resolve(undefined)))(ref),
      submitReview: (_ref: unknown, submission: { comments: Array<{ key: string }>; requestChanges: boolean }) => {
        world.calls.submits += 1;
        // Snapshot what is on disk at the moment the platform is called — the
        // flush-before-submit assertions read it back.
        world.submitCalls.push({ storedAtCall: world.workspaceState?.get(draftKeyFor(REF)) });
        return (world.submitReview ?? defaultSubmitReview)(submission);
      },
    }),
}));

function defaultSubmitReview(submission: { comments: Array<{ key: string }>; requestChanges: boolean }): Promise<SubmitResult> {
  return Promise.resolve({
    comments: submission.comments.map((draft) => ({ key: draft.key, ok: true, threadId: `t-${draft.key}` })),
    summaryPosted: true,
    requestChangesApplied: submission.requestChanges,
    postedAsSingleReview: true,
  });
}

// ---- fixtures ------------------------------------------------------------------

const REF: ChangeRequestRef = { repoId: 'acme/repo-0', number: '7' };
const REF_B: ChangeRequestRef = { repoId: REF.repoId, number: '8' };
const RAN_AT = '2026-09-01T10:14:00.000Z';

const DIFF: ChangeRequestDiff = {
  ref: REF,
  baseSha: 'base-aaaa',
  headSha: 'aaaa',
  files: [
    { oldPath: 'src/a.ts', newPath: 'src/a.ts', diff: '@@ -1 +1 @@\n+const a = 1;' },
    { oldPath: 'src/b.ts', newPath: 'src/b.ts', diff: '@@ -1 +1 @@\n+const b = 2;' },
    // gitlab-anchor-oldpath-never-set: a renamed-and-edited file, so a draft on it must carry the
    // pre-rename path through to `DiffAnchor.oldPath`.
    { oldPath: 'src/old-name.ts', newPath: 'src/new-name.ts', diff: '@@ -1 +1 @@\n+const c = 3;', isRenamed: true },
  ],
  anchorRefs: {},
};

function diffFor(ref: ChangeRequestRef): ChangeRequestDiff {
  return ref.number === REF.number
    ? DIFF
    : { ...DIFF, ref, headSha: `head-${ref.number}` };
}

function changeRequest(ref: ChangeRequestRef = REF, title = 'Add per-tenant rate limiting') {
  return {
    ref,
    title,
    description: `${title} context`,
    state: 'open' as const,
    sourceBranch: `feat/${ref.number}`,
    targetBranch: 'main',
    author: { username: 'author' },
    reviewers: [],
    webUrl: `https://example.test/pr/${ref.number}`,
    updatedAt: '2026-08-20T09:00:00Z',
    headSha: diffFor(ref).headSha,
  };
}

function review(itemIds: string[]): Review {
  return {
    repoId: REF.repoId,
    crNumber: REF.number,
    agentId: BUILTIN_AGENT_DESCRIPTOR.id,
    modelId: 'lm:acme/turbo',
    criteria: DEFAULT_CRITERIA,
    headSha: 'aaaa',
    items: itemIds.map((id, index) => ({
      id,
      file: 'src/a.ts',
      anchored: true,
      line: index + 1,
      severity: 'major' as const,
      category: 'security' as const,
      confidence: 90,
      title: `Finding ${id}`,
      body: 'Body',
      code: 'const a = 1;',
    })),
    verdicts: {},
    summary: '',
  };
}

/** Exactly what the run manager writes when a run succeeds (one-writer rule). */
function retainedRecord(itemIds: string[], ranAt = RAN_AT): SessionDraft {
  return retainedFromRun({
    review: review(itemIds),
    ranAt,
    agentId: BUILTIN_AGENT_DESCRIPTOR.id,
    agentLabel: 'Security Reviewer',
    modelId: 'lm:acme/turbo',
    candidates: [{ severity: 'minor', category: 'style', confidence: 40, reason: 'belowConfidence', count: 2 }],
    filesRead: 2,
  });
}

function memoryStore(): KeyValueStore & { updates: number } {
  const map = new Map<string, unknown>();
  return {
    // Synchronous write, then a resolved promise — the contract `storage.ts`
    // states and every real `Memento` satisfies.
    get: <T>(key: string) => map.get(key) as T | undefined,
    update(key, value) {
      this.updates += 1;
      map.set(key, value);
      return Promise.resolve();
    },
    updates: 0,
  };
}

const PROVIDER = {
  id: 'test',
  displayName: 'GitHub',
  vocabulary: GITHUB_VOCABULARY,
  capabilities: { requestChanges: true, batchedReview: true },
  authModesFor: () => ['token'],
  repoWebUrl: (instanceUrl: string, path: string) => `${instanceUrl}/${path}`,
  connect: () => {
    throw new Error('the connection is mocked');
  },
} as unknown as ScmProvider;

function pod() {
  return {
    id: 'pod-1',
    name: 'Platform',
    providerId: 'test',
    instanceUrl: 'https://example.test',
    sources: [{ kind: 'repository' as const, repoId: REF.repoId }],
    criteria: structuredClone(DEFAULT_CRITERIA),
    agentId: BUILTIN_AGENT_DESCRIPTOR.id,
    modelId: 'lm:acme/turbo',
    repos: [{ id: REF.repoId, path: 'acme/repo-0', name: 'repo-0' }],
    username: 'me',
  };
}

/**
 * A stand-in for `ReviewRunManager` with the surface the panel touches. Tests
 * play the manager's part by writing the retained record and then notifying —
 * in that order, which is the one-writer rule the real manager keeps.
 */
function fakeRuns() {
  const listeners = new Set<(record: RunRecord) => void>();
  // Task 14.6: the one record `controlsFor` derives from below, kept in step
  // with whatever the test last `settle()`d — the fake's stand-in for the
  // real manager's own live-record map. `deriveRunControls` is the real
  // function (`reviewRunManager.ts`), never reimplemented here, so these
  // tests exercise the actual transition-validity table, not a duplicate of
  // it that could quietly drift.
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
    resumeRun: vi.fn(),
    controlsFor: vi.fn((): RunControls => deriveRunControls(current, undefined)),
    settle(record: Partial<RunRecord>): void {
      current = record as RunRecord;
      for (const listener of [...listeners]) listener(record as RunRecord);
    },
  };
}

/**
 * The reviewed-diff dependency, stubbed (there is no git here). By default it
 * serves what a review at head `aaaa` read — `DIFF`'s files — so every test that
 * is not about this behaviour sees the screen it always saw. A test overrides
 * `reviewedByHead` per head, and `reviewedReleases` records every lease given back.
 */
const reviewedByHead = new Map<string, ReviewedDiff | Promise<ReviewedDiff>>();
const reviewedReleases: string[] = [];
const reviewedDiffs = vi.fn<ReviewedDiffReader>(async (request) => {
  const diff = await (reviewedByHead.get(request.headSha) ?? {
    state: 'ready' as const,
    baseSha: 'base-aaaa',
    headSha: request.headSha,
    files: DIFF.files,
  });
  return {
    diff,
    release: () => void reviewedReleases.push(`${request.ref.number}@${request.headSha}`),
    // The reviewed head's text of a file, which is never the workspace copy's.
    readHeadFile: (path: string) => Promise.resolve(diff.state === 'ready' ? `reviewed ${request.headSha}: ${path}` : undefined),
  };
});

interface Harness {
  deps: ReviewFlowDeps;
  workspaceState: KeyValueStore & { updates: number };
  runs: ReturnType<typeof fakeRuns>;
  open: (ref?: ChangeRequestRef) => Promise<void>;
  post: (message: unknown) => Promise<void>;
  stored: () => SessionDraft | undefined;
}

async function harness(seed?: SessionDraft): Promise<Harness> {
  const workspaceState = memoryStore();
  world.workspaceState = workspaceState;
  if (seed) await workspaceState.update(draftKeyFor(REF), seed);
  workspaceState.updates = 0;
  const runs = fakeRuns();
  const deps: ReviewFlowDeps = {
    podStore: { activePod: pod(), upsert: vi.fn(() => Promise.resolve()) } as unknown as ReviewFlowDeps['podStore'],
    secrets: { get: () => Promise.resolve(undefined), store: () => Promise.resolve(), delete: () => Promise.resolve() },
    workspaceState,
    globalState: memoryStore(),
    runs: runs as unknown as ReviewRunManager,
    reviewedDiffs,
  };
  const { ReviewFlowPanel } = await import('./reviewFlow.js');
  return {
    deps,
    workspaceState,
    runs,
    open: async (ref = REF) => {
      await ReviewFlowPanel.open(deps, ref);
      // The reviewed diff is read after the first paint (the screen shows no
      // counts and no diff lines until it lands), so let the stub's answer and
      // the repaint it causes settle: a test that is not about the loading
      // state should see the screen as it is once the diff is in. Microtasks
      // only, so this holds under fake timers too.
      for (let i = 0; i < 20; i += 1) await Promise.resolve();
    },
    post: async (message) => {
      handlers.message?.(message);
      // Message handling is `void`-dispatched; let its microtasks and any
      // immediate macrotask (the mocked connection's resolutions) drain.
      // Under fake timers a real setTimeout would stall, so advance by zero —
      // which runs due timers and flushes microtasks without reaching the
      // coalescing window.
      for (let i = 0; i < 8; i += 1) {
        if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0);
        else await new Promise((resolve) => setTimeout(resolve, 0));
      }
    },
    stored: () => workspaceState.get<SessionDraft>(draftKeyFor(REF)),
  };
}

beforeEach(() => {
  clearProviders();
  registerProvider(PROVIDER);
  panel.webview.html = '';
  panel.webview.postMessage.mockClear();
  world.submitReview = undefined;
  world.submitCalls = [];
  world.approve = undefined;
  world.diffGate = undefined;
  world.shownThread = undefined;
  panel.active = true;
  world.calls = { changeRequests: 0, diffs: 0, workItems: 0, submits: 0 };
  world.forgeDiff = undefined;
  reviewedByHead.clear();
  reviewedReleases.length = 0;
  world.headFileAsked = [];
  reviewedDiffs.mockClear();
  statusBarItems.length = 0;
  executeCommand.mockClear();
  world.changeRequests = [changeRequest(), changeRequest(REF_B, 'Change B')];
  world.workItems = [];
  world.agentSourcesChanged = undefined;
  world.loadAgentSelection.mockReset().mockResolvedValue({
    agents: [BUILTIN_AGENT_DESCRIPTOR],
    models: [{ id: 'lm:acme/turbo', label: 'Turbo' }],
    skippedAgents: [],
    agentId: BUILTIN_AGENT_DESCRIPTOR.id,
    modelId: 'lm:acme/turbo',
    selectionNotices: [],
  });
  world.discoverModels.mockReset().mockResolvedValue([{ id: 'lm:acme/turbo', label: 'Turbo' }]);
  world.countPromptTokens.mockReset().mockResolvedValue(undefined);
  world.findReferenceFile.mockReset().mockResolvedValue(undefined);
  world.resolveAttachment.mockReset().mockResolvedValue({
    id: 'old-a-reference',
    kind: 'file',
    label: 'a.ts',
    path: 'a.ts',
    content: 'old A context',
  });
});

afterEach(() => {
  // Dispose the surface so the next test builds a fresh panel and route.
  handlers.dispose?.();
  handlers.message = undefined;
  handlers.viewState = undefined;
  handlers.windowState = undefined;
  vi.useRealTimers();
});

describe('ReviewFlowPanel.isOpen: codeVerdict.showRunDiagnostics\'s side-effect-free "is a panel open" count', () => {
  it('is false with no panel, true once opened, and false again once disposed — without revealing the panel as a side effect', async () => {
    const { ReviewFlowPanel } = await import('./reviewFlow.js');
    expect(ReviewFlowPanel.isOpen()).toBe(false);

    const h = await harness();
    await h.open();
    panel.reveal.mockClear();
    expect(ReviewFlowPanel.isOpen()).toBe(true);
    // Unlike `revealIfOpen`, checking must not itself bring the panel into focus.
    expect(panel.reveal).not.toHaveBeenCalled();

    handlers.dispose?.();
    expect(ReviewFlowPanel.isOpen()).toBe(false);
  });
});

/**
 * `loadAgentSelection` needs the pod now — it is what decides whether the demo
 * agent is listed — and `pod()` throws once the last pod is deleted, which
 * "Verdict: Delete pod" allows with this panel still open. The watch dispatches
 * `refreshAgents` with `void`, so that throw is an unhandled rejection: nothing
 * reports it to the reviewer and the pickers stop updating for the rest of the
 * session. Asserted on the rejection itself, not on the call count, because the
 * throw happens *before* `loadAgentSelection` is reached and the count is
 * identical either way.
 */
describe('the agent-source watch outlives the last pod', () => {
  it('re-reads nothing instead of rejecting when the pod is gone, because the watch callback is void-dispatched and nothing would catch the throw', async () => {
    const rejections: unknown[] = [];
    const record = (reason: unknown): void => { rejections.push(reason); };
    process.on('unhandledRejection', record);
    try {
      const h = await harness();
      await h.open();
      const callsAtLoad = world.loadAgentSelection.mock.calls.length;
      (h.deps.podStore as unknown as { activePod: unknown }).activePod = undefined;

      world.agentSourcesChanged?.();
      // Two macrotask turns: one for the rejected promise to settle, one for
      // Node to decide nobody handled it and emit `unhandledRejection`.
      for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));

      expect(rejections.map(String)).toEqual([]);
      expect(world.loadAgentSelection.mock.calls.length).toBe(callsAtLoad);
    } finally {
      process.off('unhandledRejection', record);
    }
  });
});

describe('run preparation stays bound to the target that started it', () => {
  it('drops delayed reference preparation after navigating to another change request', async () => {
    const h = await harness();
    await h.open();
    let releaseReference!: (target: { uri: unknown; workspaceFolder: unknown; relativePath: string }) => void;
    world.findReferenceFile.mockImplementationOnce(() => new Promise((resolve) => {
      releaseReference = resolve;
    }));

    void h.post({ type: 'run', instructions: 'Review #file:a.ts' });
    await vi.waitFor(() => expect(releaseReference).toBeTypeOf('function'));

    await h.open(REF_B);
    const beforeResolution = panel.webview.html;
    expect(beforeResolution).toContain('Change B');
    expect(beforeResolution).toContain('#file:a.ts did not resolve.');

    releaseReference({ uri: {}, workspaceFolder: {}, relativePath: 'a.ts' });
    await vi.waitFor(() => expect(world.resolveAttachment).toHaveBeenCalledOnce());
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(h.runs.trigger).not.toHaveBeenCalled();
    expect(panel.webview.html).toBe(beforeResolution);
  });

  it('drops a run after navigation while pod selection persistence is pending', async () => {
    const h = await harness();
    await h.open();
    let releaseUpsert!: () => void;
    vi.mocked(h.deps.podStore.upsert).mockImplementationOnce(() => new Promise<void>((resolve) => {
      releaseUpsert = resolve;
    }));

    void h.post({ type: 'run' });
    await vi.waitFor(() => expect(releaseUpsert).toBeTypeOf('function'));

    await h.open(REF_B);
    const beforePersistence = panel.webview.html;
    releaseUpsert();
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(h.runs.trigger).not.toHaveBeenCalled();
    expect(panel.webview.html).toBe(beforePersistence);
  });

  it('drops a run after navigation while model discovery is pending', async () => {
    const h = await harness();
    await h.open();
    let releaseDiscovery!: (models: Array<{ id: string; label: string }>) => void;
    world.discoverModels.mockImplementationOnce(() => new Promise((resolve) => {
      releaseDiscovery = resolve;
    }));

    void h.post({ type: 'run' });
    await vi.waitFor(() => expect(releaseDiscovery).toBeTypeOf('function'));

    await h.open(REF_B);
    const beforeDiscovery = panel.webview.html;
    releaseDiscovery([{ id: 'lm:acme/turbo', label: 'Turbo' }]);
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(h.runs.trigger).not.toHaveBeenCalled();
    expect(panel.webview.html).toBe(beforeDiscovery);
  });
});

// ---- 4.3a — the carry-forward is a repair, not just a prerequisite -------------

describe('draft writes carry the retained result forward', () => {
  it('keeps ranAt and the result fields after a verdict, and the reopened target still says "Ran …"', async () => {
    const h = await harness(retainedRecord(['i1']));
    await h.open();

    // Triage and submit the review the way the reviewer does.
    await h.post({ type: 'verdict', itemId: 'i1', verdict: 'accepted' });
    await h.post({ type: 'generateSummary' });
    await h.post({ type: 'submit' });

    // The record the run manager wrote must not have been stripped by the
    // panel's own draft writes: every result field survives the triage.
    const stored = h.stored();
    expect(stored?.review.verdicts['i1']?.verdict).toBe('accepted');
    expect(stored?.ranAt).toBe(RAN_AT);
    expect(stored?.outcome).toBe('findings');
    expect(stored?.agentId).toBe(BUILTIN_AGENT_DESCRIPTOR.id);
    expect(stored?.agentLabel).toBe('Security Reviewer');
    expect(stored?.modelId).toBe('lm:acme/turbo');
    expect(stored?.candidates).toEqual([
      { severity: 'minor', category: 'style', confidence: 40, reason: 'belowConfidence', count: 2 },
    ]);
    expect(stored?.filesRead).toBe(2);
    expect(stored?.submittedAt).toBeDefined();

    // Reopening the target re-reads the record from storage; the done screen
    // renders its "Ran …" line from what was stored, not from panel memory.
    await h.open();
    expect(panel.webview.html).toContain('Ran ');
  });
});

describe('the done screen reports actual posted outcomes, never the verdict tally (mandate C)', () => {
  it('names the true posted/withheld split when an accepted finding could not be anchored', async () => {
    const mixedReview: Review = {
      repoId: REF.repoId,
      crNumber: REF.number,
      agentId: BUILTIN_AGENT_DESCRIPTOR.id,
      modelId: 'lm:acme/turbo',
      criteria: DEFAULT_CRITERIA,
      headSha: 'aaaa',
      items: [
        { id: 'i1', file: 'src/a.ts', anchored: true, line: 1, severity: 'major', category: 'security', confidence: 90, title: 'Finding i1', body: 'Body', code: 'const a = 1;' },
        // Not in `DIFF.files` at all — `anchorCandidates` returns undefined
        // for it however wide the candidate universe grows, so it is
        // withheld regardless of the anchoring fix, exactly like the real
        // incident's findings never reached `performSubmit`.
        { id: 'i2', file: 'src/missing.ts', anchored: true, line: 5, severity: 'major', category: 'security', confidence: 90, title: 'Finding i2', body: 'Body', code: 'notInTheDiff();' },
      ],
      verdicts: {},
      summary: '',
    };
    const seed = retainedFromRun({
      review: mixedReview,
      ranAt: RAN_AT,
      agentId: BUILTIN_AGENT_DESCRIPTOR.id,
      agentLabel: 'Security Reviewer',
      modelId: 'lm:acme/turbo',
    });
    const h = await harness(seed);
    await h.open();
    await h.post({ type: 'verdict', itemId: 'i1', verdict: 'accepted' });
    await h.post({ type: 'verdict', itemId: 'i2', verdict: 'accepted' });
    await h.post({ type: 'generateSummary' });
    await h.post({ type: 'submit' });

    // Two accepted, only one ever reached the platform — the done screen
    // must say "1 posted", never "2 inline comments posted".
    expect(panel.webview.html).toContain('1 inline comment posted');
    expect(panel.webview.html).not.toContain('2 inline comments posted');
    expect(panel.webview.html).toContain('1 accepted finding could not be anchored to the diff');

    const entries = h.deps.globalState.get<Array<{ postedComments?: number; counts: { accepted: number } }>>(
      'codeVerdict.submittedReviews',
    );
    expect(entries?.[0]?.postedComments).toBe(1);
    expect(entries?.[0]?.counts.accepted).toBe(2);
  });
});

describe('gitlab-anchor-oldpath-never-set: a renamed file carries its old path onto the drafted anchor', () => {
  it('sets oldPath from the diff for a renamed file, and leaves it unset for one that was not renamed', async () => {
    const renameReview: Review = {
      repoId: REF.repoId,
      crNumber: REF.number,
      agentId: BUILTIN_AGENT_DESCRIPTOR.id,
      modelId: 'lm:acme/turbo',
      criteria: DEFAULT_CRITERIA,
      headSha: 'aaaa',
      items: [
        { id: 'renamed', file: 'src/new-name.ts', anchored: true, line: 1, severity: 'major', category: 'security', confidence: 90, title: 'Finding on the renamed file', body: 'Body', code: 'const c = 3;' },
        { id: 'plain', file: 'src/a.ts', anchored: true, line: 1, severity: 'major', category: 'security', confidence: 90, title: 'Finding on the unrenamed file', body: 'Body', code: 'const a = 1;' },
      ],
      verdicts: {},
      summary: '',
    };
    const seed = retainedFromRun({
      review: renameReview,
      ranAt: RAN_AT,
      agentId: BUILTIN_AGENT_DESCRIPTOR.id,
      agentLabel: 'Security Reviewer',
      modelId: 'lm:acme/turbo',
    });
    const h = await harness(seed);
    await h.open();

    let captured: ReviewCommentDraft[] = [];
    world.submitReview = (submission) => {
      captured = (submission as unknown as ReviewSubmission).comments;
      return defaultSubmitReview(submission);
    };

    await h.post({ type: 'verdict', itemId: 'renamed', verdict: 'accepted' });
    await h.post({ type: 'verdict', itemId: 'plain', verdict: 'accepted' });
    await h.post({ type: 'generateSummary' });
    await h.post({ type: 'submit' });

    const renamed = captured.find((comment) => comment.key === 'renamed');
    const plain = captured.find((comment) => comment.key === 'plain');
    expect(renamed?.anchor.oldPath).toBe('src/old-name.ts');
    expect(renamed?.anchor.filePath).toBe('src/new-name.ts');
    expect(plain?.anchor.oldPath).toBeUndefined();
  });
});

// ---- 4.6 — coalescing, flush points, and the two drop mechanisms ---------------

describe('coalesced draft writes', () => {
  it('collapses several verdicts into one write carrying the final state', async () => {
    vi.useFakeTimers();
    const h = await harness(retainedRecord(['i1', 'i2', 'i3']));
    await h.open();

    await h.post({ type: 'verdict', itemId: 'i1', verdict: 'accepted' });
    await h.post({ type: 'verdict', itemId: 'i2', verdict: 'rejected' });
    await h.post({ type: 'verdict', itemId: 'i3', verdict: 'skipped' });
    // Nothing has landed yet — the burst is inside the window.
    expect(h.workspaceState.updates).toBe(0);

    await vi.advanceTimersByTimeAsync(DRAFT_WRITE_WINDOW_MS);

    expect(h.workspaceState.updates).toBe(1);
    const stored = h.stored();
    expect(stored?.review.verdicts['i1']?.verdict).toBe('accepted');
    expect(stored?.review.verdicts['i2']?.verdict).toBe('rejected');
    expect(stored?.review.verdicts['i3']?.verdict).toBe('skipped');
  });

  it('flushes when the panel is disposed, before the handler yields', async () => {
    vi.useFakeTimers();
    const h = await harness(retainedRecord(['i1']));
    await h.open();
    await h.post({ type: 'verdict', itemId: 'i1', verdict: 'accepted' });
    expect(h.workspaceState.updates).toBe(0);

    handlers.dispose?.();

    // Synchronously durable: no timers were advanced, no promises awaited.
    expect(h.workspaceState.updates).toBe(1);
    expect(h.stored()?.review.verdicts['i1']?.verdict).toBe('accepted');
  });

  it('flushes when the tab stops being visible, before the handler yields', async () => {
    vi.useFakeTimers();
    const h = await harness(retainedRecord(['i1']));
    await h.open();
    await h.post({ type: 'verdict', itemId: 'i1', verdict: 'accepted' });
    expect(h.workspaceState.updates).toBe(0);

    handlers.viewState?.({ webviewPanel: { active: false, visible: false } });

    expect(h.workspaceState.updates).toBe(1);
    expect(h.stored()?.review.verdicts['i1']?.verdict).toBe('accepted');
  });

  it('flushes when the editor window loses focus, before the handler yields', async () => {
    vi.useFakeTimers();
    const h = await harness(retainedRecord(['i1']));
    await h.open();
    await h.post({ type: 'verdict', itemId: 'i1', verdict: 'accepted' });
    expect(h.workspaceState.updates).toBe(0);

    handlers.windowState?.({ focused: false });

    expect(h.workspaceState.updates).toBe(1);
    expect(h.stored()?.review.verdicts['i1']?.verdict).toBe('accepted');
  });

  it('flushes before the submit reaches the platform', async () => {
    vi.useFakeTimers();
    const h = await harness(retainedRecord(['i1']));
    await h.open();
    await h.post({ type: 'verdict', itemId: 'i1', verdict: 'accepted' });
    await h.post({ type: 'generateSummary' });
    expect(h.workspaceState.updates).toBe(0);

    await h.post({ type: 'submit' });

    // What was on disk at the moment the platform was called already carried
    // the whole triage — the flush came first.
    expect(world.submitCalls).toHaveLength(1);
    const atCall = world.submitCalls[0]?.storedAtCall as SessionDraft;
    expect(atCall.review.verdicts['i1']?.verdict).toBe('accepted');
    expect(atCall.summaryText).not.toBe('');
    expect(atCall.ranAt).toBe(RAN_AT);
  });
});

describe('the generation guard and cancel-on-settle', () => {
  it('drops a pending write when a re-run settles, and the new run\'s retained review survives', async () => {
    vi.useFakeTimers();
    const h = await harness(retainedRecord(['i1', 'i2']));
    await h.open();
    await h.post({ type: 'verdict', itemId: 'i1', verdict: 'accepted' });
    expect(h.workspaceState.updates).toBe(0);

    // The manager finishing a re-run: it writes the new record FIRST, then
    // settles — the one-writer rule the panel's read-back depends on.
    const rerun = retainedRecord(['i9'], '2026-09-02T08:00:00.000Z');
    await h.workspaceState.update(draftKeyFor(REF), rerun);
    h.runs.settle({ key: runKeyForCr(REF), status: 'succeeded' });
    await h.post({ type: 'noop' });

    await vi.advanceTimersByTimeAsync(DRAFT_WRITE_WINDOW_MS);

    // *A cached review is replaced only by a review that succeeds* — and the
    // pending write from before the settle is not such a review.
    const stored = h.stored();
    expect(stored?.ranAt).toBe('2026-09-02T08:00:00.000Z');
    expect(stored?.review.items.map((item) => item.id)).toEqual(['i9']);
    expect(stored?.review.verdicts).toEqual({});
    // The panel is showing the new run, not the old triage.
    expect(panel.webview.html).toContain('Finding i9');
  });

  it('drops a pending write whose record was replaced underneath it, without a settle observed', async () => {
    vi.useFakeTimers();
    const h = await harness(retainedRecord(['i1']));
    await h.open();
    await h.post({ type: 'verdict', itemId: 'i1', verdict: 'accepted' });
    expect(h.workspaceState.updates).toBe(0);

    // The record changes hands without this panel being told (no settle
    // reaches it) — only the guard's own re-read stands between the deferred
    // write and the new record.
    const rerun = retainedRecord(['i9'], '2026-09-02T08:00:00.000Z');
    await h.workspaceState.update(draftKeyFor(REF), rerun);
    const updatesAfterRerun = h.workspaceState.updates;

    await vi.advanceTimersByTimeAsync(DRAFT_WRITE_WINDOW_MS);

    // The deferred write re-read the key, saw a different `ranAt`, and
    // dropped itself: no further update, the re-run's record intact.
    expect(h.workspaceState.updates).toBe(updatesAfterRerun);
    expect(h.stored()?.ranAt).toBe('2026-09-02T08:00:00.000Z');
    expect(h.stored()?.review.items.map((item) => item.id)).toEqual(['i9']);
  });

  it('drops a pending write when a CLEAN re-run replaced the record', async () => {
    vi.useFakeTimers();
    const h = await harness(retainedRecord(['i1']));
    await h.open();
    await h.post({ type: 'verdict', itemId: 'i1', verdict: 'accepted' });
    expect(h.workspaceState.updates).toBe(0);

    // A clean run is stored as a review with no items — a result, not a
    // deletion — and it too must not be clobbered by the stale triage write.
    const clean = retainedRecord([], '2026-09-02T08:00:00.000Z');
    await h.workspaceState.update(draftKeyFor(REF), clean);
    h.runs.settle({ key: runKeyForCr(REF), status: 'succeeded' });
    await h.post({ type: 'noop' });

    await vi.advanceTimersByTimeAsync(DRAFT_WRITE_WINDOW_MS);

    const stored = h.stored();
    expect(stored?.outcome).toBe('clean');
    expect(stored?.ranAt).toBe('2026-09-02T08:00:00.000Z');
    expect(stored?.review.items).toEqual([]);
    expect(panel.webview.html).toContain('No findings above your criteria');
  });
});

// ---- Task 14.6 — controls only where the manager accepts them ------------------

describe('run controls are derived from the manager\'s own transition validity (task 14.6)', () => {
  it('offers pause and cancel while investigating, and dispatches pause to the manager', async () => {
    const h = await harness();
    await h.open();
    h.runs.trigger.mockReturnValue({ key: runKeyForCr(REF), status: 'queued', lifecycle: 'queued' } as RunRecord);

    void h.post({ type: 'run' });
    await vi.waitFor(() => expect(h.runs.trigger).toHaveBeenCalled());

    // The attempt advances past queued — the same `onCheckpoint`-driven
    // transition a real harness attempt reports, simulated here by settling
    // the record the panel is subscribed to.
    h.runs.settle({ key: runKeyForCr(REF), status: 'running', lifecycle: 'investigating' });
    await h.post({ type: 'noop' });

    expect(panel.webview.html).toContain('id="pause-run"');
    expect(panel.webview.html).toContain('id="cancel-run"');
    expect(panel.webview.html).not.toContain('id="resume-run"');

    await h.post({ type: 'pauseRun' });
    expect(h.runs.pause).toHaveBeenCalledWith(runKeyForCr(REF));
  });

  it('offers resume, not pause, once the run is paused, and dispatches resume to the manager', async () => {
    const h = await harness();
    await h.open();
    h.runs.trigger.mockReturnValue({ key: runKeyForCr(REF), status: 'queued', lifecycle: 'queued' } as RunRecord);

    void h.post({ type: 'run' });
    await vi.waitFor(() => expect(h.runs.trigger).toHaveBeenCalled());

    h.runs.settle({ key: runKeyForCr(REF), status: 'running', lifecycle: 'paused' });
    await h.post({ type: 'noop' });

    expect(panel.webview.html).toContain('id="resume-run"');
    expect(panel.webview.html).not.toContain('id="pause-run"');

    await h.post({ type: 'resumeRun' });
    expect(h.runs.resume).toHaveBeenCalledWith(runKeyForCr(REF));
  });

  it('resumeFromCheckpoint dispatches to the manager\'s resumeRun, never trigger, and the panel goes live off its returned record', async () => {
    const h = await harness();
    await h.open();
    const record = { key: runKeyForCr(REF), status: 'queued', lifecycle: 'queued' } as RunRecord;
    h.runs.resumeRun.mockReturnValue(record);

    void h.post({ type: 'resumeFromCheckpoint' });
    await vi.waitFor(() => expect(h.runs.resumeRun).toHaveBeenCalled());

    expect(h.runs.trigger).not.toHaveBeenCalled();
    expect(panel.webview.html).toContain('id="cancel-run"'); // the running screen, same as a plain trigger would reach
  });

  it('a stale resumeFromCheckpoint offer (resumeRun returns undefined) shows a clean notice and stays on the picker screen, never starting an unrequested plain run', async () => {
    const h = await harness();
    await h.open();
    h.runs.resumeRun.mockReturnValue(undefined);

    void h.post({ type: 'resumeFromCheckpoint' });
    await vi.waitFor(() => expect(h.runs.resumeRun).toHaveBeenCalled());

    expect(h.runs.trigger).not.toHaveBeenCalled();
    expect(panel.webview.html).toContain('id="run"'); // still the picker screen, not "running"
    expect(panel.webview.html).toContain('checkpoint');
    // Task 14.6/D13: this is the one new user-facing string no other test
    // scans — a stale offer must never be reported in reconnection wording.
    // `panel.webview.html` is the *full* page, script included — element
    // ids/selectors like `#resume-from-checkpoint` are machine-facing
    // wiring the FORBIDDEN scan must not trip on (mirroring
    // `reviewFlowHtml.test.ts`'s own `visibleText` helper, which only ever
    // sees the body and never has a `<script>` block to strip), so the
    // script/style elements are dropped entirely before scanning what a
    // reviewer actually reads.
    const FORBIDDEN = [/reconnect/i, /reattach/i, /\bresum(e|ed|ing)\b/i, /\bcontinu(e|ed|ing|ation)\b/i, /still connected/i, /same (session|stream|attempt)/i, /picks?\s.*back up/i];
    const visibleText = panel.webview.html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]*>/g, ' ');
    for (const pattern of FORBIDDEN) expect(visibleText).not.toMatch(pattern);
  });
});

describe('budget-exhausted resume (feature): the failure card shows the true finding count and the fresh-attempt offer', () => {
  it('runError.partialCount reflects RunRecord.partialResult\'s real item count, never a hardcoded 0', async () => {
    const h = await harness();
    await h.open();
    h.runs.trigger.mockReturnValue({ key: runKeyForCr(REF), status: 'queued', lifecycle: 'queued' } as RunRecord);
    void h.post({ type: 'run' });
    await vi.waitFor(() => expect(h.runs.trigger).toHaveBeenCalled());

    h.runs.settle({
      key: runKeyForCr(REF),
      status: 'failed',
      lifecycle: 'failed',
      failure: { message: 'Budget exhausted.', requestId: 'r1', code: 'harness.budgetExhausted' },
      partialResult: {
        schemaVersion: '1',
        agentId: BUILTIN_AGENT_DESCRIPTOR.id,
        agentLabel: 'Default review',
        headSha: 'head-1',
        items: [
          { id: 'i0', file: 'src/a.ts', anchored: true, line: 1, severity: 'major', category: 'security', confidence: 90, title: 'Finding 0', body: 'Body', code: '' },
          { id: 'i1', file: 'src/a.ts', anchored: true, line: 2, severity: 'minor', category: 'style', confidence: 80, title: 'Finding 1', body: 'Body', code: '' },
        ],
        candidates: [],
      },
    });
    await h.post({ type: 'noop' });

    expect(panel.webview.html).toContain('2 findings arrived before it stopped.');
    expect(panel.webview.html).toContain('Use 2 partial findings');
  });

  it('populates runError.freshAttempt from RunControls.canStartFreshAttempt/.freshAttemptReasons, gated off a demo selection the same way interruptedPrior is', async () => {
    const h = await harness();
    await h.open();
    h.runs.controlsFor.mockReturnValue({ canPause: false, canResume: false, canCancel: false, canResumeFromCheckpoint: false, canStartFreshAttempt: true } as RunControls);
    h.runs.trigger.mockReturnValue({ key: runKeyForCr(REF), status: 'queued', lifecycle: 'queued' } as RunRecord);
    void h.post({ type: 'run' });
    await vi.waitFor(() => expect(h.runs.trigger).toHaveBeenCalled());

    h.runs.settle({
      key: runKeyForCr(REF),
      status: 'failed',
      lifecycle: 'failed',
      failure: { message: 'Budget exhausted.', requestId: 'r1', code: 'harness.budgetExhausted' },
    });
    await h.post({ type: 'noop' });

    expect(panel.webview.html).toContain('id="resume-from-checkpoint"');
    expect(panel.webview.html).toContain('Start new attempt from checkpoint');
  });

  it('never offers the fresh attempt when canStartFreshAttempt is false, even alongside reasons', async () => {
    const h = await harness();
    await h.open();
    h.runs.controlsFor.mockReturnValue({
      canPause: false, canResume: false, canCancel: false, canResumeFromCheckpoint: false, canStartFreshAttempt: false,
      freshAttemptReasons: [{ code: 'model', message: 'The model changed since the checkpoint was written.' }],
    } as RunControls);
    h.runs.trigger.mockReturnValue({ key: runKeyForCr(REF), status: 'queued', lifecycle: 'queued' } as RunRecord);
    void h.post({ type: 'run' });
    await vi.waitFor(() => expect(h.runs.trigger).toHaveBeenCalled());

    h.runs.settle({
      key: runKeyForCr(REF),
      status: 'failed',
      lifecycle: 'failed',
      failure: { message: 'Budget exhausted.', requestId: 'r1', code: 'harness.budgetExhausted' },
    });
    await h.post({ type: 'noop' });

    expect(panel.webview.html).not.toContain('id="resume-from-checkpoint"');
    expect(panel.webview.html).toContain('The model changed since the checkpoint was written.');
  });

  it('clicking the fresh-attempt button dispatches through the same resumeRun call resumeFromCheckpoint always used, never trigger', async () => {
    const h = await harness();
    await h.open();
    const resumed = { key: runKeyForCr(REF), status: 'queued', lifecycle: 'queued' } as RunRecord;
    h.runs.resumeRun.mockReturnValue(resumed);

    void h.post({ type: 'resumeFromCheckpoint' });
    await vi.waitFor(() => expect(h.runs.resumeRun).toHaveBeenCalled());

    expect(h.runs.trigger).not.toHaveBeenCalled();
  });

  it('usePartial reads the durable partial record under its own key, never the target\'s complete-review key — the reviewer sees the findings the failure card actually named, not a stale unrelated complete review', async () => {
    const staleCompleteReview: Review = {
      repoId: REF.repoId, crNumber: REF.number, agentId: BUILTIN_AGENT_DESCRIPTOR.id, modelId: 'lm:acme/turbo', criteria: DEFAULT_CRITERIA, headSha: 'aaaa',
      items: [{ id: 'stale-complete', file: 'src/a.ts', anchored: true, line: 1, severity: 'major', category: 'security', confidence: 90, title: 'A stale complete-review finding', body: 'Body', code: '' }],
      verdicts: {}, summary: '',
    };
    const completeSeed = retainedFromRun({ review: staleCompleteReview, ranAt: RAN_AT, agentId: BUILTIN_AGENT_DESCRIPTOR.id, agentLabel: 'Default review', modelId: 'lm:acme/turbo' });
    const h = await harness(completeSeed);
    await h.open();

    const partialReview: Review = {
      repoId: REF.repoId, crNumber: REF.number, agentId: BUILTIN_AGENT_DESCRIPTOR.id, modelId: 'lm:acme/turbo', criteria: DEFAULT_CRITERIA, headSha: 'aaaa',
      items: [{ id: 'partial-1', file: 'src/a.ts', anchored: true, line: 1, severity: 'major', category: 'security', confidence: 90, title: 'The true partial finding from the failed run', body: 'Body', code: '' }],
      verdicts: {}, summary: '',
    };
    const partialSeed = retainedFromRun({ review: partialReview, ranAt: RAN_AT, agentId: BUILTIN_AGENT_DESCRIPTOR.id, agentLabel: 'Default review', modelId: 'lm:acme/turbo', completeness: 'partial', limitations: [{ code: 'harness.budgetExhausted', message: 'Budget exhausted.' }] });
    await h.workspaceState.update(partialDraftKeyFor(REF), partialSeed);

    h.runs.trigger.mockReturnValue({ key: runKeyForCr(REF), status: 'queued', lifecycle: 'queued' } as RunRecord);
    void h.post({ type: 'run' });
    await vi.waitFor(() => expect(h.runs.trigger).toHaveBeenCalled());
    h.runs.settle({
      key: runKeyForCr(REF), status: 'failed', lifecycle: 'failed',
      failure: { message: 'Budget exhausted.', requestId: 'r1', code: 'harness.budgetExhausted' },
      partialResult: { schemaVersion: '1', agentId: BUILTIN_AGENT_DESCRIPTOR.id, agentLabel: 'Default review', headSha: 'aaaa', items: partialReview.items, candidates: [] },
    });
    await h.post({ type: 'noop' });

    await h.post({ type: 'usePartial' });

    expect(panel.webview.html).toContain('The true partial finding from the failed run');
    expect(panel.webview.html).not.toContain('A stale complete-review finding');
  });
});

describe('live counts render from the attempt\'s own checkpoint (traffic-light cue)', () => {
  it('shows accepted-candidate and model-turn counts once a checkpoint has landed, with no invented turn budget', async () => {
    const h = await harness();
    await h.open();
    h.runs.trigger.mockReturnValue({ key: runKeyForCr(REF), status: 'queued', lifecycle: 'queued' } as RunRecord);

    void h.post({ type: 'run' });
    await vi.waitFor(() => expect(h.runs.trigger).toHaveBeenCalled());

    h.runs.settle({
      key: runKeyForCr(REF),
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
          { candidateId: 'c3', state: 'accepted', repairs: 0, reasons: [] },
        ],
        budget: { modelTurnsUsed: 7, toolCallsUsed: 0, evidenceBytesUsed: 0, elapsedMs: 0, highRiskReserveUsed: 0, verificationReserveUsed: 0 },
        activityLog: { runId: 'r1', lineageId: 'l1', attempt: 1, events: [] },
      },
    } as unknown as RunRecord);
    await h.post({ type: 'noop' });

    // Only the two accepted candidates count as findings — the unresolved one does not.
    expect(panel.webview.html).toContain('2 findings so far');
    expect(panel.webview.html).toContain('7 model turns used');
    // No fabricated denominator: `readResolvedHarnessPolicy`'s own
    // `maxModelTurnsPerAttempt` is never re-read here (see `FlowViewState.
    // runCounts`'s own doc comment for why).
    expect(panel.webview.html).not.toMatch(/7 model turns used of \d/);
  });
});

// ---- 4.7 — a coalesced record is one action's state, never a blend -------------

describe('coalesced record integrity', () => {
  it('reads back as the final complete state, never a mixture of two actions', async () => {
    vi.useFakeTimers();
    const h = await harness(retainedRecord(['i1']));
    await h.open();

    await h.post({ type: 'verdict', itemId: 'i1', verdict: 'accepted' });
    await h.post({ type: 'generateSummary' });
    await h.post({ type: 'editSummary', text: 'Edited summary' });
    await h.post({ type: 'setNote', text: 'A final note' });
    await vi.advanceTimersByTimeAsync(DRAFT_WRITE_WINDOW_MS);

    // One write, and it is the state as of the LAST action in full: the
    // verdict from the first action and the texts from the later ones — not
    // the summary of one paired with the verdicts of another.
    expect(h.workspaceState.updates).toBe(1);
    const stored = h.stored();
    expect(stored?.review.verdicts['i1']?.verdict).toBe('accepted');
    expect(stored?.summaryText).toBe('Edited summary');
    expect(stored?.finalNote).toBe('A final note');
    expect(stored?.ranAt).toBe(RAN_AT);
  });
});

// ---- 9.3 — the host holds every editable's in-progress text ---------------------

describe('instructions text commits (task 9.3)', () => {
  it('updates the in-memory criteria per keystroke and lands the one upsert on blur', async () => {
    const h = await harness(retainedRecord(['i1']));
    await h.open();

    // The debounced input commit: in-memory only — a podStore.upsert here
    // would be one uncoalesced read-modify-write per character (task 4.5).
    await h.post({ type: 'setInstructions', text: 'No nits' });
    expect(h.deps.podStore.activePod?.criteria.extraInstructions).toBe('No nits');
    expect(h.deps.podStore.upsert).not.toHaveBeenCalled();

    // The blur commit carries the write.
    await h.post({ type: 'commitInstructions', text: 'No nits.' });
    expect(h.deps.podStore.activePod?.criteria.extraInstructions).toBe('No nits.');
    expect(h.deps.podStore.upsert).toHaveBeenCalledTimes(1);
  });
});

describe('ask drafts are held per finding (task 9.3)', () => {
  it('stores a draft without rendering, and renders it back on the next repaint', async () => {
    const h = await harness(retainedRecord(['i1']));
    await h.open();
    const before = panel.webview.html;

    await h.post({ type: 'askDraft', itemId: 'i1', text: 'is the cache keyed?' });
    // Stored and nothing more: a per-keystroke commit re-rendering the region
    // holding #ask would fight the caret it exists to protect.
    expect(panel.webview.html).toBe(before);

    await h.post({ type: 'select', itemId: 'i1' });
    expect(panel.webview.html).toContain('value="is the cache keyed?"');
  });

  it('drops the draft once the question is sent', async () => {
    const h = await harness(retainedRecord(['i1']));
    await h.open();
    await h.post({ type: 'askDraft', itemId: 'i1', text: 'why?' });
    await h.post({ type: 'ask', itemId: 'i1', preset: 'freeform', text: 'why?' });

    // A repaint after the send must not resurrect the already-sent question.
    await h.post({ type: 'select', itemId: 'i1' });
    expect(panel.webview.html).not.toContain('value="why?"');
  });
});

describe('a regenerate replaces the summary text (task 9.7)', () => {
  it('renders the composed summary again, not the edit the reviewer had typed over it', async () => {
    const h = await harness(retainedRecord(['i1']));
    await h.open();
    await h.post({ type: 'verdict', itemId: 'i1', verdict: 'accepted' });
    await h.post({ type: 'generateSummary' });

    // The composed text, as the summary screen just rendered it.
    const summaryOf = (html: string): string =>
      /<textarea class="summary" id="summary-text">([\s\S]*?)<\/textarea>/.exec(html)?.[1] ?? '';
    const generated = summaryOf(panel.webview.html);
    expect(generated).not.toBe('');

    await h.post({ type: 'editSummary', text: 'my own words' });
    // A sentinel proves the regenerate really repainted — editSummary
    // deliberately renders nothing, so without it a stale document would
    // pass the assertions below for free.
    panel.webview.html = 'sentinel';
    await h.post({ type: 'regenerate' });

    // The typed edit is deliberately NOT preserved: regenerate is the
    // reviewer asking for the composed text back (the other direction of the
    // typed-text requirement — see typedTextScript.test.ts for the page
    // half, where REGIONS_SCRIPT must not restore the stale value either).
    expect(panel.webview.html).not.toBe('sentinel');
    expect(summaryOf(panel.webview.html)).toBe(generated);
    expect(panel.webview.html).not.toContain('my own words');
  });
});

// ---- triage is local: patches, no platform calls (spec: an action fetches ------
// ---- only the data it could have changed / a state change redraws only the ----
// ---- part of the screen it affects) --------------------------------------------

describe('triage actions patch in place and never reach the platform', () => {
  it('a verdict, a move and a severity-floor change each patch flow-body — zero platform calls, no document reassignment', async () => {
    const h = await harness(retainedRecord(['i1', 'i2']));
    await h.open();
    // Arm the page the way REGIONS_SCRIPT does, so render() patches.
    await h.post({ type: 'verdictReady' });
    const htmlBefore = panel.webview.html;
    const callsBefore = { ...world.calls };
    panel.webview.postMessage.mockClear();

    await h.post({ type: 'verdict', itemId: 'i1', verdict: 'accepted' });
    await h.post({ type: 'move', delta: 1 });
    await h.post({ type: 'setFloor', floor: 'major' });

    // Three patches, each the flow-body region and the breadcrumb.
    const posted = panel.webview.postMessage.mock.calls
      .map((call) => call[0] as { type: string; regions?: Record<string, string> })
      .filter((message) => message.type === 'verdict:regions');
    expect(posted).toHaveLength(3);
    for (const message of posted) {
      expect(Object.keys(message.regions ?? {}).sort()).toEqual(['app-crumb-current', 'flow-body']);
    }
    // The document was never reassigned, and nothing was fetched: every one
    // of these interactions is local state.
    expect(panel.webview.html).toBe(htmlBefore);
    expect(world.calls).toEqual(callsBefore);
  });
});

// ---- freshness applies to platform data, not to review results -----------------

describe('a retained review does not expire (spec: freshness applies to platform data, not to review results)', () => {
  it('opening a target whose review is far older than any freshness window shows it in full and starts no run', async () => {
    // Ran three months ago — older than any poll interval by orders of
    // magnitude. Freshness governs pod data; this record has no TTL.
    const old = retainedRecord(['i1', 'i2'], '2026-06-01T08:00:00.000Z');
    old.review.verdicts = { i1: { verdict: 'accepted', applyFix: false } };
    const h = await harness(old);

    await h.open();

    // Shown in full, with its verdicts: the triage screen, opened on the
    // one undecided finding, with the recorded verdict already counted.
    expect(panel.webview.html).toContain('Finding i2');
    expect(panel.webview.html).toContain('1 of 2 triaged');
    expect(panel.webview.html).toContain('Run a new review');
    // Queue mode lists every finding, decided ones included.
    await h.post({ type: 'setMode', mode: 'queue' });
    expect(panel.webview.html).toContain('Finding i1');
    // And no new run was started to produce any of it.
    expect(h.runs.trigger).not.toHaveBeenCalled();
    expect(h.stored()?.review.verdicts['i1']?.verdict).toBe('accepted');
  });
});

// ---- 10.2 — the background-review-runs invariants, re-run against the ----------
// ---- coalesced persistence path ------------------------------------------------

describe('background-review-runs invariants against the coalesced path (task 10.2)', () => {
  it('a retained review, triaged through the coalescing writer, survives a restart in full', async () => {
    vi.useFakeTimers();
    const h1 = await harness(retainedRecord(['i1', 'i2']));
    await h1.open();
    await h1.post({ type: 'verdict', itemId: 'i1', verdict: 'accepted' });
    await h1.post({ type: 'verdict', itemId: 'i2', verdict: 'rejected' });
    await h1.post({ type: 'generateSummary' });
    await h1.post({ type: 'editSummary', text: 'Summary that must survive' });
    await h1.post({ type: 'setNote', text: 'Note that must survive' });
    // The editor closes: dispose is the flush point.
    handlers.dispose?.();
    const onDisk = h1.stored();
    expect(onDisk).toBeDefined();

    // A restart: fresh module state, fresh panel, and the record read back
    // through the same JSON round-trip a real Memento imposes — a Date or a
    // Map smuggled into the record would not survive one.
    vi.useRealTimers();
    const carried = JSON.parse(JSON.stringify(onDisk)) as SessionDraft;
    const h2 = await harness(carried);
    await h2.open();

    expect(panel.webview.html).toContain('Finding i1');
    expect(panel.webview.html).toContain('2 of 2 triaged');
    const reread = h2.stored();
    expect(reread?.review.verdicts['i1']?.verdict).toBe('accepted');
    expect(reread?.review.verdicts['i2']?.verdict).toBe('rejected');
    expect(reread?.summaryText).toBe('Summary that must survive');
    expect(reread?.finalNote).toBe('Note that must survive');
    expect(reread?.ranAt).toBe(RAN_AT);
    expect(reread?.outcome).toBe('findings');
  });

  it('a re-run that FAILS does not replace the retained review — the pending triage write still lands on it', async () => {
    vi.useFakeTimers();
    const h = await harness(retainedRecord(['i1']));
    await h.open();
    await h.post({ type: 'verdict', itemId: 'i1', verdict: 'accepted' });
    expect(h.workspaceState.updates).toBe(0);

    // The manager reports a failed re-run on this target. It wrote nothing
    // (a failure never touches the retained record), so the panel's pending
    // write belongs to the record still stored — it must NOT be dropped.
    h.runs.settle({ key: runKeyForCr(REF), status: 'failed' });
    await h.post({ type: 'noop' });
    await vi.advanceTimersByTimeAsync(DRAFT_WRITE_WINDOW_MS);

    const stored = h.stored();
    expect(stored?.ranAt).toBe(RAN_AT);
    expect(stored?.review.items.map((item) => item.id)).toEqual(['i1']);
    expect(stored?.review.verdicts['i1']?.verdict).toBe('accepted');
  });

  it('a re-run that is CANCELLED leaves the retained review and its fresh verdicts intact', async () => {
    vi.useFakeTimers();
    const h = await harness(retainedRecord(['i1']));
    await h.open();
    await h.post({ type: 'verdict', itemId: 'i1', verdict: 'accepted' });

    h.runs.settle({ key: runKeyForCr(REF), status: 'cancelled' });
    await h.post({ type: 'noop' });
    await vi.advanceTimersByTimeAsync(DRAFT_WRITE_WINDOW_MS);

    // Cancellation re-enters the retained record (flushing the pending
    // write first); the screen shows the review again, unchanged.
    expect(panel.webview.html).toContain('Finding i1');
    const stored = h.stored();
    expect(stored?.ranAt).toBe(RAN_AT);
    expect(stored?.review.verdicts['i1']?.verdict).toBe('accepted');
  });

  it('an in-flight run interrupted by a restart is reported interrupted, alongside an intact triage draft', async () => {
    vi.useFakeTimers();
    const h = await harness(retainedRecord(['i1']));
    await h.open();
    // A re-run is in flight, persistently recorded — what the manager writes
    // when it starts executing.
    const { InFlightRunStore, sweepInterruptedRuns } = await import('../app/reviewRunManager.js');
    const { ReviewRunStore } = await import('../app/reviewRuns.js');
    await new InFlightRunStore(h.deps.globalState).add({
      key: runKeyForCr(REF),
      podId: 'pod-1',
      refLabel: '#7',
      repoId: REF.repoId,
      crNumber: REF.number,
      startedAt: '2026-09-02T09:30:00.000Z',
    });
    // The reviewer triages meanwhile; the window losing focus flushes the
    // coalesced write before the editor goes down.
    await h.post({ type: 'verdict', itemId: 'i1', verdict: 'accepted' });
    handlers.windowState?.({ focused: false });

    // The restart: the sweep runs before anything paints (extension.ts).
    const swept = await sweepInterruptedRuns(h.deps.globalState);

    expect(swept).toBe(1);
    const run = new ReviewRunStore(h.deps.globalState).byRef().get(runKeyForCr(REF));
    expect(run?.outcome).toBe('interrupted');
    // Named with its own start time, not the sweep's.
    expect(run?.ranAt).toBe('2026-09-02T09:30:00.000Z');
    // The interruption is reported alongside the retained review, never in
    // place of it: the draft still carries the run's result and the triage.
    const stored = h.stored();
    expect(stored?.ranAt).toBe(RAN_AT);
    expect(stored?.review.verdicts['i1']?.verdict).toBe('accepted');
  });
});

// ---- task 10.3: what a triage session costs ------------------------------------

describe('a full triage session (task 10.3)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('opens, records ten verdicts and submits, without a platform call per verdict', async () => {
    const h = await harness(retainedRecord(Array.from({ length: 10 }, (_, i) => `i${i + 1}`)));
    await h.open();

    // What opening the target costs: the change-request lookup and the diff.
    // Everything after this is the session proper.
    const afterOpen = { ...world.calls };
    const writesAfterOpen = h.workspaceState.updates;

    for (let i = 1; i <= 10; i += 1) {
      await h.post({ type: 'verdict', itemId: `i${i}`, verdict: 'accepted', applyFix: false });
    }

    // Ten verdicts, zero platform calls. Before this change each render fired
    // onSidebarState, which refetched the whole pod — three calls a verdict,
    // thirty for this loop — and each verdict wrote the entire record.
    expect(world.calls).toEqual(afterOpen);
    expect(h.workspaceState.updates - writesAfterOpen).toBeLessThanOrEqual(1);

    // And the decisions are all there once the window closes: coalescing
    // collapses the writes, it does not drop any of the state they carried.
    await vi.advanceTimersByTimeAsync(DRAFT_WRITE_WINDOW_MS);
    const stored = h.stored();
    for (let i = 1; i <= 10; i += 1) {
      expect(stored?.review.verdicts[`i${i}`]?.verdict).toBe('accepted');
    }
  });
});

// ---- task 10.1 gap 3: a verdict reaches every screen showing the review's progress

describe("recording a verdict reaches every screen that shows the review's progress", () => {
  it('propagates through onSidebarState to the sidebar\'s triage region and the status bar', async () => {
    // The "no platform request" half of this scenario is covered throughout
    // this file already (e.g. task 10.3's assertion above). What is missing
    // is the AND clause: every screen showing the review's progress reflects
    // the new verdict. Driven for real — a real AppStore, VerdictSidebarProvider
    // and VerdictStatusBar, wired through onSidebarState exactly the way
    // extension.ts wires them (sidebar.setActiveReview + statusBar.setActiveReview) —
    // rather than asserting on a fake stand-in for either screen.
    const sidebarPod = pod();
    const podStoreFake = { activePod: sidebarPod, list: () => [sidebarPod] } as never;
    const appStore = new AppStore({
      podStore: podStoreFake,
      secrets: {} as never,
      reviewHistory: { list: () => [] } as never,
      baseSeconds: () => 60,
    });
    const sidebarView = { html: '', postMessage: vi.fn() };
    let sidebarMessageHandler: ((message: unknown) => void) | undefined;
    const sidebar = new VerdictSidebarProvider(podStoreFake, {
      appStore,
      extensionUri: {} as never,
      globalState: memoryStore() as never,
      openCr: () => undefined,
    });
    sidebar.resolveWebviewView({
      webview: {
        get html(): string {
          return sidebarView.html;
        },
        set html(value: string) {
          sidebarView.html = value;
        },
        postMessage: sidebarView.postMessage,
        onDidReceiveMessage: (handler: (message: unknown) => void) => {
          sidebarMessageHandler = handler;
          return { dispose: () => undefined };
        },
        options: undefined,
        cspSource: 'test:',
        asWebviewUri: undefined,
      },
      onDidDispose: () => ({ dispose: () => undefined }),
    } as never);
    // The sidebar's own first pod read (unrelated to the review) lands here.
    await new Promise((resolve) => setTimeout(resolve, 0));
    // The sidebar no longer reassigns its document while the page arms: updates
    // are owed until the page posts verdictReady, then go out as one regions
    // patch. The webview's own script would post this; simulate it.
    sidebarMessageHandler?.({ type: 'verdictReady' });
    // What the screen shows is the latest regions patch the page was sent.
    const sidebarRegions = (): string => {
      const messages = sidebarView.postMessage.mock.calls.map((call) => call[0] as { type: string; regions?: Record<string, string> });
      const last = messages.filter((message) => message.type === 'verdict:regions').at(-1);
      return Object.values(last?.regions ?? {}).join('\n');
    };

    const statusBar = new VerdictStatusBar();
    const verdictSegment = statusBarItems[0] as unknown as { text: string; tooltip: string };

    const h = await harness(retainedRecord(['i1', 'i2']));
    h.deps.onSidebarState = (state) => {
      sidebar.setActiveReview(state);
      statusBar.setActiveReview(state);
    };
    await h.open();

    // Baseline, before any triage: two undecided findings, nothing recorded.
    expect(sidebarRegions()).toContain('0 acc');
    expect(sidebarRegions()).toContain('2 left');
    expect(verdictSegment.tooltip).toContain('0 accepted, 0 rejected, 0 skipped');
    expect(verdictSegment.text).toContain('2 left');

    await h.post({ type: 'verdict', itemId: 'i1', verdict: 'accepted' });

    // Both screens reflect the actual new counts — not a string ("Verdict",
    // "acc"/"left" labels) that would read the same regardless of which
    // verdict was recorded, but the accepted/undecided numbers themselves.
    expect(sidebarRegions()).toContain('1 acc');
    expect(sidebarRegions()).toContain('1 left');
    expect(sidebarRegions()).toContain('1/2');
    expect(verdictSegment.tooltip).toContain('1 accepted, 0 rejected, 0 skipped');
    expect(verdictSegment.text).toContain('1 left');

    statusBar.dispose();
  });
});

// ---- triage-only messages are refused once `this.review` outlives triage ------

describe('triage-only messages are refused off the triage screen (this.review outlives triage)', () => {
  it('a verdict, undo, move and severity jump on the summary screen change nothing', async () => {
    const h = await harness(retainedRecord(['i1', 'i2']));
    await h.open();
    await h.post({ type: 'verdict', itemId: 'i1', verdict: 'accepted' });
    await h.post({ type: 'verdict', itemId: 'i2', verdict: 'rejected' });
    await h.post({ type: 'generateSummary' });
    // Flush point (D9): the whole editor window losing focus.
    handlers.windowState?.({ focused: false });
    expect(h.stored()?.review.verdicts['i1']?.verdict).toBe('accepted');
    expect(h.stored()?.review.verdicts['i2']?.verdict).toBe('rejected');
    // The summary screen's counts are computed from live state on every
    // render, so this line is the baseline the guarded attempts must not move.
    expect(panel.webview.html).toContain('1 accepted, 1 rejected, 0 skipped');

    const htmlBefore = panel.webview.html;
    panel.webview.postMessage.mockClear();

    // Selection is i2, the last decided finding (both items are severity
    // 'major' in this fixture) — delta:-1 and severity:'major' would both
    // move it to i1 if either message reached the switch.
    await h.post({ type: 'verdict', itemId: 'i1', verdict: 'rejected' });
    await h.post({ type: 'undo', itemId: 'i1' });
    await h.post({ type: 'move', delta: -1 });
    await h.post({ type: 'jumpSeverity', severity: 'major' });

    // None of the four reached the switch: no repaint at all, patched or full
    // (`setHtml` always carries a fresh nonce, so even a no-op render would
    // have changed this string).
    expect(panel.webview.postMessage).not.toHaveBeenCalled();
    expect(panel.webview.html).toBe(htmlBefore);

    handlers.windowState?.({ focused: false });
    expect(h.stored()?.review.verdicts['i1']?.verdict).toBe('accepted');
    expect(h.stored()?.review.verdicts['i2']?.verdict).toBe('rejected');

    // A harmless, unguarded message forces a fresh render off live state: if
    // the blocked verdict/undo had actually landed this would now read
    // "2 accepted, 0 rejected".
    await h.post({ type: 'dismissNotices' });
    expect(panel.webview.html).toContain('1 accepted, 1 rejected, 0 skipped');

    // And the selection the blocked move/jumpSeverity tried to change is
    // still i2, not i1: back on triage, the deck still shows i2 selected.
    await h.post({ type: 'backToTriage' });
    expect(panel.webview.html).toContain('data-item="i2"');
  });

  it('the same four are refused on the agent screen, where newRun keeps this.review from the retained triage', async () => {
    const seed = retainedRecord(['i1', 'i2']);
    seed.review.verdicts = { i1: { verdict: 'accepted', applyFix: false } };
    const h = await harness(seed);
    await h.open();
    // "Run a new review" over a retained result: the pickers open, but the
    // result stays retained until a new run actually succeeds (#newRun).
    await h.post({ type: 'newRun' });

    const htmlBefore = panel.webview.html;
    panel.webview.postMessage.mockClear();

    await h.post({ type: 'verdict', itemId: 'i1', verdict: 'rejected' });
    await h.post({ type: 'undo', itemId: 'i1' });
    await h.post({ type: 'move', delta: -1 });
    await h.post({ type: 'jumpSeverity', severity: 'major' });

    expect(panel.webview.postMessage).not.toHaveBeenCalled();
    expect(panel.webview.html).toBe(htmlBefore);

    handlers.windowState?.({ focused: false });
    expect(h.stored()?.review.verdicts['i1']?.verdict).toBe('accepted');
  });

  it('the same four are refused on the done screen, after a successful submit', async () => {
    const h = await harness(retainedRecord(['i1', 'i2']));
    await h.open();
    await h.post({ type: 'verdict', itemId: 'i1', verdict: 'accepted' });
    await h.post({ type: 'verdict', itemId: 'i2', verdict: 'rejected' });
    await h.post({ type: 'generateSummary' });
    await h.post({ type: 'submit' });
    expect(h.stored()?.submittedAt).toBeDefined();
    expect(h.stored()?.review.verdicts['i1']?.verdict).toBe('accepted');

    const htmlBefore = panel.webview.html;
    panel.webview.postMessage.mockClear();

    await h.post({ type: 'verdict', itemId: 'i1', verdict: 'rejected' });
    await h.post({ type: 'undo', itemId: 'i1' });
    await h.post({ type: 'move', delta: -1 });
    await h.post({ type: 'jumpSeverity', severity: 'major' });

    expect(panel.webview.postMessage).not.toHaveBeenCalled();
    expect(panel.webview.html).toBe(htmlBefore);

    handlers.windowState?.({ focused: false });
    expect(h.stored()?.review.verdicts['i1']?.verdict).toBe('accepted');
  });

  it('on the triage screen itself, all four still take effect — the guard is scoped, not a kill switch', async () => {
    const h = await harness(retainedRecord(['i1', 'i2']));
    await h.open();
    await h.post({ type: 'verdictReady' });
    panel.webview.postMessage.mockClear();

    await h.post({ type: 'verdict', itemId: 'i1', verdict: 'accepted' });
    await h.post({ type: 'undo', itemId: 'i1' });
    await h.post({ type: 'move', delta: 1 });
    await h.post({ type: 'jumpSeverity', severity: 'major' });

    const patches = panel.webview.postMessage.mock.calls
      .map((call) => call[0] as { type: string })
      .filter((message) => message.type === 'verdict:regions');
    expect(patches).toHaveLength(4);

    // undo really cleared the recorded verdict back to undecided.
    handlers.windowState?.({ focused: false });
    expect(h.stored()?.review.verdicts['i1']).toBeUndefined();
  });

  it('refuses the palette path the same way: codeVerdict.acceptItem on the summary screen changes nothing', async () => {
    const h = await harness(retainedRecord(['i1', 'i2']));
    await h.open();
    await h.post({ type: 'verdict', itemId: 'i1', verdict: 'accepted' });
    await h.post({ type: 'verdict', itemId: 'i2', verdict: 'rejected' });
    await h.post({ type: 'generateSummary' });
    handlers.windowState?.({ focused: false });
    expect(h.stored()?.review.verdicts['i2']?.verdict).toBe('rejected');

    // `codeVerdict.acceptItem` has no screen condition of its own — it is a
    // palette entry, reachable however the reviewer got here.
    const { ReviewFlowPanel } = await import('./reviewFlow.js');
    const vscode = await import('vscode');
    const toast = 'Verdict: this works on the triage screen only.';
    vi.mocked(vscode.window.showInformationMessage).mockClear();
    const dispatched = ReviewFlowPanel.handleCommand('codeVerdict.acceptItem');

    expect(dispatched).toBe(true);
    handlers.windowState?.({ focused: false });
    // The command built a message for i2 (the last decided finding, still
    // selected) — but it never reached the switch: still rejected.
    expect(h.stored()?.review.verdicts['i2']?.verdict).toBe('rejected');
    expect(panel.webview.html).toContain('1 accepted, 1 rejected, 0 skipped');
    // The palette is never silent: the reviewer is told, once.
    expect(vi.mocked(vscode.window.showInformationMessage).mock.calls.filter((c) => c[0] === toast)).toHaveLength(1);

    // A move command is refused the same way.
    vi.mocked(vscode.window.showInformationMessage).mockClear();
    expect(ReviewFlowPanel.handleCommand('codeVerdict.nextItem')).toBe(true);
    expect(vi.mocked(vscode.window.showInformationMessage).mock.calls.filter((c) => c[0] === toast)).toHaveLength(1);
  });

  it('palette Accept on the triage screen shows no triage-only toast', async () => {
    const h = await harness(retainedRecord(['i1', 'i2']));
    await h.open();
    const { ReviewFlowPanel } = await import('./reviewFlow.js');
    const vscode = await import('vscode');
    vi.mocked(vscode.window.showInformationMessage).mockClear();

    expect(ReviewFlowPanel.handleCommand('codeVerdict.acceptItem')).toBe(true);
    await vi.waitFor(() => expect(h.stored()).toBeDefined());
    expect(vi.mocked(vscode.window.showInformationMessage).mock.calls.filter((c) => c[0] === 'Verdict: this works on the triage screen only.')).toHaveLength(0);
  });
});

// ---- the buttons on the in-diff comment thread --------------------------------

describe('the in-diff thread buttons act while the review tab is not focused', () => {
  // The reviewer clicked in the file beside the review: the tab is no longer active.
  const unfocusTab = (): void => {
    panel.active = false;
    handlers.viewState?.({ webviewPanel: { active: false, visible: true } });
  };

  it('records the verdict on the finding the thread shows, not the selected one', async () => {
    const h = await harness(retainedRecord(['i1', 'i2']));
    await h.open();
    // i1 is selected; the thread (the file beside the review) shows i2.
    const thread = {};
    world.shownThread = { thread, itemId: 'i2' };
    unfocusTab();

    const { ReviewFlowPanel } = await import('./reviewFlow.js');
    expect(ReviewFlowPanel.handleCommand('codeVerdict.rejectItem', thread)).toBe(true);

    handlers.windowState?.({ focused: false });
    expect(h.stored()?.review.verdicts['i2']?.verdict).toBe('rejected');
    expect(h.stored()?.review.verdicts['i1']).toBeUndefined();
  });

  it('refuses a thread that is not the one on screen', async () => {
    const h = await harness(retainedRecord(['i1', 'i2']));
    await h.open();
    world.shownThread = { thread: {}, itemId: 'i2' };
    unfocusTab();

    const { ReviewFlowPanel } = await import('./reviewFlow.js');
    expect(ReviewFlowPanel.handleCommand('codeVerdict.acceptItem', {})).toBe(false);

    handlers.windowState?.({ focused: false });
    expect(h.stored()?.review.verdicts['i1']).toBeUndefined();
    expect(h.stored()?.review.verdicts['i2']).toBeUndefined();
  });

  it('still refuses the palette path (no thread) while the tab is not focused', async () => {
    const h = await harness(retainedRecord(['i1', 'i2']));
    await h.open();
    world.shownThread = { thread: {}, itemId: 'i2' };
    unfocusTab();

    const { ReviewFlowPanel } = await import('./reviewFlow.js');
    expect(ReviewFlowPanel.handleCommand('codeVerdict.acceptItem')).toBe(false);

    handlers.windowState?.({ focused: false });
    expect(h.stored()?.review.verdicts['i1']).toBeUndefined();
  });

  it('takes the thread route for the three verdict buttons only', async () => {
    const h = await harness(retainedRecord(['i1', 'i2']));
    await h.open();
    const thread = {};
    world.shownThread = { thread, itemId: 'i2' };
    unfocusTab();

    const { ReviewFlowPanel } = await import('./reviewFlow.js');
    expect(ReviewFlowPanel.handleCommand('codeVerdict.nextItem', thread)).toBe(false);
  });

  it('changes nothing when the triage screen is not showing', async () => {
    const h = await harness(retainedRecord(['i1', 'i2']));
    await h.open();
    await h.post({ type: 'verdict', itemId: 'i1', verdict: 'accepted' });
    await h.post({ type: 'verdict', itemId: 'i2', verdict: 'rejected' });
    await h.post({ type: 'generateSummary' });
    const thread = {};
    world.shownThread = { thread, itemId: 'i2' };
    unfocusTab();

    const { ReviewFlowPanel } = await import('./reviewFlow.js');
    ReviewFlowPanel.handleCommand('codeVerdict.acceptItem', thread);

    handlers.windowState?.({ focused: false });
    expect(h.stored()?.review.verdicts['i2']?.verdict).toBe('rejected');
  });
});

// ---- the context key that arms the triage chords ------------------------------

describe('verdict.reviewTriageFocus follows the screen as well as the focus', () => {
  /** The last value published for a context key, or undefined if it was never set. */
  const published = (key: string): unknown => {
    const calls = executeCommand.mock.calls.filter((call) => call[0] === 'setContext' && call[1] === key);
    return calls.at(-1)?.[2];
  };

  it('is true on the triage screen and false on every other screen of the review', async () => {
    const h = await harness(retainedRecord(['i1', 'i2']));
    await h.open();
    expect(published('verdict.reviewTriageFocus')).toBe(true);
    // Its sibling is the inverse here: the context area belongs to the agent screen.
    expect(published('verdict.reviewContextFocus')).toBe(false);

    await h.post({ type: 'verdict', itemId: 'i1', verdict: 'accepted' });
    await h.post({ type: 'verdict', itemId: 'i2', verdict: 'rejected' });
    await h.post({ type: 'generateSummary' });
    expect(published('verdict.reviewTriageFocus')).toBe(false);

    await h.post({ type: 'backToTriage' });
    expect(published('verdict.reviewTriageFocus')).toBe(true);

    await h.post({ type: 'newRun' });
    expect(published('verdict.reviewTriageFocus')).toBe(false);
    expect(published('verdict.reviewContextFocus')).toBe(true);
  });

  it('goes false when the tab stops being the active one, without the screen changing', async () => {
    const h = await harness(retainedRecord(['i1', 'i2']));
    await h.open();
    expect(published('verdict.reviewTriageFocus')).toBe(true);

    // The reason the key cannot be screen alone: the reviewer is still on
    // triage, but their keystrokes are going somewhere else entirely — the
    // file in-diff mode opened beside the review, for instance.
    handlers.viewState?.({ webviewPanel: { active: false, visible: true } });
    expect(published('verdict.reviewTriageFocus')).toBe(false);
    expect(published('verdict.reviewFocus')).toBe(false);

    handlers.viewState?.({ webviewPanel: { active: true, visible: true } });
    expect(published('verdict.reviewTriageFocus')).toBe(true);
  });

  it('goes false when the route is left, so a departed panel cannot arm the keys', async () => {
    const h = await harness(retainedRecord(['i1', 'i2']));
    await h.open();
    expect(published('verdict.reviewTriageFocus')).toBe(true);

    handlers.dispose?.();
    expect(published('verdict.reviewTriageFocus')).toBe(false);
    expect(published('verdict.reviewFocus')).toBe(false);
  });
});

// ---- clean-screen approve navigates back to the dashboard ---------------------

describe('approving from the clean screen', () => {
  /** `executeCommand` also carries `setContext` traffic — narrow to the navigation call. */
  const openedDashboard = (): boolean =>
    executeCommand.mock.calls.some((call) => call[0] === COMMANDS.openDashboard);

  it('navigates to the dashboard once the platform accepts the approval', async () => {
    const h = await harness();
    await h.open();
    executeCommand.mockClear();

    await h.post({ type: 'approve' });

    const vscode = await import('vscode');
    expect(vscode.window.showInformationMessage).toHaveBeenCalledWith(
      expect.stringContaining('approved'),
    );
    expect(openedDashboard()).toBe(true);
  });

  it('stays put and reports the error when the platform refuses the approval', async () => {
    world.approve = () => Promise.reject(new Error('not a reviewer'));
    const h = await harness();
    await h.open();
    executeCommand.mockClear();
    const titleBeforeApprove = panel.title;

    await h.post({ type: 'approve' });

    const vscode = await import('vscode');
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining('not a reviewer'),
    );
    expect(openedDashboard()).toBe(false);
    // The failed approve re-rendered whatever screen it was already on
    // (onMessage's catch) rather than the surface navigating anywhere —
    // the tab title is deterministic per screen, unlike the nonce-bearing
    // html, so it is what proves nothing moved.
    expect(panel.title).toBe(titleBeforeApprove);
  });

  it('does not navigate when the panel is disposed before the approval resolves', async () => {
    let releaseApprove!: () => void;
    world.approve = () => new Promise<void>((resolve) => {
      releaseApprove = resolve;
    });
    const h = await harness();
    await h.open();
    executeCommand.mockClear();

    void h.post({ type: 'approve' });
    await vi.waitFor(() => expect(releaseApprove).toBeTypeOf('function'));

    handlers.dispose?.();
    releaseApprove();
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(openedDashboard()).toBe(false);
  });
});

// ---- C68 — every click answers at once, and "done" means the next screen shows ----

describe('click feedback on the review screen (C68)', () => {
  /** What the page would be told, in order, with the document at the moment of each done. */
  function record(): { events: string[]; htmlAtDone: string[]; sent: (type: string) => Array<Record<string, unknown>> } {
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
    return {
      events,
      htmlAtDone,
      sent: (type) => panel.webview.postMessage.mock.calls
        .map((call) => call[0] as Record<string, unknown>)
        .filter((m) => m.type === type),
    };
  }

  const runRecord = (): RunRecord => ({ key: runKeyForCr(REF), status: 'queued', lifecycle: 'queued' } as RunRecord);

  afterEach(() => {
    panel.webview.postMessage.mockReset();
  });

  it('run: both stages are posted before the model reply lands, and done only once the Running screen shows', async () => {
    const h = await harness();
    await h.open();
    const log = record();
    h.runs.trigger.mockReturnValue(runRecord());
    let releaseModels!: (models: Array<{ id: string; label: string }>) => void;
    world.discoverModels.mockImplementationOnce(() => new Promise((resolve) => { releaseModels = resolve; }));

    const dispatched = handlers.message?.({ type: 'run', clickId: 'c1' }) as Promise<void>;
    await vi.waitFor(() => expect(releaseModels).toBeTypeOf('function'));
    expect(log.events).toEqual(['stage:Preparing the review…', 'stage:Checking the model…']);
    expect(log.sent('verdict:stage').every((m) => m.clickId === 'c1')).toBe(true);

    releaseModels([{ id: 'lm:acme/turbo', label: 'Turbo' }]);
    await dispatched;
    expect(log.events).toEqual(['stage:Preparing the review…', 'stage:Checking the model…', 'done']);
    expect(log.htmlAtDone[0]).toContain('data-flow-screen="running"');
  });

  it.each(['rerun', 'retryRun'])('%s: done waits for the Running screen too, not for nothing', async (type) => {
    const h = await harness();
    await h.open();
    const log = record();
    h.runs.trigger.mockReturnValue(runRecord());
    let releaseModels!: (models: Array<{ id: string; label: string }>) => void;
    world.discoverModels.mockImplementationOnce(() => new Promise((resolve) => { releaseModels = resolve; }));

    const dispatched = handlers.message?.({ type, clickId: 'c2' }) as Promise<void>;
    await vi.waitFor(() => expect(releaseModels).toBeTypeOf('function'));
    expect(log.events).not.toContain('done');
    releaseModels([{ id: 'lm:acme/turbo', label: 'Turbo' }]);
    await dispatched;
    expect(log.events.at(-1)).toBe('done');
    expect(log.htmlAtDone[0]).toContain('data-flow-screen="running"');
  });

  /** A retained review with one accepted finding, on the summary screen. */
  async function onSummary(): Promise<Harness> {
    const h = await harness(retainedRecord(['i1']));
    await h.open();
    await h.post({ type: 'verdict', itemId: 'i1', verdict: 'accepted' });
    await h.post({ type: 'generateSummary' });
    return h;
  }

  /** Holds every draft write open, so the flush before a submit cannot finish until `release()`. */
  function holdDraftWrites(h: Harness): { release: () => void; held: () => number } {
    const realUpdate = h.workspaceState.update.bind(h.workspaceState);
    const releasers: Array<() => void> = [];
    h.workspaceState.update = (key, value) => new Promise<void>((resolve) => {
      releasers.push(() => { void Promise.resolve(realUpdate(key, value)).then(() => resolve()); });
    });
    return {
      // Releasing also puts the real write back: later writes (the submit ledger) must not be held.
      release: () => {
        h.workspaceState.update = realUpdate;
        for (const release of releasers.splice(0)) release();
      },
      held: () => releasers.length,
    };
  }

  it('submit: the stage comes first, done comes when the Submitting screen shows, before the posting ends', async () => {
    const h = await onSummary();
    const log = record();
    const flush = holdDraftWrites(h);
    let releasePost!: () => void;
    world.submitReview = (submission) => new Promise((resolve) => {
      log.events.push('platform:submit');
      releasePost = () => resolve(defaultSubmitReview(submission));
    });

    const dispatched = handlers.message?.({ type: 'submit', clickId: 'c3' }) as Promise<void>;
    // The stage is out while the draft flush is still held, and the click is not done:
    // the Submitting screen only shows after the flush.
    await vi.waitFor(() => expect(flush.held()).toBeGreaterThan(0));
    expect(log.events).toEqual(['stage:Saving your decisions…']);
    flush.release();
    await dispatched;
    // Done has been sent while the platform call is still held open.
    expect(log.events[0]).toBe('stage:Saving your decisions…');
    expect(log.events).toContain('done');
    expect(log.events.indexOf('stage:Saving your decisions…')).toBeLessThan(log.events.indexOf('done'));
    expect(log.htmlAtDone[0]).toContain('data-flow-screen="submitting"');

    // The platform call is in flight (held) and the click has already been answered.
    await vi.waitFor(() => expect(releasePost).toBeTypeOf('function'));
    log.events.push('posting:ends');
    expect(log.events.indexOf('done')).toBeLessThan(log.events.indexOf('posting:ends'));
    releasePost();
    await vi.waitFor(() => expect(panel.webview.html).toContain('data-flow-screen="done"'));
    // One answer per click, however the posting ends.
    expect(log.sent('verdict:done')).toHaveLength(1);
  });

  it('submit: a second click during the draft flush does not take over the first click\'s done', async () => {
    const h = await onSummary();
    const log = record();
    const flush = holdDraftWrites(h);
    let releasePost!: () => void;
    world.submitReview = (submission) => new Promise((resolve) => {
      releasePost = () => resolve(defaultSubmitReview(submission));
    });

    const first = handlers.message?.({ type: 'submit', clickId: 'c5' }) as Promise<void>;
    await vi.waitFor(() => expect(flush.held()).toBeGreaterThan(0));
    // The impatient second click, while the flush is still held.
    const second = handlers.message?.({ type: 'submit', clickId: 'c6' }) as Promise<void>;
    await second;
    flush.release();

    // The first click is done when the Submitting screen shows, with the
    // platform call still held open — not after the whole posting.
    await vi.waitFor(() => expect(log.sent('verdict:done').map((m) => m.clickId)).toContain('c5'));
    expect(releasePost).toBeTypeOf('function');
    expect(panel.webview.html).toContain('data-flow-screen="submitting"');
    await first;
    releasePost();
    await vi.waitFor(() => expect(panel.webview.html).toContain('data-flow-screen="done"'));
    expect(log.sent('verdict:done').filter((m) => m.clickId === 'c5')).toHaveLength(1);
    expect(world.calls.submits).toBe(1);
  });

  it('retrySubmit: the same, after a failed first attempt', async () => {
    const h = await onSummary();
    world.submitReview = () => Promise.resolve({
      comments: [{ key: 'i1', ok: false, error: { message: 'the platform said no' } }],
      summaryPosted: false,
      requestChangesApplied: false,
      postedAsSingleReview: true,
    } as unknown as SubmitResult);
    await h.post({ type: 'submit' });
    expect(panel.webview.html).toContain('data-flow-screen="summary"');

    const log = record();
    let releasePost!: () => void;
    world.submitReview = (submission) => new Promise((resolve) => {
      releasePost = () => resolve(defaultSubmitReview(submission));
    });
    // Nothing is left to flush after a failed attempt, so unlike the first
    // submit there is no draft write to hold open here.
    await (handlers.message?.({ type: 'retrySubmit', clickId: 'c4' }) as Promise<void>);
    expect(log.events[0]).toBe('stage:Saving your decisions…');
    expect(log.events).toContain('done');
    expect(log.htmlAtDone[0]).toContain('data-flow-screen="submitting"');
    await vi.waitFor(() => expect(releasePost).toBeTypeOf('function'));
    releasePost();
    await vi.waitFor(() => expect(panel.webview.html).toContain('data-flow-screen="done"'));
  });

  it('submit: a refused click (not on the summary screen) is still answered', async () => {
    const h = await harness(retainedRecord(['i1']));
    await h.open();
    const log = record();
    await (handlers.message?.({ type: 'submit', clickId: 'c5' }) as Promise<void>);
    expect(log.events).toEqual(['stage:Saving your decisions…', 'done']);
  });

  it('approve: the stage is posted before the held reply lands, and done follows it', async () => {
    let releaseApprove!: () => void;
    world.approve = () => new Promise<void>((resolve) => { releaseApprove = resolve; });
    const h = await harness();
    await h.open();
    const log = record();

    const dispatched = handlers.message?.({ type: 'approve', clickId: 'c6' }) as Promise<void>;
    await vi.waitFor(() => expect(releaseApprove).toBeTypeOf('function'));
    expect(log.events).toEqual(['stage:Approving…']);
    releaseApprove();
    await dispatched;
    expect(log.events).toEqual(['stage:Approving…', 'done']);
  });

  it('approve that the platform refuses: the existing pop-up still shows, and the click is still answered', async () => {
    world.approve = () => Promise.reject(new Error('not a reviewer'));
    const h = await harness();
    await h.open();
    const log = record();
    await (handlers.message?.({ type: 'approve', clickId: 'c7' }) as Promise<void>);
    const vscode = await import('vscode');
    expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(expect.stringContaining('not a reviewer'));
    expect(log.events).toEqual(['stage:Approving…', 'done']);
  });

  it('reanchor: the stage is posted before the new diff lands, and done follows it', async () => {
    const h = await harness(retainedRecord(['i1']));
    await h.open();
    const log = record();
    let releaseDiff!: () => void;
    world.diffGate = new Promise<void>((resolve) => { releaseDiff = resolve; });

    const dispatched = handlers.message?.({ type: 'reanchor', clickId: 'c8' }) as Promise<void>;
    await vi.waitFor(() => expect(world.calls.diffs).toBeGreaterThan(1));
    expect(log.events).toEqual(['stage:Loading the new diff…']);
    releaseDiff();
    await dispatched;
    expect(log.events).toEqual(['stage:Loading the new diff…', 'done']);
  });

  it('retryLoad: the stage is posted before the diff lands, and done follows the load', async () => {
    const h = await harness();
    await h.open();
    const log = record();
    let releaseDiff!: () => void;
    world.diffGate = new Promise<void>((resolve) => { releaseDiff = resolve; });

    const dispatched = handlers.message?.({ type: 'retryLoad', clickId: 'c9' }) as Promise<void>;
    await vi.waitFor(() => expect(world.calls.diffs).toBeGreaterThan(1));
    expect(log.events).toEqual(['stage:Loading the diff…']);
    releaseDiff();
    await dispatched;
    expect(log.events).toEqual(['stage:Loading the diff…', 'done']);
  });

  it('a palette command on the open review (Run review) shows the stage line like a click: host-made id, stages first, done when the Running screen shows', async () => {
    const h = await harness();
    await h.open();
    const log = record();
    h.runs.trigger.mockReturnValue(runRecord());
    let releaseModels!: (models: Array<{ id: string; label: string }>) => void;
    world.discoverModels.mockImplementationOnce(() => new Promise((resolve) => { releaseModels = resolve; }));
    const { ReviewFlowPanel } = await import('./reviewFlow.js');

    expect(ReviewFlowPanel.handleCommand('codeVerdict.runReview')).toBe(true);
    await vi.waitFor(() => expect(releaseModels).toBeTypeOf('function'));
    expect(log.events).toEqual(['stage:Preparing the review…', 'stage:Checking the model…']);
    expect(log.sent('verdict:stage').every((m) => String(m.clickId).startsWith('h:'))).toBe(true);

    releaseModels([{ id: 'lm:acme/turbo', label: 'Turbo' }]);
    await vi.waitFor(() => expect(log.events.at(-1)).toBe('done'));
    expect(log.htmlAtDone[0]).toContain('data-flow-screen="running"');
  });

  it('a palette command with no stage of its own (Next item) still gets a click id and a done', async () => {
    const h = await harness(retainedRecord(['i1', 'i2']));
    await h.open();
    const log = record();
    const { ReviewFlowPanel } = await import('./reviewFlow.js');

    expect(ReviewFlowPanel.handleCommand('codeVerdict.nextItem')).toBe(true);
    await vi.waitFor(() => expect(log.events.at(-1)).toBe('done'));
    expect(log.events[0]).toBe('stage:Working…');
  });

  it('openWeb: done waits for openExternal, and a page that could not open is said so on the stage line (C70)', async () => {
    const h = await harness();
    await h.open();
    const log = record();
    const vscode = await import('vscode');
    let settle!: (opened: boolean) => void;
    vi.mocked(vscode.env.openExternal).mockImplementationOnce(() => new Promise<boolean>((resolve) => { settle = resolve; }));

    const dispatched = handlers.message?.({ type: 'openWeb', url: 'https://example.test/pr/7', clickId: 'c20' }) as Promise<void>;
    await vi.waitFor(() => expect(settle).toBeTypeOf('function'));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(log.sent('verdict:done')).toEqual([]);

    settle(false);
    await dispatched;
    expect(log.sent('verdict:done')).toEqual([{ type: 'verdict:done', clickId: 'c20', ok: false, error: 'Could not open the page' }]);
  });

  it('openWeb on another host never reaches VS Code and ends with the error on the stage line (C70)', async () => {
    const h = await harness();
    await h.open();
    const log = record();
    const vscode = await import('vscode');
    vi.mocked(vscode.env.openExternal).mockClear();

    await (handlers.message?.({ type: 'openWeb', url: 'https://example.test.evil.example/pr/7', clickId: 'c22' }) as Promise<void>);
    expect(vscode.env.openExternal).not.toHaveBeenCalled();
    expect(log.sent('verdict:done')).toEqual([{ type: 'verdict:done', clickId: 'c22', ok: false, error: 'Could not open the page' }]);
  });

  it('openWeb that opens is done with ok (C70)', async () => {
    const h = await harness();
    await h.open();
    const log = record();
    const vscode = await import('vscode');
    vi.mocked(vscode.env.openExternal).mockImplementationOnce(() => Promise.resolve(true));

    await (handlers.message?.({ type: 'openWeb', url: 'https://example.test/pr/7', clickId: 'c21' }) as Promise<void>);
    expect(log.sent('verdict:done')).toEqual([{ type: 'verdict:done', clickId: 'c21', ok: true }]);
  });

  it('a click that arrives as typed text (setInstructions) is not a click: no stage, no done', async () => {
    const h = await harness();
    await h.open();
    const log = record();
    await h.post({ type: 'setInstructions', text: 'Review #file:a.ts' });
    expect(log.events).toEqual([]);
  });
});

// ---- opening a review takes the CR and work items from a fresh shared store ----

describe('opening a review reuses a fresh store instead of listing again', () => {
  const OTHER_REPO = 'acme/other';

  function workItem(repoId: string, number: string, title: string, updatedAt: string): WorkItem {
    return {
      id: `${repoId}#${number}`,
      repoId,
      number,
      title,
      description: `${title} body`,
      state: 'open',
      updatedAt,
      webUrl: `https://example.test/${repoId}/issues/${number}`,
    };
  }

  /** What `runs.trigger` was handed as the review context. */
  function triggeredContext(h: Harness): unknown {
    const input = h.runs.trigger.mock.calls[0]?.[0] as { target: { reviewContext?: unknown } };
    return input.target.reviewContext;
  }

  async function startRun(h: Harness): Promise<unknown> {
    h.runs.trigger.mockReturnValue({ key: runKeyForCr(REF), status: 'queued', lifecycle: 'queued' } as RunRecord);
    void h.post({ type: 'run' });
    await vi.waitFor(() => expect(h.runs.trigger).toHaveBeenCalled());
    return triggeredContext(h);
  }

  function withStore(h: Harness, held: { changeRequests: unknown[]; workItems: WorkItem[] } | undefined) {
    const peekFresh = vi.fn(() => held);
    h.deps.appStore = { peekFresh } as unknown as ReviewFlowDeps['appStore'];
    return peekFresh;
  }

  it('a fresh store holding the CR means no list call and no work-item call, and the diff is still fetched once', async () => {
    const h = await harness();
    withStore(h, { changeRequests: [changeRequest()], workItems: [] });
    await h.open();
    expect(world.calls).toMatchObject({ changeRequests: 0, workItems: 0, diffs: 1 });
  });

  it('a held CR whose head differs from the live diff is dropped: both lists are fetched live and no stale banner shows', async () => {
    // The store holds the CR at an older head (a push landed inside the
    // freshness window). The retained review was made at the live head, so a
    // held head would wrongly read as "the branch moved".
    const h = await harness(retainedRecord(['i1', 'i2']));
    withStore(h, { changeRequests: [{ ...changeRequest(), headSha: 'old-head' }], workItems: [] });
    await h.open();
    expect(world.calls).toMatchObject({ changeRequests: 1, workItems: 1, diffs: 1 });
    expect(panel.webview.html).not.toContain('New commits on');
    expect(panel.webview.html).not.toContain('old-head');
  });

  it('a stale store (nothing fresh) fetches the list and the work items as before', async () => {
    const h = await harness();
    withStore(h, undefined);
    await h.open();
    expect(world.calls).toMatchObject({ changeRequests: 1, workItems: 1, diffs: 1 });
  });

  it('a fresh store that does not hold this CR fetches the list and the work items as before', async () => {
    const h = await harness();
    withStore(h, { changeRequests: [changeRequest(REF_B, 'Change B')], workItems: [] });
    await h.open();
    expect(world.calls).toMatchObject({ changeRequests: 1, workItems: 1, diffs: 1 });
  });

  it('builds the same review context from the pod-wide store as from a per-repo fetch, even with more links than the cap and a cross-repo number clash', async () => {
    // Seven links (the cap is five), in an order unlike the store's
    // updatedAt-descending order, and #3 exists only in ANOTHER repo: a
    // per-repo fetch leaves it unresolved, a pod-wide scan would resolve it.
    const description = ['7', '3', '1', '6', '2', '5', '4'].map((n) => `Part-of: #${n}`).join('\n');
    const cr = { ...changeRequest(), description };
    const own = ['1', '2', '4', '5', '6', '7'].map((n, i) => workItem(REF.repoId, n, `Own ${n}`, `2026-08-0${i + 1}T00:00:00Z`));
    const other = [workItem(OTHER_REPO, '3', 'Foreign 3', '2026-09-30T00:00:00Z'), workItem(OTHER_REPO, '1', 'Foreign 1', '2026-09-29T00:00:00Z')];
    const storeOrder = [...other, ...own].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

    // Today's path: per-repo fetch (API order, one repo).
    world.changeRequests = [cr];
    world.workItems = [...own].reverse();
    const fetched = await harness();
    withStore(fetched, undefined);
    await fetched.open();
    const fromFetch = await startRun(fetched);
    expect(world.calls.workItems).toBe(1);
    handlers.dispose?.();

    // Held path: pod-wide store data.
    world.calls = { changeRequests: 0, diffs: 0, workItems: 0, submits: 0 };
    const held = await harness();
    withStore(held, { changeRequests: [cr], workItems: storeOrder });
    await held.open();
    const fromHeld = await startRun(held);
    expect(world.calls).toMatchObject({ changeRequests: 0, workItems: 0 });

    expect(fromHeld).toEqual(fromFetch);
    const items = (fromHeld as { linkedItems: Array<{ number: string; resolved: boolean }> }).linkedItems;
    expect(items.map((i) => i.number)).toEqual(['7', '3', '1', '6', '2', '5', '4']);
    expect(items.find((i) => i.number === '3')?.resolved).toBe(false);
  });
});

describe('linked items switched off on the Run screen reach the run as removed numbers (review-context-controls)', () => {
  async function runAfter(switchedOff: readonly string[]): Promise<{ target: { reviewContext?: { linkedItems: Array<{ number: string }> }; removedLinkedItemNumbers?: string[] } }> {
    world.changeRequests = [{ ...changeRequest(), description: 'Part-of: #7\nPart-of: #8' }];
    const h = await harness();
    await h.open();
    for (const itemId of switchedOff) await h.post({ type: 'toggleAutoContextItem', itemId });
    h.runs.trigger.mockReturnValue({ key: runKeyForCr(REF), status: 'queued', lifecycle: 'queued' } as RunRecord);
    void h.post({ type: 'run' });
    await vi.waitFor(() => expect(h.runs.trigger).toHaveBeenCalled());
    return h.runs.trigger.mock.calls[0]?.[0] as Awaited<ReturnType<typeof runAfter>>;
  }

  it('one item off: its number is recorded, the other is still in the context', async () => {
    const input = await runAfter(['auto:linked:0:7']);
    expect(input.target.removedLinkedItemNumbers).toEqual(['7']);
    expect(input.target.reviewContext?.linkedItems.map((item) => item.number)).toEqual(['8']);
  });

  it('nothing off: nothing is recorded as removed', async () => {
    const input = await runAfter([]);
    expect(input.target.removedLinkedItemNumbers ?? []).toEqual([]);
  });

  it('every item off, so no context is sent at all: the removed numbers are still recorded', async () => {
    const input = await runAfter(['auto:title', 'auto:description', 'auto:linked:0:7', 'auto:linked:1:8']);
    expect(input.target.reviewContext).toBeUndefined();
    expect(input.target.removedLinkedItemNumbers).toEqual(['7', '8']);
  });
});

describe('the header ref is a site link only for an address on the pod\'s own host (C70)', () => {
  const headerLinks = (): string[] => {
    const doc = new JSDOM(panel.webview.html, { virtualConsole: new VirtualConsole() }).window.document;
    return [...doc.querySelectorAll('.subline a.web-link')].map((a) => a.getAttribute('href') ?? '');
  };

  it('links the ref when the address is on the pod host', async () => {
    const h = await harness();
    await h.open();
    expect(headerLinks()).toContain(`https://example.test/pr/${REF.number}`);
  });

  it('is plain text when the address is on another host', async () => {
    world.changeRequests = [{ ...changeRequest(), webUrl: `https://other.example/pr/${REF.number}` }, changeRequest(REF_B, 'Change B')];
    const h = await harness();
    await h.open();
    expect(headerLinks().filter((href) => href.includes('/pr/'))).toEqual([]);
  });

  it('is plain text in the demo pod', async () => {
    const h = await harness();
    (h.deps.podStore as unknown as { activePod: unknown }).activePod = { ...pod(), id: DEMO_POD_ID };
    await h.open();
    expect(headerLinks().filter((href) => href.includes('/pr/'))).toEqual([]);
  });
});

// ---- #70: the screen draws the revision that was reviewed ----------------------
//
// The forge is asked for its *current* diff for everything it alone can answer
// (is the head stale, which lines moved, where a comment lands). What the screen
// DRAWS — the counts, the diff lines, the sidebar totals — must be the pair the
// run read, taken from the reviewed-diff dependency (local git), and must never
// fall back to the forge's diff.

const UNAVAILABLE_LINE = "The reviewed version of this change isn't available on this computer, so its diff can't be shown.";

const FORGE_SHAPES = [
  ['a GitHub-shaped stand-in (refs carry a commit id)', { commitId: 'bbbb' }],
  ['a GitLab-shaped stand-in (refs are the diff_refs triple)', { diff_refs: { base_sha: 'base-bbbb', start_sha: 'start-bbbb', head_sha: 'bbbb' } }],
] as const;

/** What the forge says after the author force-pushed: head `bbbb`, other lines, 2 files and +5 where the review read 3 files and +3. */
function forcePushedForge(refs: unknown): ChangeRequestDiff {
  return {
    ref: REF,
    baseSha: 'base-bbbb',
    headSha: 'bbbb',
    files: [
      { oldPath: 'src/a.ts', newPath: 'src/a.ts', diff: '@@ -1 +1,3 @@\n+const FORGE_ONLY = 9;\n+const FORGE_TWO = 8;\n+const a = 1;' },
      { oldPath: 'src/z.ts', newPath: 'src/z.ts', diff: '@@ -1 +1,2 @@\n+const FORGE_THREE = 7;\n+const z = 26;' },
    ],
    anchorRefs: refs,
  };
}

function occurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** A message the panel ignores, so a test can let pending work land without repainting anything itself. */
function settle(h: Harness): Promise<void> {
  return h.post({ type: 'askDraft', itemId: 'no-such-finding', text: '' });
}

/** The summary screen is where the header's file count and line totals are drawn. */
async function toSummary(h: Harness, itemIds: string[]): Promise<void> {
  for (const itemId of itemIds) await h.post({ type: 'verdict', itemId, verdict: 'accepted' });
  await h.post({ type: 'generateSummary' });
}

const diffLine = (text: string): string => `<span class="diff-text">${text}</span>`;

describe.each(FORGE_SHAPES)('the review screen draws the reviewed revision, not the forge’s current one — %s', (_name, refs) => {
  beforeEach(() => {
    world.forgeDiff = () => forcePushedForge(refs);
    world.changeRequests = [{ ...changeRequest(), headSha: 'bbbb' }, changeRequest(REF_B, 'Change B')];
  });

  it('after a force-push, counts and diff lines come from the reviewed head while the stale banner and moved marks still come from the forge head', async () => {
    const h = await harness(retainedRecord(['i1', 'i2']));
    const onSidebarState = vi.fn();
    h.deps.onSidebarState = onSidebarState;
    await h.open();
    await h.post({ type: 'setMode', mode: 'diff' });

    expect(reviewedDiffs).toHaveBeenCalledWith(expect.objectContaining({ ref: REF, headSha: 'aaaa' }));
    const html = panel.webview.html;
    expect(html).toContain(diffLine('const a = 1;'));
    expect(html).not.toContain('FORGE_ONLY');
    // Staleness is the forge's question, answered from its head `bbbb`.
    expect(html).toContain('New commits on');
    expect(html).toContain('⚠ line moved');
    const lastSidebar = onSidebarState.mock.calls.at(-1)?.[0] as { added?: number; removed?: number; items: Array<{ lineMoved: boolean }> };
    expect(lastSidebar).toMatchObject({ added: 3, removed: 0 });
    expect(lastSidebar.items.some((item) => item.lineMoved)).toBe(true);
    // The header counts are on the summary screen: the reviewed 3 files and +3, not the forge's 2 files and +5.
    await toSummary(h, ['i1', 'i2']);
    expect(panel.webview.html).toContain('3 files, +3 −0');
    expect(panel.webview.html).not.toContain('2 files');
  });

  it('draws a file the forge served with no patch (#66), from the reviewed diff', async () => {
    world.forgeDiff = () => ({ ...DIFF, anchorRefs: refs, files: DIFF.files.map((file) => ({ ...file, diff: '' })) });
    world.changeRequests = [changeRequest(), changeRequest(REF_B, 'Change B')];
    const h = await harness(retainedRecord(['i1']));
    await h.open();
    await h.post({ type: 'setMode', mode: 'diff' });

    expect(panel.webview.html).toContain(diffLine('const a = 1;'));
    await toSummary(h, ['i1']);
    expect(panel.webview.html).toContain('3 files, +3 −0');
    expect(panel.webview.html).not.toContain('+0 −0');
  });

  it('when the reviewed revision cannot be read it shows the findings without diff lines or counts, says so once, and never draws the forge diff', async () => {
    reviewedByHead.set('aaaa', { state: 'unavailable', reason: 'The commit is not in the local store.' });
    const h = await harness(retainedRecord(['i1', 'i2']));
    const onSidebarState = vi.fn();
    h.deps.onSidebarState = onSidebarState;
    await h.open();
    await h.post({ type: 'setMode', mode: 'diff' });

    const html = panel.webview.html;
    expect(occurrences(html, UNAVAILABLE_LINE)).toBe(1);
    expect(html).toContain('data-reviewed-diff="unavailable"');
    expect(html).not.toContain('FORGE_ONLY');
    expect(html).not.toContain('<div class="diff-line');
    expect(html).toContain('Finding i1');
    const lastSidebar = onSidebarState.mock.calls.at(-1)?.[0] as { added?: number; removed?: number };
    expect(lastSidebar.added).toBeUndefined();
    expect(lastSidebar.removed).toBeUndefined();
    // The summary screen draws the header's counts elsewhere; it says the same once and shows none.
    await toSummary(h, ['i1', 'i2']);
    expect(occurrences(panel.webview.html, UNAVAILABLE_LINE)).toBe(1);
    expect(panel.webview.html).not.toMatch(/\d+ files?, \+\d+/);
  });

  it('while the reviewed diff is loading it shows no counts and no diff lines, and no unavailable text; the counts arrive when it lands', async () => {
    const pending = deferred<ReviewedDiff>();
    reviewedByHead.set('aaaa', pending.promise);
    const h = await harness(retainedRecord(['i1']));
    await h.open();
    await h.post({ type: 'setMode', mode: 'diff' });

    let html = panel.webview.html;
    expect(html).toContain('data-reviewed-diff="loading"');
    expect(html).not.toContain('<div class="diff-line');
    expect(html).not.toContain(UNAVAILABLE_LINE);
    expect(html).not.toContain('FORGE_ONLY');
    await toSummary(h, ['i1']);
    expect(panel.webview.html).toContain('data-reviewed-diff="loading"');
    expect(panel.webview.html).not.toMatch(/\d+ files?, \+\d+/);
    expect(panel.webview.html).not.toContain(UNAVAILABLE_LINE);

    pending.resolve({ state: 'ready', baseSha: 'base-aaaa', headSha: 'aaaa', files: DIFF.files });
    await settle(h);
    html = panel.webview.html;
    expect(html).toContain('3 files, +3 −0');
    expect(html).not.toContain('data-reviewed-diff');
  });

  it('a clean record without a files-read count does not say "0 files read" while the reviewed diff is loading or unavailable, and counts the reviewed files once it is ready', async () => {
    const cleanWithoutCount = (): SessionDraft =>
      retainedFromRun({
        review: review([]),
        ranAt: RAN_AT,
        agentId: BUILTIN_AGENT_DESCRIPTOR.id,
        agentLabel: 'Security Reviewer',
        modelId: 'lm:acme/turbo',
        candidates: [{ severity: 'minor', category: 'style', confidence: 40, reason: 'belowConfidence', count: 2 }],
      });
    const pending = deferred<ReviewedDiff>();
    reviewedByHead.set('aaaa', pending.promise);
    const h = await harness(cleanWithoutCount());
    await h.open();

    let html = panel.webview.html;
    expect(html).toContain('No findings above your criteria');
    expect(html).not.toContain('files read');
    expect(html).toContain('2 candidate observations scored — none cleared the');

    pending.resolve({ state: 'ready', baseSha: 'base-aaaa', headSha: 'aaaa', files: DIFF.files });
    await settle(h);
    html = panel.webview.html;
    expect(html).toContain('3 files read, 2 candidate observations scored');

    reviewedByHead.set('aaaa', { state: 'unavailable', reason: 'The commit is not in the local store.' });
    const unavailable = await harness(cleanWithoutCount());
    await unavailable.open();
    html = panel.webview.html;
    expect(html).not.toContain('files read');
    expect(html).toContain('2 candidate observations scored — none cleared the');
  });

  it('after Re-anchor the reviewed diff is requested for the new head, and the screen follows it', async () => {
    reviewedByHead.set('bbbb', {
      state: 'ready',
      baseSha: 'base-bbbb',
      headSha: 'bbbb',
      files: [{ oldPath: 'src/a.ts', newPath: 'src/a.ts', diff: '@@ -1 +1 @@\n+const REANCHORED = 1;' }],
    });
    const h = await harness(retainedRecord(['i1']));
    const onSidebarState = vi.fn();
    h.deps.onSidebarState = onSidebarState;
    await h.open();
    await h.post({ type: 'setMode', mode: 'diff' });
    expect(reviewedDiffs.mock.calls.map(([request]) => request.headSha)).toEqual(['aaaa']);

    await h.post({ type: 'reanchor' });
    await settle(h);

    expect(reviewedDiffs.mock.calls.map(([request]) => request.headSha)).toEqual(['aaaa', 'bbbb']);
    expect(reviewedReleases).toContain('7@aaaa');
    expect(panel.webview.html).toContain(diffLine('const REANCHORED = 1;'));
    expect(onSidebarState.mock.calls.at(-1)?.[0]).toMatchObject({ added: 1, removed: 0 });
  });

  it('in diff mode the in-editor view asks for the flagged file at the reviewed head, not at the forge’s head or the workspace', async () => {
    const h = await harness(retainedRecord(['i1']));
    await h.open();
    await h.post({ type: 'setMode', mode: 'diff' });
    await settle(h);

    expect(world.headFileAsked.length).toBeGreaterThan(0);
    for (const asked of world.headFileAsked) {
      expect(asked).toMatchObject({ repoId: REF.repoId, headSha: 'aaaa' });
      expect(asked.text).toBe(`reviewed aaaa: ${asked.path}`);
    }
    expect(world.headFileAsked.some((asked) => asked.headSha === 'bbbb')).toBe(false);
  });

  it('after Re-anchor the in-editor view asks for the file at the new head', async () => {
    reviewedByHead.set('bbbb', {
      state: 'ready',
      baseSha: 'base-bbbb',
      headSha: 'bbbb',
      files: [{ oldPath: 'src/a.ts', newPath: 'src/a.ts', diff: '@@ -1 +1 @@\n+const REANCHORED = 1;' }],
    });
    const h = await harness(retainedRecord(['i1']));
    await h.open();
    await h.post({ type: 'setMode', mode: 'diff' });
    await settle(h);
    world.headFileAsked = [];

    await h.post({ type: 'reanchor' });
    await settle(h);

    expect(world.headFileAsked.length).toBeGreaterThan(0);
    const last = world.headFileAsked.at(-1);
    expect(last).toMatchObject({ headSha: 'bbbb' });
    expect(last?.text).toBe(`reviewed bbbb: ${last?.path}`);
  });

  it('comment drafts still carry the forge diff’s refs, not anything from the reviewed diff', async () => {
    const h = await harness(retainedRecord(['i1']));
    await h.open();
    let captured: ReviewCommentDraft[] = [];
    world.submitReview = (submission) => {
      captured = (submission as unknown as ReviewSubmission).comments;
      return defaultSubmitReview(submission);
    };

    await h.post({ type: 'verdict', itemId: 'i1', verdict: 'accepted' });
    await h.post({ type: 'generateSummary' });
    await h.post({ type: 'submit' });

    expect(captured).toHaveLength(1);
    expect(captured[0]?.anchor.refs).toEqual(refs);
  });

  it('never draws one change request’s slow reviewed diff under another', async () => {
    const slow = deferred<ReviewedDiff>();
    reviewedByHead.set('aaaa', slow.promise);
    reviewedByHead.set('head-8', {
      state: 'ready',
      baseSha: 'base-aaaa',
      headSha: 'head-8',
      files: [{ oldPath: 'src/a.ts', newPath: 'src/a.ts', diff: '@@ -1 +1 @@\n+const B_ONLY = 8;' }],
    });
    const h = await harness(retainedRecord(['i1']));
    await h.workspaceState.update(draftKeyFor(REF_B), {
      ...retainedRecord(['b1']),
      review: { ...review(['b1']), crNumber: REF_B.number, headSha: 'head-8' },
    });
    await h.open();
    await h.open(REF_B);
    await h.post({ type: 'setMode', mode: 'diff' });

    slow.resolve({
      state: 'ready',
      baseSha: 'base-aaaa',
      headSha: 'aaaa',
      files: [{ oldPath: 'src/a.ts', newPath: 'src/a.ts', diff: '@@ -1 +1 @@\n+const A_ONLY = 1;' }],
    });
    await settle(h);

    expect(panel.webview.html).not.toContain('A_ONLY');
    expect(panel.webview.html).toContain(diffLine('const B_ONLY = 8;'));
    // The late result is dropped, and the lease it carried is given back.
    expect(reviewedReleases).toContain('7@aaaa');
  });

  it('does not read the reviewed diff again for a verdict, a move or a skip', async () => {
    const h = await harness(retainedRecord(['i1', 'i2', 'i3']));
    await h.open();
    await settle(h);
    expect(reviewedDiffs).toHaveBeenCalledTimes(1);

    await h.post({ type: 'verdict', itemId: 'i1', verdict: 'accepted' });
    await h.post({ type: 'move', delta: 1 });
    await h.post({ type: 'verdict', itemId: 'i2', verdict: 'skipped' });

    expect(reviewedDiffs).toHaveBeenCalledTimes(1);
  });

  it('gives its lease back when the panel is left', async () => {
    const h = await harness(retainedRecord(['i1']));
    await h.open();
    await settle(h);
    expect(reviewedReleases).toEqual([]);

    handlers.dispose?.();

    expect(reviewedReleases).toEqual(['7@aaaa']);
  });

  it('keeps the forge’s own numbers on the agent screen, where no review exists yet, and asks for no reviewed diff', async () => {
    const h = await harness();
    await h.open();
    await settle(h);

    expect(panel.webview.html).toContain('2 files, +5 −0');
    expect(reviewedDiffs).not.toHaveBeenCalled();
  });
});

describe('C74: the size meter counts what a run sends at start', () => {
  it('a large diff with a short description reads small: the diffs are not in what is counted', async () => {
    world.loadAgentSelection.mockResolvedValue({
      agents: [BUILTIN_AGENT_DESCRIPTOR],
      models: [{ id: 'lm:acme/turbo', label: 'Turbo', maxInputTokens: 100_000 }],
      skippedAgents: [],
      agentId: BUILTIN_AGENT_DESCRIPTOR.id,
      modelId: 'lm:acme/turbo',
      selectionNotices: [],
    });
    world.forgeDiff = (ref) => ({ ...diffFor(ref), files: [{ oldPath: 'src/big.ts', newPath: 'src/big.ts', diff: `@@ -1 +1 @@\n${'+BIGDIFFLINE\n'.repeat(5_000)}` }] });
    const counted: string[] = [];
    world.countPromptTokens.mockImplementation(async (_modelId: string, prompt: string) => {
      counted.push(prompt);
      return Math.ceil(prompt.length / 4);
    });
    const h = await harness();
    await h.open();
    await vi.waitFor(() => expect(counted.length).toBeGreaterThan(0), { timeout: 3_000 });
    const sent = counted.at(-1)!;
    expect(sent).not.toContain('BIGDIFFLINE');
    expect(sent).toContain('Add per-tenant rate limiting context');
    expect(sent.length).toBeLessThan(60_000);
  });
});

describe('C74: the "shortened copy" hint reports what the run did, not a guess from the context budgets', () => {
  const LONG = 'a long description. '.repeat(400);
  const CHIP = 'agent saw a shortened copy';

  async function openWith(contextSent: SessionDraft['contextSent']): Promise<void> {
    world.changeRequests = [{ ...changeRequest(), description: LONG }, changeRequest(REF_B, 'Change B')];
    const seed: SessionDraft = { ...retainedRecord(['i1']), ...(contextSent ? { contextSent } : {}) };
    const h = await harness(seed);
    await h.open();
    await settle(h);
  }

  it('a description over 4,000 characters that the run sent whole shows no chip', async () => {
    await openWith([{ memberId: `${REF.repoId}!${REF.number}`, detailsState: 'complete', descriptionCut: false }]);
    expect(panel.webview.html).toContain('What this change is for');
    expect(panel.webview.html).not.toContain(CHIP);
  });

  it('a run that cut the description shows the chip, even when the description now on the screen is short', async () => {
    world.changeRequests = [changeRequest(), changeRequest(REF_B, 'Change B')];
    const seed: SessionDraft = { ...retainedRecord(['i1']), contextSent: [{ memberId: `${REF.repoId}!${REF.number}`, detailsState: 'truncated', descriptionCut: true }] };
    const h = await harness(seed);
    await h.open();
    await settle(h);
    expect(panel.webview.html).toContain('What this change is for');
    expect(panel.webview.html).toContain(CHIP);
  });

  it('a run saved before the record existed shows no chip, never a guess from the budgets', async () => {
    await openWith(undefined);
    expect(panel.webview.html).toContain('What this change is for');
    expect(panel.webview.html).not.toContain(CHIP);
  });

  it('a change request with no description shows no chip, even when the run could not fetch its details and recorded a cut', async () => {
    // The run cannot see the text when the details fetch fails, so it records a cut for a switched-on
    // description. With no description on the change request, nothing was cut.
    world.changeRequests = [{ ...changeRequest(), description: '' }, changeRequest(REF_B, 'Change B')];
    const seed: SessionDraft = { ...retainedRecord(['i1']), contextSent: [{ memberId: `${REF.repoId}!${REF.number}`, detailsState: 'truncated', descriptionCut: true }] };
    const h = await harness(seed);
    await h.open();
    await settle(h);
    expect(panel.webview.html).toContain('What this change is for');
    expect(panel.webview.html).not.toContain(CHIP);
  });
});
