/**
 * The diff of the revision a review read, taken from local git (issue #70).
 *
 * The cases that matter here are facts about git and about the production
 * acquisition path, so they run against both for real: a repository built with
 * the repo's own fixture helper, served over loopback by `git http-backend`, and
 * fetched through `createObjectCache` and `selectInvestigationSource` exactly as
 * a run fetches. Nothing reaches a network. The forge is a stand-in whose
 * `getChangeRequestDiff` only counts calls, because the claim under test is that
 * nothing here ever asks it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { diffStats } from '../domain/diffHunks';
import { createObjectCache, type ObjectCache } from '../localgit/objectAcquisition';
import { clearObjectCache, objectCacheRoot } from '../localgit/objectCache';
import type { Connection } from '../platform/provider';
import { investigationResultValue, type ChangeRequestDiff, type ChangeRequestRef, type InvestigationSnapshotRef, type ObjectSourceResult } from '../platform/types';
import { createDemoInvestigationSource, SAMPLE_DATA_PROVIDER_ID } from '../registry';
import { fakeInvestigationSource } from '../testing/investigationDouble';
import { createTwoCommitRepository, gitExecutableVersion, runGit, type LocalGitFixture } from '../testing/localGitRepository';
import { ReviewedDiffHolder } from '../ui/reviewedDiffHolder';
import { createReviewedDiffReader, readHeadFileText, readReviewedDiff, type ReviewedDiff, type ReviewedDiffRequest } from './reviewedDiff';

const REF: ChangeRequestRef = { repoId: 'acme/core', number: '7' };
const HINT = 'refs/pull/7/head';

// ---- a real git remote on loopback ------------------------------------------------
//
// `git http-backend`, git's own CGI, behind a `node:http` server bound to 127.0.0.1
// only: every fetch is a real negotiation and a real pack, checked by the git
// installed on this machine, and nothing reaches a network. The same arrangement as
// `localgit/objectAcquisition.test.ts`, which keeps its own richer copy because it
// asserts on the wire. It lives in this file, and not in `src/testing/`, because
// `gitInvocation.structural.test.ts` allows exactly two production modules to start a
// process and a shared helper would be a third. A remote that has lost a commit is
// made by really pruning it from the bare repository, not by a policy in this server.

function gitHttpBackend(): string | undefined {
  const located = spawnSync('git', ['--exec-path'], { encoding: 'utf8' });
  if (located.status !== 0) return undefined;
  const candidate = join((located.stdout ?? '').trim(), 'git-http-backend');
  return existsSync(candidate) ? candidate : undefined;
}

interface GitHttpRemote {
  readonly url: string;
  close(): Promise<void>;
}

async function startGitHttpRemote(options: { projectRoot: string; repositoryName: string; emptyConfig: string }): Promise<GitHttpRemote> {
  const backend = gitHttpBackend();
  if (backend === undefined) throw new Error('git http-backend is not available on this machine');
  const sockets = new Set<Socket>();
  const server: Server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const body = Buffer.concat(chunks);
      const [pathInfo, query] = (request.url ?? '').split('?');
      const environment: Record<string, string> = {
        PATH: process.env.PATH ?? '',
        GIT_PROJECT_ROOT: options.projectRoot,
        GIT_HTTP_EXPORT_ALL: '1',
        REQUEST_METHOD: request.method ?? 'GET',
        PATH_INFO: pathInfo ?? '',
        QUERY_STRING: query ?? '',
        CONTENT_TYPE: request.headers['content-type'] ?? '',
        // Without this the backend waits for an end of input it never sees.
        CONTENT_LENGTH: String(body.length),
        REMOTE_ADDR: '127.0.0.1',
        GIT_CONFIG_GLOBAL: options.emptyConfig,
        GIT_CONFIG_SYSTEM: options.emptyConfig,
      };
      const encoding = request.headers['content-encoding'];
      if (encoding !== undefined) environment.HTTP_CONTENT_ENCODING = String(encoding);
      const offered = request.headers['git-protocol'];
      if (offered !== undefined) environment.GIT_PROTOCOL = String(offered);

      const child = spawn(backend, [], { env: environment });
      // The backend can answer and exit before the body reaches it; an unhandled
      // stream error would be reported against whichever test is running.
      child.stdin.on('error', () => undefined);
      child.stdin.end(body);
      let buffered = Buffer.alloc(0);
      let headersSent = false;
      child.stdout.on('data', (chunk: Buffer) => {
        if (headersSent) {
          response.write(chunk);
          return;
        }
        buffered = Buffer.concat([buffered, chunk]);
        const separator = buffered.indexOf('\r\n\r\n');
        if (separator === -1) return;
        const headers: Record<string, string> = {};
        let status = 200;
        for (const line of buffered.subarray(0, separator).toString('utf8').split('\r\n')) {
          const colon = line.indexOf(':');
          if (colon === -1) continue;
          const name = line.slice(0, colon).trim();
          const value = line.slice(colon + 1).trim();
          if (name.toLowerCase() === 'status') status = Number.parseInt(value, 10);
          else headers[name] = value;
        }
        response.writeHead(status, headers);
        response.write(buffered.subarray(separator + 4));
        headersSent = true;
      });
      child.on('close', () => {
        if (!headersSent) response.writeHead(500);
        response.end();
      });
    });
  });
  server.on('connection', (socket: Socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return {
    url: `http://127.0.0.1:${String(port)}/${options.repositoryName}`,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

/** The forge stand-in: it answers where objects live and counts every diff it is asked for. */
function forge(fetchUrl: string): { connection: Connection; diffCalls: () => number } {
  let calls = 0;
  const connection = {
    getObjectSource: (): Promise<ObjectSourceResult> =>
      Promise.resolve({ state: 'available', descriptor: { fetchUrl, refHint: HINT, mergeTargetRef: 'refs/heads/main' } }),
    getChangeRequestDiff: (): Promise<ChangeRequestDiff> => {
      calls += 1;
      return Promise.reject(new Error('the forge diff must not be asked for'));
    },
  } as unknown as Connection;
  return { connection, diffCalls: () => calls };
}

function request(connection: Connection, headSha: string, attemptId = 'display-1'): ReviewedDiffRequest {
  return { ref: REF, headSha, connection, providerId: 'github', instanceUrl: 'https://github.test', attemptId };
}

function ready(diff: ReviewedDiff): Extract<ReviewedDiff, { state: 'ready' }> {
  if (diff.state !== 'ready') throw new Error(`expected a ready diff, got: ${diff.reason}`);
  return diff;
}

describe.skipIf(gitExecutableVersion() === undefined || gitHttpBackend() === undefined)('the reviewed diff, read through real acquisition', () => {
  let repo: LocalGitFixture;
  let remoteRoot: string;
  let remoteDir: string;
  let emptyConfig: string;
  let storage: string;
  let server: GitHttpRemote | undefined;
  let cache: ObjectCache;

  async function publish(options: Parameters<typeof createTwoCommitRepository>[0]): Promise<void> {
    repo = createTwoCommitRepository(options);
    remoteRoot = mkdtempSync(join(tmpdir(), 'code-verdict-remote-'));
    emptyConfig = join(remoteRoot, 'empty.gitconfig');
    writeFileSync(emptyConfig, '');
    remoteDir = join(remoteRoot, 'core.git');
    runGit(repo, ['init', '--bare', '--quiet', remoteDir]);
    runGit(repo, ['push', '--quiet', remoteDir, `${repo.baseSha}:refs/heads/main`, `${repo.headSha}:refs/heads/change`]);
    server = await startGitHttpRemote({ projectRoot: remoteRoot, repositoryName: 'core.git', emptyConfig });
  }

  beforeEach(() => {
    storage = mkdtempSync(join(tmpdir(), 'code-verdict-storage-'));
    cache = createObjectCache({ root: objectCacheRoot(storage) });
  });

  afterEach(async () => {
    await server?.close();
    server = undefined;
    repo?.cleanup();
    if (remoteRoot) rmSync(remoteRoot, { recursive: true, force: true });
    rmSync(storage, { recursive: true, force: true });
  });

  it('returns every changed file with its patch for a 207-file change, and never asks the forge for a diff', async () => {
    // 202 bulk files + modified, added, deleted, renamed and the oversized table = 207 entries.
    await publish({ extraTextFiles: 202, omitBinaryFile: true, oversizedDiffLines: 20 });
    const { connection, diffCalls } = forge((server as GitHttpRemote).url);
    const handle = await createReviewedDiffReader({ objectCache: () => cache })(request(connection, repo.headSha));
    try {
      const diff = ready(handle.diff);
      expect(diff.baseSha).toBe(repo.baseSha);
      expect(diff.headSha).toBe(repo.headSha);
      expect(diff.files).toHaveLength(207);
      // The claim of #66: no file arrives as an empty diff. The one exception is
      // a byte-identical rename, which git reports as a rename header with no hunks.
      expect(diff.files.filter((file) => !file.diff.includes('@@')).map((file) => file.newPath)).toEqual([repo.paths.renamedTo]);
      expect(diff.files.find((file) => file.newPath === repo.paths.renamedTo)?.diff).toContain('rename to');
      for (const [index, path] of repo.extraTextFilePaths.entries()) {
        const file = diff.files.find((candidate) => candidate.newPath === path);
        expect(file?.diff, path).toContain(`+export const MODULE_${String(index + 1)} = 'bulk module ${String(index + 1)}';`);
      }
      const renamed = diff.files.find((file) => file.newPath === repo.paths.renamedTo);
      expect(renamed).toMatchObject({ oldPath: repo.paths.renamedFrom, isRenamed: true });
      expect(diff.files.find((file) => file.newPath === repo.paths.added)?.isNew).toBe(true);
      expect(diff.files.find((file) => file.newPath === repo.paths.deleted)?.isDeleted).toBe(true);
      expect(diffCalls()).toBe(0);
    } finally {
      handle.release();
    }
  });

  it('rebuilds a patch that the source served in several pages without losing or merging a line', async () => {
    // The default table is 20,001 added lines, past the 20,000-line page bound.
    await publish({});
    const { connection } = forge((server as GitHttpRemote).url);
    const handle = await createReviewedDiffReader({ objectCache: () => cache })(request(connection, repo.headSha));
    try {
      const diff = ready(handle.diff);
      const table = diff.files.find((file) => file.newPath === repo.paths.oversized);
      expect(table).toBeDefined();
      expect(diffStats([(table as { diff: string }).diff])).toEqual({ added: repo.oversizedDiffLines, removed: 1 });
      // The binary file is a file of the change with no hunks, not a missing one.
      const binary = diff.files.find((file) => file.newPath === repo.paths.binary);
      expect(binary?.diff).toBe('');
    } finally {
      handle.release();
    }
  });

  describe('a real force-push: the old head is not an ancestor of the new head', () => {
    let oldHead: string;
    let newHead: string;

    beforeEach(async () => {
      await publish({ oversizedDiffLines: 20 });
      oldHead = repo.headSha;
    });

    /** Rewrites the change branch off the base with different lines and force-pushes it, then really prunes the old head from the remote. */
    function forcePush(): void {
      runGit(repo, ['reset', '--hard', '--quiet', repo.baseSha]);
      writeFileSync(join(repo.dir, repo.paths.modified), 'export const RATE = 999;\n');
      runGit(repo, ['add', '--all']);
      expect(runGit(repo, ['commit', '--quiet', '-m', 'rewritten']).status).toBe(0);
      newHead = runGit(repo, ['rev-parse', 'HEAD']).stdout.trim();
      expect(runGit(repo, ['push', '--quiet', '--force', remoteDir, `${newHead}:refs/heads/change`, `${newHead}:${HINT}`]).status).toBe(0);
      const remote = { dir: remoteDir, env: repo.env };
      runGit(remote, ['reflog', 'expire', '--expire=now', '--all']);
      runGit(remote, ['gc', '--prune=now', '--quiet']);
      // The premise, checked rather than assumed: a rewrite, not a forward push, and the remote really lost the old head.
      expect(runGit(repo, ['merge-base', '--is-ancestor', oldHead, newHead]).status).toBe(1);
      expect(runGit(remote, ['cat-file', '-e', oldHead]).status).not.toBe(0);
      expect(runGit(remote, ['rev-parse', HINT]).stdout.trim()).toBe(newHead);
    }

    it('draws the old head’s lines from the local store, not the new head’s, with the forge pointing at the new head', async () => {
      // The run's own acquisition, which held the old head and then released its lease.
      const run = await cache.acquire({
        identity: { providerId: 'github', instanceUrl: 'https://github.test', repoId: REF.repoId },
        descriptor: { fetchUrl: (server as GitHttpRemote).url, refHint: HINT, mergeTargetRef: 'refs/heads/main' },
        attemptId: 'run-1:1',
        headCommit: oldHead,
      });
      expect(run.state).toBe('acquired');
      if (run.state === 'acquired') run.lease.release();

      forcePush();

      const { connection, diffCalls } = forge((server as GitHttpRemote).url);
      const handle = await createReviewedDiffReader({ objectCache: () => cache })(request(connection, oldHead));
      try {
        const diff = ready(handle.diff);
        expect(diff.headSha).toBe(oldHead);
        expect(diff.baseSha).toBe(repo.baseSha);
        const kept = diff.files.find((file) => file.newPath === repo.paths.modified);
        expect(kept?.diff).toContain('+export const RATE = 250;');
        expect(kept?.diff).not.toContain('999');
        // The old head's other files come back too; the rewritten branch has none of them.
        expect(diff.files.map((file) => file.newPath)).toContain(repo.paths.added);
        expect(diffCalls()).toBe(0);
      } finally {
        handle.release();
      }
    });

    it('reads the old head’s file text from the local store while the old head is held, and none of the new head’s', async () => {
      const run = await cache.acquire({
        identity: { providerId: 'github', instanceUrl: 'https://github.test', repoId: REF.repoId },
        descriptor: { fetchUrl: (server as GitHttpRemote).url, refHint: HINT, mergeTargetRef: 'refs/heads/main' },
        attemptId: 'run-1:1',
        headCommit: oldHead,
      });
      expect(run.state).toBe('acquired');
      if (run.state === 'acquired') run.lease.release();

      forcePush();

      const { connection, diffCalls } = forge((server as GitHttpRemote).url);
      const handle = await createReviewedDiffReader({ objectCache: () => cache })(request(connection, oldHead));
      try {
        ready(handle.diff);
        const text = await handle.readHeadFile?.(repo.paths.modified);
        expect(text).toContain('RATE = 250;');
        expect(text).not.toContain('999');
        // A path the old head does not have is not found, never guessed.
        expect(await handle.readHeadFile?.('no/such/file.ts')).toBeUndefined();
        expect(diffCalls()).toBe(0);
      } finally {
        handle.release();
      }
      // Once the lease is given back, the handle no longer reads.
      expect(await handle.readHeadFile?.(repo.paths.modified)).toBeUndefined();
    });

    it('is unavailable, with a reason and no forge diff, when the old head is neither in the store nor served by the remote', async () => {
      forcePush();
      const { connection, diffCalls } = forge((server as GitHttpRemote).url);
      const handle = await createReviewedDiffReader({ objectCache: () => cache })(request(connection, oldHead));
      expect(handle.diff.state).toBe('unavailable');
      if (handle.diff.state === 'unavailable') expect(handle.diff.reason.length).toBeGreaterThan(0);
      expect(handle.diff).not.toHaveProperty('files');
      expect(diffCalls()).toBe(0);
      handle.release();
    });
  });

  describe('the hold on the store while a screen is open', () => {
    const MINUTE = 60_000;

    beforeEach(() => {
      // Only the clock and the interval: real git and the real lock wait keep their real timers.
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
      // The cache binds the clock when it is built, so build it under the fake one.
      cache = createObjectCache({ root: objectCacheRoot(storage) });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('is still held, and Clear Cache keeps the repository, after more than the 30 minutes a lease is trusted without renewal', async () => {
      await publish({ oversizedDiffLines: 20 });
      const { connection } = forge((server as GitHttpRemote).url);
      const handle = await createReviewedDiffReader({ objectCache: () => cache })(request(connection, repo.headSha));
      try {
        ready(handle.diff);
        vi.advanceTimersByTime(45 * MINUTE);
        const outcome = await clearObjectCache(cache.root, cache.policy);
        expect(outcome).toMatchObject({ removed: 0, inUse: 1, failed: 0 });
        expect(await handle.readHeadFile?.(repo.paths.modified)).toContain('RATE');
      } finally {
        handle.release();
      }
    });

    it('is given back when the panel closes, and Clear Cache then removes the repository and no timer is left', async () => {
      await publish({ oversizedDiffLines: 20 });
      const { connection } = forge((server as GitHttpRemote).url);
      const reader = createReviewedDiffReader({ objectCache: () => cache });
      const holder = new ReviewedDiffHolder(() => undefined);
      holder.request('one', () => true, () => reader(request(connection, repo.headSha)));
      await vi.waitFor(() => expect(holder.view()?.status).toBe('ready'));
      expect(await clearObjectCache(cache.root, cache.policy)).toMatchObject({ removed: 0, inUse: 1 });
      expect(vi.getTimerCount()).toBeGreaterThan(0);

      holder.release(); // what both panels do on dispose and on navigating away
      expect(vi.getTimerCount()).toBe(0);
      expect(await clearObjectCache(cache.root, cache.policy)).toMatchObject({ removed: 1, inUse: 0, failed: 0 });
    });

    it('is given back when the extension shuts down, even for a screen that was never closed', async () => {
      await publish({ oversizedDiffLines: 20 });
      const { connection } = forge((server as GitHttpRemote).url);
      const reader = createReviewedDiffReader({ objectCache: () => cache });
      const handle = await reader(request(connection, repo.headSha));
      ready(handle.diff);
      expect(await clearObjectCache(cache.root, cache.policy)).toMatchObject({ removed: 0, inUse: 1 });

      reader.dispose();
      expect(vi.getTimerCount()).toBe(0);
      expect(await handle.readHeadFile?.(repo.paths.modified)).toBeUndefined();
      expect(await clearObjectCache(cache.root, cache.policy)).toMatchObject({ removed: 1, inUse: 0, failed: 0 });
    });
  });
});

describe('the reviewed diff, read from any investigation source', () => {
  const SNAPSHOT: InvestigationSnapshotRef = { repoId: 'acme/core', baseSha: 'b'.repeat(40), headSha: 'a'.repeat(40) };

  it('follows manifest and patch cursors to the end and rejoins patch pages with a newline', async () => {
    const source = fakeInvestigationSource({
      listChangedFiles: (req) =>
        Promise.resolve(
          req.cursor === undefined
            ? { snapshot: req.snapshot, state: 'paginated', value: [{ path: 'a.ts', kind: 'modified', binary: false }], cursor: '1' }
            : { snapshot: req.snapshot, state: 'complete', value: [{ path: 'b.ts', kind: 'added', binary: false }] },
        ),
      readDiff: (req) => {
        const patch = req.path === 'a.ts' ? (req.cursor === undefined ? '@@ -0,0 +1,2 @@\n+one' : '+two') : '@@ -0,0 +1 @@\n+only';
        const paged = req.path === 'a.ts' && req.cursor === undefined;
        const value = { path: req.path, patch, positions: [] };
        return Promise.resolve(paged ? { snapshot: req.snapshot, state: 'paginated', value, cursor: 'next' } : { snapshot: req.snapshot, state: 'complete', value });
      },
    });
    const diff = ready(await readReviewedDiff(source, SNAPSHOT));
    expect(diff.files.map((file) => file.newPath)).toEqual(['a.ts', 'b.ts']);
    expect(diffStats(diff.files.map((file) => file.diff))).toEqual({ added: 3, removed: 0 });
    expect(diff.files[0]?.diff).toBe('@@ -0,0 +1,2 @@\n+one\n+two');
  });

  it('reads a head file page by page and rejoins the pages with a newline, and reads nothing for a state that carries no text', async () => {
    const lines = ['one', 'two', 'three', 'four', 'five'];
    const source = fakeInvestigationSource({
      readFile: (req) => {
        if (req.path === 'big.ts') {
          expect(req.revision).toBe('head');
          const end = Math.min(req.startLine + 1, lines.length);
          const value = { revision: req.revision, path: req.path, startLine: req.startLine, endLine: end, text: lines.slice(req.startLine - 1, end).join('\n') };
          return Promise.resolve(end < lines.length
            ? { snapshot: req.snapshot, state: 'truncated', value, knownRemainingUnits: lines.length - end }
            : { snapshot: req.snapshot, state: 'complete', value });
        }
        return Promise.resolve(req.path === 'logo.png' ? { snapshot: req.snapshot, state: 'binary' } : { snapshot: req.snapshot, state: 'notFound', reason: 'No such path.' });
      },
    });
    expect(await readHeadFileText(source, SNAPSHOT, 'big.ts')).toBe(lines.join('\n'));
    expect(await readHeadFileText(source, SNAPSHOT, 'logo.png')).toBeUndefined();
    expect(await readHeadFileText(source, SNAPSHOT, 'gone.ts')).toBeUndefined();
  });

  it('keeps a binary file, and a file whose name the host will not pass to git, as files of the change with no hunks', async () => {
    const source = fakeInvestigationSource({
      listChangedFiles: (req) =>
        Promise.resolve({
          snapshot: req.snapshot,
          state: 'complete',
          value: [{ path: 'logo.png', kind: 'modified', binary: true }, { path: 'odd name.ts', kind: 'added', binary: false, contentDeclined: true }],
        }),
      readDiff: (req) =>
        Promise.resolve(req.path === 'logo.png' ? { snapshot: req.snapshot, state: 'binary' } : { snapshot: req.snapshot, state: 'contentDeclined', reason: 'Declined.' }),
    });
    expect(ready(await readReviewedDiff(source, SNAPSHOT)).files).toEqual([
      expect.objectContaining({ newPath: 'logo.png', diff: '' }),
      expect.objectContaining({ newPath: 'odd name.ts', diff: '', isNew: true }),
    ]);
  });

  it.each([
    ['unknown', { state: 'unknown', reason: 'The store lost the object.' }],
    ['unavailable', { state: 'unavailable', reason: 'The lease was evicted.' }],
    ['notFound', { state: 'notFound', reason: 'No such path.' }],
  ] as const)('is wholly unavailable, naming the file, when one file reads %s', async (_name, answer) => {
    const source = fakeInvestigationSource({
      listChangedFiles: (req) =>
        Promise.resolve({
          snapshot: req.snapshot,
          state: 'complete',
          value: [{ path: 'fine.ts', kind: 'added', binary: false }, { path: 'odd.ts', kind: 'added', binary: false }],
        }),
      readDiff: (req) =>
        Promise.resolve(
          req.path === 'fine.ts'
            ? { snapshot: req.snapshot, state: 'complete', value: { path: 'fine.ts', patch: '@@ -0,0 +1 @@\n+x', positions: [] } }
            : { snapshot: req.snapshot, ...answer },
        ),
    });
    const diff = await readReviewedDiff(source, SNAPSHOT);
    expect(diff.state).toBe('unavailable');
    if (diff.state === 'unavailable') {
      expect(diff.reason).toContain('odd.ts');
      expect(diff.reason).toContain(answer.reason);
    }
  });

  it('is unavailable when the manifest cannot be read', async () => {
    const source = fakeInvestigationSource({
      listChangedFiles: (req) => Promise.resolve({ snapshot: req.snapshot, state: 'unavailable', reason: 'The store is gone.' }),
    });
    expect(await readReviewedDiff(source, SNAPSHOT)).toEqual({ state: 'unavailable', reason: expect.stringContaining('The store is gone.') });
  });

  it('uses the source the host supplies for a pod whose change is in no repository, with that pod’s own base, and probes no git', async () => {
    const source = fakeInvestigationSource({
      listChangedFiles: (req) => Promise.resolve({ snapshot: req.snapshot, state: 'complete', value: [{ path: 'demo.ts', kind: 'added', binary: false }] }),
      readDiff: (req) =>
        Promise.resolve({ snapshot: req.snapshot, state: 'complete', value: { path: 'demo.ts', patch: '@@ -0,0 +1 @@\n+demo', positions: [] } }),
    });
    const probeGit = vi.fn(() => Promise.reject(new Error('git must not be probed')));
    const reader = createReviewedDiffReader({ suppliedSource: ({ providerId }) => (providerId === 'sample' ? source : undefined), probeGit });
    const connection = {} as Connection;
    const handle = await reader({ ...request(connection, 'demo-head'), providerId: 'sample', suppliedBaseSha: 'demo-base' });
    const diff = ready(handle.diff);
    expect(diff.baseSha).toBe('demo-base');
    expect(diff.files.map((file) => file.newPath)).toEqual(['demo.ts']);
    expect(probeGit).not.toHaveBeenCalled();
  });

  it('reads the real demo pod’s sample change through the real supplied source, at the sample’s own head and base', async () => {
    // The sample change's own pair, as `providers/fixture/demoInvestigationSource.test.ts` pins it
    // (a test may not import a concrete provider; only the registry may).
    const sample = { repoId: '9101', number: '2841', baseSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678', headSha: '4f19c2a7b1d3e9f0c5a8b2d4e6f7a9c1b3d5e7f9' };
    const diff = { ref: { repoId: sample.repoId, number: sample.number }, baseSha: sample.baseSha, headSha: sample.headSha };
    const probeGit = vi.fn(() => Promise.reject(new Error('git must not be probed')));
    const reader = createReviewedDiffReader({
      suppliedSource: ({ providerId }) => (providerId === SAMPLE_DATA_PROVIDER_ID ? createDemoInvestigationSource() : undefined),
      probeGit,
    });
    const handle = await reader({
      ref: diff.ref,
      headSha: diff.headSha,
      connection: {} as Connection,
      providerId: SAMPLE_DATA_PROVIDER_ID,
      instanceUrl: 'https://sample.invalid',
      attemptId: 'display-demo',
      suppliedBaseSha: diff.baseSha,
    });
    const reviewed = ready(handle.diff);
    expect(reviewed.baseSha).toBe(diff.baseSha);
    // What a demo run reads is the sample source's own change for this head, which is
    // not the same file list as the connection's forge-shaped sample diff — so the
    // screen is checked against the source, the thing a demo review actually read.
    const source = createDemoInvestigationSource();
    const listed = await source.listChangedFiles({ snapshot: { repoId: diff.ref.repoId, baseSha: diff.baseSha, headSha: diff.headSha } });
    const paths = (investigationResultValue(listed) ?? []).map((entry) => entry.path);
    expect(paths.length).toBeGreaterThan(0);
    expect(reviewed.files.map((file) => file.newPath)).toEqual(paths);
    expect(reviewed.files.some((file) => file.diff.includes('@@'))).toBe(true);
    expect(probeGit).not.toHaveBeenCalled();
  });

  it('is unavailable, with git’s own reason, when git is missing, and never reaches for the forge', async () => {
    const connection = forge('http://127.0.0.1:1/none.git');
    const reader = createReviewedDiffReader({
      objectCache: () => ({}) as ObjectCache,
      probeGit: () => Promise.resolve({ state: 'unsupported', reason: 'Git is not installed on this computer.' }),
    });
    const handle = await reader(request(connection.connection, 'a'.repeat(40)));
    expect(handle.diff).toEqual({ state: 'unavailable', reason: expect.stringContaining('Git is not installed on this computer.') });
    expect(connection.diffCalls()).toBe(0);
  });
});
