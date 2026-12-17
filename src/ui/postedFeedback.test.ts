/**
 * C68, posted reviews: refresh, resolve, reopen, concede and reply each show a
 * stage before the platform answers and are done only after it has; errors
 * show on the thread (or as the error panel with Retry for a failed load)
 * instead of only a pop-up or a bare page.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearProviders } from '../platform/registry';
import { registerBuiltInProviders } from '../registry';
import type { PodStore } from '../app/pods';
import type { KeyValueStore, SecretStore } from '../app/storage';
import type { SubmittedReview } from '../app/reviewHistory';
import type { ChangeRequest, ReviewThread } from '../platform/types';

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

const site = vi.hoisted(() => ({
  open: vi.fn((_uri: string) => Promise.resolve(true)),
  threads: vi.fn((_threads?: unknown) => undefined),
}));

vi.mock('vscode', () => ({
  env: { openExternal: site.open },
  Uri: { parse: (value: string) => value },
  ViewColumn: { One: 1 },
  window: {
    createWebviewPanel: () => panel,
    showErrorMessage: vi.fn(() => Promise.resolve(undefined)),
  },
  commands: { executeCommand: vi.fn(() => Promise.resolve(undefined)) },
}));

const world = vi.hoisted(() => ({
  crs: [] as unknown[],
  threads: [] as unknown[],
  gate: {} as { list?: Promise<void>; resolve?: Promise<void>; reply?: Promise<void> },
  fail: {} as { list?: Error; resolve?: Error; reply?: Error },
}));

vi.mock('../app/connections', () => ({
  connectionForPod: () =>
    Promise.resolve({
      listOpenChangeRequests: async () => {
        if (world.gate.list) await world.gate.list;
        if (world.fail.list) throw world.fail.list;
        return world.crs;
      },
      listThreads: async () => world.threads,
      resolveThread: async () => {
        if (world.gate.resolve) await world.gate.resolve;
        if (world.fail.resolve) throw world.fail.resolve;
      },
      replyToThread: async () => {
        if (world.gate.reply) await world.gate.reply;
        if (world.fail.reply) throw world.fail.reply;
      },
    }),
}));

const REF = { repoId: 'acme/repo', number: '7' };

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve };
}

function memoryStore(seed: Record<string, unknown> = {}): KeyValueStore {
  const map = new Map<string, unknown>(Object.entries(seed));
  return {
    get: <T,>(key: string) => map.get(key) as T | undefined,
    update: (key: string, value: unknown) => {
      map.set(key, value);
      return Promise.resolve();
    },
  };
}

const submitted: SubmittedReview = {
  repoId: REF.repoId,
  crNumber: REF.number,
  podId: 'pod-1',
  agentId: 'verdict.demo-agent',
  agentLabel: 'Verdict · Demo Review',
  submittedAt: '2026-08-20T10:00:00.000Z',
  counts: { accepted: 1, rejected: 0, skipped: 0, undecided: 0 },
  threads: { item1: 'thread-1' },
  postedComments: 1,
  requestedChanges: false,
};

function changeRequest(): ChangeRequest {
  return {
    ref: REF,
    title: 'Add per-tenant rate limiting',
    state: 'open',
    sourceBranch: 'feat/rate-limit',
    targetBranch: 'main',
    author: { username: 'author' },
    reviewers: [],
    webUrl: 'https://github.example/acme/repo/pull/7',
    updatedAt: '2026-08-20T09:00:00Z',
    headSha: 'aaaa',
  };
}

function reviewThread(): ReviewThread {
  return {
    id: 'thread-1',
    crRef: REF,
    resolved: false,
    anchorPresent: true,
    notes: [
      { id: 'n1', author: { username: 'you' }, body: 'This logs the refresh token in cleartext.', createdAt: '2026-08-20T10:05:00.000Z' },
      { id: 'n2', author: { username: 'author' }, body: 'Pushed a fix.', createdAt: '2026-08-20T11:00:00.000Z' },
    ],
  };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

function posted(): Array<Record<string, unknown>> {
  return panel.webview.postMessage.mock.calls.map((call) => call[0] as Record<string, unknown>);
}

function ofType(type: string, clickId?: string): Array<Record<string, unknown>> {
  return posted().filter((m) => m.type === type && (clickId === undefined || m.clickId === clickId));
}

function shown(): string {
  const patches = posted().filter((m) => m.type === 'verdict:regions').map((m) => JSON.stringify(m.regions));
  return [panel.webview.html, ...patches].join('\n');
}

async function openPanel(): Promise<void> {
  const { PostedReviewsPanel } = await import('./postedReviews.js');
  const activePod = {
    id: 'pod-1', name: 'Platform squad', providerId: 'github', instanceUrl: 'https://github.example', username: 'you',
    sources: [{ kind: 'repository', repoId: REF.repoId }],
    criteria: { severityFloor: 'minor', minConfidence: 70, categories: [], extraInstructions: '' },
    agentId: '', repos: [{ id: REF.repoId, path: REF.repoId, name: 'repo' }],
  };
  await PostedReviewsPanel.show({
    podStore: { activePod } as unknown as PodStore,
    secrets: {} as SecretStore,
    globalState: memoryStore({ 'codeVerdict.submittedReviews': [submitted] }),
    openReviewFlow: vi.fn(),
    onSidebarThreads: site.threads,
  });
  await flush();
  void handlers.message?.({ type: 'verdictReady' });
  await flush();
  panel.webview.postMessage.mockClear();
}

beforeEach(() => {
  registerBuiltInProviders();
  world.crs = [changeRequest()];
  world.threads = [reviewThread()];
  world.gate = {};
  world.fail = {};
  panel.webview.html = '';
  panel.webview.postMessage.mockClear();
});

afterEach(async () => {
  await flush();
  handlers.dispose?.();
  handlers.message = undefined;
  clearProviders();
});

describe('posted reviews: site links (C70)', () => {
  it('the sidebar threads header gets the number and its address for an open review', async () => {
    site.threads.mockClear();
    await openPanel();
    const last = site.threads.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(last).toMatchObject({ refLabel: '#7', webUrl: 'https://github.example/acme/repo/pull/7' });
  });

  it('an archived review passes no address to the sidebar', async () => {
    world.crs = [];
    site.threads.mockClear();
    await openPanel();
    // Archived rows are hidden until the filter is on; select it through the page message.
    void handlers.message!({ type: 'toggleArchived' });
    await flush();
    const last = site.threads.mock.calls.at(-1)?.[0] as Record<string, unknown> | undefined;
    if (last) expect(last.webUrl).toBeUndefined();
  });

  it('openWeb opens an address on the pod host and is done ok', async () => {
    await openPanel();
    site.open.mockClear();
    await handlers.message!({ type: 'openWeb', url: 'https://github.example/acme/repo/pull/7', clickId: 'w1' });
    expect(site.open).toHaveBeenCalledWith('https://github.example/acme/repo/pull/7');
    expect(ofType('verdict:done', 'w1')).toEqual([{ type: 'verdict:done', clickId: 'w1', ok: true }]);
  });

  it('openWeb on another host never reaches VS Code and ends with the error on the stage line, not a pop-up', async () => {
    await openPanel();
    site.open.mockClear();
    const vscode = await import('vscode');
    await handlers.message!({ type: 'openWeb', url: 'https://example.test/pr/7', clickId: 'w2' });
    expect(site.open).not.toHaveBeenCalled();
    expect(ofType('verdict:done', 'w2')).toEqual([{ type: 'verdict:done', clickId: 'w2', ok: false, error: 'Could not open the page' }]);
    expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
  });

  it('openWeb answered false by VS Code ends with the error on the stage line', async () => {
    await openPanel();
    site.open.mockResolvedValueOnce(false);
    await handlers.message!({ type: 'openWeb', url: 'https://github.example/acme/repo/pull/7', clickId: 'w3' });
    expect(ofType('verdict:done', 'w3')).toEqual([{ type: 'verdict:done', clickId: 'w3', ok: false, error: 'Could not open the page' }]);
  });
});

describe('posted reviews: stages and done', () => {
  it('refresh shows "Loading threads…" before the fetch lands and is done after', async () => {
    await openPanel();
    const gate = deferred();
    world.gate.list = gate.promise;
    const click = handlers.message!({ type: 'refresh', clickId: 'p1' });
    await flush();
    expect(ofType('verdict:stage', 'p1').map((m) => m.stage)).toContain('Loading threads…');
    expect(ofType('verdict:done', 'p1')).toEqual([]);
    gate.resolve();
    await click;
    expect(ofType('verdict:done', 'p1')).toEqual([{ type: 'verdict:done', clickId: 'p1', ok: true }]);
  });

  it('resolve shows "Resolving the thread…" and is done after the platform answers', async () => {
    await openPanel();
    const gate = deferred();
    world.gate.resolve = gate.promise;
    const click = handlers.message!({ type: 'resolve', threadId: 'thread-1', resolved: true, clickId: 'p2' });
    await flush();
    expect(ofType('verdict:stage', 'p2').map((m) => m.stage)).toContain('Resolving the thread…');
    expect(ofType('verdict:done', 'p2')).toEqual([]);
    gate.resolve();
    await click;
    expect(ofType('verdict:done', 'p2')).toEqual([{ type: 'verdict:done', clickId: 'p2', ok: true }]);
  });

  it('reopen shows "Reopening…"', async () => {
    await openPanel();
    const gate = deferred();
    world.gate.resolve = gate.promise;
    const click = handlers.message!({ type: 'resolve', threadId: 'thread-1', resolved: false, clickId: 'p3' });
    await flush();
    expect(ofType('verdict:stage', 'p3').map((m) => m.stage)).toContain('Reopening…');
    gate.resolve();
    await click;
  });

  it('reply shows "Sending reply…" and is done after the platform answers', async () => {
    await openPanel();
    const gate = deferred();
    world.gate.reply = gate.promise;
    const click = handlers.message!({ type: 'reply', threadId: 'thread-1', text: 'Thanks', clickId: 'p4' });
    await flush();
    expect(ofType('verdict:stage', 'p4').map((m) => m.stage)).toContain('Sending reply…');
    expect(ofType('verdict:done', 'p4')).toEqual([]);
    gate.resolve();
    await click;
    expect(ofType('verdict:done', 'p4')).toHaveLength(1);
  });
});

describe('posted reviews: errors in place', () => {
  it('a failed resolve shows its reason on the thread', async () => {
    await openPanel();
    void handlers.message!({ type: 'toggleThread', threadId: 'thread-1' });
    await flush();
    world.fail.resolve = new Error('the platform said no');
    await handlers.message!({ type: 'resolve', threadId: 'thread-1', resolved: true, clickId: 'p5' });
    await flush();
    expect(shown()).toContain('the platform said no');
    expect(shown()).toContain('thread-error');
  });

  it('a failed reply shows its reason on the thread', async () => {
    await openPanel();
    void handlers.message!({ type: 'toggleThread', threadId: 'thread-1' });
    await flush();
    world.fail.reply = new Error('reply refused');
    await handlers.message!({ type: 'reply', threadId: 'thread-1', text: 'Thanks', clickId: 'p6' });
    await flush();
    expect(shown()).toContain('reply refused');
    expect(shown()).toContain('thread-error');
  });

  it('a failed load is the error panel with Retry, not a bare page', async () => {
    world.fail.list = new Error('could not reach it');
    await openPanel();
    const html = shown();
    expect(html).toContain('could not reach it');
    expect(html).toContain('pr-retry');
    expect(html).toContain('id="app-route"');
  });

  it('thread buttons keep their busy mark across a redraw (data-busy-key)', async () => {
    await openPanel();
    void handlers.message!({ type: 'toggleThread', threadId: 'thread-1' });
    await flush();
    for (const key of ['resolve:thread-1', 'concede:thread-1', 'reply:thread-1', 'opinion:thread-1']) {
      expect(shown()).toContain(`data-busy-key=\\"${key}\\"`);
    }
  });
});
