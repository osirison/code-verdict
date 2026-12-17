import { describe, expect, it } from 'vitest';
import type { ConnectionConfig } from '../../platform/provider';
import { loadSpecFixtures } from '../../testing/specFixtures';
import { mapGitLabError } from './errors';
import { buildCommentBody, buildPosition, toChangeRequestDiff, toReviewThread } from './mappers';
import type { GlDiscussion, GlMergeRequestChanges } from './mappers';
import { createGitLabProvider } from './gitlabProvider';
import { makeFakeGitLabFetch } from './fakeGitLab';

const fixtures = loadSpecFixtures();

describe('mapGitLabError (errorResponses fixtures)', () => {
  it('maps the five failure branches onto the taxonomy', () => {
    expect(mapGitLabError(401, '401 Unauthorized').kind).toBe('auth');
    expect(mapGitLabError(403, '403 Forbidden — insufficient_scope').kind).toBe('insufficientScope');
    expect(mapGitLabError(400, '400 (Bad request) "Note position is invalid"').kind).toBe('staleAnchor');
    expect(mapGitLabError(404, '404 Project Not Found').kind).toBe('notFound');
    const rate = mapGitLabError(429, '', { get: (n) => (n === 'Retry-After' ? '38' : null) });
    expect(rate.kind).toBe('rateLimited');
    expect(rate.retryAfterSeconds).toBe(38);
  });

  it('does not treat other 400s as stale anchors', () => {
    expect(mapGitLabError(400, 'something else entirely').kind).toBe('unknown');
  });

  it('leaves retryAfterSeconds undefined when the header is absent or empty', () => {
    expect(mapGitLabError(429, '', { get: () => null }).retryAfterSeconds).toBeUndefined();
    expect(mapGitLabError(429, '', { get: () => '' }).retryAfterSeconds).toBeUndefined();
  });
});

describe('outbound payloads reproduce the postDiscussionRequest fixture', () => {
  const reference = fixtures.postDiscussionRequest as { body: string; position: Record<string, unknown> };

  it('buildCommentBody is byte-compatible with the fixture body', () => {
    const body = buildCommentBody({
      key: 'itm_01H9Z4',
      body:
        '**Refresh token logged in error path** · blocker · security · CWE-532\n\n' +
        'Secret material reaches the log sink. Log shipping is not scrubbed, so the token lands in retained storage. Redact, or log only the token id.',
      suggestion: {
        old: 'logger.error(`refresh failed ${this.refreshToken}`)',
        new: "logger.error('refresh failed', { tokenId: this.tokenId })",
      },
      footer:
        '<sub>Flagged by HVE Core · PR Review (96% confidence), accepted by @you via Code Verdict.</sub>',
      anchor: { filePath: 'src/auth/token.ts', line: 63, refs: {} },
    });
    expect(body).toBe(reference.body);
  });

  it('buildPosition is field-compatible with the fixture position', () => {
    const mr = fixtures.gitlabMergeRequest as { diff_refs: Record<string, string> };
    const position = buildPosition({
      filePath: 'src/auth/token.ts',
      line: 63,
      refs: mr.diff_refs,
    });
    expect(position).toEqual(reference.position);
  });

  describe('buildPosition — the three shapes a diff line can take', () => {
    const mr = fixtures.gitlabMergeRequest as { diff_refs: Record<string, string> };
    const refs = mr.diff_refs;

    it('sends new_line only for an added line', () => {
      const position = buildPosition({ filePath: 'src/auth/token.ts', line: 63, side: 'new', refs });
      expect(position).toMatchObject({ new_line: 63 });
      expect(position).not.toHaveProperty('old_line');
    });

    it('sends old_line only for a removed line', () => {
      const position = buildPosition({ filePath: 'src/auth/token.ts', line: 61, side: 'old', refs });
      expect(position).toMatchObject({ old_line: 61 });
      expect(position).not.toHaveProperty('new_line');
    });

    it('sends BOTH old_line and new_line for an unchanged context line', () => {
      // GitLab's diff-position API requires both coordinates for a context
      // line — new-side-only, which is all a plain addition needs, is
      // rejected or mis-resolved here.
      const position = buildPosition({ filePath: 'src/auth/token.ts', line: 63, side: 'new', oldLine: 60, refs });
      expect(position).toMatchObject({ new_line: 63, old_line: 60 });
    });
  });

  // gitlab-anchor-oldpath-never-set: GitLab needs BOTH old_path and new_path to position a
  // comment on a renamed-and-edited file — old_path silently defaulting to new_path (the bug)
  // mis-positions the comment against the wrong file identity.
  describe('buildPosition — old_path on a renamed file', () => {
    const mr = fixtures.gitlabMergeRequest as { diff_refs: Record<string, string> };
    const refs = mr.diff_refs;

    it('sends the anchor oldPath as old_path, alongside filePath as new_path', () => {
      const position = buildPosition({
        filePath: 'src/auth/token-new.ts',
        oldPath: 'src/auth/token-old.ts',
        line: 63,
        refs,
      });
      expect(position).toMatchObject({ old_path: 'src/auth/token-old.ts', new_path: 'src/auth/token-new.ts' });
    });

    it('defaults old_path to filePath when the anchor carries no oldPath (an unrenamed file)', () => {
      const position = buildPosition({ filePath: 'src/auth/token.ts', line: 63, refs });
      expect(position).toMatchObject({ old_path: 'src/auth/token.ts', new_path: 'src/auth/token.ts' });
    });
  });

  it('extends the suggestion span for multi-line anchors', () => {
    const body = buildCommentBody({
      key: 'itm_01H9Z5',
      body: 'Race on concurrent refresh calls.',
      suggestion: { old: 'if (this.refreshing) return this.pending', new: 'if (this.pending) return this.pending' },
      anchor: { filePath: 'src/auth/token.ts', line: 88, endLine: 89, refs: {} },
    });
    expect(body).toContain('```suggestion:-0+1\n');
  });

  it('rejects anchors that do not carry GitLab diff_refs', () => {
    expect(() => buildPosition({ filePath: 'a.ts', line: 1, refs: { commit_id: 'gh-shaped' } })).toThrow(
      /diff_refs/,
    );
  });
});

/**
 * Task 5.2. GitLab's `getChangeRequestDiff` needs no change to report the
 * merge base — it always has. This is what stops that from being an accident
 * somebody later "tidies" into `start_sha`, which sits in the same object and
 * is the same commit whenever the target branch has not moved.
 *
 * The literals below are three distinct commits, which the spec fixture is
 * not: there `base_sha === start_sha`, the ordinary case, and reading either
 * one gives the same answer.
 */
describe('toChangeRequestDiff pins the base revision to the merge base', () => {
  const MERGE_BASE = 'aa11bb22cc33dd44ee55ff6677889900aabbcc11';
  /** Where the target branch got to after the merge base — two commits landed on `main`. */
  const TARGET_BRANCH_COMMIT = 'bb22cc33dd44ee55ff6677889900aabbccdd2222';
  const HEAD = 'cc33dd44ee55ff6677889900aabbccddee113333';
  const crRef = { repoId: '9101', number: '2841' };
  const changes: GlMergeRequestChanges = {
    diff_refs: { base_sha: MERGE_BASE, start_sha: TARGET_BRANCH_COMMIT, head_sha: HEAD },
    changes: [],
  };

  it('reads base_sha, the merge base, and never start_sha', () => {
    const diff = toChangeRequestDiff(crRef, changes);
    expect(diff.baseSha).toBe(MERGE_BASE);
    expect(diff.baseSha).not.toBe(TARGET_BRANCH_COMMIT);
    expect(diff.headSha).toBe(HEAD);
  });

  it('still carries the whole triple to anchoring, start_sha included', () => {
    // start_sha is not surplus — a positioned comment needs all three to
    // round-trip, which is why it is in the payload at all and why the
    // temptation to read it as the base exists in the first place.
    expect(toChangeRequestDiff(crRef, changes).anchorRefs).toEqual(changes.diff_refs);
  });
});

describe('toReviewThread', () => {
  const discussions = (fixtures.discussionsResponse as { discussions: GlDiscussion[] }).discussions;
  const crRef = { repoId: '9101', number: '2841' };

  it('marks the force-pushed discussion anchor as dropped (position: null)', () => {
    const threads = discussions.map((d) => toReviewThread(d, crRef));
    const byId = new Map(threads.map((t) => [t.id, t]));
    expect(byId.get('c3fcd3d76192e4007dfb496cca67e13b')?.anchorPresent).toBe(false);
    expect(byId.get('d41d8cd98f00b204e9800998ecf8427e')?.anchorPresent).toBe(true);
  });

  it('derives discussion resolution from resolvable notes', () => {
    const threads = discussions.map((d) => toReviewThread(d, crRef));
    const resolved = threads.find((t) => t.id === 'b1946ac92492d2347c6235b4d2611184');
    expect(resolved?.resolved).toBe(true);
  });
});

describe('pagination', () => {
  it('follows x-next-page so large groups are not silently truncated', async () => {
    const conn = createGitLabProvider(makeFakeGitLabFetch()).connect({
      instanceUrl: 'https://gitlab.example',
      credential: { kind: 'token', token: 'glpat-test' },
    });
    const repos = await conn.listGroupRepositories('4821');
    expect(repos.map((r) => r.id)).toEqual(['9101', '9102', '9103', '9104', '9105']);
    expect(repos.find((r) => r.id === '9101')?.openChangeRequestCount).toBe(1);
    expect(repos.find((r) => r.id === '9104')?.openChangeRequestCount).toBe(0);
  });
});

describe('CI status join', () => {
  it('fills ChangeRequest.ci from the per-project pipelines query, not the list payload', async () => {
    // The fake's list route strips head_pipeline (as real GitLab does), so a
    // populated ci proves the SHA join against /pipelines.
    const conn = createGitLabProvider(makeFakeGitLabFetch()).connect({
      instanceUrl: 'https://gitlab.example',
      credential: { kind: 'token', token: 'glpat-test' },
    });
    const [cr] = await conn.listOpenChangeRequests(['9101']);
    expect(cr?.ci).toEqual({
      runId: '90412',
      status: 'success',
      webUrl: 'https://gitlab.example/hve/platform/core/-/pipelines/90412',
    });
  });
});

describe('listOpenChangeRequests runs the MR list and pipelines calls together', () => {
  const CONFIG: ConnectionConfig = {
    instanceUrl: 'https://gitlab.example',
    credential: { kind: 'token', token: 'glpat-test' },
  };
  const isMrList = (url: string) => /\/merge_requests\?/.test(url) && !/\/merge_requests\/\d/.test(url);
  const isPipelines = (url: string) => /\/pipelines\?/.test(url);

  it('starts the pipelines request before the MR list answers', async () => {
    const inner = makeFakeGitLabFetch();
    const started: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const conn = createGitLabProvider(async (url, init) => {
      if (isMrList(url)) {
        started.push('mrs');
        await gate;
      } else if (isPipelines(url)) {
        started.push('pipelines');
      }
      return inner(url, init);
    }).connect(CONFIG);
    const pending = conn.listOpenChangeRequests(['9101']);
    await new Promise((r) => setTimeout(r, 20));
    expect([...started].sort()).toEqual(['mrs', 'pipelines']);
    release();
    const [cr] = await pending;
    expect(cr?.ci?.runId).toBe('90412');
  });

  it.each(['pending', 'rejected'] as const)(
    'surfaces the MR-list error with a %s pipelines call and no unhandled rejection',
    async (mode) => {
      const inner = makeFakeGitLabFetch();
      const unhandled: unknown[] = [];
      const onUnhandled = (e: unknown) => unhandled.push(e);
      process.on('unhandledRejection', onUnhandled);
      try {
        const conn = createGitLabProvider(async (url, init) => {
          if (isMrList(url)) throw new Error('mr list down');
          if (isPipelines(url)) {
            if (mode === 'pending') return new Promise(() => undefined);
            throw new Error('pipelines down');
          }
          return inner(url, init);
        }).connect(CONFIG);
        await expect(conn.listOpenChangeRequests(['9101'])).rejects.toThrow();
        await new Promise((r) => setTimeout(r, 20));
        expect(unhandled).toEqual([]);
      } finally {
        process.off('unhandledRejection', onUnhandled);
      }
    },
  );
});

describe('submitReview against the fake instance', () => {
  const CONFIG: ConnectionConfig = {
    instanceUrl: 'https://gitlab.example',
    credential: { kind: 'token', token: 'glpat-test' },
  };

  it('requests changes through the GraphQL reviewer-state mutation', async () => {
    const conn = createGitLabProvider(makeFakeGitLabFetch()).connect(CONFIG);
    const refs = (fixtures.gitlabMergeRequest as { diff_refs: unknown }).diff_refs;
    const result = await conn.submitReview(
      { repoId: '9101', number: '2841' },
      {
        comments: [{ key: 'a', body: 'x', anchor: { filePath: 'src/auth/token.ts', line: 63, refs } }],
        summary: 'Summary.',
        requestChanges: true,
      },
    );
    expect(result.comments[0]?.ok).toBe(true);
    expect(result.summaryPosted).toBe(true);
    expect(result.requestChangesApplied).toBe(true);
    expect(result.approvalApplied).toBeUndefined();
  });

  it('aborts the remaining batch after an auth failure instead of hammering', async () => {
    let calls = 0;
    const conn = createGitLabProvider(async (url, init) => {
      const inner = makeFakeGitLabFetch();
      if ((init?.method ?? 'GET') === 'POST' && url.includes('/discussions')) {
        calls += 1;
        return {
          ok: false,
          status: 401,
          headers: { get: () => null },
          json: async () => ({ message: '401 Unauthorized' }),
          text: async () => '401 Unauthorized',
        };
      }
      return inner(url, init);
    }).connect(CONFIG);

    const refs = (fixtures.gitlabMergeRequest as { diff_refs: unknown }).diff_refs;
    const result = await conn.submitReview(
      { repoId: '9101', number: '2841' },
      {
        comments: [
          { key: 'a', body: 'x', anchor: { filePath: 'src/auth/token.ts', line: 63, refs } },
          { key: 'b', body: 'y', anchor: { filePath: 'src/auth/token.ts', line: 88, refs } },
        ],
        summary: 'never posted',
      },
    );

    expect(calls).toBe(1);
    expect(result.comments.map((c) => c.ok)).toEqual([false, false]);
    expect(result.comments[1]?.error?.kind).toBe('auth');
    expect(result.summaryPosted).toBe(false);
  });
});
