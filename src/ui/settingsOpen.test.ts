/**
 * C74 / C75 item 7, the Settings open wait: the connection check and the agent-folder scan run side
 * by side, the token is read once and handed on, and one of them failing or hanging never blocks the
 * other's result from reaching the page.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PodStore } from '../app/pods';
import type { SecretStore } from '../app/storage';
import type { ObjectCache } from '../localgit/objectAcquisition';
import type { ScmProvider } from '../platform/provider';
import { clearProviders, registerProvider } from '../platform/registry';
import { GITHUB_VOCABULARY } from '../testing/specFixtures';
import type { SettingsPanelDeps } from './settings';

const handlers = vi.hoisted(() => ({
  message: undefined as ((message: unknown) => Promise<void>) | undefined,
  dispose: undefined as (() => void) | undefined,
}));

const panel = vi.hoisted(() => ({
  title: '',
  reveal: vi.fn(),
  webview: {
    // Counts whole-document assignments: each one drops the page's open sections and filter text.
    assigned: 0,
    docs: '',
    get html(): string {
      return this.docs;
    },
    set html(value: string) {
      this.assigned += 1;
      this.docs = value;
    },
    postMessage: vi.fn(),
    onDidReceiveMessage: (handler: (message: unknown) => Promise<void>) => {
      handlers.message = handler;
      return { dispose: vi.fn() };
    },
  },
  onDidDispose: (handler: () => void) => {
    handlers.dispose = handler;
    return { dispose: vi.fn() };
  },
}));

vi.mock('vscode', () => ({
  ViewColumn: { One: 1 },
  ConfigurationTarget: { Global: 1, Workspace: 2 },
  window: {
    createWebviewPanel: () => panel,
    showOpenDialog: vi.fn(),
    showWarningMessage: vi.fn(),
    showInformationMessage: vi.fn(),
  },
  workspace: {
    workspaceFolders: [{ name: 'demo', uri: { fsPath: '/ws' } }],
    getConfiguration: () => ({
      get: (_key: string, fallback?: unknown) => fallback,
      inspect: () => ({}),
      update: () => Promise.resolve(),
    }),
  },
  commands: { executeCommand: vi.fn(() => Promise.resolve(undefined)) },
  Uri: {
    joinPath: (base: { fsPath: string }, ...segments: string[]) => ({ fsPath: [base.fsPath, ...segments].join('/') }),
    file: (p: string) => ({ fsPath: p }),
  },
}));

const world = vi.hoisted(() => ({
  testConnection: vi.fn(),
  discoverAgents: vi.fn(),
  connectionForPod: vi.fn(),
}));

vi.mock('../app/connections', () => ({
  connectionForPod: (...args: unknown[]) => world.connectionForPod(...args),
}));

vi.mock('../app/agentDefinitions', () => ({
  DEFAULT_AGENT_DIRECTORY: '.github/agents',
  discoverAgents: (roots: unknown) => world.discoverAgents(roots),
}));

const PROVIDER = {
  id: 'test',
  displayName: 'GitHub',
  vocabulary: GITHUB_VOCABULARY,
  capabilities: {},
  authModesFor: () => ['token'],
  connect: () => {
    throw new Error('the connection is mocked');
  },
} as unknown as ScmProvider;

interface Deferred<T> { promise: Promise<T>; resolve: (value: T) => void; reject: (reason: Error) => void }

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const secretGet = vi.fn((): Promise<string | undefined> => Promise.resolve('secret-token'));

function makeDeps(): SettingsPanelDeps {
  const secrets: SecretStore = { get: secretGet, store: () => Promise.resolve(), delete: () => Promise.resolve() };
  const state = new Map<string, unknown>([
    ['codeVerdict.pods', [{ id: 'pod-1', name: 'Pod', providerId: 'test', instanceUrl: 'https://example.test', sources: [], repos: [], username: 'you' }]],
    ['codeVerdict.activePodId', 'pod-1'],
  ]);
  const podStore = new PodStore({
    get: <T>(key: string) => state.get(key) as T | undefined,
    update: (key: string, value: unknown) => {
      state.set(key, value);
      return Promise.resolve();
    },
  });
  return { podStore, secrets, objectCache: () => ({}) as unknown as ObjectCache };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

function posted(): Array<Record<string, unknown>> {
  return panel.webview.postMessage.mock.calls.map((call) => call[0] as Record<string, unknown>);
}

/** Everything the panel has shown so far: the assigned document and every region patch. */
function shown(): string {
  const patches = posted().filter((m) => m.type === 'verdict:regions').map((m) => JSON.stringify(m.regions));
  return [panel.webview.html, ...patches].join('\n');
}

type Status = { ok: boolean; username?: string; scopes?: string[] };

beforeEach(() => {
  clearProviders();
  registerProvider(PROVIDER);
  panel.webview.html = '';
  panel.webview.assigned = 0;
  panel.webview.postMessage.mockClear();
  secretGet.mockClear();
  world.testConnection.mockReset();
  world.testConnection.mockResolvedValue({ ok: true, username: 'you', scopes: ['api'] });
  world.discoverAgents.mockReset();
  world.discoverAgents.mockResolvedValue({ agents: [], skipped: [] });
  world.connectionForPod.mockReset();
  world.connectionForPod.mockImplementation(() => Promise.resolve({ testConnection: world.testConnection }));
});

afterEach(() => {
  handlers.dispose?.();
  handlers.message = undefined;
});

describe('Settings open: the two live checks', () => {
  it('starts the connection check and the folder scan before either ends', async () => {
    const connection = deferred<Status>();
    const scan = deferred<{ agents: never[]; skipped: never[] }>();
    world.testConnection.mockReturnValue(connection.promise);
    world.discoverAgents.mockReturnValue(scan.promise);
    const { SettingsPanel } = await import('./settings.js');
    const opening = SettingsPanel.show(makeDeps());
    await flush();

    expect(world.testConnection).toHaveBeenCalledTimes(1);
    expect(world.discoverAgents).toHaveBeenCalled();
    expect(shown()).toContain('Checking the connection…');
    expect(shown()).toContain('Scanning agent folders…');

    connection.resolve({ ok: true, username: 'you', scopes: ['api'] });
    scan.resolve({ agents: [], skipped: [] });
    await opening;
  });

  it('reads the token once and hands it to the connection', async () => {
    const { SettingsPanel } = await import('./settings.js');
    await SettingsPanel.show(makeDeps());

    expect(secretGet).toHaveBeenCalledTimes(1);
    expect(world.connectionForPod).toHaveBeenCalledTimes(1);
    expect(world.connectionForPod.mock.calls[0]![2]).toEqual({ token: 'secret-token' });
  });

  it('hands on "no token" as no token, not as "not read"', async () => {
    secretGet.mockResolvedValue(undefined);
    const { SettingsPanel } = await import('./settings.js');
    await SettingsPanel.show(makeDeps());

    expect(world.connectionForPod.mock.calls[0]![2]).toEqual({ token: undefined });
    expect(world.connectionForPod.mock.calls[0]![2]).toHaveProperty('token');
    secretGet.mockResolvedValue('secret-token');
  });

  it('shows the scan result when the connection check fails', async () => {
    world.testConnection.mockRejectedValue(new Error('the host refused the connection'));
    world.discoverAgents.mockResolvedValue({ agents: [{}, {}], skipped: [] });
    const { SettingsPanel } = await import('./settings.js');
    await SettingsPanel.show(makeDeps());

    expect(panel.webview.html).toContain('the host refused the connection');
    expect(panel.webview.html).toContain('2 agents');
  });

  it('shows the connection line when the folder scan fails', async () => {
    world.discoverAgents.mockRejectedValue(new Error('the folder is gone'));
    const { SettingsPanel } = await import('./settings.js');
    await SettingsPanel.show(makeDeps());

    expect(panel.webview.html).toContain('connected as @you');
    expect(panel.webview.html).toContain('the folder is gone');
    expect(panel.webview.html).not.toContain('Scanning agent folders…');
  });

  it('sends no more whole documents before the page is ready than before the checks ran side by side', async () => {
    const { SettingsPanel } = await import('./settings.js');
    await SettingsPanel.show(makeDeps());
    // origin/main: the first paint, the connection line, and the final paint. The scan's own partial
    // paint must not add a fourth, because a whole document loses the open sections and the filter text.
    expect(panel.webview.assigned).toBeLessThanOrEqual(3);
  });

  it('paints the scan result while the connection check hangs', async () => {
    world.testConnection.mockReturnValue(new Promise(() => undefined));
    world.discoverAgents.mockResolvedValue({ agents: [{}, {}, {}], skipped: [] });
    const { SettingsPanel } = await import('./settings.js');
    void SettingsPanel.show(makeDeps());
    void handlers.message?.({ type: 'verdictReady' });
    await flush();

    expect(shown()).toContain('3 agents');
    expect(shown()).toContain('Checking the connection…');
  });

  it('paints the connection line while the folder scan hangs', async () => {
    world.discoverAgents.mockReturnValue(new Promise(() => undefined));
    const { SettingsPanel } = await import('./settings.js');
    void SettingsPanel.show(makeDeps());
    await flush();

    expect(shown()).toContain('connected as @you');
    expect(shown()).toContain('Scanning agent folders…');
  });

  it('a Test click is done only when both are done', async () => {
    const { SettingsPanel } = await import('./settings.js');
    await SettingsPanel.show(makeDeps());
    void handlers.message?.({ type: 'verdictReady' });
    await flush();
    panel.webview.postMessage.mockClear();

    const connection = deferred<Status>();
    const scan = deferred<{ agents: never[]; skipped: never[] }>();
    world.testConnection.mockReturnValue(connection.promise);
    world.discoverAgents.mockReturnValue(scan.promise);
    const click = handlers.message!({ type: 'testConnection', clickId: 's1' });
    await flush();

    connection.resolve({ ok: true, username: 'you', scopes: ['api'] });
    await flush();
    expect(posted().filter((m) => m.type === 'verdict:done')).toEqual([]);

    scan.resolve({ agents: [], skipped: [] });
    await click;
    expect(posted().filter((m) => m.type === 'verdict:done')).toEqual([{ type: 'verdict:done', clickId: 's1', ok: true }]);
  });
});
