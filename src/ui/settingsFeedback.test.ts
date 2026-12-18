/**
 * C68, Settings: the screen paints a placeholder that names what it waits for
 * before its first await (it used to show nothing for the whole connection
 * test and folder scan), the slow clicks show a stage before the held reply
 * lands and are done after it, and a failure shows in place.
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
    html: '',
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

const configBacking = vi.hoisted(() => new Map<string, unknown>());
const ui = vi.hoisted(() => ({
  failUpdate: undefined as Error | undefined,
  openDialog: vi.fn(),
}));

vi.mock('vscode', () => ({
  ViewColumn: { One: 1 },
  ConfigurationTarget: { Global: 1 },
  window: {
    createWebviewPanel: () => panel,
    showOpenDialog: ui.openDialog,
    showWarningMessage: vi.fn(),
    showInformationMessage: vi.fn(),
  },
  workspace: {
    workspaceFolders: [{ name: 'demo', uri: { fsPath: '/ws' } }],
    getConfiguration: () => ({
      get: (key: string, fallback?: unknown) => (configBacking.has(key) ? configBacking.get(key) : fallback),
      // The profile reader asks which layer holds a value (`readHarnessPolicy` resolves the "you" level).
      inspect: (key: string) => ({ globalValue: configBacking.get(key) }),
      update: (key: string, value: unknown) => {
        if (ui.failUpdate) return Promise.reject(ui.failUpdate);
        configBacking.set(key, value);
        return Promise.resolve();
      },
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
}));

vi.mock('../app/connections', () => ({
  connectionForPod: () => Promise.resolve({ testConnection: world.testConnection }),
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

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

function makeDeps(secretGet: () => Promise<string | undefined> = () => Promise.resolve('secret-token')): SettingsPanelDeps {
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

function ofType(type: string, clickId: string): Array<Record<string, unknown>> {
  return posted().filter((m) => m.type === type && m.clickId === clickId);
}

/** Everything the panel has shown so far: the assigned document and every region patch. */
function shown(): string {
  const patches = posted().filter((m) => m.type === 'verdict:regions').map((m) => JSON.stringify(m.regions));
  return [panel.webview.html, ...patches].join('\n');
}

async function openArmed(deps: SettingsPanelDeps): Promise<void> {
  const { SettingsPanel } = await import('./settings.js');
  await SettingsPanel.show(deps);
  void handlers.message?.({ type: 'verdictReady' });
  await flush();
  panel.webview.postMessage.mockClear();
}

beforeEach(() => {
  clearProviders();
  registerProvider(PROVIDER);
  panel.webview.html = '';
  panel.webview.postMessage.mockClear();
  configBacking.clear();
  ui.failUpdate = undefined;
  ui.openDialog.mockReset();
  world.testConnection.mockReset();
  world.testConnection.mockResolvedValue({ ok: true, username: 'you', scopes: ['api'] });
  world.discoverAgents.mockReset();
  world.discoverAgents.mockResolvedValue({ agents: [], skipped: [] });
});

afterEach(() => {
  handlers.dispose?.();
  handlers.message = undefined;
});

describe('Settings placeholders', () => {
  it('paints "Checking the connection…" before the connection test answers', async () => {
    const test = deferred<{ ok: boolean; username: string; scopes: string[] }>();
    world.testConnection.mockReturnValue(test.promise);
    const { SettingsPanel } = await import('./settings.js');
    const opening = SettingsPanel.show(makeDeps());
    await flush();

    expect(panel.webview.html).toContain('Checking the connection…');
    expect(panel.webview.html).not.toContain('connected as @you');

    test.resolve({ ok: true, username: 'you', scopes: ['api'] });
    await opening;
    expect(panel.webview.html).toContain('connected as @you');
  });

  it('names the folder scan while it runs', async () => {
    const scan = deferred<{ agents: never[]; skipped: never[] }>();
    world.discoverAgents.mockReturnValue(scan.promise);
    const { SettingsPanel } = await import('./settings.js');
    const opening = SettingsPanel.show(makeDeps());
    await flush();

    expect(shown()).toContain('Scanning agent folders…');

    scan.resolve({ agents: [], skipped: [] });
    await opening;
    expect(panel.webview.html).not.toContain('Scanning agent folders…');
  });

  it('a failure while opening is shown in place, not thrown', async () => {
    const { SettingsPanel } = await import('./settings.js');
    await SettingsPanel.show(makeDeps(() => Promise.reject(new Error('the secret store is locked'))));
    expect(panel.webview.html).toContain('the secret store is locked');
  });
});

describe('Settings clicks', () => {
  it('Test shows "Checking the connection…" before the reply and is done after it', async () => {
    await openArmed(makeDeps());
    const test = deferred<{ ok: boolean; username: string; scopes: string[] }>();
    world.testConnection.mockReturnValue(test.promise);

    const click = handlers.message!({ type: 'testConnection', clickId: 's1' });
    await flush();
    expect(ofType('verdict:stage', 's1').map((m) => m.stage)).toContain('Checking the connection…');
    expect(shown()).toContain('Checking the connection…');
    expect(ofType('verdict:done', 's1')).toEqual([]);

    test.resolve({ ok: true, username: 'you', scopes: ['api'] });
    await click;
    expect(ofType('verdict:done', 's1')).toEqual([{ type: 'verdict:done', clickId: 's1', ok: true }]);
  });

  it('adding a folder shows "Scanning agent folders…" and is done after the scan', async () => {
    await openArmed(makeDeps());
    ui.openDialog.mockResolvedValue([{ fsPath: '/elsewhere/agents' }]);
    const scan = deferred<{ agents: never[]; skipped: never[] }>();
    world.discoverAgents.mockReturnValue(scan.promise);

    const click = handlers.message!({ type: 'addAgentLocation', clickId: 's2' });
    await flush();
    expect(ofType('verdict:stage', 's2').map((m) => m.stage)).toContain('Scanning agent folders…');
    expect(shown()).toContain('Scanning agent folders…');
    expect(ofType('verdict:done', 's2')).toEqual([]);

    scan.resolve({ agents: [], skipped: [] });
    await click;
    expect(ofType('verdict:done', 's2')).toEqual([{ type: 'verdict:done', clickId: 's2', ok: true }]);
  });

  it('a settings write that fails answers the click with the reason', async () => {
    await openArmed(makeDeps());
    ui.failUpdate = new Error('settings.json is read-only');
    await handlers.message!({ type: 'setQuietMode', value: true, clickId: 's3' });
    const done = ofType('verdict:done', 's3');
    expect(done).toHaveLength(1);
    expect(done[0]).toMatchObject({ ok: false });
    expect(String(done[0]!.error)).toContain('settings.json is read-only');
  });
});
