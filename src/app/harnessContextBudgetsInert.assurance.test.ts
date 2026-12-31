/**
 * Golden capture of what the model is really sent when a review starts, driven through the same
 * seam a live run uses: `createReviewHarnessFactory` (real dispatcher, real bootstrap, real
 * `renderModelPrompt`) fed a `RunInput` shaped exactly like the Run screen's.
 *
 * It pins one fact: the three context budgets (`RunInput.contextBudgets`) change nothing the model
 * receives. The prompt for a 13,000-character description, seven linked items and an attachment is
 * the same bytes under budgets {1,1,1}, {2000,6000,3} and {8000,24000,10}. It also pins the exact
 * bytes (a digest) so the meter and hint work built on top of it cannot move what a normal review
 * sends.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it, afterEach } from 'vitest';
import { fakeInvestigationSource } from '../testing/investigationDouble';
import { DEFAULT_CRITERIA } from '../domain/criteria';
import { DEFAULT_HARNESS_POLICY } from '../domain/harnessPolicy';
import { BUILTIN_AGENT_DESCRIPTOR } from './agents';
import { createHarnessRunStore } from './harnessRunStore';
import { createReviewHarnessFactory, type HarnessRuntimeDeps } from './harnessRuntime';
import { clearProviders, registerProvider } from '../platform/registry';
import type { KeyValueStore } from './storage';
import type { Attachment, ReviewContext } from './reviewContext';
import type { ContextBudgets } from './reviewContext';
import type { ChangesetRunMember, RunInput } from './reviewRunManager';
import type { Connection, ScmProvider, MemberCapabilities } from '../platform/provider';
import type { InvestigationOperations, InvestigationSource, NormalizedDetail } from '../platform/types';

const PROVIDER_ID = 'fake-budget-provider';
const POD_ID = 'pod-budget-1';
const LONG_DESCRIPTION = Array.from({ length: 13_000 / 10 }, (_, i) => `desc${String(i).padStart(4, '0')}`.padEnd(10, '.')).join('');
const FILE = 'src/a.ts';

function notImplemented(): never {
  throw new Error('not implemented in this fake connection');
}

function fakeConnection(): Connection & Partial<InvestigationOperations> {
  const detailFor = (repoId: string): NormalizedDetail => ({
    title: `Change in ${repoId}`,
    body: LONG_DESCRIPTION,
    labels: [],
    commits: [{ sha: 'c1', message: 'A commit', author: 'a' }],
    discussion: [],
    checkSummaries: [],
    relationships: [],
    unavailableSections: [],
  });
  return {
    testConnection: notImplemented,
    resolveSource: notImplemented,
    listGroupRepositories: notImplemented,
    getRepository: notImplemented,
    listOpenChangeRequests: notImplemented,
    listWorkItems: notImplemented,
    listCiRuns: notImplemented,
    getChangeRequestDiff: notImplemented,
    submitReview: notImplemented,
    listThreads: notImplemented,
    resolveThread: notImplemented,
    replyToThread: notImplemented,
    approve: notImplemented,
    getChangeRequestDetails: async (request) => ({ snapshot: request.snapshot, state: 'complete', value: detailFor(request.snapshot.repoId) }),
    listChangedFiles: async (request) => ({
      snapshot: request.snapshot,
      state: 'complete',
      value: [{ path: FILE, kind: 'modified', binary: false, addedLines: 1, removedLines: 1, byteSize: 32 }],
    }),
    readDiff: async (request) => ({
      snapshot: request.snapshot,
      state: 'complete',
      value: { path: request.path, patch: '@@ -1 +1 @@\n-old\n+new', positions: [{ path: request.path, side: 'new', line: 1, endLine: 1 }] },
    }),
    readFile: async (request) => ({ snapshot: request.snapshot, state: 'notFound' }),
    searchRepository: async (request) => ({ snapshot: request.snapshot, state: 'complete', value: [] }),
    getCurrentHead: async (ref) => ({ repoId: ref.repoId, state: 'resolved', headSha: `head-${ref.repoId}` }),
  };
}

function capabilities(): MemberCapabilities {
  const supported = { supported: true, pageBound: { maxPageSize: 100 } };
  return {
    suggestions: false,
    approvals: false,
    requestChanges: false,
    threadResolution: false,
    groupHierarchy: false,
    batchedReview: false,
    detailRetrieval: { changeRequestDetails: supported, issueDetails: supported, pagination: { maxPageSize: 50 } },
    reviewInvestigation: {
      manifests: supported,
      diffReads: { supported: true, pageBound: { maxPageSize: 400 } },
      fileReads: { supported: true, pageBound: { maxPageSize: 400 } },
      repositorySearch: { supported: true, pageBound: { maxPageSize: 50 } },
      diffSearch: { supported: true, pageBound: { maxPageSize: 50 } },
      changeRequestDetails: supported,
      issueDetails: supported,
      pagination: { maxPageSize: 50 },
    },
  };
}

let registered: (Connection & Partial<InvestigationOperations>) | undefined;
afterEach(() => clearProviders());

function register(connection: Connection & Partial<InvestigationOperations>): void {
  registered = connection;
  clearProviders();
  registerProvider({
    id: PROVIDER_ID,
    displayName: 'Fake Budget',
    capabilities: capabilities(),
    vocabulary: {} as ScmProvider['vocabulary'],
    host: {} as ScmProvider['host'],
    authModesFor: () => ['none'],
    connect: () => connection,
  } as unknown as ScmProvider);
}

function memoryStore(): KeyValueStore {
  const map = new Map<string, unknown>();
  return {
    get: <T>(key: string) => (map.has(key) ? (JSON.parse(JSON.stringify(map.get(key))) as T) : undefined),
    update: async (key: string, value: unknown) => {
      if (value === undefined) map.delete(key);
      else map.set(key, JSON.parse(JSON.stringify(value)));
    },
    keys: () => [...map.keys()],
  };
}

function deps(runTurn: HarnessRuntimeDeps['runTurn']): HarnessRuntimeDeps {
  return {
    investigationSource: () => (registered ? (fakeInvestigationSource(registered) as InvestigationSource) : undefined),
    podStore: { list: () => [{ id: POD_ID, name: 'Pod', providerId: PROVIDER_ID, instanceUrl: 'https://example.test', sources: [], authMode: 'none' as const }] } as unknown as HarnessRuntimeDeps['podStore'],
    secrets: { get: async () => undefined, store: async () => {}, delete: async () => {} },
    discoverModel: async (modelId: string) => ({ id: modelId, label: 'Test model', description: '', vendor: 'test', family: 'test-model', maxInputTokens: undefined }),
    countTokens: async () => undefined,
    runTurn,
    revalidateAttachments: async (attachments) => ({ attachments: [...attachments], warnings: [] }),
    harnessRunStore: createHarnessRunStore(memoryStore(), { now: () => Date.parse('2026-09-03T00:00:00.000Z') }),
    policy: DEFAULT_HARNESS_POLICY,
  };
}

function reviewContext(repoId: string, overrides: Partial<ReviewContext> = {}): ReviewContext {
  return {
    title: `Change in ${repoId}`,
    description: LONG_DESCRIPTION,
    linkedItems: Array.from({ length: 7 }, (_, i) => ({
      number: String(100 + i),
      resolved: true,
      title: `LINKED-TITLE-${i}`,
      description: `LINKED-BODY-${i} ${'x'.repeat(500)}`,
      state: 'open' as const,
    })),
    ...overrides,
  };
}

const ATTACHMENT: Attachment = { id: 'att-1', kind: 'file', label: 'notes.md', path: 'docs/notes.md', content: 'ATTACHMENT-TEXT line one\nline two', truncated: false };

function baseInput(target: RunInput['target'], budgets: ContextBudgets): RunInput {
  return {
    target,
    refLabel: '!1',
    podId: POD_ID,
    criteria: DEFAULT_CRITERIA,
    agent: BUILTIN_AGENT_DESCRIPTOR,
    agentLabel: BUILTIN_AGENT_DESCRIPTOR.label,
    modelId: 'lm:test/test-model',
    effort: 'none',
    timeouts: { firstOutputMs: 0, inactivityMs: 0, ceilingMs: 0 },
    contextBudgets: budgets,
    demo: false,
  };
}

function singleInput(budgets: ContextBudgets, context: Partial<ReviewContext> = {}): RunInput {
  return baseInput(
    {
      kind: 'cr',
      ref: { repoId: 'repo-one', number: '1' },
      baseSha: 'base-1',
      headSha: 'head-1',
      reviewContext: reviewContext('repo-one', context),
      attachments: [ATTACHMENT],
    },
    budgets,
  );
}

function changesetInput(budgets: ContextBudgets): RunInput {
  const members: ChangesetRunMember[] = ['repo-a', 'repo-b', 'repo-c'].map((repoId, i) => ({
    ref: { repoId, number: String(i + 1) },
    baseSha: `base-${i}`,
    headSha: `head-${i}`,
    context: reviewContext(repoId),
    ...(i === 0 ? { attachments: [ATTACHMENT] } : {}),
  }));
  return baseInput({ kind: 'changeset', changesetId: 'cs-1', members }, budgets);
}

/** The first model prompt the run sends, byte for byte. Later turns are not needed: the first carries the whole bootstrap envelope. */
async function firstPrompt(input: RunInput): Promise<string> {
  register(fakeConnection());
  const prompts: string[] = [];
  const stop = new Error('golden capture: first prompt taken');
  const factory = createReviewHarnessFactory(
    deps(async (_modelId, prompt) => {
      prompts.push(prompt);
      throw stop;
    }),
  );
  const identity = { runId: 'run-golden', lineageId: 'lineage-golden', attempt: 1 };
  const options = {
    identity,
    timeouts: { firstOutputMs: 0, inactivityMs: 0, ceilingMs: 0 },
    onProgress: () => {},
    onAttachmentWarnings: () => {},
    cancellation: { isCancellationRequested: false, onCancellationRequested: () => ({ dispose: () => {} }) },
    onCheckpoint: () => {},
  };
  await factory
    .create(input, options)
    .run()
    .catch(() => undefined);
  expect(prompts.length).toBeGreaterThan(0);
  // An attachment's source id carries a random part per run; nothing else in the first prompt varies.
  return prompts[0]!.replace(/sourceId ev_[0-9a-f]{30,}/g, 'sourceId ev_<random>');
}

function digest(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

const BUDGET_SETS: readonly ContextBudgets[] = [
  { sectionBudget: 1, totalBudget: 1, maxLinkedItems: 1 },
  { sectionBudget: 2000, totalBudget: 6000, maxLinkedItems: 3 },
  { sectionBudget: 8000, totalBudget: 24000, maxLinkedItems: 10 },
];

/** Golden digests of the first prompt, captured on unchanged code. Do not edit to make a later change pass. */
const GOLDEN = {
  single: { digest: '7aeeb2414d3561241feda68caa1055a9f2bd0fec6017837790257684d9a6c232', bytes: 23383 },
  singleDescriptionOff: { digest: '889acc06789b3574a4346ece14567be66fa544333061b93628f8f76121668d37', bytes: 10373 },
  changeset: { digest: 'a574d1e556743279528b567e4593e1148427faf25e63dd35702d5a9d8ef1677a', bytes: 50621 },
};

describe('context budgets do not shape what a review sends', () => {
  it('single review: a 13,000-character description goes whole, linked item text never goes, and the three budget sets give identical bytes', async () => {
    const prompts = [];
    for (const budgets of BUDGET_SETS) prompts.push(await firstPrompt(singleInput(budgets)));
    expect(prompts[1]).toBe(prompts[0]);
    expect(prompts[2]).toBe(prompts[0]);
    const prompt = prompts[0]!;
    expect(prompt).toContain(LONG_DESCRIPTION);
    expect(prompt).toContain('ATTACHMENT-TEXT line one');
    expect(prompt).not.toContain('LINKED-BODY-');
    expect(prompt).not.toContain('LINKED-TITLE-');
    expect({ digest: digest(prompt), bytes: Buffer.byteLength(prompt, 'utf8') }).toEqual(GOLDEN.single);
  });

  it('single review with the description switched off: identical bytes under every budget set, description absent', async () => {
    const prompts = [];
    for (const budgets of BUDGET_SETS) prompts.push(await firstPrompt(singleInput(budgets, { includeDescription: false })));
    expect(prompts[1]).toBe(prompts[0]);
    expect(prompts[2]).toBe(prompts[0]);
    expect(prompts[0]).not.toContain(LONG_DESCRIPTION.slice(0, 200));
    expect({ digest: digest(prompts[0]!), bytes: Buffer.byteLength(prompts[0]!, 'utf8') }).toEqual(GOLDEN.singleDescriptionOff);
  });

  it('three-member changeset: identical bytes under every budget set, every member description whole', async () => {
    const prompts = [];
    for (const budgets of BUDGET_SETS) prompts.push(await firstPrompt(changesetInput(budgets)));
    expect(prompts[1]).toBe(prompts[0]);
    expect(prompts[2]).toBe(prompts[0]);
    const prompt = prompts[0]!;
    expect(prompt.split(LONG_DESCRIPTION).length - 1).toBeGreaterThanOrEqual(3);
    expect(prompt).not.toContain('LINKED-BODY-');
    expect({ digest: digest(prompt), bytes: Buffer.byteLength(prompt, 'utf8') }).toEqual(GOLDEN.changeset);
  });
});
