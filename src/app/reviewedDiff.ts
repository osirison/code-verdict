/**
 * The diff of the revision a review actually read, taken from local git
 * (issue #70).
 *
 * A review pins a head. Everything it found is a statement about that revision,
 * so the diff a screen draws under those findings has to be that revision's, not
 * whatever the forge says the branch is now: after a push the forge's answer is
 * a different change, and after a force-push it is one the reviewed commits are
 * not even part of. On GitHub it is also incomplete — the files list drops the
 * patch of a large file and leaves an empty diff in its place (`#66`: 32 of 207
 * files), which the screen then draws as a file with nothing in it.
 *
 * So the screens read the pair `(base, reviewedHead)` through the same source
 * selection a run uses (`investigationSourceSelection.ts`), which obtains the
 * objects, computes the merge base, and hands back a local source. That is the
 * only place a display reads from. **There is no fallback to the forge's diff**,
 * not on a failed fetch, not on a missing store, not for a file: a fallback is
 * the bug this exists to remove, and a screen that cannot say which revision it
 * is drawing is better off saying so (`unavailable`, with a reason).
 *
 * **The base is recomputed, not stored.** A review records its head
 * (`Review.headSha`) and nothing about what it was against, and a run's own
 * snapshot is deleted by retention. Acquisition computes `git merge-base` of the
 * head and the target branch's current tip, which is the base the run computed
 * unless the change request was retargeted since, or the target absorbed
 * commits from the branch (rare). The display is of the same head either way.
 *
 * **Everything is read once and held in memory** (every file, every page of its
 * patch), so a store that is evicted afterwards cannot blank a screen that
 * already drew, and the in-editor view, which reads file text from the store,
 * needs it for as long as the screen is open. So the lease stays with the screen
 * and is **renewed while the screen is open** (a timer of the handle, a sixth of
 * the lease's stale time apart, since a screen has no checkpoints as a run does),
 * and is given back when the panel closes, when it navigates away or reads
 * another head, and when the extension shuts down (`dispose`). A closed screen
 * never keeps a repository.
 *
 * What stays on the forge, on purpose: the staleness check and its moved marks,
 * Re-anchor's line moves, comment anchoring and submit (its refs are opaque and
 * its commentable lines are its own), the pre-run estimate, and the changeset
 * overview's stats. See docs/ARCHITECTURE.md.
 */
import type { Connection } from '../platform/provider';
import type { ChangedFileEntry, ChangeRequestRef, FileDiff, InvestigationSnapshotRef, InvestigationSource } from '../platform/types';
import type { GitSupport } from '../localgit/gitInvocation';
import type { ObjectCache } from '../localgit/objectAcquisition';
import { DEFAULT_LOCAL_GIT_POLICY } from '../localgit/localGitPolicy';
import { selectInvestigationSource } from './investigationSourceSelection';

export type ReviewedDiff =
  | { readonly state: 'ready'; readonly baseSha: string; readonly headSha: string; readonly files: readonly FileDiff[] }
  | { readonly state: 'unavailable'; readonly reason: string };

export interface ReviewedDiffRequest {
  readonly ref: ChangeRequestRef;
  /** The head the review read — `Review.headSha`, or this member's part of a changeset's composite. */
  readonly headSha: string;
  readonly connection: Connection;
  readonly providerId: string;
  readonly instanceUrl: string;
  /** Whose lease holds the object store while this screen is up. Not a run: a run's own lease is separate. */
  readonly attemptId: string;
  /**
   * The base the sample data declares, for the one pod whose change exists in no
   * repository (the host supplies that pod's source). Unused for every other
   * pod: their base is computed from the objects.
   */
  readonly suppliedBaseSha?: string;
}

export interface ReviewedDiffHandle {
  readonly diff: ReviewedDiff;
  /** Stops renewing the store lease and gives it back. Safe to call more than once; a handle that holds no lease does nothing. */
  release(): void;
  /**
   * One file's whole text at the reviewed head, read from the same held source
   * while the lease is. `undefined` for a file the head does not have, one that
   * is not text, a source that cannot answer, and any time after `release`:
   * never the workspace's copy and never the forge's. Absent on a handle that
   * holds no source.
   */
  readHeadFile?(path: string): Promise<string | undefined>;
}

/** What a panel is handed: one read of one reviewed revision. Never throws. */
export type ReviewedDiffReader = (request: ReviewedDiffRequest) => Promise<ReviewedDiffHandle>;

export interface ReviewedDiffHost {
  /** Where objects are cached. A getter, so the cache is built on first use rather than at activation. */
  readonly objectCache?: () => ObjectCache | undefined;
  /** The source a pod supplies instead of a repository (the demo pod). Absent for every other pod. */
  readonly suppliedSource?: (pod: { readonly providerId: string }) => InvestigationSource | undefined;
  /** Test seam. Production passes none. */
  readonly probeGit?: () => Promise<GitSupport>;
}

/** Bounds on a source that never ends, and on how many patch reads run at once. */
const MAX_PAGES = 10_000;
const READ_CONCURRENCY = 6;

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function unavailable(reason: string): ReviewedDiff {
  return { state: 'unavailable', reason };
}

function because(reason: string | undefined): string {
  return reason ? ` ${reason}` : '';
}

type Read<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: string };

async function listEntries(source: InvestigationSource, snapshot: InvestigationSnapshotRef): Promise<Read<ChangedFileEntry[]>> {
  const entries: ChangedFileEntry[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await source.listChangedFiles(cursor === undefined ? { snapshot } : { snapshot, cursor });
    if (result.state === 'complete') return { ok: true, value: [...entries, ...result.value] };
    if (result.state !== 'paginated') {
      const reason = 'reason' in result ? result.reason : undefined;
      return { ok: false, reason: `The list of changed files could not be read (${result.state}).${because(reason)}` };
    }
    entries.push(...result.value);
    cursor = result.cursor;
  }
  return { ok: false, reason: 'The list of changed files never ended.' };
}

/** One file's whole patch: its pages rejoined with the newline the source split them on. */
async function readPatch(source: InvestigationSource, snapshot: InvestigationSnapshotRef, entry: ChangedFileEntry): Promise<Read<string>> {
  const pages: string[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await source.readDiff(cursor === undefined ? { snapshot, path: entry.path } : { snapshot, path: entry.path, cursor });
    switch (result.state) {
      case 'complete':
        return { ok: true, value: [...pages, result.value.patch].join('\n') };
      case 'paginated':
        pages.push(result.value.patch);
        cursor = result.cursor;
        break;
      // A file that is part of the change and has no hunks to draw: binary by
      // git's own test, or one whose name this host will not pass to git. It
      // stays a file of the change, as the forge's own list has it.
      case 'binary':
      case 'contentDeclined':
        return { ok: true, value: '' };
      default: {
        const reason = 'reason' in result ? result.reason : undefined;
        return { ok: false, reason: `${entry.path} could not be read (${result.state}).${because(reason)}` };
      }
    }
  }
  return { ok: false, reason: `${entry.path} never ended.` };
}

function fileDiff(entry: ChangedFileEntry, diff: string): FileDiff {
  return {
    oldPath: entry.oldPath ?? entry.path,
    newPath: entry.path,
    diff,
    ...(entry.kind === 'added' ? { isNew: true } : {}),
    ...(entry.kind === 'deleted' ? { isDeleted: true } : {}),
    ...(entry.kind === 'renamed' ? { isRenamed: true } : {}),
  };
}

/**
 * Every changed file of the pinned pair with its whole patch, or `unavailable`
 * naming the first thing that could not be read. All or nothing: a screen that
 * dropped one file would be showing a smaller change than the one reviewed, and
 * says nothing about it.
 */
export async function readReviewedDiff(source: InvestigationSource, snapshot: InvestigationSnapshotRef): Promise<ReviewedDiff> {
  const listed = await listEntries(source, snapshot);
  if (!listed.ok) return unavailable(listed.reason);
  const entries = listed.value;
  const files: Array<FileDiff | undefined> = Array.from({ length: entries.length });
  let failure: string | undefined;
  let next = 0;
  const worker = async (): Promise<void> => {
    while (failure === undefined) {
      const index = next;
      next += 1;
      const entry = entries[index];
      if (entry === undefined) return;
      const patch = await readPatch(source, snapshot, entry);
      if (!patch.ok) {
        failure ??= patch.reason;
        return;
      }
      files[index] = fileDiff(entry, patch.value);
    }
  };
  await Promise.all(Array.from({ length: Math.min(READ_CONCURRENCY, entries.length) }, worker));
  if (failure !== undefined) return unavailable(failure);
  return { state: 'ready', baseSha: snapshot.baseSha, headSha: snapshot.headSha, files: files as FileDiff[] };
}

/**
 * One file's whole text at the head of the pinned pair, or `undefined` when the
 * source does not give all of it as text. The source serves a file in line
 * pages; each page ends where the next starts, and the pages are rejoined with
 * the newline the source split them on, so the text is the file's own.
 */
export async function readHeadFileText(source: InvestigationSource, snapshot: InvestigationSnapshotRef, path: string): Promise<string | undefined> {
  const pages: string[] = [];
  let startLine = 1;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await source.readFile({ snapshot, revision: 'head', path, startLine, endLine: Number.MAX_SAFE_INTEGER });
    if (result.state === 'complete') return [...pages, result.value.text].join('\n');
    if (result.state !== 'truncated' || result.value.endLine < startLine) return undefined;
    pages.push(result.value.text);
    startLine = result.value.endLine + 1;
  }
  return undefined;
}

function settled(
  diff: ReviewedDiff,
  release: () => void = () => undefined,
  readHeadFile?: (path: string) => Promise<string | undefined>,
): ReviewedDiffHandle {
  let released = false;
  return {
    diff,
    release: () => {
      if (released) return;
      released = true;
      release();
    },
    ...(readHeadFile
      ? {
          readHeadFile: async (path: string): Promise<string | undefined> => {
            if (released) return undefined;
            try {
              const text = await readHeadFile(path);
              // The lease may have been given back while the read was in flight.
              return released ? undefined : text;
            } catch {
              return undefined;
            }
          },
        }
      : {}),
  };
}

/** A lease is renewed this many times within the time after which it counts as stale. */
const RENEWALS_PER_STALE_TIME = 6;

/**
 * How often an open screen renews its lease: a sixth of the stale time (five
 * minutes on the default of thirty), so several renewals, or a long pause of
 * the process, fit inside one stale time before the lease could look dead.
 */
export function leaseRenewalIntervalMs(leaseStaleMs: number): number {
  return Math.max(1_000, Math.floor(leaseStaleMs / RENEWALS_PER_STALE_TIME));
}

/** The reader the panels are handed, and the way to give back every hold it still has. */
export type ReviewedDiffReaderHandle = ReviewedDiffReader & {
  /** Releases every handle still open and stops handing out holds. Called when the extension shuts down. */
  dispose(): void;
};

/**
 * The reader the panels are handed. It selects the source the way a run does —
 * so a display and a run agree about which objects a head is — reads the diff
 * whole, and keeps the store lease while the screen is open: renewed on a timer
 * (the screen has no checkpoints to renew it with, as a run does), and given
 * back when the panel gives the handle back or when `dispose` runs at shutdown.
 * The timer lives and dies with the handle, so no release path can leave one.
 */
export function createReviewedDiffReader(host: ReviewedDiffHost): ReviewedDiffReaderHandle {
  const open = new Set<ReviewedDiffHandle>();
  let disposed = false;
  const read: ReviewedDiffReader = async (request) => {
    const { ref, headSha } = request;
    try {
      const supplied = host.suppliedSource?.({ providerId: request.providerId });
      if (supplied && request.suppliedBaseSha === undefined) {
        return settled(unavailable('This change request states no base revision to read the sample change against.'));
      }
      const objectCache = supplied ? undefined : host.objectCache?.();
      const selection = await selectInvestigationSource({
        member: { memberId: `${ref.repoId}!${ref.number}`, providerId: request.providerId, instanceUrl: request.instanceUrl, ref, headSha },
        connection: request.connection,
        attemptId: request.attemptId,
        ...(objectCache ? { objectCache } : {}),
        ...(supplied ? { suppliedSource: { source: supplied, baseSha: request.suppliedBaseSha as string } } : {}),
        ...(host.probeGit ? { probeGit: host.probeGit } : {}),
      });
      if (selection.outcome === 'unservable') return settled(unavailable(selection.reason));
      let renewal: ReturnType<typeof setInterval> | undefined;
      const release = (): void => {
        if (renewal !== undefined) clearInterval(renewal);
        renewal = undefined;
        selection.lease?.release();
      };
      try {
        const snapshot = { repoId: ref.repoId, baseSha: selection.baseSha, headSha };
        const diff = await readReviewedDiff(selection.source, snapshot);
        // A lease on a diff that could not be read protects nothing: give it back now.
        if (diff.state !== 'ready') {
          release();
          return settled(diff);
        }
        // Shut down while this read was in flight: nobody is left to give the hold back.
        if (disposed) {
          release();
          return settled(unavailable('The extension is shutting down.'));
        }
        const lease = selection.lease;
        if (lease) {
          renewal = setInterval(() => lease.refresh(), leaseRenewalIntervalMs(objectCache?.policy.leaseStaleMs ?? DEFAULT_LOCAL_GIT_POLICY.leaseStaleMs));
          // A timer must never be what keeps the host process alive.
          (renewal as { unref?: () => void }).unref?.();
        }
        const handle: ReviewedDiffHandle = settled(
          diff,
          () => {
            open.delete(handle);
            release();
          },
          (path) => readHeadFileText(selection.source, snapshot, path),
        );
        open.add(handle);
        return handle;
      } catch (error) {
        release();
        return settled(unavailable(describe(error)));
      }
    } catch (error) {
      return settled(unavailable(describe(error)));
    }
  };
  return Object.assign(read, {
    dispose: (): void => {
      disposed = true;
      for (const handle of [...open]) handle.release();
      open.clear();
    },
  });
}
