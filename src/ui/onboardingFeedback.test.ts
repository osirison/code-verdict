/**
 * C68, setup: Test connection, Use editor account and Add source show a stage
 * and a placeholder that names the wait before the held reply lands, are done
 * after it, and show a failure inline instead of nowhere.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PodStore } from '../app/pods';
import type { Connection, ScmProvider } from '../platform/provider';
import { clearProviders, registerProvider } from '../platform/registry';
import { GITLAB_HOST, GITLAB_VOCABULARY } from '../testing/specFixtures';
import type { OnboardingDeps } from './onboarding';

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

vi.mock('vscode', () => ({
  ViewColumn: { One: 1 },
  window: { createWebviewPanel: () => panel },
  workspace: { getConfiguration: () => ({ get: (_key: string, fallback?: unknown) => fallback }) },
  commands: { executeCommand: vi.fn(() => Promise.resolve(undefined)) },
}));

const world = vi.hoisted(() => ({
  session: undefined as Promise<string | undefined> | undefined,
  resolveSource: undefined as (() => Promise<unknown>) | undefined,
  test: undefined as (() => Promise<unknown>) | undefined,
}));

vi.mock('../app/connections', () => ({
  sessionAvailableFor: () => true,
  acquireSessionFor: () => world.session ?? Promise.resolve('session-token'),
}));

const PROVIDER = {
  id: 'test',
  displayName: 'GitLab',
  vocabulary: GITLAB_VOCABULARY,
  host: GITLAB_HOST,
  capabilities: {},
  authModesFor: () => ['token'],
  connect: () =>
    ({
      testConnection: () => (world.test ? world.test() : Promise.resolve({ ok: true, username: 'you', scopes: ['api'] })),
      resolveSource: () => (world.resolveSource ? world.resolveSource() : Promise.resolve({ kind: 'noMatch' })),
    }) as unknown as Connection,
} as unknown as ScmProvider;

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (reason: unknown) => void } {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function makeDeps(): OnboardingDeps {
  return {
    podStore: { upsert: vi.fn(), setActive: vi.fn() } as unknown as PodStore,
    secrets: { get: () => Promise.resolve(undefined), store: () => Promise.resolve(), delete: () => Promise.resolve() },
    onComplete: vi.fn(),
    providerId: 'test',
  };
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

function shown(): string {
  const patches = posted().filter((m) => m.type === 'verdict:regions').map((m) => JSON.stringify(m.regions));
  return [panel.webview.html, ...patches].join('\n');
}

async function openArmed(): Promise<void> {
  const { OnboardingPanel } = await import('./onboarding.js');
  OnboardingPanel.show(makeDeps());
  void handlers.message?.({ type: 'verdictReady' });
  await flush();
  panel.webview.postMessage.mockClear();
}

beforeEach(() => {
  clearProviders();
  registerProvider(PROVIDER);
  panel.webview.html = '';
  panel.webview.postMessage.mockClear();
  world.session = undefined;
  world.resolveSource = undefined;
  world.test = undefined;
});

afterEach(() => {
  handlers.dispose?.();
  handlers.message = undefined;
});

describe('setup: Test connection', () => {
  it('shows its stage and a placeholder before the reply, and is done after', async () => {
    await openArmed();
    const reply = deferred<unknown>();
    world.test = () => reply.promise;

    const click = handlers.message!({ type: 'testConnection', instanceUrl: 'https://gitlab.example', token: 't', clickId: 'o1' });
    await flush();
    expect(ofType('verdict:stage', 'o1').map((m) => m.stage)).toContain('Checking the connection…');
    expect(shown()).toContain('Checking the connection…');
    expect(ofType('verdict:done', 'o1')).toEqual([]);

    reply.resolve({ ok: true, username: 'you', scopes: ['api'] });
    await click;
    expect(shown()).toContain('Connected as @you');
    expect(ofType('verdict:done', 'o1')).toEqual([{ type: 'verdict:done', clickId: 'o1', ok: true }]);
  });
});

describe('setup: Use editor account', () => {
  it('shows its stage and a placeholder before the sign-in answers, and is done after', async () => {
    await openArmed();
    const session = deferred<string | undefined>();
    world.session = session.promise;

    const click = handlers.message!({ type: 'useSession', instanceUrl: 'https://gitlab.example', clickId: 'o2' });
    await flush();
    expect(ofType('verdict:stage', 'o2').map((m) => m.stage)).toContain('Checking the connection…');
    expect(shown()).toContain('Checking the connection…');
    expect(ofType('verdict:done', 'o2')).toEqual([]);

    session.resolve('session-token');
    await click;
    expect(ofType('verdict:done', 'o2')).toHaveLength(1);
  });

  it('a sign-in that throws is shown inline', async () => {
    await openArmed();
    world.session = Promise.reject(new Error('the sign-in was cancelled'));
    await handlers.message!({ type: 'useSession', instanceUrl: 'https://gitlab.example', clickId: 'o3' });
    expect(shown()).toContain('the sign-in was cancelled');
  });
});

describe('setup: Add source', () => {
  async function connectAndGoToSources(): Promise<void> {
    await handlers.message!({ type: 'testConnection', instanceUrl: 'https://gitlab.example', token: 't', clickId: 'o0' });
    await handlers.message!({ type: 'goStep', step: 2 });
    await handlers.message!({ type: 'goStep', step: 3 });
    panel.webview.postMessage.mockClear();
  }

  it('shows "Looking up…" before the lookup answers, and is done after', async () => {
    await openArmed();
    await connectAndGoToSources();
    const reply = deferred<unknown>();
    world.resolveSource = () => reply.promise;

    const click = handlers.message!({ type: 'addSource', input: 'acme/core', clickId: 'o4' });
    await flush();
    expect(ofType('verdict:stage', 'o4').map((m) => m.stage)).toContain('Looking up…');
    expect(shown()).toContain('Looking up…');
    expect(ofType('verdict:done', 'o4')).toEqual([]);

    reply.resolve({ kind: 'noMatch' });
    await click;
    expect(shown()).toContain('No match');
    expect(ofType('verdict:done', 'o4')).toHaveLength(1);
  });

  it('a lookup that throws is shown inline on the sources step', async () => {
    await openArmed();
    await connectAndGoToSources();
    world.resolveSource = () => Promise.reject(new Error('the platform is down'));
    await handlers.message!({ type: 'addSource', input: 'acme/core', clickId: 'o5' });
    expect(shown()).toContain('the platform is down');
  });
});
