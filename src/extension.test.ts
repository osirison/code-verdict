/**
 * `codeVerdict.showRunDiagnostics` must always write to its output channel and always show it —
 * the bug this file guards against ("Verdict: Show run diagnostics" opens an empty panel) survived
 * two earlier fixes because nothing in this suite pinned the *handler's* channel behavior; only
 * `harnessDiagnostics.test.ts`/`harnessDiagnosticsSource.test.ts` pinned the pure report-building
 * underneath it. Driven through the real `activate()` against a mocked `vscode`, in the same style
 * `ui/changesetReview.test.ts` already drives that panel — the mock here is the headless activation
 * probe's own stub (`docs/agent-notes/f5-extension-development-host.md`), moved into `vi.mock`.
 *
 * Lineages are seeded through the real `createHarnessRunStore`/`buildCheckpoint` pipeline, never
 * hand-typed JSON — a hand-typed `runId` mismatch between a snapshot and its activity events is
 * exactly how an earlier fixture in this same change silently failed to parse.
 */
import type { TraceableFetch as ApiTraceableFetch } from './app/apiTrace';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appendActivityEvent, createActivityLog } from './app/harnessActivityLog';
import { buildCheckpoint, type CheckpointBuildInput } from './app/harnessCheckpoint';
import { createHarnessRunStore } from './app/harnessRunStore';
import { DEFAULT_CRITERIA } from './domain/criteria';
import { DEFAULT_HARNESS_POLICY, HARNESS_POLICY_VERSION } from './domain/harnessPolicy';
import { HARNESS_TOOL_CONTRACT_VERSION } from './domain/harnessTools';
import type { KeyValueStore } from './app/storage';
import type { ReviewRunSnapshot } from './domain/reviewRunSnapshot';
// Named up here rather than as an inline `import()` in the mock factories below:
// `consistent-type-imports` forbids the inline form, and both eviction mocks
// need the real module's type to spread its real exports.
import type * as ObjectAcquisitionModule from './localgit/objectAcquisition';
import type * as ConnectionsModule from './app/connections';
import type * as SettingsModule from './ui/settings';

// ---- vscode mock: the headless probe's own stub, moved into vi.mock ------------------------

const state = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  channels: [] as Array<{ name: string; lines: string[]; shown: boolean }>,
  messages: [] as Array<[string, string]>,
  /** The buttons the most recent `showInformationMessage` call offered, in order — never inferred from `messages` alone. */
  infoMessageItems: [] as string[],
  /** Which of `infoMessageItems` (if any) the stub resolves the call to — defaults to none picked, matching every test that predates the follow-up "Pick a different run…" offer. */
  infoMessageImpl: (async () => undefined) as (...args: unknown[]) => Promise<unknown>,
  quickPickImpl: (async () => undefined) as (...args: unknown[]) => Promise<unknown>,
  /** How many times `showQuickPick` was called this test — the picker-gate fix's own regression guard: the first write must reach zero of these. */
  quickPickCalls: 0,
  // A real in-memory filesystem, keyed by `fsPath` — `codeVerdict.showRunDiagnostics`'s
  // always-write-to-disk behavior is verified against this, not against a stub that would let
  // `writeFile` vacuously "succeed" without anything to read back.
  fsFiles: new Map<string, string>(),
  /** `codeVerdict.*` values this test put in settings.json; empty means "unset, use the caller's default". */
  settings: {} as Record<string, unknown>,
  /** Every `WorkspaceConfiguration.update` this activation attempted. */
  settingsUpdates: [] as Array<{ key: string; value: unknown }>,
  /** Makes every settings write throw — a read-only settings file, or a VS Code that refuses an undeclared key. */
  settingsUpdateThrows: false,
  /** C68: every `withProgress` call (its options), how many are still open, and whether the user pressed cancel. */
  progress: { calls: [] as Array<{ options: Record<string, unknown> }>, open: 0, cancelRequested: false, reports: [] as unknown[] },
  /** The sidebar provider the extension registered, so a test can resolve a view for it. */
  sidebarProvider: undefined as undefined | { resolveWebviewView(view: unknown): void },
  inputBoxImpl: (async () => undefined) as (...args: unknown[]) => Promise<unknown>,
  warningMessages: [] as string[],
  errorMessages: [] as string[],
  /** Every command id passed to `executeCommand`, and what it resolves to (a test may make it reject). */
  executed: [] as string[],
  executeImpl: (async (_id: string) => undefined) as (id: string) => Promise<unknown>,
  /** How many times the Settings screen was asked to open. */
  settingsOpened: 0,
}));

// The Settings screen itself is covered elsewhere; here only whether a command reaches it.
vi.mock('./ui/settings', async (importOriginal) => {
  const real = await importOriginal<typeof SettingsModule>();
  return { ...real, SettingsPanel: { show: async () => { state.settingsOpened += 1; } } };
});

/** A connection the test hands to `connectionForPod` (add project); unset means the real one. */
const connectionHook = vi.hoisted(() => ({ override: undefined as undefined | (() => Promise<unknown>) }));

function disposable(): { dispose(): void } {
  return { dispose() {} };
}

vi.mock('vscode', () => {
  function permissiveNamespace<T extends object>(obj: T): T {
    return new Proxy(obj, {
      get(target, prop) {
        if (prop in target) return (target as Record<string | symbol, unknown>)[prop];
        return () => disposable();
      },
    }) as T;
  }

  const vscodeStub: Record<string, unknown> = {
    commands: {
      registerCommand: (id: string, fn: (...args: unknown[]) => unknown) => {
        state.handlers.set(id, fn);
        return disposable();
      },
      executeCommand: async (id: string) => {
        state.executed.push(id);
        return state.executeImpl(id);
      },
      getCommands: async () => [],
    },
    window: {
      createStatusBarItem: () => ({ text: '', tooltip: '', command: '', show() {}, hide() {}, dispose() {} }),
      registerWebviewViewProvider: (_id: string, provider: { resolveWebviewView(view: unknown): void }) => {
        state.sidebarProvider = provider;
        return disposable();
      },
      createOutputChannel: (name: string) => {
        const chan = {
          name,
          lines: [] as string[],
          shown: false,
          appendLine(l: string) { chan.lines.push(String(l)); },
          append(l: string) { chan.lines.push(String(l)); },
          clear() { chan.lines.length = 0; },
          show() { chan.shown = true; },
          dispose() {},
        };
        state.channels.push(chan);
        return chan;
      },
      showInformationMessage: async (msg: string, ...items: string[]) => {
        state.messages.push(['info', String(msg)]);
        state.infoMessageItems = items;
        return state.infoMessageImpl(msg, ...items);
      },
      showErrorMessage: async (msg: string) => { state.errorMessages.push(String(msg)); return undefined; },
      showWarningMessage: async (msg: string) => { state.warningMessages.push(String(msg)); return undefined; },
      showInputBox: (...args: unknown[]) => state.inputBoxImpl(...args),
      withProgress: (options: Record<string, unknown>, task: (progress: { report(value: unknown): void }, token: { isCancellationRequested: boolean }) => Promise<unknown>) => {
        state.progress.calls.push({ options });
        state.progress.open += 1;
        return Promise.resolve(task({ report(value: unknown) { state.progress.reports.push(value); } }, { isCancellationRequested: state.progress.cancelRequested }))
          .finally(() => { state.progress.open -= 1; });
      },
      showQuickPick: (...args: unknown[]) => { state.quickPickCalls += 1; return state.quickPickImpl(...args); },
      showSaveDialog: async () => undefined,
      onDidChangeActiveTextEditor: () => disposable(),
      activeTextEditor: undefined,
      visibleTextEditors: [],
      createTextEditorDecorationType: () => ({ dispose() {} }),
      tabGroups: { all: [], onDidChangeTabs: () => disposable() },
    },
    workspace: {
      getConfiguration: () => ({
        // `state.settings` is empty by default, so a test that sets nothing
        // sees exactly what the old fixed `(_k, d) => d` / `inspect: () => undefined`
        // stub gave it. A key put there reads as a user-scope value, which is
        // what the dead-settings migration inspects before it writes.
        get: (k: string, d: unknown) => (k in state.settings ? state.settings[k] : d),
        update: async (k: string, v: unknown) => {
          state.settingsUpdates.push({ key: k, value: v });
          if (state.settingsUpdateThrows) throw new Error('settings.json is read-only');
          if (v === undefined) delete state.settings[k];
          else state.settings[k] = v;
        },
        has: () => false,
        inspect: (k: string) => (k in state.settings ? { globalValue: state.settings[k] } : undefined),
      }),
      onDidChangeConfiguration: () => disposable(),
      workspaceFolders: undefined,
      onDidChangeWorkspaceFolders: () => disposable(),
      fs: {
        readFile: async () => new Uint8Array(),
        stat: async () => ({ type: 1, size: 0 }),
        createDirectory: async () => undefined,
        writeFile: async (uri: { fsPath: string }, content: Uint8Array) => {
          state.fsFiles.set(uri.fsPath, Buffer.from(content).toString('utf8'));
        },
        readDirectory: async (dir: { fsPath: string }): Promise<Array<[string, number]>> => {
          const prefix = `${dir.fsPath}/`;
          const names = new Set<string>();
          for (const path of state.fsFiles.keys()) {
            if (!path.startsWith(prefix)) continue;
            const rest = path.slice(prefix.length);
            if (!rest.includes('/')) names.add(rest);
          }
          return [...names].map((name) => [name, 1]); // FileType.File
        },
        delete: async (uri: { fsPath: string }) => {
          state.fsFiles.delete(uri.fsPath);
        },
      },
      createFileSystemWatcher: () => ({ onDidCreate: () => disposable(), onDidChange: () => disposable(), onDidDelete: () => disposable(), dispose() {} }),
      openTextDocument: async () => ({ getText: () => '' }),
      asRelativePath: (p: string) => String(p),
    },
    lm: { selectChatModels: async () => [], onDidChangeChatModels: () => disposable() },
    authentication: { getSession: async () => undefined, onDidChangeSessions: () => disposable() },
    env: { openExternal: async () => true, clipboard: { writeText: async () => {} }, appName: 'test' },
    Uri: {
      parse: (s: string) => ({ toString: () => s, fsPath: s, path: s, scheme: 'file' }),
      file: (s: string) => ({ toString: () => s, fsPath: s, path: s, scheme: 'file' }),
      joinPath: (b: unknown, ...p: string[]) => ({ toString: () => [b, ...p].join('/'), fsPath: [b, ...p].join('/'), path: [b, ...p].join('/') }),
    },
    EventEmitter: class { event = () => disposable(); fire() {} dispose() {} },
    Disposable: class {
      dispose: () => void;
      constructor(fn?: () => void) { this.dispose = fn ?? (() => undefined); }
      static from() { return disposable(); }
    },
    StatusBarAlignment: { Left: 1, Right: 2 },
    ThemeColor: class {},
    ThemeIcon: class {},
    MarkdownString: class { value: string; constructor(v?: string) { this.value = v ?? ''; } appendMarkdown() { return this; } },
    Range: class {}, Position: class {}, Selection: class {},
    CancellationTokenSource: class { token = { isCancellationRequested: false, onCancellationRequested: () => disposable() }; cancel() {} dispose() {} },
    ProgressLocation: { SourceControl: 1, Window: 10, Notification: 15 },
    ExtensionMode: { Production: 1, Development: 2, Test: 3 },
    ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
    ViewColumn: { One: 1, Active: -1, Beside: -2 },
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    FileType: { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 },
    languages: { registerCodeLensProvider: () => disposable(), createDiagnosticCollection: () => ({ set() {}, clear() {}, dispose() {} }) },
    extensions: { getExtension: () => undefined, all: [] },
  };
  for (const name of ['window', 'workspace', 'commands', 'languages', 'env', 'lm', 'authentication', 'extensions']) {
    vscodeStub[name] = permissiveNamespace(vscodeStub[name] as object);
  }
  // Deliberately a plain object, never a Proxy, at this outermost level: Vitest's mock loader
  // thenable-checks a factory's return value (a `vi.mock` factory may itself be async), and a
  // catch-all Proxy that answers every property access — including `then` — with a callable value
  // gets treated as an unsettled promise and hangs `import('./extension.js')` forever. The headless
  // probe's own top-level `permissive` Proxy never hits this: `require()` is synchronous and never
  // thenable-checks its return value, which is the one respect this mock cannot just copy that
  // probe verbatim. Missing top-level members surface as an explicit error instead — add them here
  // if one shows up, never re-introduce the blanket catch-all.
  return vscodeStub;
});

// Passes through to the real module unless a test hands in a connection (add project, C68).
vi.mock('./app/connections', async (importOriginal) => {
  const real = await importOriginal<typeof ConnectionsModule>();
  return {
    ...real,
    connectionForPod: (...args: Parameters<typeof real.connectionForPod>) =>
      connectionHook.override ? connectionHook.override() : real.connectionForPod(...args),
  };
});

// ---- fixtures: real lineages through the real store, never hand-typed JSON -----------------

function memoryStore(seed: Record<string, unknown> = {}): KeyValueStore {
  const map = new Map<string, unknown>(Object.entries(seed));
  return {
    get: <T>(key: string) => (map.has(key) ? (map.get(key) as T) : undefined),
    update: async (key, value) => { map.set(key, value); },
    keys: () => [...map.keys()],
  };
}

const POD = {
  id: 'pod-1',
  name: 'Acme pod',
  providerId: 'fixture',
  instanceUrl: 'https://example.test',
  sources: [{ kind: 'repository' as const, repoId: 'repo-1' }],
  criteria: DEFAULT_CRITERIA,
};

async function seedPod(store: KeyValueStore, overrides: Partial<typeof POD> = {}): Promise<void> {
  const pod = { ...POD, ...overrides };
  await store.update('codeVerdict.pods', [pod]);
  await store.update('codeVerdict.activePodId', pod.id);
}

function snapshotFor(lineageId: string, repoId: string, number: string): ReviewRunSnapshot {
  return {
    schemaVersion: '1',
    runId: `run-${lineageId}`,
    lineageId,
    attempt: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    targetKind: 'cr',
    members: [
      {
        memberId: 'm1',
        providerId: 'fixture',
        instanceUrl: 'https://example.test',
        ref: { repoId, number },
        baseSha: 'base1',
        headSha: 'head1',
        providerCapabilitySignature: 'sig-1',
        rootAgentsPolicy: { present: false },
        context: { autoContextEnabled: false, titleIncluded: false, descriptionIncluded: false, linkedItemIdsIncluded: [], attachments: [] },
      },
    ],
    agentId: 'built-in',
    agentInstructions: 'Review the change carefully.',
    agentInstructionsDigest: 'digest-instructions',
    personaLabel: 'Built-in reviewer',
    modelId: 'test-model',
    effort: 'none',
    effortInstructionDigest: 'digest-effort',
    criteria: DEFAULT_CRITERIA,
    extraInstructionsDigest: 'digest-extra',
    toolContractVersion: HARNESS_TOOL_CONTRACT_VERSION,
    harnessPolicyVersion: HARNESS_POLICY_VERSION,
  };
}

function checkpointInputFor(lineageId: string, occurredAt: string): CheckpointBuildInput {
  const runId = `run-${lineageId}`;
  let log = createActivityLog(runId, lineageId, 1);
  log = appendActivityEvent(log, { kind: 'actionStarted', action: 'Investigating changed files.' }, { occurredAt: '2026-01-01T00:00:30.000Z', phase: 'investigating', elapsedMs: 30_000 });
  log = appendActivityEvent(
    log,
    { kind: 'terminalResult', lifecycle: 'failed', completeness: 'none', limitations: [{ code: 'insufficientRiskCoverage', message: 'A high-risk file was classified but never inspected.' }] },
    { occurredAt: '2026-01-01T00:01:00.000Z', phase: 'persisting', elapsedMs: 60_000 },
  );
  return {
    checkpointId: `ckpt-${lineageId}`,
    runId,
    lineageId,
    attempt: 1,
    phase: 'persisting',
    reason: 'phaseBoundary',
    occurredAt,
    elapsedMs: 60_000,
    snapshotDigest: `digest-${lineageId}`,
    activityEvents: log.events,
    evidenceSources: [],
    candidates: [],
    contradicted: [],
    budget: { modelTurnsUsed: 2, toolCallsUsed: 4, evidenceBytesUsed: 64, elapsedMs: 500, highRiskReserveUsed: 1, verificationReserveUsed: 0 },
    coverage: [],
    unresolved: { unresolvedFetches: 0, unresolvedCandidates: 1 },
  };
}

const GENEROUS_RETENTION = { retainedCheckpointsPerLineage: 100, maxCheckpointBytesPerLineage: 10 * 1024 * 1024, terminalAttemptHistoryCount: 100, terminalAttemptHistoryMaxAgeDays: 3650 };

async function seedLineage(store: KeyValueStore, lineageId: string, repoId: string, number: string, occurredAt: string): Promise<void> {
  const runStore = createHarnessRunStore(store, { now: () => Date.parse(occurredAt) });
  await runStore.writeSnapshot(snapshotFor(lineageId, repoId, number));
  const built = buildCheckpoint(checkpointInputFor(lineageId, occurredAt), DEFAULT_HARNESS_POLICY);
  await runStore.writeCheckpoint(built, GENEROUS_RETENTION);
}

// ---- activation harness ----------------------------------------------------------------------

let currentSubscriptions: Array<{ dispose(): void }> = [];

/**
 * Where the object cache's root is rooted for every activation in this file.
 *
 * A path under the OS temp directory that deliberately does not exist. The real
 * `ExtensionContext` always carries a `globalStorageUri` and this stub used not
 * to, which is how an eviction pass firing after a test finished produced
 * `TypeError: Cannot read properties of undefined (reading 'fsPath')` — a real
 * defect in `extension.ts` (fixed there), but also a stub that did not look
 * like the thing it stands in for. Nothing is created here: eviction's
 * directory listing catches its own failure and reports an empty scan, so a
 * root that was never written to is read as empty and left alone.
 */
const STORAGE_ROOT = join(tmpdir(), 'code-verdict-extension-test-storage');

function uriStub(path: string): { toString(): string; fsPath: string; path: string; scheme: string } {
  return { toString: () => path, fsPath: path, path, scheme: 'file' };
}

/**
 * Copied onto the context with `defineProperties`, never spread.
 *
 * Object spread *invokes* an accessor and copies the value it returned, which
 * would turn the counting and throwing `globalStorageUri` getters the eviction
 * tests rely on into plain data properties and make those tests pass
 * vacuously — they exist precisely to record when the property is read.
 */
type ContextOverrides = Record<string, unknown>;

async function activateWith(store: KeyValueStore, overrides: ContextOverrides = {}): Promise<void> {
  const mod = await import('./extension.js');
  currentSubscriptions = [];
  const context: Record<string, unknown> = {
    subscriptions: currentSubscriptions,
    globalState: store,
    workspaceState: memoryStore(),
    secrets: { get: async () => undefined, store: async () => undefined, delete: async () => undefined, onDidChange: () => disposable() },
    extensionUri: uriStub('/ext'),
    extensionPath: '/ext',
    extensionMode: 2,
    logUri: uriStub('/ext/log'),
    globalStorageUri: uriStub(STORAGE_ROOT),
  };
  Object.defineProperties(context, Object.getOwnPropertyDescriptors(overrides));
  await mod.activate(context as unknown as Parameters<typeof mod.activate>[0]);
}

function runDiagnosticsChannel(): { name: string; lines: string[]; shown: boolean } {
  const chan = state.channels.find((c) => c.name === 'Verdict: Run diagnostics');
  if (!chan) throw new Error('Verdict: Run diagnostics channel was never created');
  return chan;
}

/** Part 4's third destination: the same live channel `AgentTrace` writes request/response lines to. */
function agentTraceChannel(): { name: string; lines: string[]; shown: boolean } {
  const chan = state.channels.find((c) => c.name === 'Code Verdict: Agent Trace');
  if (!chan) throw new Error('Code Verdict: Agent Trace channel was never created');
  return chan;
}

/** Drains the microtasks a `void`-called activation task needs before its effects are observable. */
async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

async function invokeShowRunDiagnostics(): Promise<void> {
  const fn = state.handlers.get('codeVerdict.showRunDiagnostics');
  if (!fn) throw new Error('codeVerdict.showRunDiagnostics was never registered');
  await fn();
}

beforeEach(() => {
  vi.resetModules();
  state.handlers.clear();
  state.channels.length = 0;
  state.messages.length = 0;
  state.infoMessageItems = [];
  state.infoMessageImpl = async () => undefined;
  state.quickPickImpl = async () => undefined;
  state.quickPickCalls = 0;
  state.fsFiles.clear();
  state.settings = {};
  state.settingsUpdates = [];
  state.settingsUpdateThrows = false;
  state.progress = { calls: [], open: 0, cancelRequested: false, reports: [] };
  state.sidebarProvider = undefined;
  state.inputBoxImpl = async () => undefined;
  state.warningMessages = [];
  state.errorMessages = [];
  state.executed = [];
  state.executeImpl = async () => undefined;
  state.settingsOpened = 0;
  connectionHook.override = undefined;
});

/** The one file `writeDiagnosticsReportToDisk` wrote for the invocation under test — throws if none did, since every invocation must write exactly one. */
function writtenDiagnosticsFile(): { path: string; content: string } {
  const entries = writtenDiagnosticsFiles();
  if (entries.length !== 1) throw new Error(`expected exactly one diagnostics file written, found ${entries.length}: ${entries.map((e) => e.path).join(', ')}`);
  return entries[0]!;
}

/** Every file `writeDiagnosticsReportToDisk` wrote so far — for a test that drives the "Pick a different run…" follow-up and so expects more than one. */
function writtenDiagnosticsFiles(): Array<{ path: string; content: string }> {
  return [...state.fsFiles.entries()]
    .filter(([path]) => path.includes('run-diagnostics'))
    .map(([path, content]) => ({ path, content }));
}

afterEach(() => {
  for (const d of currentSubscriptions) {
    try { d.dispose(); } catch { /* best effort */ }
  }
  currentSubscriptions = [];
});

describe('activation writes a build-identity line into the Agent Trace channel', () => {
  it('names the running version at activation, before any run has happened', async () => {
    await activateWith(memoryStore());

    const chan = agentTraceChannel();
    const identityLine = chan.lines.find((l) => l.includes('activated'));
    expect(identityLine).toBeDefined();
    expect(identityLine).toContain('Code Verdict v');
    // Local time-of-day, milliseconds included, at the start of the line — Part 1's own rule,
    // applied to every line this extension writes into a trace channel, not only `AgentTrace`'s own.
    expect(identityLine).toMatch(/^\d{2}:\d{2}:\d{2}\.\d{3} /);
  });
});

describe('codeVerdict.showRunDiagnostics always writes to its channel and always shows it', () => {
  it('writes a diagnostic, shown report when no pod is connected — the exact regression this suite must catch', async () => {
    await activateWith(memoryStore());
    await invokeShowRunDiagnostics();

    const chan = runDiagnosticsChannel();
    expect(chan.shown).toBe(true);
    expect(chan.lines.length).toBeGreaterThan(0);
    expect(chan.lines.join('\n')).toContain('No pod is connected');
    expect(chan.lines.join('\n')).toContain('no pod connected');
  });

  it('writes the same not-found report into the Agent Trace channel too, clearly delimited — the "make the channel irrelevant" fix', async () => {
    await activateWith(memoryStore());
    await invokeShowRunDiagnostics();

    const diagText = runDiagnosticsChannel().lines.join('\n');
    const traceLines = agentTraceChannel().lines;
    const beginIndex = traceLines.findIndex((l) => l.includes('BEGIN Verdict: Run diagnostics report'));
    const endIndex = traceLines.findIndex((l) => l.includes('END Verdict: Run diagnostics report'));
    expect(beginIndex).toBeGreaterThanOrEqual(0);
    expect(endIndex).toBeGreaterThan(beginIndex);
    expect(traceLines[beginIndex]).toMatch(/^\d{2}:\d{2}:\d{2}\.\d{3} ===== BEGIN/);
    expect(traceLines[endIndex]).toMatch(/^\d{2}:\d{2}:\d{2}\.\d{3} ===== END/);
    // Same content as the dedicated channel — a third destination, never a divergent one.
    expect(traceLines.slice(beginIndex, endIndex + 1).join('\n')).toContain(diagText);
    // The notification names every place the report landed, so the user is never left guessing
    // which of several channels to check.
    expect(state.messages.some(([, msg]) => msg.includes('Code Verdict: Agent Trace') && msg.includes('Verdict: Run diagnostics'))).toBe(true);
  });

  it('always writes the same report to disk, on the not-found path — a surface the reviewer sees even when the channel does not', async () => {
    await activateWith(memoryStore());
    await invokeShowRunDiagnostics();

    const file = writtenDiagnosticsFile();
    expect(file.path).toContain('/ext/log/run-diagnostics/');
    expect(file.path).toMatch(/-not-found\.txt$/);
    // The exact same text the channel got, plus the JSON a "Save as JSON…" would otherwise be the
    // only way to get — one path, everything in it.
    expect(file.content).toContain('No pod is connected');
    expect(file.content).toContain('---- JSON ----');
    expect(file.content).toContain('"reason"');
    expect(file.content).toContain('noPodConnected');
    // The notification names the path plainly enough to copy — the one surface the user quoted
    // back to us as something they could actually see.
    expect(state.messages.some(([, msg]) => msg.includes(file.path))).toBe(true);
  });

  it('writes a diagnostic, shown report when the pod has no lineages on disk at all', async () => {
    const store = memoryStore();
    await seedPod(store);
    await activateWith(store);
    await invokeShowRunDiagnostics();

    const chan = runDiagnosticsChannel();
    expect(chan.shown).toBe(true);
    const text = chan.lines.join('\n');
    expect(text).toContain('No run was found for the active pod.');
    expect(text).toContain('total on disk: 0');
    expect(text).toContain('matched this pod: 0');
  });

  it('writes a diagnostic, shown report naming "belongs to a different pod" when a lineage exists but for another repo', async () => {
    const store = memoryStore();
    await seedPod(store);
    await seedLineage(store, 'lineage-other', 'repo-other', '99', '2026-01-01T00:00:00.000Z');
    await activateWith(store);
    await invokeShowRunDiagnostics();

    const chan = runDiagnosticsChannel();
    expect(chan.shown).toBe(true);
    const text = chan.lines.join('\n');
    expect(text).toContain('total on disk: 1');
    expect(text).toContain('matched this pod: 0');
    expect(text).toContain('lineage-other — belongs to a different pod\'s target');
  });

  /**
   * The picker-gate fix's own regression guard. The old shape asked `showQuickPick` — an
   * interactive, focus-dependent prompt — *before* the command's first write, the moment more than
   * one candidate existed. A picker the reviewer never answers (VS Code's own quick pick does not
   * dismiss itself just because focus moves elsewhere in the same window) left that first write
   * permanently pending: no channel text, no disk file, no trace marker, ever — a real run's own
   * state reproduced exactly this (see `harnessDiagnosticsSource.ts`'s `selectDiagnosticsCandidate`
   * doc comment for the evidence). `quickPickCalls` staying `0` here is the direct assertion that
   * this command's first write no longer waits on anything interactive.
   */
  it('reports on the newest candidate immediately when more than one exists, asking no picker before the first write', async () => {
    const store = memoryStore();
    await seedPod(store);
    await seedLineage(store, 'lineage-a', 'repo-1', '10', '2026-01-01T00:00:00.000Z');
    await seedLineage(store, 'lineage-b', 'repo-1', '11', '2026-01-02T00:00:00.000Z');
    await activateWith(store);
    await invokeShowRunDiagnostics();

    expect(state.quickPickCalls).toBe(0);
    const chan = runDiagnosticsChannel();
    expect(chan.shown).toBe(true);
    const text = chan.lines.join('\n');
    // lineage-b is the newer of the two, and the one reported on without being asked.
    expect(text).toContain('run=run-lineage-b lineage=lineage-b attempt=1');
    expect(text).not.toContain('run=run-lineage-a');

    // The report was found, not a not-found/picker-dismissed shape — the completion notification is
    // where the road not taken is offered, never a gate before this report existed at all.
    expect(state.infoMessageItems).toContain('Pick a different run…');
  });

  /**
   * "Pick a different run…" is an action on an already-delivered report, never a second gate: this
   * drives it end to end and checks a second, distinct report actually gets written for the run the
   * reviewer asked for instead.
   */
  it('writes a second found report for the run chosen from "Pick a different run…", without disturbing the first', async () => {
    const store = memoryStore();
    await seedPod(store);
    await seedLineage(store, 'lineage-a', 'repo-1', '10', '2026-01-01T00:00:00.000Z');
    await seedLineage(store, 'lineage-b', 'repo-1', '11', '2026-01-02T00:00:00.000Z');
    state.infoMessageImpl = async (...args: unknown[]) => {
      const items = args.slice(1) as string[];
      return items.includes('Pick a different run…') ? 'Pick a different run…' : undefined;
    };
    state.quickPickImpl = async (...args: unknown[]) => {
      const items = args[0] as Array<{ label: string; candidate: unknown }>;
      return items.find((item) => item.label === '!10');
    };
    await activateWith(store);
    await invokeShowRunDiagnostics();

    const files = writtenDiagnosticsFiles();
    expect(files).toHaveLength(2);
    expect(files.some((f) => f.content.includes('run=run-lineage-b'))).toBe(true);
    expect(files.some((f) => f.content.includes('run=run-lineage-a'))).toBe(true);

    // The channel ends on the second report — the one just asked for, not the first.
    const chan = runDiagnosticsChannel();
    const text = chan.lines.join('\n');
    expect(text).toContain('run=run-lineage-a lineage=lineage-a attempt=1');
    expect(text).not.toContain('run=run-lineage-b');
  });

  it('still resolves and shows the found report normally when exactly one candidate matches (no regression on the success path)', async () => {
    const store = memoryStore();
    await seedPod(store);
    await seedLineage(store, 'lineage-single', 'repo-1', '42', '2026-01-01T00:00:00.000Z');
    await activateWith(store);
    await invokeShowRunDiagnostics();

    const chan = runDiagnosticsChannel();
    expect(chan.shown).toBe(true);
    const text = chan.lines.join('\n');
    expect(text).toContain('run=run-lineage-single lineage=lineage-single attempt=1');
    expect(text).toContain('lifecycle=failed completeness=none');
    expect(state.messages.some(([, msg]) => msg.includes('run diagnostics ready'))).toBe(true);
    expect(state.messages.some(([, msg]) => msg.includes('Code Verdict: Agent Trace') && msg.includes('Verdict: Run diagnostics'))).toBe(true);

    // The found path writes to disk exactly like the not-found path does — same file shape, same
    // notification convention.
    const file = writtenDiagnosticsFile();
    expect(file.path).toMatch(/-found\.txt$/);
    expect(file.content).toContain('run=run-lineage-single lineage=lineage-single attempt=1');
    expect(file.content).toContain('---- JSON ----');
    expect(file.content).toContain('"runId": "run-lineage-single"');
    expect(state.messages.some(([, msg]) => msg.includes(file.path))).toBe(true);

    // And the found report, exactly like the not-found one, is also copied into the Agent Trace
    // channel — the found and not-found branches must not diverge on this.
    const traceLines = agentTraceChannel().lines;
    const beginIndex = traceLines.findIndex((l) => l.includes('BEGIN Verdict: Run diagnostics report'));
    const endIndex = traceLines.findIndex((l) => l.includes('END Verdict: Run diagnostics report'));
    expect(beginIndex).toBeGreaterThanOrEqual(0);
    expect(traceLines.slice(beginIndex, endIndex + 1).join('\n')).toContain('run=run-lineage-single lineage=lineage-single attempt=1');
  });

  it('keeps the on-disk archive bounded rather than growing without limit', async () => {
    const store = memoryStore();
    await activateWith(store);
    for (let i = 0; i < 25; i += 1) {
      await invokeShowRunDiagnostics();
    }
    const written = [...state.fsFiles.keys()].filter((path) => path.includes('run-diagnostics'));
    expect(written.length).toBeLessThanOrEqual(20);
  });

  it('writes a diagnostic, shown report naming the failure — and the pod correctly — when resolution throws', async () => {
    const store = memoryStore();
    await seedPod(store, { providerId: 'no-such-provider' });
    await activateWith(store);
    await invokeShowRunDiagnostics();

    const chan = runDiagnosticsChannel();
    expect(chan.shown).toBe(true);
    const text = chan.lines.join('\n');
    expect(text).toContain('Unknown provider: no-such-provider');
    // The catch path must not fabricate "no pod connected" when a pod plainly is connected.
    expect(text).toContain('connected as "Acme pod" (no-such-provider @ https://example.test)');
  });
});

/**
 * The object-cache eviction timer, and the two ways it could reach the host.
 *
 * A full run of this file failed once with
 *
 *     src/extension.test.ts — TypeError: Cannot read properties of undefined (reading 'fsPath')
 *
 * and passed on retry and on every standalone run after it, so it presented as
 * a flake. It was not only a flake. `activate()` schedules a zero-delay timer
 * that runs the cache's eviction pass, and the cache was built inside that
 * callback — so `context.globalStorageUri.fsPath` was read at timer time rather
 * than at activation, and the `.catch()` on the pass covered only a rejected
 * promise, not a `createObjectCache` that throws before there is one. Between
 * them that is a synchronous exception thrown out of a timer callback with
 * nothing above it: a reported unhandled error here, and an unhandled exception
 * in the extension host during shutdown in a real window.
 *
 * Fake timers throughout, with only `setTimeout`/`clearTimeout` faked and only
 * `advanceTimersByTime(0)` used: that fires the eviction timer and nothing else,
 * inside the test, so a synchronous throw from the callback comes back out of
 * `advanceTimersByTime` where an assertion can see it. `runAllTimers` is
 * deliberately not used — it drains re-arming timers to exhaustion, and this
 * process has polling timers that would never finish.
 */
describe('the object-cache eviction timer cannot take the extension context down with it', () => {
  it('reads the storage path during activation, not when the timer fires', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let reads = 0;
      await activateWith(memoryStore(), {
        get globalStorageUri() {
          reads += 1;
          return uriStub(STORAGE_ROOT);
        },
      });

      // Asserted directly, as an ordering fact about the property itself, rather
      // than inferred from the eviction pass having succeeded: the read happened
      // while `activate()` was still running.
      const readsAtActivation = reads;
      expect(readsAtActivation).toBeGreaterThan(0);

      // And the delta is what the fix is: firing the timer must add no further
      // read. Against the old code this is the only read there ever was.
      vi.advanceTimersByTime(0);
      expect(reads).toBe(readsAtActivation);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not dereference a context that is gone by the time the timer fires', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let tornDown = false;
      await activateWith(memoryStore(), {
        get globalStorageUri() {
          // Exactly the failure that was observed, raised by the one thing that
          // can raise it: a context being torn down under a callback that is
          // still holding it.
          if (tornDown) throw new TypeError("Cannot read properties of undefined (reading 'fsPath')");
          return uriStub(STORAGE_ROOT);
        },
      });
      tornDown = true;

      expect(() => vi.advanceTimersByTime(0)).not.toThrow();
    } finally {
      vi.useRealTimers();
    }
  });

  it('swallows a cache whose construction throws instead of letting the exception escape the callback', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    // Only `createObjectCache` is replaced; every other export stays real, so
    // the modules that share this one during activation are unaffected.
    vi.doMock('./localgit/objectAcquisition', async (importOriginal) => ({
      ...(await importOriginal<typeof ObjectAcquisitionModule>()),
      createObjectCache: () => {
        throw new Error('object cache construction failed');
      },
    }));
    try {
      await activateWith(memoryStore());

      // The path is captured and good; it is the construction that fails. There
      // is no promise to attach a `.catch()` to at that point, which is why the
      // guard has to be around the whole callback body.
      expect(() => vi.advanceTimersByTime(0)).not.toThrow();
    } finally {
      vi.doUnmock('./localgit/objectAcquisition');
      vi.useRealTimers();
    }
  });

  it('swallows an eviction pass that rejects, so nothing reaches the process as an unhandled rejection', async () => {
    // Real timers: an unhandled rejection is only ever reported a turn of the
    // event loop after the promise settles, so this one has to be let run.
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown): void => {
      rejections.push(reason);
    };
    process.on('unhandledRejection', onRejection);
    vi.doMock('./localgit/objectAcquisition', async (importOriginal) => ({
      ...(await importOriginal<typeof ObjectAcquisitionModule>()),
      createObjectCache: () => ({
        root: STORAGE_ROOT,
        policy: {},
        evict: () => Promise.reject(new Error('eviction failed')),
        acquire: () => Promise.reject(new Error('not used')),
      }),
    }));
    try {
      await activateWith(memoryStore());
      // Two turns: one for the zero-delay timer, one for the rejection report
      // that would follow it.
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));

      expect(rejections).toEqual([]);
    } finally {
      process.off('unhandledRejection', onRejection);
      vi.doUnmock('./localgit/objectAcquisition');
    }
  });

  it('is still cancelled by disposal, which is what stops it running against a disposed window at all', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let reads = 0;
      await activateWith(memoryStore(), {
        get globalStorageUri() {
          reads += 1;
          return uriStub(STORAGE_ROOT);
        },
      });
      const readsAtActivation = reads;

      for (const d of currentSubscriptions) {
        try {
          d.dispose();
        } catch {
          /* best effort, as in `afterEach` */
        }
      }
      currentSubscriptions = [];

      // Nothing left to fire: the `clearTimeout` disposable is the first line of
      // defence and the two fixes above are the second, for the window in which
      // it has not run yet.
      expect(() => vi.advanceTimersByTime(0)).not.toThrow();
      expect(reads).toBe(readsAtActivation);
    } finally {
      vi.useRealTimers();
    }
  });
});

/**
 * `codeVerdict.trace.api` switches the sink `apiTrace.ts` writes every request
 * line to. It is off by default and turning it on logs full request and
 * response bodies into an output channel VS Code captures into its own log
 * directory, so what a malformed value resolves to is a disclosure question,
 * not a cosmetic one.
 */
describe('codeVerdict.trace.api only turns tracing on for a real boolean true', () => {
  /** One traced call through the same `apiTrace` module instance activation wired its sink into. */
  async function traceOneCall(): Promise<void> {
    const { tracedFetch } = await import('./app/apiTrace.js');
    const inner: ApiTraceableFetch = async () => ({ ok: true, status: 200, headers: { get: () => null } });
    await tracedFetch(inner)('https://example.test/api/v4/user', { method: 'GET' });
  }

  /**
   * The most recent one. A test that activates twice gets two channels, and the
   * sink `applyApiTraceSetting` installed last is the one pointing at the
   * second — reading the first would report the earlier activation's setting.
   */
  function apiChannelLines(): string[] {
    const chan = [...state.channels].reverse().find((c) => c.name === 'Verdict: API');
    if (!chan) throw new Error('Verdict: API channel was never created');
    return chan.lines;
  }

  it('writes request lines when the setting is exactly true, and none at all when it is unset', async () => {
    await activateWith(memoryStore());
    await traceOneCall();
    expect(apiChannelLines()).toEqual([]);

    state.settings['trace.api'] = true;
    await activateWith(memoryStore());
    await traceOneCall();
    expect(apiChannelLines().join('\n')).toContain('https://example.test/api/v4/user');
  });

  // The guard this asserts. `get('trace.api', false)` applies its default to a
  // missing key only, so every other value reached `setApiTraceSink` and was
  // read truthily: `"true"`, `"yes"` or `1` in settings.json switched full
  // request and response body logging on, from a value the reviewer never
  // successfully set. Off is the shipped default and the only safe reading.
  it('stays off for a truthy non-boolean, never logging a request on a value that merely coerces to true', async () => {
    for (const bad of ['true', 'yes', 1, {}, []] as unknown[]) {
      state.settings['trace.api'] = bad;
      await activateWith(memoryStore());
      await traceOneCall();
      expect(apiChannelLines(), String(bad)).toEqual([]);
      state.channels.length = 0;
    }
  });
});

/**
 * The seven settings this version no longer declares are swept out of the
 * user's configuration at activation (`ui/settingsMigration.ts`). Its own tests
 * cover which keys and which scopes; these cover the one thing only activation
 * can show — that the sweep runs, and that it cannot be what stops the
 * extension starting.
 */
describe('activation removes the settings this version no longer declares', () => {
  it('removes a dead key left in the user\'s settings and says so once, without touching a live setting beside it', async () => {
    state.settings['severityFloor'] = 'minor';
    state.settings['shareAcceptRejectRates'] = true;
    state.settings['harness.maxModelTurnsPerAttempt'] = 64;

    await activateWith(memoryStore());
    await flushMicrotasks();

    expect(state.settingsUpdates.map((u) => u.key).sort()).toEqual(['severityFloor', 'shareAcceptRejectRates']);
    expect(state.settings['harness.maxModelTurnsPerAttempt']).toBe(64);
    const told = state.messages.filter(([, text]) => text.includes('no longer has'));
    expect(told).toHaveLength(1);
    expect(told[0]?.[1]).toContain('codeVerdict.severityFloor');
    expect(told[0]?.[1]).toContain('codeVerdict.shareAcceptRejectRates');
  });

  it('says nothing on an activation with no dead key to remove, and writes nothing', async () => {
    await activateWith(memoryStore());
    await flushMicrotasks();

    expect(state.settingsUpdates).toEqual([]);
    expect(state.messages.filter(([, text]) => text.includes('no longer has'))).toEqual([]);
  });

  // The rule the whole migration is built around: a settings cleanup must never
  // be what stops the extension starting. A settings file the editor cannot
  // write — and, inferred rather than confirmed because this suite mocks
  // `vscode`, a VS Code that refuses `update()` on a key no longer in the
  // manifest — must leave activation completed and its commands registered.
  it('completes activation with every command registered even when every settings write throws', async () => {
    state.settings['pods'] = [{ id: 'pod-1' }];
    state.settingsUpdateThrows = true;

    await expect(activateWith(memoryStore())).resolves.toBeUndefined();
    await flushMicrotasks();

    expect(state.handlers.has('codeVerdict.openDashboard')).toBe(true);
    // The value stays put, which is the honest outcome of a refused write —
    // never a report that it was removed.
    expect(state.settings['pods']).toEqual([{ id: 'pod-1' }]);
    expect(state.messages.filter(([, text]) => text.includes('no longer has'))).toEqual([]);
    // And the refusal is not swallowed into silence: the per-write catch names
    // the key and the scope in the same Agent Trace channel activation's
    // build-identity banner writes to. Without that catch the rejection escapes
    // `removeDeadSettings` and no line is written at all, which is the only
    // observable difference between "skipped it and carried on" and "died".
    expect(agentTraceChannel().lines.join('\n')).toContain('could not remove codeVerdict.pods from user settings');
  });
});

describe('the review profiles notice\'s Open Settings button (C74)', () => {
  async function pressOpenSettings(): Promise<void> {
    state.settings['harness.maxModelTurnsPerAttempt'] = 40;
    state.infoMessageImpl = async () => 'Open Settings';
    await activateWith(memoryStore());
    await flushMicrotasks();
  }

  it('is offered as "Open Settings" and runs a registered command that opens the Settings screen', async () => {
    await pressOpenSettings();
    expect(state.infoMessageItems).toEqual(['Open Settings']);
    const ran = state.executed.filter((id) => id === 'codeVerdict.editCriteria');
    expect(ran).toHaveLength(1);
    const handler = state.handlers.get(ran[0]!);
    expect(handler).toBeDefined();
    await handler!();
    expect(state.settingsOpened).toBe(1);
  });

  it('a refused command is swallowed, not left as an unhandled rejection', async () => {
    const unhandled: unknown[] = [];
    const listener = (reason: unknown): void => { unhandled.push(reason); };
    process.on('unhandledRejection', listener);
    try {
      state.executeImpl = async () => { throw new Error('the command is gone'); };
      await pressOpenSettings();
      await new Promise((resolve) => setTimeout(resolve, 20));
    } finally {
      process.off('unhandledRejection', listener);
    }
    expect(unhandled).toEqual([]);
  });
});

/**
 * `isDebugBootstrapPodActive` (`debugBootstrap.test.ts`) has its own thorough coverage; what it
 * cannot prove is that `activate()` actually consults it. A regression back to the unconditional
 * `void bootstrapFromDebugBypass()` at the end of `activate()` would pass every other test in this
 * suite, so this drives the gate through real activation and watches the one thing it controls —
 * whether a request to the debug instance URL happens at all. `activateWith` already sets
 * `extensionMode: 2`; the other gate `getDebugAuthBypass` requires is the env block below, which no
 * other test in this file sets.
 */
describe('activation reconnects to the debug instance only when the emulator pod is the active one', () => {
  const DEBUG_INSTANCE_URL = 'http://127.0.0.1:8973';
  let originalBypassEnv: string | undefined;
  let originalInstanceUrlEnv: string | undefined;
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalBypassEnv = process.env.VERDICT_DEBUG_AUTH_BYPASS;
    originalInstanceUrlEnv = process.env.CODE_VERDICT_DEBUG_INSTANCE_URL;
    process.env.VERDICT_DEBUG_AUTH_BYPASS = '1';
    process.env.CODE_VERDICT_DEBUG_INSTANCE_URL = DEBUG_INSTANCE_URL;
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    // Restored rather than just reassigned to the captured value, so a test that ran with the
    // vars already unset (unlikely, but this suite shares process.env across every test in the
    // file) leaves them unset again rather than writing `"undefined"`.
    if (originalBypassEnv === undefined) delete process.env.VERDICT_DEBUG_AUTH_BYPASS;
    else process.env.VERDICT_DEBUG_AUTH_BYPASS = originalBypassEnv;
    if (originalInstanceUrlEnv === undefined) delete process.env.CODE_VERDICT_DEBUG_INSTANCE_URL;
    else process.env.CODE_VERDICT_DEBUG_INSTANCE_URL = originalInstanceUrlEnv;
    globalThis.fetch = originalFetch;
  });

  it('makes no request to the debug instance when globalState has no pods', async () => {
    const fetchMock = vi.fn((_url: string, _init?: unknown) => Promise.reject(new Error('unexpected fetch')));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await activateWith(memoryStore());
    await flushMicrotasks();
    await new Promise((resolve) => setImmediate(resolve));

    expect(fetchMock.mock.calls.some(([url]) => String(url).includes(DEBUG_INSTANCE_URL))).toBe(false);
  });

  it('attempts the connection when the emulator pod is the active one', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: unknown) => ({
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => ({ username: 'you' }),
      text: async () => '',
    }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const store = memoryStore();
    await seedPod(store, { providerId: 'gitlab', instanceUrl: DEBUG_INSTANCE_URL });
    await activateWith(store);
    await flushMicrotasks();
    await new Promise((resolve) => setImmediate(resolve));

    expect(fetchMock.mock.calls.some(([url]) => String(url).includes(DEBUG_INSTANCE_URL))).toBe(true);
  });

  it('runs the debug bootstrap under a notification that ends when it settles (C68)', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: unknown) => ({
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => ({ username: 'you' }),
      text: async () => '',
    }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const store = memoryStore();
    await seedPod(store, { providerId: 'gitlab', instanceUrl: DEBUG_INSTANCE_URL });
    await activateWith(store);
    await vi.waitFor(() => expect(state.progress.calls.length).toBeGreaterThan(0));

    expect(state.progress.calls[0]?.options).toEqual({ location: 15, title: 'Verdict: Setting up the pod…', cancellable: false });
    await vi.waitFor(() => expect(state.progress.open).toBe(0));
  });
});

/**
 * Clicks outside the panel (C68): a palette command, key chord or status-bar
 * segment has no page to mark, so VS Code's own progress answers. The platform
 * reply is held open with a deferred promise; the progress must be up before it
 * lands and gone after, also when the lookup fails or the user cancels.
 */
describe('click feedback outside the panel (C68)', () => {
  const GITHUB = { providerId: 'github', instanceUrl: 'https://github.example' };

  async function addProjectWith(resolveSource: () => Promise<unknown>, input = 'acme/repo'): Promise<{ run: Promise<unknown>; store: KeyValueStore }> {
    const store = memoryStore();
    await seedPod(store, GITHUB);
    connectionHook.override = async () => ({ resolveSource });
    state.inputBoxImpl = async () => input;
    await activateWith(store);
    const handler = state.handlers.get('codeVerdict.addProject');
    if (!handler) throw new Error('codeVerdict.addProject was never registered');
    return { run: Promise.resolve(handler()), store };
  }

  it('Add project: a cancellable "Looking up" notification is up while the lookup runs and gone when it lands', async () => {
    let land!: (result: unknown) => void;
    const { run } = await addProjectWith(() => new Promise((resolve) => { land = resolve; }));
    await vi.waitFor(() => expect(land).toBeTypeOf('function'));

    expect(state.progress.open).toBe(1);
    expect(state.progress.calls[0]?.options).toEqual({ location: 15, title: 'Verdict: Looking up…', cancellable: true });

    land({ kind: 'noMatch' });
    await run;
    expect(state.progress.open).toBe(0);
    expect(state.warningMessages).toEqual(['Verdict: nothing matched "acme/repo".']);
  });

  it('Add project: a lookup that fails ends the notification and shows the error', async () => {
    let fail!: (error: Error) => void;
    const { run } = await addProjectWith(() => new Promise((_resolve, reject) => { fail = reject; }));
    await vi.waitFor(() => expect(fail).toBeTypeOf('function'));
    expect(state.progress.open).toBe(1);

    fail(new Error('The platform could not be reached'));
    await run;
    expect(state.progress.open).toBe(0);
    expect(state.errorMessages).toEqual(['Verdict: The platform could not be reached']);
  });

  it('Add project: cancelling in the notification leaves the pod as it was', async () => {
    state.progress.cancelRequested = true;
    let land!: (result: unknown) => void;
    const { run, store } = await addProjectWith(() => new Promise((resolve) => { land = resolve; }));
    await vi.waitFor(() => expect(land).toBeTypeOf('function'));

    land({ kind: 'repository', repo: { id: 'acme/new', path: 'acme/new', name: 'new' } });
    await run;

    const pods = store.get<Array<{ sources: unknown[] }>>('codeVerdict.pods') ?? [];
    expect(pods[0]?.sources).toHaveLength(1);
    expect(state.progress.open).toBe(0);
    expect(state.messages.filter(([, text]) => text.includes('added'))).toEqual([]);
  });
});

/**
 * The palette's Refresh (C68): window progress while it works, and "Up to date"
 * for a moment when nothing changed. An explicit Refresh always fetches once (C75),
 * shared by every open screen. The pod fetch is held open with a deferred promise.
 */
describe('palette Refresh shows progress and answers when nothing changed (C68)', () => {
  const GITHUB = { providerId: 'github', instanceUrl: 'https://github.example' };
  const WINDOW = 10;

  function fakeSidebarView(): unknown {
    return {
      webview: {
        html: '',
        options: undefined,
        postMessage: async () => true,
        onDidReceiveMessage: () => disposable(),
        cspSource: 'test:',
        asWebviewUri: undefined,
      },
      onDidDispose: () => disposable(),
    };
  }

  async function activateWithSidebar(listGate?: Promise<void>): Promise<{ calls: { lists: number; hold?: Promise<void>; crs: unknown[] } }> {
    const calls: { lists: number; hold?: Promise<void>; crs: unknown[] } = { lists: 0, hold: listGate, crs: [] };
    const store = memoryStore();
    await seedPod(store, GITHUB);
    connectionHook.override = async () => ({
      listOpenChangeRequests: async () => { calls.lists += 1; if (calls.hold) await calls.hold; return calls.crs as never; },
      listWorkItems: async () => [],
      listCiRuns: async () => [],
    });
    await activateWith(store);
    state.sidebarProvider?.resolveWebviewView(fakeSidebarView());
    return { calls };
  }

  /** Starts the command and hands back its promise unawaited, so a test can look while it works. */
  function runRefresh(): Promise<unknown> {
    const handler = state.handlers.get('codeVerdict.refresh');
    if (!handler) throw new Error('codeVerdict.refresh was never registered');
    return Promise.resolve(handler());
  }

  it('is under window progress while the sidebar waits for its data, and ends when it lands', async () => {
    let open!: () => void;
    await activateWithSidebar(new Promise<void>((resolve) => { open = resolve; }));

    const run = runRefresh();
    expect(state.progress.calls.at(-1)?.options).toEqual({ location: WINDOW, title: 'Verdict: Checking for updates…' });
    expect(state.progress.open).toBe(1);

    open();
    await run;
    expect(state.progress.open).toBe(0);
    // The data landed, so there was something new to say nothing about.
    expect(state.progress.reports).not.toContainEqual({ message: 'Up to date' });
  });

  it('over fresh held data it fetches once, and says "Up to date" for a moment when nothing changed', async () => {
    const { calls } = await activateWithSidebar();
    await vi.waitFor(() => expect(calls.lists).toBeGreaterThan(0));
    await flushMicrotasks();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const listsBefore = calls.lists;

    const run = runRefresh();
    await vi.waitFor(() => expect(state.progress.reports).toContainEqual({ message: 'Up to date' }));
    expect(state.progress.open).toBe(1);

    await run;
    expect(state.progress.open).toBe(0);
    expect(calls.lists).toBe(listsBefore + 1);
  });

  it('two palette Refreshes during one fetch cost one fetch', async () => {
    const { calls } = await activateWithSidebar();
    await vi.waitFor(() => expect(calls.lists).toBeGreaterThan(0));
    await flushMicrotasks();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const listsBefore = calls.lists;
    let open!: () => void;
    calls.hold = new Promise<void>((resolve) => { open = resolve; });

    const first = runRefresh();
    const second = runRefresh();
    await new Promise((resolve) => setTimeout(resolve, 40));
    open();
    await Promise.all([first, second]);

    expect(calls.lists).toBe(listsBefore + 1);
  });

  it('a fetch that fails is shown to the person, and the command still ends', async () => {
    const { calls } = await activateWithSidebar();
    await vi.waitFor(() => expect(calls.lists).toBeGreaterThan(0));
    await flushMicrotasks();
    await new Promise((resolve) => setTimeout(resolve, 20));
    let fail!: (error: Error) => void;
    calls.hold = new Promise<void>((_resolve, reject) => { fail = reject; });

    const run = runRefresh();
    await new Promise((resolve) => setTimeout(resolve, 40));
    fail(new Error('offline'));
    await expect(run).resolves.toBeUndefined();

    expect(state.errorMessages).toEqual(['Verdict: offline']);
    expect(state.progress.reports).not.toContainEqual({ message: 'Up to date' });
    expect(state.progress.open).toBe(0);
  });

  describe('over a stale copy, with the background fetch still running', () => {
    let nowSpy: { mockRestore(): void } | undefined;
    afterEach(() => { nowSpy?.mockRestore(); nowSpy = undefined; });

    /** Lets the first fetch land, moves the clock past the freshness window, holds the revalidation open, starts Refresh. */
    async function staleRefresh() {
      const { calls } = await activateWithSidebar();
      await vi.waitFor(() => expect(calls.lists).toBeGreaterThan(0));
      await flushMicrotasks();
      await new Promise((resolve) => setTimeout(resolve, 20));
      const realNow = Date.now.bind(Date);
      nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 86_400_000);
      let land!: () => void;
      let fail!: (error: Error) => void;
      calls.hold = new Promise<void>((resolve, reject) => { land = resolve; fail = reject; });
      const run = runRefresh();
      await new Promise((resolve) => setTimeout(resolve, 40));
      return { calls, run, land, fail };
    }

    it('does not say "Up to date" before the background fetch lands', async () => {
      const { run, land } = await staleRefresh();
      expect(state.progress.reports).not.toContainEqual({ message: 'Up to date' });
      expect(state.progress.open).toBe(1);
      land();
      await run;
    });

    it('says "Up to date" after it lands with the same data', async () => {
      const { run, land } = await staleRefresh();
      land();
      await vi.waitFor(() => expect(state.progress.reports).toContainEqual({ message: 'Up to date' }));
      await run;
      expect(state.progress.open).toBe(0);
    });

    it('does not say "Up to date" after it lands with changed data', async () => {
      const { calls, run, land } = await staleRefresh();
      calls.crs = [{
        ref: { repoId: 'acme/repo', number: '7' },
        title: 'Rename the tenant header',
        state: 'open',
        sourceBranch: 'feat/rate-limit',
        targetBranch: 'main',
        author: { username: 'author' },
        reviewers: [],
        webUrl: 'https://example.test/pr/7',
        updatedAt: '2026-08-20T09:00:00Z',
        headSha: 'aaaa',
      }];
      land();
      await run;
      expect(state.progress.reports).not.toContainEqual({ message: 'Up to date' });
      expect(state.progress.open).toBe(0);
    });

    it('a failed fetch ends the refresh with the failure shown, without "Up to date" and without throwing', async () => {
      const { run, fail } = await staleRefresh();
      fail(new Error('offline'));
      await expect(run).resolves.toBeUndefined();
      expect(state.errorMessages).toEqual(['Verdict: offline']);
      expect(state.progress.reports).not.toContainEqual({ message: 'Up to date' });
      expect(state.progress.open).toBe(0);
    });
  });
});

/**
 * The Accept / Reject / Skip buttons on the in-diff comment thread reach the extension as the
 * command with the thread as its first argument. The fallback handler used to take no arguments,
 * so the review panel never saw the thread and refused the click as "tab not focused".
 */
describe('commands without their own handler pass VS Code\'s first argument on to the review panels', () => {
  it('hands the comment thread to both review panels, and does not show the not-implemented toast when one takes it', async () => {
    await activateWith(memoryStore());
    const { ReviewFlowPanel } = await import('./ui/reviewFlow.js');
    const { ChangesetReviewPanel } = await import('./ui/changesetReview.js');
    const flow = vi.spyOn(ReviewFlowPanel, 'handleCommand').mockReturnValue(true);
    const changeset = vi.spyOn(ChangesetReviewPanel, 'handleCommand').mockReturnValue(false);
    const thread = {};

    await state.handlers.get('codeVerdict.rejectItem')?.(thread);

    expect(flow).toHaveBeenCalledWith('codeVerdict.rejectItem', thread);
    expect(changeset).not.toHaveBeenCalled();
    expect(state.messages.filter(([, text]) => text.includes('not implemented'))).toEqual([]);

    flow.mockReturnValue(false);
    await state.handlers.get('codeVerdict.skipItem')?.(thread);
    expect(changeset).toHaveBeenCalledWith('codeVerdict.skipItem', thread);
  });

  describe('when neither panel takes the command', () => {
    const IDS = [
      'codeVerdict.runReview', 'codeVerdict.nextItem', 'codeVerdict.prevItem', 'codeVerdict.acceptItem',
      'codeVerdict.acceptItemApplyFix', 'codeVerdict.rejectItem', 'codeVerdict.skipItem',
      'codeVerdict.askAgent', 'codeVerdict.generateSummary', 'codeVerdict.submitReview',
    ];

    async function panelsRefusing(open: { flow: boolean; changeset: boolean }, active: { flow: boolean; changeset: boolean }) {
      await activateWith(memoryStore());
      const { ReviewFlowPanel } = await import('./ui/reviewFlow.js');
      const { ChangesetReviewPanel } = await import('./ui/changesetReview.js');
      vi.spyOn(ReviewFlowPanel, 'handleCommand').mockReturnValue(false);
      vi.spyOn(ChangesetReviewPanel, 'handleCommand').mockReturnValue(false);
      vi.spyOn(ReviewFlowPanel, 'isOpen').mockReturnValue(open.flow);
      vi.spyOn(ChangesetReviewPanel, 'isOpen').mockReturnValue(open.changeset);
      vi.spyOn(ReviewFlowPanel, 'isCommandTargetActive').mockReturnValue(active.flow);
      vi.spyOn(ChangesetReviewPanel, 'isCommandTargetActive').mockReturnValue(active.changeset);
    }

    async function toastsAfter(id: string): Promise<string[]> {
      const before = state.messages.length;
      await state.handlers.get(id)?.();
      return state.messages.slice(before).map(([, text]) => text);
    }

    it.each(IDS)('%s with no review open says to open one first', async (id) => {
      await panelsRefusing({ flow: false, changeset: false }, { flow: false, changeset: false });
      const toasts = await toastsAfter(id);
      expect(toasts).toEqual(['Verdict: open a review first.']);
      expect(toasts.join(' ')).not.toContain('not implemented');
    });

    it.each(IDS)('%s with a single review open but not in front says to click its tab', async (id) => {
      await panelsRefusing({ flow: true, changeset: false }, { flow: false, changeset: false });
      const toasts = await toastsAfter(id);
      expect(toasts).toEqual(['Verdict: click the review tab first.']);
      expect(toasts.join(' ')).not.toContain('not implemented');
    });

    it('with a changeset review open but not in front says to click its tab', async () => {
      await panelsRefusing({ flow: false, changeset: true }, { flow: false, changeset: false });
      expect(await toastsAfter('codeVerdict.nextItem')).toEqual(['Verdict: click the review tab first.']);
    });

    it.each(IDS)('%s with a review open and in front but nothing to act on says there is no finding yet', async (id) => {
      await panelsRefusing({ flow: true, changeset: false }, { flow: true, changeset: false });
      const toasts = await toastsAfter(id);
      expect(toasts).toEqual(['Verdict: there is no finding to act on yet.']);
      expect(toasts.join(' ')).not.toContain('not implemented');
    });
  });
});
