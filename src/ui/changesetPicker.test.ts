/**
 * New changeset (C68): the picker opens at once and shows VS Code's own busy
 * state while the pod's data loads, because `showQuickPick` is handed the items
 * as a promise, not as an array built after the wait.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearProviders } from '../platform/registry';
import { registerBuiltInProviders } from '../registry';
import type { Pod } from '../domain/types';
import type { PodData } from '../app/podQuery';
import type { ChangeRequest } from '../platform/types';

const quickPick = vi.hoisted(() => ({
  calls: [] as Array<{ items: unknown; options: Record<string, unknown> }>,
}));

vi.mock('vscode', () => ({
  window: {
    showQuickPick: vi.fn((items: unknown, options: Record<string, unknown>) => {
      quickPick.calls.push({ items, options });
      return Promise.resolve(items).then((list) => (list as unknown[]).slice(0, 2));
    }),
  },
}));

function pod(): Pod {
  return {
    id: 'platform',
    name: 'Platform squad',
    providerId: 'github',
    instanceUrl: 'https://github.example',
    sources: [{ kind: 'repository', repoId: 'acme/repo' }],
    criteria: { severityFloor: 'minor', minConfidence: 70, categories: [], extraInstructions: '' },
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
    headSha: 'aaaa',
  };
}

beforeEach(() => {
  registerBuiltInProviders();
  quickPick.calls = [];
});

afterEach(() => clearProviders());

describe('the new changeset picker', () => {
  it('opens with the items still to come, and fills them in when the pod data lands', async () => {
    const { pickChangesetMembers } = await import('./changesetPicker.js');
    let land!: (data: PodData) => void;
    const data = new Promise<PodData>((resolve) => { land = resolve; });

    const picked = pickChangesetMembers(pod(), data);

    expect(quickPick.calls).toHaveLength(1);
    const { items, options } = quickPick.calls[0]!;
    expect(items).toBeInstanceOf(Promise);
    expect(options).toMatchObject({ canPickMany: true, matchOnDetail: true, title: expect.stringContaining('pull requests that ship together') });

    land({ changeRequests: [changeRequest('7', 'Add rate limiting'), changeRequest('8', 'Rename the header')] } as PodData);
    const result = await picked;
    expect(result?.map((item) => item.label)).toEqual(['#7 · Add rate limiting', '#8 · Rename the header']);
    expect(result?.[0]).toMatchObject({ description: 'acme/repo', detail: 'https://example.test/pr/7', ref: { repoId: 'acme/repo', number: '7' }, crTitle: 'Add rate limiting' });
  });

  it('a pod that fails to load rejects, so the caller shows the error', async () => {
    const { pickChangesetMembers } = await import('./changesetPicker.js');

    await expect(pickChangesetMembers(pod(), Promise.reject(new Error('The platform could not be reached')))).rejects.toThrow('The platform could not be reached');
  });
});
