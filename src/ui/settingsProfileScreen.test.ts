/**
 * C74 part 2, the Settings screen for review profiles: the Review profile region (who is being
 * edited, the three profiles, the changed list with Reset), the prompt before a switch overrides
 * single changes, the settings.json preview, and the agent-folder list that must only ever write the
 * user's own value. The configuration fake keeps user and workspace values apart, because the bugs
 * these cover are all about which scope a read or a write touched.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PodStore } from '../app/pods';
import type { SecretStore } from '../app/storage';
import type { ObjectCache } from '../localgit/objectAcquisition';
import type { ScmProvider } from '../platform/provider';
import { clearProviders, registerProvider } from '../platform/registry';
import { GITHUB_VOCABULARY, GITLAB_VOCABULARY } from '../testing/specFixtures';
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

const GLOBAL = 1;
const WORKSPACE = 2;

const cfg = vi.hoisted(() => ({
  defaults: new Map<string, unknown>(),
  global: new Map<string, unknown>(),
  workspace: new Map<string, unknown>(),
  updates: [] as Array<{ key: string; value: unknown; target: number }>,
  lateMs: 0,
  failNext: false,
}));

const ui = vi.hoisted(() => ({
  openDialog: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('vscode', () => ({
  ViewColumn: { One: 1 },
  ConfigurationTarget: { Global: 1, Workspace: 2 },
  window: {
    createWebviewPanel: () => panel,
    showOpenDialog: ui.openDialog,
    showWarningMessage: ui.warn,
    showInformationMessage: vi.fn(),
  },
  workspace: {
    workspaceFolders: [{ name: 'demo', uri: { fsPath: '/ws' } }],
    getConfiguration: () => ({
      // What the editor does: the workspace value wins over the user's, which wins over the declared default.
      get: (key: string, fallback?: unknown) => {
        if (cfg.workspace.has(key)) return cfg.workspace.get(key);
        if (cfg.global.has(key)) return cfg.global.get(key);
        return cfg.defaults.has(key) ? cfg.defaults.get(key) : fallback;
      },
      inspect: (key: string) => ({
        defaultValue: cfg.defaults.get(key),
        globalValue: cfg.global.get(key),
        workspaceValue: cfg.workspace.get(key),
      }),
      update: (key: string, value: unknown, target: number) => {
        cfg.updates.push({ key, value, target });
        if (cfg.failNext) {
          cfg.failNext = false;
          return Promise.reject(new Error('the settings file is locked'));
        }
        const store = target === WORKSPACE ? cfg.workspace : cfg.global;
        const apply = (): void => {
          if (value === undefined) store.delete(key);
          else store.set(key, value);
        };
        // A late update (the editor's real behaviour): the new value is only readable once it resolves.
        if (cfg.lateMs > 0) return new Promise<void>((resolve) => setTimeout(() => { apply(); resolve(); }, cfg.lateMs));
        apply();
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

vi.mock('../app/connections', () => ({
  connectionForPod: () => Promise.resolve({ testConnection: () => Promise.resolve({ ok: true, username: 'you', scopes: ['api'] }) }),
}));

vi.mock('../app/agentDefinitions', () => ({
  DEFAULT_AGENT_DIRECTORY: '.github/agents',
  discoverAgents: () => Promise.resolve({ agents: [], skipped: [] }),
}));

function provider(vocabulary: typeof GITHUB_VOCABULARY): ScmProvider {
  return {
    id: 'test',
    displayName: 'Test',
    vocabulary,
    capabilities: {},
    authModesFor: () => ['token'],
    connect: () => {
      throw new Error('the connection is mocked');
    },
  } as unknown as ScmProvider;
}

const REPOS = [
  { id: '1', path: 'group/app', name: 'app' },
  { id: '2', path: 'group/lib', name: 'lib' },
];
const APP = 'example.test/group/app';

function makeDeps(repos: Array<{ id: string; path: string; name: string }> | null = REPOS): SettingsPanelDeps {
  const secrets: SecretStore = { get: () => Promise.resolve('secret-token'), store: () => Promise.resolve(), delete: () => Promise.resolve() };
  const state = new Map<string, unknown>([
    ['codeVerdict.pods', [{ id: 'pod-1', name: 'Pod', providerId: 'test', instanceUrl: 'https://example.test', sources: [], ...(repos ? { repos } : {}), username: 'you' }]],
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

/** The latest markup the page was given for one region: the last patch that carried it, else the document. */
function region(id: string): string {
  const patches = posted().filter((m) => m.type === 'verdict:regions' && typeof (m.regions as Record<string, string>)[id] === 'string');
  const last = patches.at(-1);
  if (last) return (last.regions as Record<string, string>)[id]!;
  const html = panel.webview.html;
  const start = html.indexOf(`<div id="${id}">`);
  return start < 0 ? '' : html.slice(start, html.indexOf('</section>', start));
}

function done(clickId: string): Array<Record<string, unknown>> {
  return posted().filter((m) => m.type === 'verdict:done' && m.clickId === clickId);
}

async function open(deps: SettingsPanelDeps): Promise<void> {
  const { SettingsPanel } = await import('./settings.js');
  await SettingsPanel.show(deps);
  void handlers.message?.({ type: 'verdictReady' });
  await flush();
  panel.webview.postMessage.mockClear();
  cfg.updates.length = 0;
}

let clicks = 0;
async function click(message: Record<string, unknown>): Promise<string> {
  clicks += 1;
  const clickId = `c${clicks}`;
  await handlers.message!({ ...message, clickId });
  return clickId;
}

const STANDARD: Record<string, unknown> = {
  maxElapsedSecondsPerAttempt: 1800,
  maxModelTurnsPerAttempt: 64,
  maxToolRequestsPerAttempt: 256,
  maxEvidenceMegabytesPerAttempt: 8,
  maxActivityEventsPerAttempt: 1000,
  requireInspectionMinRisk: 'medium',
  scopeInvestigationToChangedFiles: false,
};

beforeEach(() => {
  clearProviders();
  registerProvider(provider(GITHUB_VOCABULARY));
  panel.webview.html = '';
  panel.webview.postMessage.mockClear();
  cfg.defaults.clear();
  cfg.global.clear();
  cfg.workspace.clear();
  cfg.updates.length = 0;
  cfg.lateMs = 0;
  cfg.failNext = false;
  for (const [key, value] of Object.entries(STANDARD)) cfg.defaults.set(`harness.${key}`, value);
  ui.openDialog.mockReset();
  ui.warn.mockReset();
});

afterEach(() => {
  handlers.dispose?.();
  handlers.message = undefined;
});

describe('Review profile region: who is being edited', () => {
  it('sits right after Connection, and opening the screen writes nothing', async () => {
    await open(makeDeps());
    const { SETTINGS_REGION_IDS } = await import('./settingsHtml.js');
    expect(SETTINGS_REGION_IDS.indexOf('set-profile')).toBe(SETTINGS_REGION_IDS.indexOf('set-connection') + 1);
    expect(cfg.updates).toEqual([]);
  });

  it('offers You and each repository of the pod, in the provider\'s word', async () => {
    clearProviders();
    registerProvider(provider(GITLAB_VOCABULARY));
    await open(makeDeps());
    await click({ type: 'setEditingLayer', layer: 'you' });
    const html = region('set-profile');
    expect(html).toContain('Editing:');
    expect(html).toContain(`You (all ${GITLAB_VOCABULARY.repoNounPlural})`);
    expect(html).toContain('group/app');
    expect(html).toContain('group/lib');
    expect(html).toContain(`data-edit-layer="${APP}"`);
  });

  it('disables the repository option and says why when the pod lists none', async () => {
    await open(makeDeps(null));
    await click({ type: 'setEditingLayer', layer: 'you' });
    const html = region('set-profile');
    expect(html).toContain(`One ${GITHUB_VOCABULARY.repoNoun}</button>`);
    expect(html).toMatch(/<button class="chip compact" disabled>/);
    expect(html).toContain(`no ${GITHUB_VOCABULARY.repoNoun} to pick`);
  });

  it('choosing who to edit writes nothing and patches only its own region and the preview', async () => {
    await open(makeDeps());
    const htmlBefore = panel.webview.html;
    const id = await click({ type: 'setEditingLayer', layer: APP });
    expect(cfg.updates).toEqual([]);
    expect(done(id)).toEqual([{ type: 'verdict:done', clickId: id, ok: true }]);
    expect(panel.webview.html).toBe(htmlBefore);
    const patch = posted().filter((m) => m.type === 'verdict:regions').at(-1)!;
    // The Review profile region and the preview, and every row of All settings, whose controls follow who is edited.
    const { ALL_SETTINGS_REGION_IDS } = await import('./settingsHtml.js');
    expect(Object.keys(patch.regions as object).sort()).toEqual([...ALL_SETTINGS_REGION_IDS, 'set-json', 'set-profile'].sort());
    expect(region('set-profile')).toContain(`Applies to ${APP} only`);
  });

  it('refuses a layer that is not You or a repository it knows', async () => {
    await open(makeDeps());
    await click({ type: 'setEditingLayer', layer: 'evil.test/x/y' });
    expect(region('set-profile')).not.toContain('evil.test');
  });
});

describe('Review profile region: the three profiles', () => {
  it('describes each, and marks Standard "from: built-in" when none is chosen', async () => {
    await open(makeDeps());
    await click({ type: 'setEditingLayer', layer: 'you' });
    const html = region('set-profile');
    for (const label of ['Quick', 'Standard', 'Thorough']) expect(html).toContain(label);
    expect(html).toContain('Quicker, shallower reviews');
    expect(html).toContain("Today's behaviour");
    expect(html).toContain('Slower, deeper reviews');
    expect(html).toMatch(/profile-choice active" data-profile="standard"[\s\S]*?from: built-in/);
  });

  it('marks the chosen profile "from: you"', async () => {
    cfg.global.set('profile', 'thorough');
    await open(makeDeps());
    await click({ type: 'setEditingLayer', layer: 'you' });
    expect(region('set-profile')).toMatch(/profile-choice active" data-profile="thorough"[\s\S]*?from: you/);
  });

  it('choosing one writes only the user\'s profile, and the click is done', async () => {
    await open(makeDeps());
    const id = await click({ type: 'setProfile', profile: 'quick' });
    expect(cfg.updates).toEqual([{ key: 'profile', value: 'quick', target: GLOBAL }]);
    expect(done(id)).toEqual([{ type: 'verdict:done', clickId: id, ok: true }]);
    expect(region('set-profile')).toMatch(/profile-choice active" data-profile="quick"/);
  });

  it('a repository also offers "none: use your own", marked while it has no profile of its own', async () => {
    await open(makeDeps());
    await click({ type: 'setEditingLayer', layer: APP });
    expect(region('set-profile')).toMatch(/profile-choice active" data-profile="none"/);
    expect(region('set-profile')).toContain('None: use your own');
  });

  it('a repository\'s profile is written into its entry in codeVerdict.repositories, and "none" removes it', async () => {
    await open(makeDeps());
    await click({ type: 'setEditingLayer', layer: APP });
    await click({ type: 'setProfile', profile: 'thorough' });
    expect(cfg.updates).toEqual([{ key: 'repositories', value: { [APP]: { profile: 'thorough' } }, target: GLOBAL }]);
    expect(region('set-profile')).toMatch(/profile-choice active" data-profile="thorough"[\s\S]*?from: this repository/);

    cfg.updates.length = 0;
    await click({ type: 'setProfile', profile: 'none' });
    expect(cfg.updates).toEqual([{ key: 'repositories', value: undefined, target: GLOBAL }]);
  });

  it('refuses "none" for You, and a name that is not a profile', async () => {
    await open(makeDeps());
    await click({ type: 'setProfile', profile: 'none' });
    await click({ type: 'setProfile', profile: 'extreme' });
    expect(cfg.updates).toEqual([]);
  });
});

describe('Switch prompt', () => {
  beforeEach(() => {
    cfg.global.set('harness.maxModelTurnsPerAttempt', 40);
    cfg.global.set('harness.maxToolRequestsPerAttempt', 100);
  });

  it('asks first, naming the profile and how many settings you changed', async () => {
    ui.warn.mockResolvedValue(undefined);
    await open(makeDeps());
    await click({ type: 'setProfile', profile: 'thorough' });
    expect(ui.warn).toHaveBeenCalledTimes(1);
    const [message, options, keep, use] = ui.warn.mock.calls[0]!;
    expect(message).toBe('Thorough sets 2 settings you changed');
    expect(options).toMatchObject({ modal: true });
    expect([keep, use]).toEqual(['Keep my changes', "Use Thorough's values"]);
  });

  it('"Keep my changes" sets the profile and leaves the single changes', async () => {
    ui.warn.mockResolvedValue('Keep my changes');
    await open(makeDeps());
    await click({ type: 'setProfile', profile: 'thorough' });
    expect(cfg.updates).toEqual([{ key: 'profile', value: 'thorough', target: GLOBAL }]);
    expect(cfg.global.get('harness.maxModelTurnsPerAttempt')).toBe(40);
  });

  it('"Use Thorough\'s values" sets the profile and removes those single changes at that layer only', async () => {
    cfg.workspace.set('harness.maxEvidenceMegabytesPerAttempt', 5);
    ui.warn.mockResolvedValue("Use Thorough's values");
    await open(makeDeps());
    await click({ type: 'setProfile', profile: 'thorough' });
    expect(cfg.updates).toEqual([
      { key: 'profile', value: 'thorough', target: GLOBAL },
      { key: 'harness.maxModelTurnsPerAttempt', value: undefined, target: GLOBAL },
      { key: 'harness.maxToolRequestsPerAttempt', value: undefined, target: GLOBAL },
      { key: 'harness.maxEvidenceMegabytesPerAttempt', value: undefined, target: WORKSPACE },
    ]);
  });

  it('cancelling changes nothing, and the click still ends', async () => {
    ui.warn.mockResolvedValue(undefined);
    await open(makeDeps());
    const id = await click({ type: 'setProfile', profile: 'thorough' });
    expect(cfg.updates).toEqual([]);
    expect(done(id)).toEqual([{ type: 'verdict:done', clickId: id, ok: true }]);
  });

  it('does not ask when no change would get a different value', async () => {
    cfg.global.clear();
    cfg.global.set('harness.maxToolRequestsPerAttempt', 512);
    await open(makeDeps());
    await click({ type: 'setProfile', profile: 'thorough' });
    expect(ui.warn).not.toHaveBeenCalled();
    expect(cfg.updates).toEqual([{ key: 'profile', value: 'thorough', target: GLOBAL }]);
  });

  it('for a repository, "Use" removes the keys from that entry in one write, leaving the rest of the map', async () => {
    cfg.global.clear();
    cfg.global.set('repositories', {
      [APP]: { 'harness.maxModelTurnsPerAttempt': 9, 'harness.maxToolRequestsPerAttempt': 8 },
      'other.test/x/y': { profile: 'quick' },
    });
    ui.warn.mockResolvedValue("Use Quick's values");
    await open(makeDeps());
    await click({ type: 'setEditingLayer', layer: APP });
    await click({ type: 'setProfile', profile: 'quick' });
    expect(ui.warn.mock.calls[0]![0]).toBe('Quick sets 2 settings you changed');
    expect(cfg.updates).toEqual([{ key: 'repositories', value: { 'other.test/x/y': { profile: 'quick' }, [APP]: { profile: 'quick' } }, target: GLOBAL }]);
  });
});

describe('Changed list', () => {
  it('shows name, value, from: and Reset to the profile\'s value, for a user value', async () => {
    cfg.global.set('profile', 'thorough');
    cfg.global.set('harness.maxModelTurnsPerAttempt', 40);
    await open(makeDeps());
    await click({ type: 'setEditingLayer', layer: 'you' });
    const html = region('set-profile');
    expect(html).toContain('Model turns per attempt: 40');
    expect(html).toContain('from: you');
    expect(html).toContain('Reset to Thorough: 128');
    expect(html).toContain('data-reset-key="maxModelTurnsPerAttempt"');
  });

  it('Reset removes the user value from Global only, and repaints the list', async () => {
    cfg.global.set('harness.maxModelTurnsPerAttempt', 40);
    await open(makeDeps());
    const htmlBefore = panel.webview.html;
    const id = await click({ type: 'resetProfiledSetting', key: 'maxModelTurnsPerAttempt' });
    expect(cfg.updates).toEqual([{ key: 'harness.maxModelTurnsPerAttempt', value: undefined, target: GLOBAL }]);
    expect(done(id)).toEqual([{ type: 'verdict:done', clickId: id, ok: true }]);
    // In place: the document is not reassigned, and the profile, harness and preview regions are patched.
    expect(panel.webview.html).toBe(htmlBefore);
    const patch = posted().filter((m) => m.type === 'verdict:regions').at(-1)!;
    expect(Object.keys(patch.regions as object).sort()).toEqual(['set-harness', 'set-json', 'set-profile']);
    expect(region('set-profile')).not.toContain('Model turns per attempt: 40');
  });

  it('a workspace value is tagged as this folder\'s settings, and Reset removes it from the workspace', async () => {
    cfg.global.set('harness.maxModelTurnsPerAttempt', 40);
    cfg.workspace.set('harness.maxModelTurnsPerAttempt', 80);
    await open(makeDeps());
    await click({ type: 'setEditingLayer', layer: 'you' });
    const html = region('set-profile');
    expect(html).toContain('Model turns per attempt: 80');
    expect(html).toContain("from: this folder's settings");
    // The user's own 40 is what Reset would bring back, and it is named as hidden meanwhile.
    expect(html).toContain('Reset to your own setting: 40');
    expect(html).toContain("your 40 is not used in Model turns per attempt: this folder's settings set 80");

    await click({ type: 'resetProfiledSetting', key: 'maxModelTurnsPerAttempt' });
    expect(cfg.updates).toEqual([{ key: 'harness.maxModelTurnsPerAttempt', value: undefined, target: WORKSPACE }]);
    expect(cfg.global.get('harness.maxModelTurnsPerAttempt')).toBe(40);
  });

  it('says "same as Standard" for a value equal to the profile\'s', async () => {
    cfg.global.set('harness.maxModelTurnsPerAttempt', 64);
    await open(makeDeps());
    await click({ type: 'setEditingLayer', layer: 'you' });
    expect(region('set-profile')).toContain('same as Standard');
  });

  it('names your value that a repository\'s profile hides, and lists repositories with their own settings', async () => {
    cfg.global.set('harness.maxModelTurnsPerAttempt', 40);
    cfg.global.set('repositories', { [APP]: { profile: 'thorough' } });
    await open(makeDeps());
    await click({ type: 'setEditingLayer', layer: 'you' });
    const html = region('set-profile');
    expect(html).toContain(`your 40 is not used in Model turns per attempt for ${APP}: its Thorough sets 128`);
    expect(html).toContain('with their own settings');
    expect(html).toContain(`data-edit-layer="${APP}"`);
  });

  it('for a repository lists its entry\'s single changes, and Reset drops the entry when it becomes empty', async () => {
    cfg.global.set('repositories', { [APP]: { 'harness.maxModelTurnsPerAttempt': 9 }, 'other.test/x/y': { profile: 'quick' } });
    await open(makeDeps());
    await click({ type: 'setEditingLayer', layer: APP });
    expect(region('set-profile')).toContain('Model turns per attempt: 9');
    expect(region('set-profile')).toContain('from: this repository');

    await click({ type: 'resetProfiledSetting', key: 'maxModelTurnsPerAttempt' });
    expect(cfg.updates).toEqual([{ key: 'repositories', value: { 'other.test/x/y': { profile: 'quick' } }, target: GLOBAL }]);
  });

  it('for a repository, Reset keeps the other keys of the entry and fields it does not read', async () => {
    cfg.global.set('repositories', { [APP]: { profile: 'quick', note: 'keep', 'harness.maxModelTurnsPerAttempt': 9 } });
    await open(makeDeps());
    await click({ type: 'setEditingLayer', layer: APP });
    await click({ type: 'resetProfiledSetting', key: 'maxModelTurnsPerAttempt' });
    expect(cfg.updates).toEqual([{ key: 'repositories', value: { [APP]: { profile: 'quick', note: 'keep' } }, target: GLOBAL }]);
  });

  it('refuses a key that is not one of the seven, and writes nothing when there is nothing to reset', async () => {
    await open(makeDeps());
    await click({ type: 'resetProfiledSetting', key: 'maxPromptKilobytesPerTurn' });
    await click({ type: 'resetProfiledSetting', key: 'maxModelTurnsPerAttempt' });
    expect(cfg.updates).toEqual([]);
  });
});

describe('settings.json preview', () => {
  it('lists only the values the user set, and not the old fake notifications object', async () => {
    cfg.global.set('notifications.quietMode', true);
    cfg.global.set('agentLocations', ['/elsewhere']);
    cfg.workspace.set('harness.maxModelTurnsPerAttempt', 80);
    await open(makeDeps());
    await click({ type: 'setEditingLayer', layer: 'you' });
    const html = region('set-json');
    expect(html).toContain('codeVerdict.notifications.quietMode');
    expect(html).toContain('codeVerdict.agentLocations');
    expect(html).not.toContain('&quot;codeVerdict.notifications&quot;');
    expect(html).not.toContain('codeVerdict.context.sectionBudget');
    expect(html).not.toContain('maxModelTurnsPerAttempt');
    expect(html).not.toContain('Every control above writes here');
  });

  it('shows an empty object when nothing is set', async () => {
    await open(makeDeps());
    await click({ type: 'setEditingLayer', layer: 'you' });
    expect(region('set-json')).toContain('<pre>{}</pre>');
  });

  it('for a repository shows its entry as typed', async () => {
    cfg.global.set('repositories', { 'Example.Test/Group/App': { profile: 'quick', 'harness.maxModelTurnsPerAttempt': 9 }, 'other/x': { profile: 'thorough' } });
    await open(makeDeps());
    await click({ type: 'setEditingLayer', layer: APP });
    const html = region('set-json');
    expect(html).toContain('Example.Test/Group/App');
    expect(html).toContain('maxModelTurnsPerAttempt');
    expect(html).not.toContain('other/x');
  });
});

describe('the preview\'s list of settings', () => {
  it('is every codeVerdict setting package.json declares, no more and no fewer', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const manifest = JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8')) as {
      contributes: { configuration: { properties: Record<string, unknown> } };
    };
    const declared = Object.keys(manifest.contributes.configuration.properties).map((key) => key.replace(/^codeVerdict\./, ''));
    const { DECLARED_SETTING_KEYS } = await import('./profileSettings.js');
    expect([...DECLARED_SETTING_KEYS].sort()).toEqual(declared.sort());
  });
});

describe('Agent folders write only the user\'s own list', () => {
  it('adding a folder does not copy a workspace entry into user settings', async () => {
    cfg.global.set('agentLocations', ['/mine']);
    cfg.workspace.set('agentLocations', ['/from-workspace']);
    ui.openDialog.mockResolvedValue([{ fsPath: '/added' }]);
    await open(makeDeps());
    await click({ type: 'addAgentLocation' });
    expect(cfg.updates).toEqual([{ key: 'agentLocations', value: ['/mine', '/added'], target: GLOBAL }]);
  });

  it('adding to an empty user list writes just that folder', async () => {
    cfg.workspace.set('agentLocations', ['/from-workspace']);
    ui.openDialog.mockResolvedValue([{ fsPath: '/added' }]);
    await open(makeDeps());
    await click({ type: 'addAgentLocation' });
    expect(cfg.updates).toEqual([{ key: 'agentLocations', value: ['/added'], target: GLOBAL }]);
  });

  it('removing a folder leaves the workspace entries out of user settings, and ignores a non-list value', async () => {
    cfg.global.set('agentLocations', ['/mine', '/gone']);
    cfg.workspace.set('agentLocations', ['/from-workspace']);
    await open(makeDeps());
    await click({ type: 'removeAgentLocation', label: '/gone' });
    expect(cfg.updates).toEqual([{ key: 'agentLocations', value: ['/mine'], target: GLOBAL }]);

    cfg.updates.length = 0;
    cfg.global.set('agentLocations', 'not a list');
    await click({ type: 'removeAgentLocation', label: '/x' });
    expect(cfg.updates).toEqual([]);
  });
});

describe('All settings: the generic rows write and reset like the existing controls', () => {
  it('a switch writes the user value (Global), the row repaints with where it is from, and the click is done', async () => {
    await open(makeDeps());
    const htmlBefore = panel.webview.html;
    const id = await click({ type: 'setSetting', key: 'autoAdvance', value: false });
    expect(cfg.updates).toEqual([{ key: 'autoAdvance', value: false, target: GLOBAL }]);
    expect(done(id)).toEqual([{ type: 'verdict:done', clickId: id, ok: true }]);
    expect(panel.webview.html).toBe(htmlBefore);
    const patch = posted().filter((m) => m.type === 'verdict:regions').at(-1)!;
    expect(Object.keys(patch.regions as object).sort()).toEqual(['set-json', 'set-rows-triage']);
    expect(region('set-rows-triage')).toContain('off · from: you');
    expect(region('set-rows-triage')).toContain('data-setting-reset="autoAdvance"');
    expect(region('set-json')).toContain('codeVerdict.autoAdvance');
  });

  it('writes a number, a choice and a text value, each only inside what the table allows', async () => {
    await open(makeDeps());
    await click({ type: 'setSetting', key: 'notifications.pollIntervalSeconds', value: 120 });
    await click({ type: 'setSetting', key: 'agentVoice', value: 'blunt' });
    await click({ type: 'setSetting', key: 'changesets.trailer', value: 'Refs:' });
    expect(cfg.updates).toEqual([
      { key: 'notifications.pollIntervalSeconds', value: 120, target: GLOBAL },
      { key: 'agentVoice', value: 'blunt', target: GLOBAL },
      { key: 'changesets.trailer', value: 'Refs:', target: GLOBAL },
    ]);
  });

  it('ignores a value outside the bounds, a choice not on offer, the wrong type, and a key the table does not edit, and still ends the click', async () => {
    await open(makeDeps());
    const ids = [
      await click({ type: 'setSetting', key: 'notifications.pollIntervalSeconds', value: 5 }),
      await click({ type: 'setSetting', key: 'agentVoice', value: 'loud' }),
      await click({ type: 'setSetting', key: 'autoAdvance', value: 'yes' }),
      await click({ type: 'setSetting', key: 'harness.maxModelTurnsPerAttempt', value: 9 }),
      await click({ type: 'setSetting', key: 'profile', value: 'quick' }),
      await click({ type: 'setSetting', key: 'repositories', value: {} }),
      await click({ type: 'setSetting', key: 'nope', value: 1 }),
    ];
    expect(cfg.updates).toEqual([]);
    for (const id of ids) expect(done(id)).toEqual([{ type: 'verdict:done', clickId: id, ok: true }]);
  });

  it('shows a folder\'s value as this folder\'s settings, and a user value as you', async () => {
    cfg.global.set('agentRun.maxConcurrent', 2);
    cfg.workspace.set('agentRun.maxConcurrent', 5);
    cfg.global.set('autoAdvance', false);
    await open(makeDeps());
    await click({ type: 'setEditingLayer', layer: 'you' });
    expect(region('set-rows-timeouts')).toContain("5 · from: this folder's settings");
    expect(region('set-rows-triage')).toContain('off · from: you');
    expect(region('set-rows-triage')).toContain('terse · from: built-in');
  });

  it('Reset removes the folder\'s value when there is one, else the user\'s, else writes nothing', async () => {
    cfg.global.set('agentRun.maxConcurrent', 2);
    cfg.workspace.set('agentRun.maxConcurrent', 5);
    cfg.global.set('autoAdvance', false);
    await open(makeDeps());
    await click({ type: 'resetSetting', key: 'agentRun.maxConcurrent' });
    expect(cfg.updates).toEqual([{ key: 'agentRun.maxConcurrent', value: undefined, target: WORKSPACE }]);
    cfg.updates.length = 0;
    await click({ type: 'resetSetting', key: 'agentRun.maxConcurrent' });
    expect(cfg.updates).toEqual([{ key: 'agentRun.maxConcurrent', value: undefined, target: GLOBAL }]);
    cfg.updates.length = 0;
    await click({ type: 'resetSetting', key: 'agentRun.maxConcurrent' });
    await click({ type: 'resetSetting', key: 'agentVoice' });
    await click({ type: 'resetSetting', key: 'profile' });
    expect(cfg.updates).toEqual([]);
  });

  it('the scope switch, which had no control, writes the profiled key and Reset removes it', async () => {
    await open(makeDeps());
    await click({ type: 'setSetting', key: 'harness.scopeInvestigationToChangedFiles', value: true });
    expect(cfg.updates).toEqual([{ key: 'harness.scopeInvestigationToChangedFiles', value: true, target: GLOBAL }]);
    expect(region('set-rows-review')).toContain('on · from: you');
    expect(region('set-profile')).toContain('Investigate only the changed files: on');
    cfg.updates.length = 0;
    await click({ type: 'resetSetting', key: 'harness.scopeInvestigationToChangedFiles' });
    expect(cfg.updates).toEqual([{ key: 'harness.scopeInvestigationToChangedFiles', value: undefined, target: GLOBAL }]);
  });
});

describe('All settings: the reserve pair warning, through the panel', () => {
  async function budgetAfter(high: number, verification: number): Promise<string> {
    cfg.global.set('harness.highRiskReservePercent', high);
    cfg.global.set('harness.verificationReservePercent', verification);
    await open(makeDeps());
    await click({ type: 'setEditingLayer', layer: 'you' });
    return region('set-harness-budget');
  }

  it('over 100: both rows warn', async () => {
    const html = await budgetAfter(60, 50);
    expect(html.split('These add up to more than 100, so both fall back to 20 and 15.').length - 1).toBe(2);
    expect(html).toContain('data-harness-number="highRiskReservePercent" type="number" min="0" max="100" step="1" value="60"');
  });

  it('exactly 100: no warning', async () => {
    expect(await budgetAfter(60, 40)).not.toContain('more than 100');
  });

  it('under 100: no warning', async () => {
    expect(await budgetAfter(20, 15)).not.toContain('more than 100');
  });

  it('changing one of them repaints the pair, so the warning follows the edit', async () => {
    cfg.global.set('harness.highRiskReservePercent', 60);
    cfg.global.set('harness.verificationReservePercent', 40);
    await open(makeDeps());
    await click({ type: 'setHarnessNumber', key: 'verificationReservePercent', value: 50 });
    expect(region('set-harness-budget')).toContain('more than 100');
    await click({ type: 'setHarnessNumber', key: 'verificationReservePercent', value: 10 });
    expect(region('set-harness-budget')).not.toContain('more than 100');
  });
});

describe('All settings: the layer being edited', () => {
  it('choosing who to edit repaints every row of the section, and writes nothing', async () => {
    await open(makeDeps());
    await click({ type: 'setEditingLayer', layer: APP });
    expect(cfg.updates).toEqual([]);
    const patch = posted().filter((m) => m.type === 'verdict:regions').at(-1)!;
    const { ALL_SETTINGS_REGION_IDS } = await import('./settingsHtml.js');
    expect(Object.keys(patch.regions as object).sort()).toEqual([...ALL_SETTINGS_REGION_IDS, 'set-json', 'set-profile'].sort());
    expect(region('set-rows-triage')).toContain('Applies to you only');
    expect(region('set-rows-triage')).toContain('<fieldset class="you-only" disabled>');
    expect(region('set-rows-review')).not.toContain('<fieldset');
  });

  it('the seven profiled controls write the repository\'s entry, never Global, and leave other entries alone', async () => {
    cfg.global.set('repositories', { [APP]: { profile: 'quick', note: 'mine' }, 'other.test/x/y': { profile: 'thorough' } });
    await open(makeDeps());
    await click({ type: 'setEditingLayer', layer: APP });
    await click({ type: 'setHarnessNumber', key: 'maxModelTurnsPerAttempt', value: 20 });
    await click({ type: 'setHarnessMinRisk', value: 'high' });
    await click({ type: 'setSetting', key: 'harness.scopeInvestigationToChangedFiles', value: true });
    expect(cfg.updates.map((update) => update.key)).toEqual(['repositories', 'repositories', 'repositories']);
    expect(cfg.updates.every((update) => update.target === GLOBAL)).toBe(true);
    expect(cfg.updates.at(-1)!.value).toEqual({
      [APP]: {
        profile: 'quick',
        note: 'mine',
        'harness.maxModelTurnsPerAttempt': 20,
        'harness.requireInspectionMinRisk': 'high',
        'harness.scopeInvestigationToChangedFiles': true,
      },
      'other.test/x/y': { profile: 'thorough' },
    });
    expect(region('set-rows-review')).toContain('on · from: this repository');
    expect(region('set-profile')).toContain('Model turns per attempt: 20');
  });

  it('refuses a value the profile chain would not accept, and every other setting, while a repository is edited', async () => {
    await open(makeDeps());
    await click({ type: 'setEditingLayer', layer: APP });
    cfg.updates.length = 0;
    await click({ type: 'setHarnessNumber', key: 'maxModelTurnsPerAttempt', value: 0 });
    await click({ type: 'setHarnessNumber', key: 'maxPromptKilobytesPerTurn', value: 100 });
    await click({ type: 'setHarnessNumber', key: 'highRiskReservePercent', value: 10 });
    await click({ type: 'setSetting', key: 'autoAdvance', value: false });
    await click({ type: 'setSetting', key: 'agentRun.maxConcurrent', value: 1 });
    await click({ type: 'resetSetting', key: 'autoAdvance' });
    expect(cfg.updates).toEqual([]);
  });

  it('Reset on the scope row removes it from the repository\'s entry and drops an entry left empty', async () => {
    cfg.global.set('repositories', { [APP]: { 'harness.scopeInvestigationToChangedFiles': true } });
    await open(makeDeps());
    await click({ type: 'setEditingLayer', layer: APP });
    expect(region('set-rows-review')).toContain('data-setting-reset="harness.scopeInvestigationToChangedFiles"');
    await click({ type: 'resetSetting', key: 'harness.scopeInvestigationToChangedFiles' });
    expect(cfg.updates).toEqual([{ key: 'repositories', value: undefined, target: GLOBAL }]);
  });

  it('the Review depth controls show the value in force for the repository, not for You', async () => {
    cfg.global.set('repositories', { [APP]: { 'harness.maxModelTurnsPerAttempt': 20 } });
    await open(makeDeps());
    await click({ type: 'setEditingLayer', layer: APP });
    expect(region('set-harness')).toContain('data-harness-number="maxModelTurnsPerAttempt" type="number" min="1" step="1" value="20"');
    await click({ type: 'setEditingLayer', layer: 'you' });
    expect(region('set-harness')).toContain('data-harness-number="maxModelTurnsPerAttempt" type="number" min="1" step="1" value="64"');
  });
});

describe('codeVerdict.repositories: edits that overlap', () => {
  it('two edits on different keys, sent without waiting, both end up in the map', async () => {
    await open(makeDeps());
    await click({ type: 'setEditingLayer', layer: APP });
    cfg.lateMs = 10;
    await Promise.all([
      click({ type: 'setHarnessNumber', key: 'maxModelTurnsPerAttempt', value: 20 }),
      click({ type: 'setHarnessNumber', key: 'maxToolRequestsPerAttempt', value: 30 }),
    ]);
    expect(cfg.global.get('repositories')).toEqual({
      [APP]: { 'harness.maxModelTurnsPerAttempt': 20, 'harness.maxToolRequestsPerAttempt': 30 },
    });
  });

  it('a number and a Reset sent together both land', async () => {
    cfg.global.set('repositories', { [APP]: { 'harness.maxToolRequestsPerAttempt': 30, note: 'mine' } });
    await open(makeDeps());
    await click({ type: 'setEditingLayer', layer: APP });
    cfg.lateMs = 10;
    await Promise.all([
      click({ type: 'setHarnessNumber', key: 'maxModelTurnsPerAttempt', value: 20 }),
      click({ type: 'resetProfiledSetting', key: 'maxToolRequestsPerAttempt' }),
    ]);
    expect(cfg.global.get('repositories')).toEqual({ [APP]: { 'harness.maxModelTurnsPerAttempt': 20, note: 'mine' } });
  });

  it('a write that fails does not stop the next one', async () => {
    await open(makeDeps());
    await click({ type: 'setEditingLayer', layer: APP });
    cfg.failNext = true;
    const [first, second] = await Promise.all([
      click({ type: 'setHarnessNumber', key: 'maxModelTurnsPerAttempt', value: 20 }),
      click({ type: 'setHarnessNumber', key: 'maxToolRequestsPerAttempt', value: 30 }),
    ]);
    expect(done(first)[0]).toMatchObject({ ok: false });
    expect(done(second)[0]).toMatchObject({ ok: true });
    expect(cfg.global.get('repositories')).toEqual({ [APP]: { 'harness.maxToolRequestsPerAttempt': 30 } });
  });

  it('a profile switch and a number sent together both land', async () => {
    await open(makeDeps());
    await click({ type: 'setEditingLayer', layer: APP });
    cfg.lateMs = 10;
    await Promise.all([
      click({ type: 'setProfile', profile: 'quick' }),
      click({ type: 'setHarnessNumber', key: 'maxModelTurnsPerAttempt', value: 20 }),
    ]);
    expect(cfg.global.get('repositories')).toEqual({ [APP]: { profile: 'quick', 'harness.maxModelTurnsPerAttempt': 20 } });
  });
});

describe('writes while a repository is edited', () => {
  it('the notification, quiet mode, cadence and context handlers write nothing, and the click ends', async () => {
    await open(makeDeps());
    await click({ type: 'setEditingLayer', layer: APP });
    cfg.updates.length = 0;
    const forged: Array<Record<string, unknown>> = [
      { type: 'setNotification', key: 'ciFailed', mode: 'off' },
      { type: 'setQuietMode', value: true },
      { type: 'setDigestCadence', value: 'daily' },
      { type: 'setContextBudget', key: 'sectionBudget', value: 6000 },
      { type: 'setContextToggle', key: 'includeTitle', value: false },
    ];
    for (const message of forged) {
      const id = await click(message);
      expect(done(id)).toHaveLength(1);
    }
    expect(cfg.updates).toEqual([]);
  });

  it('adding or removing an agent folder writes nothing and opens no folder dialog, and the click ends', async () => {
    cfg.global.set('agentLocations', ['/mine', '/gone']);
    ui.openDialog.mockResolvedValue([{ fsPath: '/added' }]);
    await open(makeDeps());
    await click({ type: 'setEditingLayer', layer: APP });
    cfg.updates.length = 0;
    const added = await click({ type: 'addAgentLocation' });
    expect(done(added)).toHaveLength(1);
    const removed = await click({ type: 'removeAgentLocation', label: '/gone' });
    expect(done(removed)).toHaveLength(1);
    expect(ui.openDialog).not.toHaveBeenCalled();
    expect(cfg.updates).toEqual([]);
  });
});

describe('a number the repository entry would not accept', () => {
  it('repaints the field with the value in force, and ends the click with a reason', async () => {
    await open(makeDeps());
    await click({ type: 'setEditingLayer', layer: APP });
    posted();
    panel.webview.postMessage.mockClear();
    cfg.updates.length = 0;
    const id = await click({ type: 'setHarnessNumber', key: 'maxModelTurnsPerAttempt', value: 0 });
    expect(cfg.updates).toEqual([]);
    expect(region('set-harness')).toContain('data-harness-number="maxModelTurnsPerAttempt" type="number" min="1" step="1" value="64"');
    const end = done(id);
    expect(end).toHaveLength(1);
    expect(end[0]).toMatchObject({ ok: false, error: 'That value is not accepted here, so the setting keeps its current value.' });
  });
});

describe('Switch prompt: values in the folder\'s own settings file', () => {
  it('says how many values "Use" also removes from this folder\'s settings file', async () => {
    cfg.global.set('harness.maxModelTurnsPerAttempt', 40);
    cfg.workspace.set('harness.maxToolRequestsPerAttempt', 100);
    ui.warn.mockResolvedValue(undefined);
    await open(makeDeps());
    await click({ type: 'setProfile', profile: 'thorough' });
    const options = ui.warn.mock.calls[0]![1] as { detail: string };
    expect(options.detail).toContain("This also removes 1 value set in this folder's settings file.");
  });

  it('says nothing about the folder when none of the values is set there', async () => {
    cfg.global.set('harness.maxModelTurnsPerAttempt', 40);
    ui.warn.mockResolvedValue(undefined);
    await open(makeDeps());
    await click({ type: 'setProfile', profile: 'thorough' });
    const options = ui.warn.mock.calls[0]![1] as { detail: string };
    expect(options.detail).not.toContain("settings file");
  });
});
