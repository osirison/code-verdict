/**
 * What a review screen holds for the diff of the revision that was reviewed
 * (issue #70): one read, keyed by what it is a read of, with the store lease it
 * took, given back whenever the key changes, the screen is navigated away from
 * or the panel is closed. While the holder holds a read, the handle renews that
 * lease on its own timer (see `createReviewedDiffReader`), so a screen left open
 * past the lease's stale time keeps its repository; `release` stops the timer
 * together with the lease, and the extension's own shutdown does the same for
 * every handle still open.
 *
 * Both review panels use it — one holder for the single change request, one per
 * member for a changeset — so the rules live once:
 *
 * - **Keyed on the thing read.** The same key is a no-op, which is why a
 *   verdict (every verdict replaces `this.review` and keeps its head) never
 *   reads again, and a new head (Re-anchor, a finished run) does.
 * - **A late result is dropped, and its lease is given back.** Navigating to
 *   another change request releases the holder, which invalidates anything in
 *   flight; the dropped result's handle is released on arrival rather than
 *   leaked.
 * - **`undefined` view means "ask the forge", and nothing else does.** A holder
 *   with a read in flight is `loading`; one that could not read is
 *   `unavailable`. Neither ever turns into the forge's diff.
 */
import type { ReviewedDiffHandle } from '../app/reviewedDiff';
import type { FileDiff } from '../platform/types';

export type ReviewedDiffView =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly files: readonly FileDiff[] }
  | { readonly status: 'unavailable'; readonly reason: string };

export class ReviewedDiffHolder {
  private key: string | undefined;
  private current: ReviewedDiffView | undefined;
  private handle: ReviewedDiffHandle | undefined;
  /** Bumped on every release, so a read started before it can tell it is no longer wanted. */
  private generation = 0;

  /** `onChange` runs when a read lands for the key still wanted, so the owner can repaint. */
  constructor(private readonly onChange: () => void) {}

  /** What is held for the current key, without asking for anything. */
  view(): ReviewedDiffView | undefined {
    return this.current;
  }

  /**
   * Make `key` the thing held. The same key as before answers from what is held
   * (loading, ready or unavailable); a different one gives the old lease back
   * and starts a read. `isCurrent` is the owner's own "is this still the target
   * on screen" check, evaluated again when the read lands.
   */
  request(key: string, isCurrent: () => boolean, read: () => Promise<ReviewedDiffHandle>): ReviewedDiffView {
    if (this.key === key && this.current) return this.current;
    this.release();
    this.key = key;
    const loading: ReviewedDiffView = { status: 'loading' };
    this.current = loading;
    const generation = this.generation;
    const wanted = (): boolean => generation === this.generation && isCurrent();
    void read().then(
      (handle) => {
        if (!wanted()) {
          handle.release();
          return;
        }
        this.handle = handle;
        this.current = handle.diff.state === 'ready'
          ? { status: 'ready', files: handle.diff.files }
          : { status: 'unavailable', reason: handle.diff.reason };
        this.onChange();
      },
      (error: unknown) => {
        if (!wanted()) return;
        this.current = { status: 'unavailable', reason: error instanceof Error ? error.message : String(error) };
        this.onChange();
      },
    );
    return loading;
  }

  /**
   * One file's text at `headSha`, from the read held now, or `undefined` while it
   * loads, when it could not be read, or when what is held is another head's
   * (the review moved on and the new read has not landed): never another
   * revision's text under this head's name.
   */
  async readHeadFile(headSha: string, path: string): Promise<string | undefined> {
    const handle = this.handle;
    if (!handle || handle.diff.state !== 'ready' || handle.diff.headSha !== headSha) return undefined;
    return handle.readHeadFile?.(path);
  }

  /** Give the lease back and forget the key; anything still in flight is dropped when it lands. */
  release(): void {
    this.generation += 1;
    this.handle?.release();
    this.handle = undefined;
    this.key = undefined;
    this.current = undefined;
  }
}
