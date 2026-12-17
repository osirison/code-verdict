/**
 * C68, tuning: Apply shows "Saving…" before the pod write lands, is done after
 * it, and a failed write answers the click with the reason.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PodStore } from '../app/pods';
import type { SubmittedReview } from '../app/reviewHistory';
import type { KeyValueStore } from '../app/storage';
import { DEFAULT_CRITERIA } from '../domain/criteria';
import type { Pod } from '../domain/types';
import { deriveTuningState } from './tuningState';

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
  commands: { executeCommand: vi.fn() },
}));

function history(): SubmittedReview[] {
  return [{
    repoId: '9101', crNumber: '2841', podId: 'pod-1', agentId: 'demo', agentLabel: 'HVE Core · PR Review',
    submittedAt: new Date().toISOString(), counts: { accepted: 2, rejected: 2, skipped: 0, undecided: 0 },
    threads: {}, requestedChanges: true,
    observations: [
      { category: 'security', confidence: 96, verdict: 'accepted', severity: 'major' },
      { category: 'security', confidence: 88, verdict: 'accepted', severity: 'minor' },
      { category: 'tests', confidence: 74, verdict: 'rejected', severity: 'nit' },
      { category: 'tests', confidence: 71, verdict: 'rejected', severity: 'nit' },
    ],
  }];
}

function pod(): Pod {
  return {
    id: 'pod-1', name: 'Pod', providerId: 'github', instanceUrl: 'https://github.example', username: 'you',
    sources: [], criteria: structuredClone(DEFAULT_CRITERIA), agentId: '', repos: [],
  };
}

function deferred(): { promise: Promise<void>; resolve: () => void; reject: (reason: unknown) => void } {
  let resolve!: () => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

function ofType(type: string, clickId: string): Array<Record<string, unknown>> {
  return panel.webview.postMessage.mock.calls
    .map((call) => call[0] as Record<string, unknown>)
    .filter((m) => m.type === type && m.clickId === clickId);
}

async function openWith(upsert: () => Promise<void>): Promise<string> {
  const activePod = pod();
  const reviews = history();
  const globalState: KeyValueStore = {
    get: <T,>(key: string) => (key === 'codeVerdict.submittedReviews' ? (reviews as unknown as T) : undefined),
    update: () => Promise.resolve(),
  };
  const { TuningPanel } = await import('./tuning.js');
  TuningPanel.show({ podStore: { activePod, upsert } as unknown as PodStore, globalState } as never);
  void handlers.message?.({ type: 'verdictReady' });
  await flush();
  panel.webview.postMessage.mockClear();
  const suggestion = deriveTuningState(reviews, activePod.criteria, 'agent').suggestions[0];
  return suggestion!.id;
}

beforeEach(() => {
  panel.webview.html = '';
  panel.webview.postMessage.mockClear();
});

afterEach(() => {
  handlers.dispose?.();
  handlers.message = undefined;
});

describe('tuning Apply', () => {
  it('shows "Saving…" before the pod write lands and is done after', async () => {
    const write = deferred();
    const id = await openWith(() => write.promise);

    const click = handlers.message!({ type: 'applySuggestion', suggestionId: id, clickId: 't1' });
    await flush();
    expect(ofType('verdict:stage', 't1').map((m) => m.stage)).toContain('Saving…');
    expect(ofType('verdict:done', 't1')).toEqual([]);

    write.resolve();
    await click;
    expect(ofType('verdict:done', 't1')).toEqual([{ type: 'verdict:done', clickId: 't1', ok: true }]);
  });

  it('a failed write answers the click with the reason', async () => {
    const id = await openWith(() => Promise.reject(new Error('the store is full')));
    await handlers.message!({ type: 'applySuggestion', suggestionId: id, clickId: 't2' });
    const done = ofType('verdict:done', 't2');
    expect(done).toHaveLength(1);
    expect(done[0]).toMatchObject({ ok: false });
    expect(String(done[0]!.error)).toContain('the store is full');
  });
});
