/**
 * C68, changeset screen: a load that fails shows the error in place with a
 * Retry, instead of a pop-up and a jump to the dashboard, and Retry is a
 * click like any other (stage, then done).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearProviders } from '../platform/registry';
import { registerBuiltInProviders } from '../registry';
import type { PodStore } from '../app/pods';
import { DEFAULT_CRITERIA } from '../domain/criteria';
import type { Pod } from '../domain/types';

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

const ui = vi.hoisted(() => ({
  error: vi.fn(() => Promise.resolve(undefined)),
  open: vi.fn((_uri: string) => Promise.resolve(true)),
}));

vi.mock('vscode', () => ({
  env: { openExternal: ui.open },
  Uri: { parse: (value: string) => value },
  ViewColumn: { One: 1 },
  window: { createWebviewPanel: () => panel, showErrorMessage: ui.error, showWarningMessage: vi.fn() },
  workspace: { getConfiguration: () => ({ get: (_key: string, fallback?: unknown) => fallback }) },
  commands: { executeCommand: vi.fn() },
}));

vi.mock('../app/connections', () => ({ connectionForPod: () => Promise.resolve({}) }));

function pod(): Pod {
  return {
    id: 'pod-1', name: 'Pod', providerId: 'github', instanceUrl: 'https://github.example', username: 'you',
    sources: [], criteria: structuredClone(DEFAULT_CRITERIA), agentId: '', repos: [],
  };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

function ofType(type: string, clickId: string): Array<Record<string, unknown>> {
  return panel.webview.postMessage.mock.calls
    .map((call) => call[0] as Record<string, unknown>)
    .filter((m) => m.type === type && m.clickId === clickId);
}

function shown(): string {
  const patches = panel.webview.postMessage.mock.calls
    .map((call) => call[0] as Record<string, unknown>)
    .filter((m) => m.type === 'verdict:regions')
    .map((m) => JSON.stringify(m.regions));
  return [panel.webview.html, ...patches].join('\n');
}

describe('changeset load error', () => {
  const openDashboard = vi.fn();
  const read = vi.fn();

  async function open(): Promise<void> {
    const { ChangesetPanel } = await import('./changeset.js');
    await ChangesetPanel.show({
      podStore: { activePod: pod() } as unknown as PodStore,
      appStore: { peek: () => undefined, read, subscribe: () => ({ dispose: (): void => undefined }) },
      secrets: {},
      globalState: { get: () => undefined, update: () => Promise.resolve() },
      workspaceState: { get: () => undefined, update: () => Promise.resolve() },
      openCr: vi.fn(),
      openReview: vi.fn(),
      openDashboard,
    } as never, 'cs-1');
    void handlers.message?.({ type: 'verdictReady' });
    await flush();
  }

  beforeEach(() => {
    registerBuiltInProviders();
    panel.webview.html = '';
    panel.webview.postMessage.mockClear();
    openDashboard.mockReset();
    ui.error.mockClear();
    read.mockReset();
    // Made on each read, not here: a rejection created before the panel
    // awaits it sits unhandled across the dynamic import, and Vitest fails
    // the run for it.
    read.mockImplementation(() => ({ fetch: Promise.reject(new Error('the platform is down')) }));
  });

  afterEach(() => {
    handlers.dispose?.();
    handlers.message = undefined;
    clearProviders();
  });

  it('shows the error in place with Retry, with no pop-up and no jump to the dashboard', async () => {
    await open();
    expect(shown()).toContain('the platform is down');
    expect(shown()).toContain('cs-retry');
    expect(openDashboard).not.toHaveBeenCalled();
    expect(ui.error).not.toHaveBeenCalled();
  });

  it('openWeb opens an address on the pod host and is done ok (C70)', async () => {
    await open();
    ui.open.mockClear();
    await handlers.message!({ type: 'openWeb', url: 'https://github.example/acme/core/pull/7', clickId: 'w1' });
    expect(ui.open).toHaveBeenCalledWith('https://github.example/acme/core/pull/7');
    expect(ofType('verdict:done', 'w1')).toEqual([{ type: 'verdict:done', clickId: 'w1', ok: true }]);
  });

  it('openWeb on another host never reaches VS Code and ends with the error on the stage line (C70)', async () => {
    await open();
    ui.open.mockClear();
    await handlers.message!({ type: 'openWeb', url: 'https://github.example@evil.example/a', clickId: 'w2' });
    expect(ui.open).not.toHaveBeenCalled();
    expect(ofType('verdict:done', 'w2')).toEqual([{ type: 'verdict:done', clickId: 'w2', ok: false, error: 'Could not open the page' }]);
  });

  it('openWeb answered false by VS Code ends with the error on the stage line (C70)', async () => {
    await open();
    ui.open.mockResolvedValueOnce(false);
    await handlers.message!({ type: 'openWeb', url: 'https://github.example/acme/core/pull/7', clickId: 'w3' });
    expect(ofType('verdict:done', 'w3')).toEqual([{ type: 'verdict:done', clickId: 'w3', ok: false, error: 'Could not open the page' }]);
  });

  it('Retry loads again: a stage, then done', async () => {
    await open();
    panel.webview.postMessage.mockClear();
    read.mockImplementation(() => ({ fetch: Promise.reject(new Error('still down')) }));
    await handlers.message!({ type: 'retry', clickId: 'cs1' });
    expect(read).toHaveBeenCalledTimes(2);
    expect(ofType('verdict:stage', 'cs1').map((m) => m.stage)).toContain('Loading the diff…');
    expect(shown()).toContain('still down');
    expect(ofType('verdict:done', 'cs1')).toEqual([{ type: 'verdict:done', clickId: 'cs1', ok: true }]);
  });
});
