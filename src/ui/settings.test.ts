/**
 * The settings panel's live checks (task 3.1-3.4): `testConnection()` and the
 * agent-location filesystem scan run on open and on the explicit re-test
 * control only — never as a side effect of an unrelated message, which is
 * what made every checkbox toggle issue a live connection test before this
 * change.
 *
 * Driven through the real panel and `AppSurface` against a mocked `vscode`,
 * the way the reviewer does — the panel's held state is never poked directly.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PodStore } from '../app/pods';
import type { SecretStore } from '../app/storage';
import { normalizeLocalGitPolicy } from '../localgit/localGitPolicy';
import type { ObjectCache } from '../localgit/objectAcquisition';
import type * as ObjectCacheModule from '../localgit/objectCache';
import { objectCacheRoot, prepareCacheEntry, writeCacheEntryMetadata, type RepositoryIdentity } from '../localgit/objectCache';
import type { ScmProvider } from '../platform/provider';
import { clearProviders, registerProvider } from '../platform/registry';
import { GITHUB_VOCABULARY } from '../testing/specFixtures';
import type { SettingsPanelDeps } from './settings';

// ---- vscode and module mocks ---------------------------------------------------

const handlers = vi.hoisted(() => ({
  message: undefined as ((message: unknown) => void) | undefined,
  dispose: undefined as (() => void) | undefined,
}));

const panel = vi.hoisted(() => ({
  title: '',
  reveal: vi.fn(),
  webview: {
    html: '',
    postMessage: vi.fn(),
    onDidReceiveMessage: (handler: (message: unknown) => void) => {
      handlers.message = handler;
      return { dispose: vi.fn() };
    },
  },
  onDidDispose: (handler: () => void) => {
    handlers.dispose = handler;
    return { dispose: vi.fn() };
  },
}));

/** A flat backing map keyed by the relative setting name, mirroring how `settings.ts` always reads/writes through `getConfiguration('codeVerdict')`. */
const configBacking = vi.hoisted(() => new Map<string, unknown>());

/** The two message boxes, and the spy on every settings write — so a test can say none was made. */
const ui = vi.hoisted(() => ({
  warn: vi.fn(),
  info: vi.fn(),
  configUpdate: vi.fn(),
  /** When set, the clear waits on it before it starts — to look at the page while a clear runs. */
  gate: undefined as Promise<void> | undefined,
}));

vi.mock('vscode', () => ({
  ViewColumn: { One: 1 },
  ConfigurationTarget: { Global: 1 },
  window: {
    createWebviewPanel: () => panel,
    showOpenDialog: vi.fn(() => Promise.resolve(undefined)),
    showWarningMessage: ui.warn,
    showInformationMessage: ui.info,
  },
  workspace: {
    workspaceFolders: [{ name: 'demo', uri: { fsPath: '/ws' } }],
    getConfiguration: () => ({
      get: (key: string, fallback?: unknown) => (configBacking.has(key) ? configBacking.get(key) : fallback),
      // The profile reader asks which layer holds a value (`readHarnessPolicy` resolves the "you" level).
      inspect: (key: string) => ({ globalValue: configBacking.get(key) }),
      update: (key: string, value: unknown) => {
        ui.configUpdate(key, value);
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

// The live connection check — the one this change confines to open and the
// explicit re-test control.
vi.mock('../app/connections', () => ({
  connectionForPod: () => Promise.resolve({ testConnection: world.testConnection }),
}));

// The live filesystem scan — confined the same way, except for the two
// agent-location messages, which are what the scan exists to serve.
vi.mock('../app/agentDefinitions', () => ({
  DEFAULT_AGENT_DIRECTORY: '.github/agents',
  discoverAgents: (roots: unknown) => world.discoverAgents(roots),
}));

// The real clear, held back on a gate when a test wants to look at the page
// while it runs. Everything the clear does to the disk is the real thing.
vi.mock('../localgit/objectCache', async (importOriginal) => {
  const actual = await importOriginal<typeof ObjectCacheModule>();
  return {
    ...actual,
    clearObjectCache: async (...args: Parameters<typeof actual.clearObjectCache>) => {
      if (ui.gate) await ui.gate;
      return actual.clearObjectCache(...args);
    },
  };
});

// ---- fixtures --------------------------------------------------------------------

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

function pod() {
  return {
    id: 'pod-1',
    name: 'Pod',
    providerId: 'test',
    instanceUrl: 'https://example.test',
    sources: [],
    repos: [],
    username: 'you',
  };
}

const storageFolders: string[] = [];

/** Everything the panel is given, with the stores backed by plain maps and the cache by a temp folder. */
function makeDeps() {
  const secretWrites = { store: vi.fn(() => Promise.resolve()), delete: vi.fn(() => Promise.resolve()) };
  const secrets: SecretStore = {
    get: () => Promise.resolve('secret-token'),
    store: secretWrites.store,
    delete: secretWrites.delete,
  };
  const globalState = new Map<string, unknown>([
    ['codeVerdict.pods', [pod()]],
    ['codeVerdict.activePodId', 'pod-1'],
  ]);
  const podStore = new PodStore({
    get: <T>(key: string) => globalState.get(key) as T | undefined,
    update: (key: string, value: unknown) => {
      globalState.set(key, value);
      return Promise.resolve();
    },
  });
  const storage = mkdtempSync(join(tmpdir(), 'code-verdict-settings-'));
  storageFolders.push(storage);
  const cacheRoot = objectCacheRoot(storage);
  const cache = { root: cacheRoot, policy: normalizeLocalGitPolicy({}) };
  let built = 0;
  const deps: SettingsPanelDeps = {
    podStore,
    secrets,
    objectCache: () => {
      built += 1;
      return cache as unknown as ObjectCache;
    },
  };
  return { deps, cacheRoot, globalState, secretWrites, cacheBuilt: () => built };
}

const REPO: RepositoryIdentity = { providerId: 'github', instanceUrl: 'https://api.github.com', repoId: 'acme/core' };

/** One cached repository, as an acquisition leaves it. */
function plantCachedRepository(cacheRoot: string, repoId: string): string {
  const prepared = prepareCacheEntry(cacheRoot, { ...REPO, repoId });
  if (!prepared.ok) throw new Error('could not prepare an entry');
  mkdirSync(join(prepared.paths.gitDir, 'objects'), { recursive: true });
  writeFileSync(join(prepared.paths.gitDir, 'objects', 'pack.bin'), Buffer.alloc(2048));
  writeCacheEntryMetadata(prepared.paths, { identity: { ...REPO, repoId }, lastUsedAtMs: 1, sizeBytes: 2048, commits: [] });
  return prepared.paths.directory;
}

/** Drains the microtasks the panel's `await`-chained message handling needs. */
async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

type RegionsMessage = { type: 'verdict:regions'; regions: Record<string, string> };

function lastPosted(): RegionsMessage {
  return panel.webview.postMessage.mock.calls.at(-1)?.[0] as RegionsMessage;
}

beforeEach(() => {
  clearProviders();
  registerProvider(PROVIDER);
  panel.webview.html = '';
  panel.webview.postMessage.mockClear();
  configBacking.clear();
  world.testConnection.mockReset();
  world.testConnection.mockResolvedValue({ ok: true, username: 'you', scopes: ['api'] });
  world.discoverAgents.mockReset();
  world.discoverAgents.mockResolvedValue({ agents: [], skipped: [] });
  ui.warn.mockReset();
  ui.info.mockReset();
  ui.configUpdate.mockReset();
  ui.gate = undefined;
});

afterEach(() => {
  for (const folder of storageFolders.splice(0)) rmSync(folder, { recursive: true, force: true });
  // Dispose the surface so the next test builds a fresh panel and route —
  // `AppSurface`'s and `SettingsPanel`'s statics otherwise survive test
  // boundaries in the same module instance.
  handlers.dispose?.();
  handlers.message = undefined;
});

describe('SettingsPanel — the connection test and the agent scan run only on open and re-test', () => {
  it('opening the panel tests the connection exactly once and shows the result', async () => {
    const { deps } = makeDeps();
    const { SettingsPanel } = await import('./settings.js');

    await SettingsPanel.show(deps);

    expect(world.testConnection).toHaveBeenCalledTimes(1);
    expect(world.discoverAgents).toHaveBeenCalledTimes(1);
    expect(panel.webview.html).toContain('connected as @you');
  });

  it('a setting toggle issues zero platform calls and leaves the shown connection status unchanged', async () => {
    const { deps } = makeDeps();
    const { SettingsPanel } = await import('./settings.js');
    await SettingsPanel.show(deps);
    expect(panel.webview.html).toContain('connected as @you');

    // Arm the route so the panel patches regions instead of falling back to
    // a full setHtml — the shape every migrated screen already uses.
    handlers.message?.({ type: 'verdictReady' });
    panel.webview.postMessage.mockClear();
    world.testConnection.mockClear();
    world.discoverAgents.mockClear();
    // If the toggle re-tested the connection, this would show up below —
    // it must not, so the mock is switched to a result the toggle must not
    // pick up.
    world.testConnection.mockResolvedValue({ ok: false, error: { message: 'connection failed' } });

    handlers.message?.({ type: 'setQuietMode', value: true });
    await flush();

    expect(world.testConnection).not.toHaveBeenCalled();
    expect(world.discoverAgents).not.toHaveBeenCalled();
    const posted = lastPosted();
    expect(posted.type).toBe('verdict:regions');
    // Only the regions a quiet-hours toggle actually affects were patched —
    // the connection region was not touched, so whatever it showed stays.
    expect(Object.keys(posted.regions).sort()).toEqual(['set-json', 'set-notifications']);
    expect(posted.regions['set-notifications']).toContain('Only blockers and direct mentions interrupt you.');
    // The preview region was patched with the new value, not just included
    // (the pre block is HTML-escaped, so quotes render as entities).
    expect(posted.regions['set-json']).toContain('&quot;codeVerdict.notifications.quietMode&quot;: true');
    expect(panel.webview.html).toContain('connected as @you');
    expect(panel.webview.html).not.toContain('connection failed');
  });

  it('a context setting patches only context and JSON without running live checks', async () => {
    const { deps } = makeDeps();
    const { SettingsPanel } = await import('./settings.js');
    await SettingsPanel.show(deps);
    handlers.message?.({ type: 'verdictReady' });
    panel.webview.postMessage.mockClear();
    world.testConnection.mockClear();
    world.discoverAgents.mockClear();

    handlers.message?.({ type: 'setContextBudget', key: 'sectionBudget', value: 6000 });
    await flush();

    expect(world.testConnection).not.toHaveBeenCalled();
    expect(world.discoverAgents).not.toHaveBeenCalled();
    expect(configBacking.get('context.sectionBudget')).toBe(6000);
    const posted = lastPosted();
    expect(Object.keys(posted.regions).sort()).toEqual(['set-context', 'set-json']);
    expect(posted.regions['set-context']).toContain('data-context-budget="sectionBudget" type="number" min="1" step="1" value="6000"');
    expect(posted.regions['set-json']).toContain('&quot;codeVerdict.context.sectionBudget&quot;: 6000');
  });

  it('a harness numeric setting patches only harness and JSON, and funnels through the harness config namespace', async () => {
    const { deps } = makeDeps();
    const { SettingsPanel } = await import('./settings.js');
    await SettingsPanel.show(deps);
    handlers.message?.({ type: 'verdictReady' });
    panel.webview.postMessage.mockClear();
    world.testConnection.mockClear();
    world.discoverAgents.mockClear();

    handlers.message?.({ type: 'setHarnessNumber', key: 'maxModelTurnsPerAttempt', value: 128 });
    await flush();

    expect(world.testConnection).not.toHaveBeenCalled();
    expect(world.discoverAgents).not.toHaveBeenCalled();
    expect(configBacking.get('harness.maxModelTurnsPerAttempt')).toBe(128);
    const posted = lastPosted();
    // The Review profile region is patched too: a harness change can add or remove one of its single changes.
    expect(Object.keys(posted.regions).sort()).toEqual(['set-harness', 'set-json', 'set-profile']);
    expect(posted.regions['set-harness']).toContain('data-harness-number="maxModelTurnsPerAttempt" type="number" min="1" step="1" value="128"');
    expect(posted.regions['set-json']).toContain('&quot;codeVerdict.harness.maxModelTurnsPerAttempt&quot;: 128');
  });

  it('a setHarnessNumber message for a key this change does not expose is ignored', async () => {
    const { deps } = makeDeps();
    const { SettingsPanel } = await import('./settings.js');
    await SettingsPanel.show(deps);
    handlers.message?.({ type: 'verdictReady' });
    panel.webview.postMessage.mockClear();

    // Not one of `HARNESS_POLICY_SETTINGS`' keys — a provider page size, deliberately never exposed.
    handlers.message?.({ type: 'setHarnessNumber', key: 'manifestPageSize', value: 500 });
    await flush();

    expect(configBacking.has('harness.manifestPageSize')).toBe(false);
    expect(panel.webview.postMessage).not.toHaveBeenCalled();
  });

  it('the risk-coverage control writes the enum setting and rejects a non-risk-level value', async () => {
    const { deps } = makeDeps();
    const { SettingsPanel } = await import('./settings.js');
    await SettingsPanel.show(deps);
    handlers.message?.({ type: 'verdictReady' });
    panel.webview.postMessage.mockClear();

    handlers.message?.({ type: 'setHarnessMinRisk', value: 'medium' });
    await flush();
    expect(configBacking.get('harness.requireInspectionMinRisk')).toBe('medium');
    const posted = lastPosted();
    expect(Object.keys(posted.regions).sort()).toEqual(['set-harness', 'set-json', 'set-profile']);
    expect(posted.regions['set-harness']).toMatch(/class="active" data-min-risk="medium"/);

    panel.webview.postMessage.mockClear();
    handlers.message?.({ type: 'setHarnessMinRisk', value: 'not-a-risk-level' });
    await flush();
    expect(configBacking.get('harness.requireInspectionMinRisk')).toBe('medium');
    expect(panel.webview.postMessage).not.toHaveBeenCalled();
  });

  it('the explicit re-test control does call testConnection, and only then does the status change', async () => {
    const { deps } = makeDeps();
    const { SettingsPanel } = await import('./settings.js');
    await SettingsPanel.show(deps);
    handlers.message?.({ type: 'verdictReady' });
    world.testConnection.mockClear();
    world.discoverAgents.mockClear();
    world.testConnection.mockResolvedValue({ ok: false, error: { message: 'connection failed' } });

    handlers.message?.({ type: 'testConnection' });
    await flush();

    expect(world.testConnection).toHaveBeenCalledTimes(1);
    expect(world.discoverAgents).toHaveBeenCalledTimes(1);
    const posted = lastPosted();
    // Every region, not just connection/agents — re-test is also the only
    // remaining path that picks up a config edit made outside this page
    // while it was already open (see `testLiveState`'s comment).
    expect(Object.keys(posted.regions).sort()).toEqual(
      ['set-agents', 'set-connection', 'set-context', 'set-harness', 'set-json', 'set-notifications', 'set-privacy', 'set-profile', 'set-storage'].sort(),
    );
    expect(posted.regions['set-connection']).toContain('connection failed');
  });

  it('rotating the token does not test the connection', async () => {
    const { deps } = makeDeps();
    const { SettingsPanel } = await import('./settings.js');
    await SettingsPanel.show(deps);
    handlers.message?.({ type: 'verdictReady' });
    world.testConnection.mockClear();
    world.discoverAgents.mockClear();

    handlers.message?.({ type: 'rotateToken' });
    await flush();

    expect(world.testConnection).not.toHaveBeenCalled();
    expect(world.discoverAgents).not.toHaveBeenCalled();
  });

  it('adding or removing an agent location re-scans (it is what the action is about) but never tests the connection', async () => {
    const { deps } = makeDeps();
    const { SettingsPanel } = await import('./settings.js');
    await SettingsPanel.show(deps);
    handlers.message?.({ type: 'verdictReady' });
    world.testConnection.mockClear();
    world.discoverAgents.mockClear();
    world.discoverAgents.mockResolvedValue({ agents: [{ id: 'a1' }, { id: 'a2' }], skipped: [] });

    handlers.message?.({ type: 'removeAgentLocation', label: '.github/agents' });
    await flush();

    expect(world.testConnection).not.toHaveBeenCalled();
    expect(world.discoverAgents).toHaveBeenCalledTimes(1);
    const posted = lastPosted();
    expect(Object.keys(posted.regions).sort()).toEqual(['set-agents']);
    expect(posted.regions['set-agents']).toContain('2 agents');
  });
});

/**
 * The panel and the notifier have to describe one configuration.
 *
 * `readNotificationPrefs`/`normalizeNotificationPrefs` (`notifier.ts`) is what
 * decides what a malformed `notifications.*` value means; this panel renders
 * what is in force. A second read of the same three keys here — which is what
 * `buildState` used to do — is how the panel comes to show a quiet-hours
 * toggle switched on, a cadence chip selected, or a delivery mode chosen that
 * the notifier is not using, with nothing in the page to say so.
 *
 * Driven with the malformed values that actually diverge: the old direct reads
 * used `get(key, default)`, whose default covers a missing key only, so every
 * one of these reached the view state unchanged.
 */
describe('the settings panel renders the notification preferences the notifier resolved, not the raw settings', () => {
  it('shows quiet hours off, End of day, and each event\'s own default when settings.json holds values the notifier rejects', async () => {
    // A truthy non-boolean: the old read handed `'yes'` straight to the view
    // state, where every `state.quietMode ?` in `settingsHtml.ts` took the
    // on-branch — while `routeNotification` reads the normalized `false` and
    // demotes nothing.
    configBacking.set('notifications.quietMode', 'yes');
    // An unlisted cadence: `nextDigestFlush` already flushed at End of day for
    // it, but the panel marks its chip with `===`, so the page showed no
    // cadence selected at all while one was in force.
    configBacking.set('notifications.digestCadence', 'hourly');
    // A mode with the wrong case: `NotificationCenter.deliver`'s switch has no
    // `default`, so this used to deliver nothing — the panel meanwhile drew a
    // row with no mode selected, because `setting.mode === mode` matched none
    // of the four segments.
    configBacking.set('notifications.events.agentFinished', 'interrupt');
    const { deps } = makeDeps();
    const { SettingsPanel } = await import('./settings.js');

    await SettingsPanel.show(deps);

    const html = panel.webview.html;
    expect(html).toContain('data-checked="false"');
    expect(html).not.toContain('data-checked="yes"');
    expect(html).toContain('All events use their selected delivery mode.');
    expect(html).toContain('<button class="chip compact active" data-cadence="End of day">');
    expect(html).toContain('<button class="active " data-notification="agentFinished" data-mode="Interrupt">');
    // The settings.json preview is the file's own content (C74): it lists what the user typed, as
    // typed, so a rejected value shows in the preview as the value that is in the file, while the
    // controls above show what is actually in force.
    expect(html).toContain('&quot;codeVerdict.notifications.quietMode&quot;: &quot;yes&quot;');
    expect(html).toContain('&quot;codeVerdict.notifications.digestCadence&quot;: &quot;hourly&quot;');
    expect(html).toContain('&quot;interrupt&quot;');
  });

  it('passes a well-formed value through untouched, so normalizing is not a second opinion about a valid setting', async () => {
    configBacking.set('notifications.quietMode', true);
    configBacking.set('notifications.digestCadence', 'Hourly');
    configBacking.set('notifications.events.agentFinished', 'Off');
    const { deps } = makeDeps();
    const { SettingsPanel } = await import('./settings.js');

    await SettingsPanel.show(deps);

    const html = panel.webview.html;
    expect(html).toContain('data-checked="true"');
    expect(html).toContain('Only blockers and direct mentions interrupt you.');
    expect(html).toContain('<button class="chip compact active" data-cadence="Hourly">');
    expect(html).toContain('<button class="active off" data-notification="agentFinished" data-mode="Off">');
  });
});

describe('Clear cache', () => {
  async function open(deps: SettingsPanelDeps): Promise<void> {
    const { SettingsPanel } = await import('./settings.js');
    await SettingsPanel.show(deps);
    handlers.message?.({ type: 'verdictReady' });
    panel.webview.postMessage.mockClear();
    world.testConnection.mockClear();
    world.discoverAgents.mockClear();
  }

  it.each([undefined, 'Cancel'])('removes nothing when the modal is answered with %j, even if the page says it was confirmed', async (answer) => {
    const { deps, cacheRoot } = makeDeps();
    const kept = plantCachedRepository(cacheRoot, 'acme/core');
    ui.warn.mockResolvedValue(answer);
    await open(deps);

    handlers.message?.({ type: 'clearCache', confirmed: true });
    await flush();

    expect(ui.warn).toHaveBeenCalledTimes(1);
    expect(existsSync(kept)).toBe(true);
    expect(panel.webview.postMessage).not.toHaveBeenCalled();
  });

  it('removes the cached repositories on the exact button, and changes no setting, pod or sign-in', async () => {
    const { deps, cacheRoot, globalState, secretWrites, cacheBuilt } = makeDeps();
    const first = plantCachedRepository(cacheRoot, 'acme/core');
    const second = plantCachedRepository(cacheRoot, 'acme/web');
    const podsBefore = structuredClone(globalState.get('codeVerdict.pods'));
    const keysBefore = [...globalState.keys()].sort();
    ui.warn.mockResolvedValue('Clear cache');
    await open(deps);
    // Built on first use, not before: opening Settings must not make the cache.
    expect(cacheBuilt()).toBe(0);

    handlers.message?.({ type: 'clearCache' });
    await flush();

    expect(ui.warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ modal: true }), 'Clear cache');
    expect(existsSync(first)).toBe(false);
    expect(existsSync(second)).toBe(false);
    expect(globalState.get('codeVerdict.pods')).toEqual(podsBefore);
    expect(globalState.get('codeVerdict.activePodId')).toBe('pod-1');
    expect([...globalState.keys()].sort()).toEqual(keysBefore);
    expect(ui.configUpdate).not.toHaveBeenCalled();
    expect(secretWrites.store).not.toHaveBeenCalled();
    expect(secretWrites.delete).not.toHaveBeenCalled();
    expect(world.testConnection).not.toHaveBeenCalled();
    expect(world.discoverAgents).not.toHaveBeenCalled();
    // Every message the page got named the storage region and nothing else.
    for (const call of panel.webview.postMessage.mock.calls) {
      expect(Object.keys((call[0] as RegionsMessage).regions)).toEqual(['set-storage']);
    }
    const shown = lastPosted().regions['set-storage'];
    expect(shown).toMatch(/Freed about [\d.]+ KB\. Removed 2 repositories\./);
    expect(shown).not.toMatch(/id="clear-cache" disabled/);
  });

  it('shows that it is working, with the button disabled, then the result', async () => {
    const { deps, cacheRoot } = makeDeps();
    plantCachedRepository(cacheRoot, 'acme/core');
    ui.warn.mockResolvedValue('Clear cache');
    let release: () => void = () => undefined;
    ui.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await open(deps);

    handlers.message?.({ type: 'clearCache' });
    await flush();
    const during = lastPosted().regions['set-storage'];
    expect(during).toContain('Clearing the cache…');
    expect(during).toMatch(/id="clear-cache" disabled/);

    release();
    await flush();
    const after = lastPosted().regions['set-storage'];
    expect(after).toMatch(/Freed about [\d.]+ KB\. Removed 1 repository\./);
    expect(after).not.toContain('Clearing the cache…');
    expect(after).not.toMatch(/id="clear-cache" disabled/);
  });

  it('ignores a second clear while one is running', async () => {
    const { deps, cacheRoot } = makeDeps();
    plantCachedRepository(cacheRoot, 'acme/core');
    ui.warn.mockResolvedValue('Clear cache');
    let release: () => void = () => undefined;
    ui.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await open(deps);

    handlers.message?.({ type: 'clearCache' });
    await flush();
    handlers.message?.({ type: 'clearCache' });
    await flush();
    expect(ui.warn).toHaveBeenCalledTimes(1);

    release();
    await flush();
    expect(lastPosted().regions['set-storage']).toContain('Removed 1 repository.');
  });

  it('shows a plain message and frees the button when the clear itself throws', async () => {
    const { deps } = makeDeps();
    ui.warn.mockResolvedValue('Clear cache');
    await open({
      ...deps,
      objectCache: () => {
        throw new Error('the cache could not be built');
      },
    });

    handlers.message?.({ type: 'clearCache' });
    await flush();

    const shown = lastPosted().regions['set-storage'];
    expect(shown).toContain('The cache could not be cleared. Nothing else was changed.');
    expect(shown).not.toMatch(/id="clear-cache" disabled/);

    // And a later clear is not locked out.
    ui.warn.mockClear();
    handlers.message?.({ type: 'clearCache' });
    await flush();
    expect(ui.warn).toHaveBeenCalledTimes(1);
  });

  it('shows the result in a message when the panel was closed while it ran', async () => {
    const { deps, cacheRoot } = makeDeps();
    plantCachedRepository(cacheRoot, 'acme/core');
    ui.warn.mockResolvedValue('Clear cache');
    let release: () => void = () => undefined;
    ui.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await open(deps);

    handlers.message?.({ type: 'clearCache' });
    await flush();
    handlers.dispose?.();
    release();
    await flush();

    expect(ui.info).toHaveBeenCalledTimes(1);
    expect(String(ui.info.mock.calls[0]?.[0])).toMatch(/Freed about [\d.]+ KB\. Removed 1 repository\./);
  });
});
