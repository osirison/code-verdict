/**
 * Click-timing harness (card C68, step 1b). Test tooling only: nothing in the product imports it.
 *
 * It answers one question per click: how long until the reviewer sees ANY response, and how long
 * until the work is done, when every platform call takes a fixed time and the model is slow.
 *
 * What is real: the panel classes (`DashboardPanel`, `ReviewFlowPanel`, ...), `AppSurface`, the
 * sidebar provider, `AppStore`, `ReviewRunManager`, the review harness (`createReviewHarnessFactory`),
 * and the GitLab provider, which is built through `registerBuiltInProviders` and talks to the
 * emulator over the global `fetch`, replaced here by the emulator's in-process adapter with a delay.
 *
 * What is a stand-in: `vscode` (see `vscodeMock`), the webview (a recorder that timestamps every
 * html assignment and every message), the model (`delayedModelTurn`: no model call of any kind, a
 * scripted reviewer that answers after a configured wait), and the investigation source (reads the
 * emulator's diff with no delay, because production reads it from a local git clone, not the platform).
 *
 * Everything runs on vitest fake timers, so a 17 second review takes milliseconds and the numbers are
 * exact for the simulated delays (they say nothing about real CPU cost; see `cpuMs` for that).
 *
 * Usage lives in `clickTiming.timing.ts`; `docs/ARCHITECTURE.md` "Click timing" explains the numbers.
 */
import { vi } from 'vitest';
import { GitLabEmulator } from '../../emulator/engine';
import { emulatorFetch, type EmulatorFetch } from '../../emulator/fetch';
import { BUILTIN_AGENT_DESCRIPTOR } from '../app/agents';
import { AppStore } from '../app/appStore';
import { detectChangesets } from '../app/changesets';
import { connectionForPod } from '../app/connections';
import { createHarnessRunStore } from '../app/harnessRunStore';
import { createReviewHarnessFactory, type HarnessRuntimeDeps } from '../app/harnessRuntime';
import { CONTRADICTION_CHECK_MARKER } from '../app/harnessSynthesisVerification';
import { PodStore } from '../app/pods';
import { fetchPodData } from '../app/podQuery';
import { ReviewHistory } from '../app/reviewHistory';
import { ReviewRunStore } from '../app/reviewRuns';
import { ReviewRunManager } from '../app/reviewRunManager';
import { draftKeyFor, retainedFromRun } from '../app/retainedReview';
import type { KeyValueStore, SecretStore } from '../app/storage';
import { tokenSecretKey } from '../app/storage';
import { DEFAULT_CRITERIA } from '../domain/criteria';
import { addedLines } from '../domain/diffHunks';
import type { Pod, Review, ReviewItem } from '../domain/types';
import { clearProviders } from '../platform/registry';
import type { ChangeRequestDiff, ChangeRequestRef, InvestigationSource } from '../platform/types';
import { registerBuiltInProviders } from '../registry';
import { fakeInvestigationSource } from './investigationDouble';

// ---- time and the event log -----------------------------------------------------------------

export type Surface = 'panel' | 'sidebar';

export interface UiEvent {
  /** Fake-clock milliseconds. */
  t: number;
  surface: Surface;
  /** `html` = whole document assigned; `nav` = route swap patch; `regions` = in-place patch; `other` = any other message. */
  kind: 'html' | 'nav' | 'regions' | 'other';
  /** Message type, or the region ids for a patch. */
  detail: string;
  bytes: number;
  /** False when the page already showed exactly this (same document, or same content in every region). */
  changed: boolean;
}

export interface FetchEvent {
  start: number;
  end?: number;
  method: string;
  path: string;
}

export const log = {
  events: [] as UiEvent[],
  fetches: [] as FetchEvent[],
  /** Commands routed through `vscode.commands.executeCommand` (a QuickPick behind one is a manual step). */
  commands: [] as Array<{ t: number; id: string }>,
  reset(): void {
    this.events.length = 0;
    this.fetches.length = 0;
    this.commands.length = 0;
  },
};

// ---- fake webviews --------------------------------------------------------------------------

interface WebviewHandlers {
  message?: (message: unknown) => void;
}

function bytesOf(value: unknown): number {
  return typeof value === 'string' ? value.length : JSON.stringify(value)?.length ?? 0;
}

/**
 * A webview that behaves the way the real page does on the one point that decides whether a click
 * becomes a full render or a patch: after every `html` assignment the page loads and posts back
 * `verdictReady`, which is what arms patching. Without that echo every click would look like a full
 * render and the table would measure this harness, not the product.
 */
/** A render's nonce is fresh every time, so whole documents are never byte-identical until it is removed. */
function withoutNonce(html: string): string {
  return html.replace(/nonce-[^'"\s;]+/g, 'nonce-X').replace(/nonce="[^"]*"/g, 'nonce="X"');
}

function createFakeWebview(surface: Surface, handlers: WebviewHandlers) {
  let html = '';
  // What the page currently shows, so a repaint of what is already there is not mistaken for a response.
  let shownDocument: string | undefined;
  const shownRegions = new Map<string, string>();
  return {
    get html(): string {
      return html;
    },
    set html(value: string) {
      html = value;
      const normalised = withoutNonce(value);
      const changed = normalised !== shownDocument;
      shownDocument = normalised;
      shownRegions.clear(); // a new document: nothing is known about its regions
      log.events.push({ t: Date.now(), surface, kind: 'html', detail: 'document', bytes: value.length, changed });
      // The loaded page arms itself and says so; one timer tick later, as a real load would.
      // Only a document that carries the script can: the sidebar's script-free first
      // placeholder says nothing, and pretending it did made the host read the next
      // document's arrival as a reload and paint it twice.
      if (value.includes('verdictReady')) setTimeout(() => handlers.message?.({ type: 'verdictReady' }), 0);
    },
    options: {},
    cspSource: 'test-csp',
    asWebviewUri: (uri: unknown) => uri,
    postMessage: (message: unknown): Promise<boolean> => {
      const m = message as { type?: string; routeKey?: string; regions?: Record<string, unknown> };
      if (m.type === 'verdict:regions') {
        const isNav = m.routeKey !== undefined;
        // A route swap replaces the page's content: what it held for other regions is gone.
        if (isNav) shownRegions.clear();
        let changed = false;
        for (const [id, content] of Object.entries(m.regions ?? {})) {
          const next = withoutNonce(String(content));
          if (shownRegions.get(id) !== next) changed = true;
          shownRegions.set(id, next);
        }
        log.events.push({
          t: Date.now(),
          surface,
          kind: isNav ? 'nav' : 'regions',
          detail: Object.keys(m.regions ?? {}).join(','),
          bytes: bytesOf(m.regions),
          changed,
        });
      } else {
        const ok = (message as { ok?: unknown }).ok;
        log.events.push({
          t: Date.now(),
          surface,
          kind: 'other',
          detail: `${String(m.type)}${ok === undefined ? '' : ` ok=${String(ok)}`}`,
          bytes: bytesOf(message),
          changed: true,
        });
      }
      return Promise.resolve(true);
    },
    onDidReceiveMessage: (handler: (message: unknown) => void) => {
      handlers.message = handler;
      return { dispose: (): void => undefined };
    },
  };
}

/** The most recently created panel's handlers: what a click is delivered through. */
const live = {
  panel: undefined as WebviewHandlers | undefined,
  panelDispose: undefined as (() => void) | undefined,
  panelViewState: undefined as ((event: unknown) => void) | undefined,
};

/** What the reviewer's click on the open screen sends to the extension. */
export function clickMessage(message: unknown): void {
  const handler = live.panel?.message;
  if (!handler) throw new Error('clickTiming: no panel is open to receive a click');
  // The page stamps a click id on a message posted during a click (C68); the
  // host answers a stamped message with a stage and a done, which is what the
  // "first feedback" column below measures.
  handler({ ...(message as Record<string, unknown>), clickId: `timing-${(clickSeq += 1)}` });
}

let clickSeq = 0;

/** Closes the editor tab (resets `AppSurface` and every panel's static `current`). */
export function closePanel(): void {
  live.panelDispose?.();
  live.panelDispose = undefined;
  live.panel = undefined;
}

// ---- the vscode stand-in ---------------------------------------------------------------------

export const commandHandlers = new Map<string, (...args: unknown[]) => unknown>();

/** Used as the factory of `vi.mock('vscode', ...)` in the suite. */
export function vscodeMock(): Record<string, unknown> {
  const disposable = (): { dispose(): void } => ({ dispose: (): void => undefined });
  return {
    ViewColumn: { One: 1, Beside: -2, Active: -1 },
    ConfigurationTarget: { Global: 1, Workspace: 2 },
    TextEditorRevealType: { InCenterIfOutsideViewport: 2 },
    StatusBarAlignment: { Left: 1, Right: 2 },
    ThemeColor: class {},
    EventEmitter: class {
      event = (): { dispose(): void } => disposable();
      fire(): void {}
      dispose(): void {}
    },
    window: {
      createWebviewPanel: () => {
        const handlers: WebviewHandlers = {};
        const webview = createFakeWebview('panel', handlers);
        const disposeHandlers: Array<() => void> = [];
        live.panel = handlers;
        const panel = {
          title: '',
          active: true,
          visible: true,
          reveal: (): void => undefined,
          webview,
          onDidChangeViewState: (handler: (event: unknown) => void) => {
            live.panelViewState = handler;
            return disposable();
          },
          onDidDispose: (handler: () => void) => {
            disposeHandlers.push(handler);
            live.panelDispose = () => {
              for (const h of disposeHandlers) h();
            };
            return disposable();
          },
          dispose: (): void => undefined,
        };
        return panel;
      },
      showInformationMessage: vi.fn(() => Promise.resolve(undefined)),
      showWarningMessage: vi.fn(() => Promise.resolve(undefined)),
      showErrorMessage: vi.fn(() => Promise.resolve(undefined)),
      showQuickPick: vi.fn(() => Promise.resolve(undefined)),
      showInputBox: vi.fn(() => Promise.resolve(undefined)),
      // The sidebar's clicks run under VS Code's progress bar; without this
      // they threw and the row measured an error notice, not the click.
      withProgress: (_options: unknown, task: (progress: { report(): void }, token: unknown) => unknown) =>
        Promise.resolve(task({ report: (): void => undefined }, { isCancellationRequested: false })),
      onDidChangeWindowState: () => disposable(),
      onDidChangeActiveTextEditor: () => disposable(),
      activeTextEditor: undefined,
      visibleTextEditors: [],
      createStatusBarItem: () => ({ text: '', tooltip: '', command: '', show(): void {}, hide(): void {}, dispose(): void {} }),
    },
    workspace: {
      getConfiguration: () => ({
        get: (_key: string, fallback?: unknown) => fallback,
        update: () => Promise.resolve(undefined),
        has: () => false,
        inspect: () => undefined,
      }),
      onDidChangeConfiguration: () => disposable(),
      onDidChangeWorkspaceFolders: () => disposable(),
      workspaceFolders: [],
      createFileSystemWatcher: () => ({ onDidCreate: disposable, onDidChange: disposable, onDidDelete: disposable, dispose(): void {} }),
    },
    commands: {
      executeCommand: (id: string, ...args: unknown[]) => {
        log.commands.push({ t: Date.now(), id });
        return Promise.resolve(commandHandlers.get(id)?.(...args));
      },
      registerCommand: () => disposable(),
    },
    env: { clipboard: { writeText: vi.fn(() => Promise.resolve(undefined)) }, openExternal: vi.fn() },
    Uri: { parse: (value: string) => value, file: (value: string) => value, joinPath: (...segments: unknown[]) => segments.join('/') },
    lm: { selectChatModels: () => Promise.resolve([]), onDidChangeChatModels: () => disposable() },
  };
}

/** A `WebviewView` for the sidebar provider, wired through the same fake webview. */
export function createFakeSidebarView(): { view: unknown; deliver: (message: unknown) => void } {
  const handlers: WebviewHandlers = {};
  const webview = createFakeWebview('sidebar', handlers);
  const view = { webview, onDidDispose: () => ({ dispose: (): void => undefined }), visible: true };
  return { view, deliver: (message) => handlers.message?.(message) };
}

// ---- platform: the emulator behind a delayed, recorded fetch ----------------------------------

const API_PREFIX = /^https?:\/\/[^/]+\/api\/v4/;

function pathOf(url: string): string {
  const withoutHost = url.replace(API_PREFIX, '').replace(/^https?:\/\/[^/]+/, '');
  // Keep it short and free of ids in the table: the call, not the query string.
  return withoutHost.split('?')[0] ?? withoutHost;
}

function recordingFetch(inner: EmulatorFetch): EmulatorFetch {
  return async (url, init) => {
    const entry: FetchEvent = { start: Date.now(), method: init?.method ?? 'GET', path: pathOf(url) };
    log.fetches.push(entry);
    try {
      return await inner(url, init);
    } finally {
      entry.end = Date.now();
    }
  };
}

export const INSTANCE_URL = 'https://gitlab.emulator.local';
export const POD_ID = 'pod-timing';

// ---- state stores -----------------------------------------------------------------------------

export function memoryKv(seed: Record<string, unknown> = {}): KeyValueStore & { keys(): readonly string[] } {
  const map = new Map<string, unknown>(Object.entries(seed));
  return {
    get: <T>(key: string) => (map.has(key) ? (structuredClone(map.get(key)) as T) : undefined),
    update: async (key: string, value: unknown) => {
      if (value === undefined) map.delete(key);
      else map.set(key, structuredClone(value));
    },
    keys: () => [...map.keys()],
  };
}

function memorySecrets(seed: Record<string, string>): SecretStore {
  const map = new Map(Object.entries(seed));
  return {
    get: async (key) => map.get(key),
    store: async (key, value) => {
      map.set(key, value);
    },
    delete: async (key) => {
      map.delete(key);
    },
  };
}

// ---- the model stand-in -------------------------------------------------------------------------

export interface ModelDelay {
  /** Wait before the first output of a run. */
  firstOutputMs: number;
  /** Wait before every later turn. */
  perTurnMs: number;
}

function phaseOf(prompt: string): string | undefined {
  return /You are in the "(\w+)" phase/.exec(prompt)?.[1];
}

function sourceIdDigest(prompt: string): { sourceId: string; digest: string } {
  const match = /sourceId=(\S+) digest=(\S+)/.exec(prompt);
  if (!match) throw new Error('clickTiming model: no citable tool result in the prompt');
  return { sourceId: match[1] as string, digest: match[2] as string };
}

/**
 * A scripted reviewer that reads every changed file's diff, submits one finding, and asks to
 * complete: the "reasonable reviewer" of `harnessSmallReviewCost.assurance.test.ts`. No model call of
 * any kind; every turn waits `firstOutputMs` (first) or `perTurnMs` (later) on the global timer.
 */
export interface ModelTarget {
  memberId: string;
  snapshot: { repoId: string; baseSha: string; headSha: string };
  files: string[];
}

export function delayedModelTurn(
  delay: ModelDelay,
  targets: readonly ModelTarget[],
): { runTurn: HarnessRuntimeDeps['runTurn']; turns: () => number } {
  let turns = 0;
  let investigating = 0;
  let cited: { sourceId: string; digest: string } | undefined;
  // One read per changed file of every member, in order; the one finding lands on the last file read.
  const reads = targets.flatMap((target) => target.files.map((file) => ({ memberId: target.memberId, snapshot: target.snapshot, file })));
  const wait = (ms: number): Promise<void> => (ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve());
  const reply = (messages: unknown[]): string => JSON.stringify({ messages });
  const runTurn: HarnessRuntimeDeps['runTurn'] = async (_modelId, prompt) => {
    await wait(turns === 0 ? delay.firstOutputMs : delay.perTurnMs);
    turns += 1;
    if (prompt.startsWith(CONTRADICTION_CHECK_MARKER)) {
      const id = /candidateId: (\S+)/.exec(prompt)?.[1] ?? 'unknown';
      return JSON.stringify({ candidateId: id, contradicted: false });
    }
    const phase = phaseOf(prompt);
    if (phase === 'planning') return reply([{ kind: 'planCreated', items: [{ id: 'p1', description: 'Read each changed file and review it.' }] }]);
    if (phase === 'investigating') {
      investigating += 1;
      if (investigating <= reads.length) {
        const read = reads[investigating - 1] as (typeof reads)[number];
        return reply([{ kind: 'toolRequest', tool: 'readDiff', memberId: read.memberId, request: { snapshot: read.snapshot, path: read.file } }]);
      }
      if (investigating === reads.length + 1) {
        cited = sourceIdDigest(prompt);
        const { memberId, file } = reads[reads.length - 1] as (typeof reads)[number];
        return reply([
          {
            kind: 'candidateSubmission',
            candidate: {
              candidateId: 'cand-1',
              memberId,
              file,
              line: 1,
              endLine: 1,
              severity: 'minor',
              category: 'craftsmanship',
              confidence: 80,
              title: 'Missing input validation',
              body: 'A finding the scripted reviewer raises on the last file it read.',
              citations: { primary: { sourceId: cited.sourceId, digest: cited.digest, path: file, range: { startLine: 1, endLine: 1 } } },
            },
          },
        ]);
      }
      return reply([{ kind: 'publicRationale', rationale: 'Investigation is complete.' }]);
    }
    if (phase === 'verifying') return reply([{ kind: 'completionRequest', rationale: 'Coverage looks complete.' }]);
    throw new Error(`clickTiming model: unexpected phase "${phase ?? 'unknown'}"`);
  };
  return { runTurn, turns: () => turns };
}

/** Serves the emulator's own diff of one change request, with no delay: production reads it from local git. */
export function investigationSourceFromDiffs(diffs: readonly ChangeRequestDiff[]): InvestigationSource {
  /** The member a request is about, by the repository its snapshot names. */
  const diffOf = (request: { snapshot: { repoId: string } }): ChangeRequestDiff =>
    diffs.find((candidate) => candidate.ref.repoId === request.snapshot.repoId) ?? (diffs[0] as ChangeRequestDiff);
  const count = (patch: string, sign: string): number => patch.split('\n').filter((line) => line.startsWith(sign) && !line.startsWith(sign.repeat(3))).length;
  return fakeInvestigationSource(
    {
      listChangedFiles: async (request) => ({
        snapshot: request.snapshot,
        state: 'complete',
        value: diffOf(request).files.map((file) => ({
          path: file.newPath,
          kind: 'modified' as const,
          binary: false,
          addedLines: count(file.diff, '+'),
          removedLines: count(file.diff, '-'),
          byteSize: file.diff.length,
        })),
      }),
      readDiff: async (request) => {
        const file = diffOf(request).files.find((candidate) => candidate.newPath === request.path);
        if (!file) return { snapshot: request.snapshot, state: 'notFound' as const };
        const lines = Math.max(1, file.diff.split('\n').length);
        return {
          snapshot: request.snapshot,
          state: 'complete' as const,
          value: { path: file.newPath, patch: file.diff, positions: [{ path: file.newPath, side: 'new' as const, line: 1, endLine: lines }] },
        };
      },
      readFile: async (request) => ({ snapshot: request.snapshot, state: 'notFound' as const }),
    },
    // Page bounds the real policy accepts, as in the harness assurance suites.
    {
      manifests: { supported: true, pageBound: { maxPageSize: 100 } },
      diffReads: { supported: true, pageBound: { maxPageSize: 400 } },
      fileReads: { supported: true, pageBound: { maxPageSize: 400 } },
      repositorySearch: { supported: true, pageBound: { maxPageSize: 50 } },
      diffSearch: { supported: true, pageBound: { maxPageSize: 50 } },
      pagination: { maxPageSize: 50 },
    },
  );
}

// ---- the world ----------------------------------------------------------------------------------

export interface Profile {
  name: string;
  /** Simulated time of every platform call. */
  platformMs: number;
  model: ModelDelay;
}

export const PROFILES: readonly Profile[] = [
  { name: 'normal', platformMs: 300, model: { firstOutputMs: 3000, perTurnMs: 2000 } },
  { name: 'slow', platformMs: 1000, model: { firstOutputMs: 3000, perTurnMs: 2000 } },
];

/** The flagship change request of the seed-1 emulator world (the `token.ts` diff). */
export const REVIEW_REF: ChangeRequestRef = { repoId: '9101', number: '2841' };
/** The already-reviewed one: a discussion per thread status. */
export const POSTED_REF: ChangeRequestRef = { repoId: '9101', number: '2833' };
export const REPO_IDS = ['9101', '9102', '9103', '9210'];

export function timingPod(): Pod {
  return {
    id: POD_ID,
    name: 'Platform squad',
    providerId: 'gitlab',
    instanceUrl: INSTANCE_URL,
    authMode: 'token',
    username: 'you',
    sources: REPO_IDS.map((repoId) => ({ kind: 'repository' as const, repoId })),
    criteria: structuredClone(DEFAULT_CRITERIA),
    agentId: '',
    repos: [
      { id: '9101', path: 'hve/platform/core', name: 'core' },
      { id: '9102', path: 'hve/platform/auth-service', name: 'auth-service' },
      { id: '9103', path: 'hve/platform/api-gateway', name: 'api-gateway' },
      { id: '9210', path: 'hve/web/console', name: 'console' },
    ],
  };
}

export interface World {
  profile: Profile;
  emulator: GitLabEmulator;
  podStore: PodStore;
  secrets: SecretStore;
  workspaceState: ReturnType<typeof memoryKv>;
  globalState: ReturnType<typeof memoryKv>;
  reviewHistory: ReviewHistory;
  reviewRuns: ReviewRunStore;
  appStore: AppStore;
  runs: ReviewRunManager;
  /** The stand-in model's counters; `useModelFor` points it at one change request or at the changeset. */
  model: { turns: () => number; useModelFor: (kind: 'cr' | 'changeset') => void };
  /** The diff of `REVIEW_REF` as the emulator serves it; what a seeded review is anchored on. */
  diff: ChangeRequestDiff;
  /** The detected changeset of the seed-1 world (`Part-of: #1180`) and its member change requests. */
  changesetId: string;
  changesetRefs: ChangeRequestRef[];
}

/**
 * Builds a fresh world: a seed-1 emulator behind the profile's delay, the real registry wired to it
 * through the global `fetch`, and the real stores and run manager. Call under fake timers.
 */
export async function buildWorld(profile: Profile): Promise<World> {
  log.reset();
  commandHandlers.clear();
  closePanel();

  const emulator = new GitLabEmulator({ seed: 1 });

  const secrets = memorySecrets({ [tokenSecretKey('gitlab', INSTANCE_URL)]: 'glpat-emulator' });
  const globalState = memoryKv();
  const workspaceState = memoryKv();
  const podStore = new PodStore(memoryKv());
  await podStore.upsert(timingPod());
  await podStore.setActive(POD_ID);
  const reviewHistory = new ReviewHistory(globalState);
  const reviewRuns = new ReviewRunStore(globalState);

  // The review's own reads of the diff are not platform traffic in production (local git), so the
  // diff the investigation source serves is read once here, through a zero-delay, unlogged adapter
  // over the same world, before the delayed adapter is installed.
  clearProviders();
  vi.stubGlobal('fetch', emulatorFetch(emulator));
  registerBuiltInProviders();
  const pod = podStore.activePod as Pod;
  const setupConnection = await connectionForPod(pod, secrets);
  const diff = await setupConnection.getChangeRequestDiff(REVIEW_REF);
  const podData = await fetchPodData(setupConnection, pod, Date.now());
  const changeset = detectChangesets(pod, podData.changeRequests, podData.workItems, { trailer: 'Part-of:', branchFallback: true })[0];
  if (!changeset) throw new Error('clickTiming: the seed-1 emulator world no longer carries a detectable changeset');
  const changesetRefs = changeset.members.map((member) => member.ref);
  const changesetDiffs = await Promise.all(changesetRefs.map((ref) => setupConnection.getChangeRequestDiff(ref)));

  clearProviders();
  vi.stubGlobal('fetch', recordingFetch(emulatorFetch(emulator, { latencyMs: profile.platformMs })));
  registerBuiltInProviders();
  const appStore = new AppStore({ podStore, secrets, reviewHistory, baseSeconds: () => 60 });

  const targetOf = (member: ChangeRequestDiff): ModelTarget => ({
    memberId: `${member.ref.repoId}!${member.ref.number}`,
    snapshot: { repoId: member.ref.repoId, baseSha: member.baseSha ?? '', headSha: member.headSha },
    files: member.files.map((file) => file.newPath),
  });
  const modelFor = (kind: 'cr' | 'changeset') => delayedModelTurn(profile.model, (kind === 'cr' ? [diff] : changesetDiffs).map(targetOf));
  let current = modelFor('cr');
  log.fetches.length = 0; // set-up traffic is not part of any click

  const deps: HarnessRuntimeDeps = {
    podStore,
    secrets,
    discoverModel: async (modelId) => ({ id: modelId, label: 'Stand-in model', description: '', vendor: 'test', family: 'test-model', maxInputTokens: undefined }),
    countTokens: async () => undefined,
    runTurn: (...args) => current.runTurn(...args),
    revalidateAttachments: async (attachments) => ({ attachments: [...attachments], warnings: [] }),
    harnessRunStore: createHarnessRunStore(globalState, { now: () => Date.now() }),
    investigationSource: () => investigationSourceFromDiffs([diff, ...changesetDiffs]),
  };
  const runs = new ReviewRunManager({ workspaceState, globalState, runners: createReviewHarnessFactory(deps) });
  return {
    profile,
    emulator,
    podStore,
    secrets,
    workspaceState,
    globalState,
    reviewHistory,
    reviewRuns,
    appStore,
    runs,
    model: {
      turns: () => current.turns(),
      useModelFor: (kind) => {
        current = modelFor(kind);
      },
    },
    diff,
    changesetId: changeset.id,
    changesetRefs,
  };
}

/**
 * Stores a finished review of `REVIEW_REF` the way a completed run leaves it, with `count` findings
 * anchored on real added lines of the emulator's diff, so triage rows do not depend on the model.
 * Returns the item ids in order.
 */
export async function seedRetainedReview(world: World, count = 5): Promise<string[]> {
  const anchors = world.diff.files.flatMap((file) => addedLines(file.diff).slice(0, 3).map((line) => ({ file: file.newPath, line: line.line, text: line.text })));
  const severities = ['blocker', 'major', 'major', 'minor', 'nit'] as const;
  const items: ReviewItem[] = Array.from({ length: count }, (_, index) => {
    const anchor = anchors[index % Math.max(1, anchors.length)] ?? { file: world.diff.files[0]?.newPath ?? 'src/a.ts', line: 1, text: '' };
    return {
      id: `i${index + 1}`,
      anchored: true,
      file: anchor.file,
      line: anchor.line,
      severity: severities[index % severities.length] as ReviewItem['severity'],
      category: 'craftsmanship',
      confidence: 90 - index,
      title: `Finding ${index + 1} on ${anchor.file}`,
      body: 'A seeded finding for click timing.',
      code: anchor.text.trim(),
    } as ReviewItem;
  });
  const review: Review = {
    repoId: REVIEW_REF.repoId,
    crNumber: REVIEW_REF.number,
    agentId: BUILTIN_AGENT_DESCRIPTOR.id,
    modelId: 'lm:acme/turbo',
    criteria: structuredClone(DEFAULT_CRITERIA),
    headSha: world.diff.headSha,
    items,
    verdicts: {},
    summary: '',
  };
  await world.workspaceState.update(
    draftKeyFor(REVIEW_REF),
    retainedFromRun({ review, ranAt: new Date().toISOString(), agentId: BUILTIN_AGENT_DESCRIPTOR.id, agentLabel: BUILTIN_AGENT_DESCRIPTOR.label, modelId: 'lm:acme/turbo' }),
  );
  return items.map((item) => item.id);
}

/**
 * Records that `POSTED_REF` (!2833, which the emulator already carries four discussions on, one per
 * thread status) was submitted, so the posted-reviews screen has a review to join live threads to.
 * Returns the discussion ids in the emulator's order: awaiting, replied, resolved, stale.
 */
export async function seedPostedReview(world: World): Promise<string[]> {
  const threadIds = world.emulator.world.discussions
    .filter((d) => String(d.project_id) === POSTED_REF.repoId && String(d.mr_iid) === POSTED_REF.number)
    .map((d) => String(d.id));
  await world.reviewHistory.add({
    repoId: POSTED_REF.repoId,
    crNumber: POSTED_REF.number,
    podId: POD_ID,
    agentId: BUILTIN_AGENT_DESCRIPTOR.id,
    agentLabel: BUILTIN_AGENT_DESCRIPTOR.label,
    submittedAt: '2026-08-31T10:00:00.000Z',
    counts: { accepted: threadIds.length, rejected: 0, skipped: 0, undecided: 0 },
    threads: Object.fromEntries(threadIds.map((id, index) => [`item${index + 1}`, id])),
    postedComments: threadIds.length,
    requestedChanges: false,
  });
  return threadIds;
}

/**
 * Awaits a promise whose work waits on fake timers (a set-up step, outside any measurement) by
 * advancing the clock until it settles. Plain `await` would hang: nothing else moves fake time.
 */
export async function drive<T>(work: Promise<T>, capMs = 120_000): Promise<T> {
  let done = false;
  let value: T | undefined;
  let failure: unknown;
  let failed = false;
  work.then(
    (v) => {
      done = true;
      value = v;
    },
    (e: unknown) => {
      done = true;
      failed = true;
      failure = e;
    },
  );
  for (let elapsed = 0; !done && elapsed <= capMs; elapsed += 10) await vi.advanceTimersByTimeAsync(10);
  if (!done) throw new Error(`clickTiming.drive: still pending after ${capMs} ms of fake time`);
  if (failed) throw failure;
  return value as T;
}

// ---- measuring ------------------------------------------------------------------------------------

export interface RowResult {
  row: string;
  profile: string;
  /** Click to the first html assignment or patch the reviewer could see; undefined when nothing ever changed. */
  firstVisibleMs?: number;
  /**
   * Click to the first `verdict:stage` or `verdict:done` message the extension posts to the page (C68). The page
   * script is not run here, so this is when the extension hands the page its first words, not when they paint;
   * the target is 0 ms. Undefined when the click was never answered.
   */
  firstFeedbackMs?: number;
  /** What that first change was (`html`, `nav`, `regions`, `other`) and on which surface. */
  firstKind?: string;
  /** Click to the done condition; undefined when the cap was reached first. */
  doneMs?: number;
  calls: number;
  /** Round trips on the critical path: times a platform call started with none already in flight. */
  waves: number;
  maxParallel: number;
  htmlRenders: number;
  patches: number;
  navPatches: number;
  /** Repaints, among the three counts above, of content the page already showed. */
  identical: number;
  /** Every visible change after the click: `<ms> <kind> <region ids>`, for rows that need the sequence. */
  timeline: string[];
  notes: string[];
}

export interface MeasureOptions {
  /** True once the work this click starts is finished. Default: the click's promise settled and no call is in flight. */
  isDone?: () => boolean;
  /** Ignore events from the sidebar when finding the first visible change. */
  surfaces?: Surface[];
  capMs?: number;
  stepMs?: number;
  notes?: string[];
}

export async function measure(
  row: string,
  profile: Profile,
  click: () => unknown,
  options: MeasureOptions = {},
): Promise<RowResult> {
  const stepMs = options.stepMs ?? 10;
  const capMs = options.capMs ?? 90_000;
  const t0 = Date.now();
  const eventsFrom = log.events.length;
  const fetchesFrom = log.fetches.length;

  let settled = false;
  let failure: unknown;
  Promise.resolve()
    .then(click)
    .then(
      () => {
        settled = true;
      },
      (error: unknown) => {
        failure = error;
        settled = true;
      },
    );

  const inFlight = (): boolean => log.fetches.slice(fetchesFrom).some((f) => f.end === undefined);
  /** The last moment anything this click caused happened: a call started or ended, or the UI changed. */
  const lastActivity = (): number => {
    const times = [t0];
    for (const f of log.fetches.slice(fetchesFrom)) times.push(f.start, f.end ?? f.start);
    for (const e of log.events.slice(eventsFrom)) times.push(e.t);
    return Math.max(...times);
  };
  // Default done = quiet: the click returned, no call is in flight, and nothing happened for QUIET_MS.
  const QUIET_MS = 100;
  const quiet = (): boolean => settled && !inFlight() && Date.now() - lastActivity() >= QUIET_MS;
  const isDone = options.isDone ?? quiet;

  let doneMs: number | undefined;
  for (let elapsed = 0; elapsed <= capMs; elapsed += stepMs) {
    await vi.advanceTimersByTimeAsync(elapsed === 0 ? 0 : stepMs);
    if (isDone()) {
      doneMs = (options.isDone ? Date.now() : lastActivity()) - t0;
      break;
    }
  }
  // Let anything the click scheduled behind its done condition (the ready echo, a trailing patch) land.
  await vi.advanceTimersByTimeAsync(stepMs);

  const events = log.events.slice(eventsFrom).filter((e) => !options.surfaces || options.surfaces.includes(e.surface));
  // The first thing the reviewer could see differ: a repaint of what is already shown is not a response.
  // The stage and done answers are words about the click, not a change the page shows: they have their own column.
  const isAnswer = (e: UiEvent): boolean => e.kind === 'other' && (e.detail.startsWith('verdict:stage') || e.detail.startsWith('verdict:done'));
  const first = events.find((e) => e.changed && !isAnswer(e));
  const feedback = events.find(isAnswer);
  const fetches = log.fetches.slice(fetchesFrom);

  // Critical-path round trips and peak concurrency from the call intervals.
  const marks = fetches.flatMap((f) => [
    { t: f.start, d: 1 },
    { t: f.end ?? Number.POSITIVE_INFINITY, d: -1 },
  ]);
  // Ends sort before starts at the same instant, so a chained call counts as a new wave.
  marks.sort((a, b) => a.t - b.t || a.d - b.d);
  let level = 0;
  let waves = 0;
  let maxParallel = 0;
  for (const mark of marks) {
    if (mark.d === 1 && level === 0) waves += 1;
    level += mark.d;
    maxParallel = Math.max(maxParallel, level);
  }

  const notes = [...(options.notes ?? [])];
  if (failure !== undefined) notes.push(`click threw: ${failure instanceof Error ? failure.message : String(failure)}`);
  if (doneMs === undefined) notes.push(`not done within ${capMs / 1000} s`);

  return {
    row,
    profile: profile.name,
    firstVisibleMs: first ? first.t - t0 : undefined,
    firstFeedbackMs: feedback ? feedback.t - t0 : undefined,
    firstKind: first ? `${first.surface}:${first.kind}` : undefined,
    doneMs,
    calls: fetches.length,
    waves,
    maxParallel,
    htmlRenders: events.filter((e) => e.kind === 'html').length,
    patches: events.filter((e) => e.kind === 'regions').length,
    navPatches: events.filter((e) => e.kind === 'nav').length,
    identical: events.filter((e) => !e.changed).length,
    timeline: events.map((e) => `${e.t - t0} ms ${e.surface}:${e.kind} ${e.detail} (${e.bytes} B)${e.changed ? '' : ' IDENTICAL to what was shown'}`),
    notes,
  };
}

// ---- real CPU time ---------------------------------------------------------------------------------

/** Wall-clock CPU cost of a local function in real milliseconds (never faked), best of `runs`. */
export function cpuMs(work: () => unknown, runs = 20): { medianMs: number; maxMs: number } {
  const samples: number[] = [];
  for (let i = 0; i < runs; i += 1) {
    const start = process.hrtime.bigint();
    work();
    samples.push(Number(process.hrtime.bigint() - start) / 1e6);
  }
  samples.sort((a, b) => a - b);
  return { medianMs: samples[Math.floor(samples.length / 2)] as number, maxMs: samples[samples.length - 1] as number };
}

// ---- the table ---------------------------------------------------------------------------------------

function ms(value: number | undefined): string {
  return value === undefined ? 'n/a' : `${Math.round(value)}`;
}

export function renderTable(results: readonly RowResult[]): string {
  const head = ['row', 'profile', 'first feedback (ms)', 'first visible (ms)', 'first change', 'done (ms)', 'calls', 'waves', 'max parallel', 'full renders', 'patches', 'nav patches', 'identical repaints', 'notes'];
  const lines = [
    `| ${head.join(' | ')} |`,
    `| ${head.map(() => '---').join(' | ')} |`,
    ...results.map((r) =>
      `| ${[r.row, r.profile, ms(r.firstFeedbackMs), ms(r.firstVisibleMs), r.firstKind ?? 'none', ms(r.doneMs), r.calls, r.waves, r.maxParallel, r.htmlRenders, r.patches, r.navPatches, r.identical, r.notes.join('; ')].join(' | ')} |`,
    ),
  ];
  return lines.join('\n');
}

export function describeDelays(profiles: readonly Profile[]): string {
  return profiles
    .map((p) => `${p.name}: platform call ${p.platformMs} ms; model first output ${p.model.firstOutputMs} ms, ${p.model.perTurnMs} ms per further turn`)
    .join('\n');
}
