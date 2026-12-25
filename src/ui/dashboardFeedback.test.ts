/**
 * C68, dashboard: every click answers, and the answer ends when the screen
 * shows its result. The platform reply is held open with a deferred promise;
 * the stage line must go out before it lands and `verdict:done` after.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearProviders } from '../platform/registry';
import { registerBuiltInProviders } from '../registry';
import { DEFAULT_CRITERIA } from '../domain/criteria';
import type { Pod } from '../domain/types';
import type { ChangeRequest } from '../platform/types';
import type { PodStore } from '../app/pods';
import type { SecretStore } from '../app/storage';

const handlers = vi.hoisted(() => ({
  message: undefined as ((message: unknown) => Promise<void>) | undefined,
  dispose: undefined as (() => void) | undefined,
}));

/** What VS Code was asked to open, and what it answers (C70). */
const host = vi.hoisted(() => ({ opened: [] as string[], answer: true as boolean }));

const panel = vi.hoisted(() => ({
  title: '',
  active: true,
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

vi.mock('vscode', () => ({
  ViewColumn: { One: 1 },
  window: {
    createWebviewPanel: () => panel,
    showInformationMessage: vi.fn(() => Promise.resolve(undefined)),
    onDidChangeWindowState: () => ({ dispose: (): void => undefined }),
  },
  workspace: { getConfiguration: () => ({ get: (_k: string, f?: unknown) => f }), onDidChangeConfiguration: () => ({ dispose: vi.fn() }) },
  commands: { executeCommand: vi.fn(() => Promise.resolve(undefined)) },
  Uri: { joinPath: (...segments: unknown[]) => segments, parse: (value: string) => value },
  env: { openExternal: (uri: string) => { host.opened.push(uri); return Promise.resolve(host.answer); } },
}));
/** `gate` holds the next list call open; `fail` makes it reject. */
const world = vi.hoisted(() => ({
  crs: [] as unknown[],
  gate: undefined as Promise<void> | undefined,
  fail: undefined as Error | undefined,
}));

vi.mock('../app/connections', () => ({
  connectionForPod: () =>
    Promise.resolve({
      listOpenChangeRequests: async () => {
        if (world.gate) await world.gate;
        if (world.fail) throw world.fail;
        return [...world.crs];
      },
      listWorkItems: async () => [],
      listCiRuns: async () => [],
    }),
}));

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve };
}

function pod(id: string, name: string, providerId = 'github'): Pod {
  return {
    id,
    name,
    providerId,
    instanceUrl: 'https://github.example',
    username: 'you',
    sources: [{ kind: 'repository', repoId: 'acme/repo' }],
    criteria: structuredClone(DEFAULT_CRITERIA),
    agentId: '',
    repos: [{ id: 'acme/repo', path: 'acme/repo', name: 'repo' }],
  };
}

function changeRequest(number: string, title: string): ChangeRequest {
  return {
    ref: { repoId: 'acme/repo', number },
    title,
    state: 'open',
    sourceBranch: `feat/${number}`,
    targetBranch: 'main',
    author: { username: 'author' },
    reviewers: [],
    webUrl: `https://example.test/pr/${number}`,
    updatedAt: '2026-08-20T09:00:00Z',
    headSha: 'head',
  };
}

const secrets: SecretStore = {
  get: () => Promise.resolve(undefined),
  store: () => Promise.resolve(undefined),
  delete: () => Promise.resolve(undefined),
};

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function posted(): Array<Record<string, unknown>> {
  return panel.webview.postMessage.mock.calls.map((call) => call[0] as Record<string, unknown>);
}

function ofType(type: string, clickId?: string): Array<Record<string, unknown>> {
  return posted().filter((m) => m.type === type && (clickId === undefined || m.clickId === clickId));
}

/** Everything the panel has shown so far: the assigned document and every region patch. */
function shown(): string {
  const patches = posted().filter((m) => m.type === 'verdict:regions').map((m) => JSON.stringify(m.regions));
  return [panel.webview.html, ...patches].join('\n');
}

async function openDashboard(extraDeps: Record<string, unknown> = {}, secondProviderId = 'github'): Promise<{
  podStore: PodStore;
  second: Pod;
  setActive: ReturnType<typeof vi.fn>;
}> {
  const { DashboardPanel } = await import('./dashboard.js');
  const { AppStore } = await import('../app/appStore.js');
  const first = pod('pod-1', 'Platform squad');
  const second = pod('pod-2', 'Payments squad', secondProviderId);
  const state = { active: first };
  const setActive = vi.fn(async (id: string) => { state.active = id === 'pod-2' ? second : first; });
  const podStore = {
    get activePod() { return state.active; },
    list: () => [first, second],
    setActive,
  } as unknown as PodStore;
  const appStore = new AppStore({ podStore, secrets, reviewHistory: { list: () => [] } as never, baseSeconds: () => 60 });
  await DashboardPanel.show(podStore, appStore, { upToDateMs: 0, ...extraDeps });
  await flush();
  handlers.message?.({ type: 'verdictReady' });
  await flush();
  panel.webview.postMessage.mockClear();
  return { podStore, second, setActive };
}

beforeEach(() => {
  registerBuiltInProviders();
  world.crs = [changeRequest('7', 'Add per-tenant rate limiting')];
  world.gate = undefined;
  world.fail = undefined;
  host.opened = [];
  host.answer = true;
  panel.webview.html = '';
  panel.webview.postMessage.mockClear();
});

afterEach(() => {
  handlers.dispose?.();
  handlers.message = undefined;
  clearProviders();
});

describe('dashboard refresh', () => {
  it('shows its stage before the fetch lands and is done only after the data is in', async () => {
    await openDashboard();
    const gate = deferred();
    world.gate = gate.promise;
    world.crs = [changeRequest('7', 'Add per-tenant rate limiting'), changeRequest('9', 'Third change request')];

    const click = handlers.message!({ type: 'refresh', clickId: 'c1' });
    await flush();

    expect(ofType('verdict:stage', 'c1').map((m) => m.stage)).toContain('Checking for updates…');
    expect(ofType('verdict:done', 'c1')).toEqual([]);

    gate.resolve();
    await click;

    expect(shown()).toContain('Third change request');
    expect(ofType('verdict:done', 'c1')).toEqual([{ type: 'verdict:done', clickId: 'c1', ok: true }]);
  });

  it('answers "Up to date" when nothing new came back, before done', async () => {
    await openDashboard();
    const click = handlers.message!({ type: 'refresh', clickId: 'c2' });
    await click;

    const stages = ofType('verdict:stage', 'c2').map((m) => m.stage);
    expect(stages).toContain('Up to date');
    const all = posted();
    const upToDate = all.findIndex((m) => m.type === 'verdict:stage' && m.stage === 'Up to date');
    const done = all.findIndex((m) => m.type === 'verdict:done' && m.clickId === 'c2');
    expect(upToDate).toBeGreaterThanOrEqual(0);
    expect(done).toBeGreaterThan(upToDate);
  });

  it('does not say "Up to date" when the data changed', async () => {
    await openDashboard();
    world.crs = [...world.crs, changeRequest('9', 'Third change request')];
    await handlers.message!({ type: 'refresh', clickId: 'c3' });
    expect(ofType('verdict:stage', 'c3').map((m) => m.stage)).not.toContain('Up to date');
  });

  it('shows a failed refresh in place: done says not ok, with the reason', async () => {
    await openDashboard();
    world.fail = new Error('boom from the platform');
    await handlers.message!({ type: 'refresh', clickId: 'c4' });

    const done = ofType('verdict:done', 'c4');
    expect(done).toHaveLength(1);
    expect(done[0]).toMatchObject({ ok: false });
    expect(String(done[0]!.error)).toContain('boom from the platform');
  });
});

describe('dashboard pod switch', () => {
  it('paints a placeholder that names what it waits for before the fetch lands', async () => {
    await openDashboard();
    const gate = deferred();
    world.gate = gate.promise;

    const click = handlers.message!({ type: 'selectPod', podId: 'pod-2', clickId: 'c5' });
    await flush();

    expect(shown()).toContain('Loading pull requests');
    expect(shown()).toContain('Payments squad');
    expect(ofType('verdict:done', 'c5')).toEqual([]);

    gate.resolve();
    await click;
    expect(ofType('verdict:done', 'c5')).toEqual([{ type: 'verdict:done', clickId: 'c5', ok: true }]);
  });

  it('names the target pod\'s platform noun in its first stage, not a neutral one', async () => {
    await openDashboard({}, 'gitlab');
    const gate = deferred();
    world.gate = gate.promise;

    const click = handlers.message!({ type: 'selectPod', podId: 'pod-2', clickId: 'c7' });
    await flush();

    expect(ofType('verdict:stage', 'c7')[0]?.stage).toBe('Loading merge requests…');
    expect(shown()).toContain('Loading merge requests');

    gate.resolve();
    await click;
  });

  it('shows a failed switch as the error panel with Retry, not a bare page', async () => {
    await openDashboard();
    world.fail = new Error('switch failed');
    await handlers.message!({ type: 'selectPod', podId: 'pod-2', clickId: 'c6' });

    const html = shown();
    expect(html).toContain('switch failed');
    expect(html).toContain('db-retry');
    expect(ofType('verdict:done', 'c6')).toHaveLength(1);
  });
});

describe('dashboard first load', () => {
  it('names what the skeleton waits for', async () => {
    const gate = deferred();
    world.gate = gate.promise;
    const { DashboardPanel } = await import('./dashboard.js');
    const { AppStore } = await import('../app/appStore.js');
    const first = pod('pod-1', 'Platform squad');
    const podStore = { activePod: first, list: () => [first], setActive: async () => undefined } as unknown as PodStore;
    const appStore = new AppStore({ podStore, secrets, reviewHistory: { list: () => [] } as never, baseSeconds: () => 60 });
    const shownFirst = DashboardPanel.show(podStore, appStore, {});
    await flush();
    expect(panel.webview.html).toContain('Loading pull requests');
    gate.resolve();
    await shownFirst;
  });

  it('a load error is the error panel with Retry, in the shell, not a bare page', async () => {
    world.fail = new Error('could not reach it');
    const { DashboardPanel } = await import('./dashboard.js');
    const { AppStore } = await import('../app/appStore.js');
    const first = pod('pod-1', 'Platform squad');
    const podStore = { activePod: first, list: () => [first], setActive: async () => undefined } as unknown as PodStore;
    const appStore = new AppStore({ podStore, secrets, reviewHistory: { list: () => [] } as never, baseSeconds: () => 60 });
    await DashboardPanel.show(podStore, appStore, {});

    expect(panel.webview.html).toContain('could not reach it');
    expect(panel.webview.html).toContain('db-retry');
    expect(panel.webview.html).toContain('id="app-route"');
  });
});

describe('dashboard site links (C70)', () => {
  it('opens the address and is done ok', async () => {
    await openDashboard();
    await handlers.message!({ type: 'openWeb', url: 'https://github.example/acme/repo/pull/7', clickId: 'w1' });
    expect(host.opened).toEqual(['https://github.example/acme/repo/pull/7']);
    expect(ofType('verdict:done', 'w1')).toEqual([{ type: 'verdict:done', clickId: 'w1', ok: true }]);
  });

  it('ends with the error on the stage line when VS Code did not open the page', async () => {
    await openDashboard();
    host.answer = false;
    await handlers.message!({ type: 'openWeb', url: 'https://github.example/acme/repo/pull/7', clickId: 'w2' });
    const done = ofType('verdict:done', 'w2');
    expect(done).toHaveLength(1);
    expect(done[0]).toMatchObject({ ok: false });
    expect(String(done[0]!.error)).toContain('Could not open the page');
  });

  it('an address on another host ends with "Could not open the page" and VS Code is never asked (C70)', async () => {
    await openDashboard();
    await handlers.message!({ type: 'openWeb', url: 'https://example.test/pr/7', clickId: 'w4' });
    expect(host.opened).toEqual([]);
    const done = ofType('verdict:done', 'w4');
    expect(done[0]).toMatchObject({ ok: false });
    expect(String(done[0]!.error)).toContain('Could not open the page');
  });

  it.each(['javascript:alert(1)', 'command:workbench.action.reloadWindow', 'file:///etc/passwd', 42])('refuses %j without asking VS Code', async (url) => {
    await openDashboard();
    await handlers.message!({ type: 'openWeb', url, clickId: 'w3' });
    expect(host.opened).toEqual([]);
    expect(ofType('verdict:done', 'w3')[0]).toMatchObject({ ok: false });
  });
});
