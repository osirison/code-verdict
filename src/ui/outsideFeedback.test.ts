/**
 * Progress for clicks outside the panel (C68): the palette, key chords and the
 * status bar have no page to mark, so VS Code's own progress display answers.
 * Each test holds the work open and checks the progress is up before it ends and
 * gone after, also when the work fails.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const progress = vi.hoisted(() => ({
  calls: [] as Array<{ options: Record<string, unknown>; reports: unknown[] }>,
  open: 0,
  cancelled: false,
}));

vi.mock('vscode', () => ({
  ProgressLocation: { SourceControl: 1, Window: 10, Notification: 15 },
  window: {
    withProgress: vi.fn((options: Record<string, unknown>, task: (p: { report: (v: unknown) => void }, t: { isCancellationRequested: boolean }) => Promise<unknown>) => {
      const call = { options, reports: [] as unknown[] };
      progress.calls.push(call);
      progress.open += 1;
      return Promise.resolve(task({ report: (value) => { call.reports.push(value); } }, { isCancellationRequested: progress.cancelled }))
        .finally(() => { progress.open -= 1; });
    }),
  },
}));

beforeEach(() => {
  progress.calls = [];
  progress.open = 0;
  progress.cancelled = false;
});

afterEach(() => {
  vi.useRealTimers();
});

describe('lookUp: a cancellable notification while a platform lookup runs', () => {
  it('is up before the lookup lands and gone after, and hands the work its cancel token', async () => {
    const { lookUp } = await import('./outsideFeedback.js');
    let release!: (value: string) => void;
    let seenCancelled: boolean | undefined;

    const result = lookUp((token) => {
      seenCancelled = token.isCancellationRequested;
      return new Promise<string>((resolve) => { release = resolve; });
    });

    expect(progress.open).toBe(1);
    expect(progress.calls[0]?.options).toEqual({ location: 15, title: 'Verdict: Looking up…', cancellable: true });
    expect(seenCancelled).toBe(false);

    release('found');
    await expect(result).resolves.toBe('found');
    expect(progress.open).toBe(0);
  });

  it('ends when the lookup fails, and the failure still reaches the caller', async () => {
    const { lookUp } = await import('./outsideFeedback.js');

    await expect(lookUp(() => Promise.reject(new Error('The platform could not be reached')))).rejects.toThrow('The platform could not be reached');
    expect(progress.open).toBe(0);
  });
});

describe('withNotification: a notification for setup work that is not cancellable', () => {
  it('is up while the work runs and gone after, even when it fails', async () => {
    const { withNotification } = await import('./outsideFeedback.js');
    let release!: () => void;

    const result = withNotification('Verdict: Setting up…', () => new Promise<void>((resolve) => { release = resolve; }));
    expect(progress.open).toBe(1);
    expect(progress.calls[0]?.options).toEqual({ location: 15, title: 'Verdict: Setting up…', cancellable: false });
    release();
    await result;
    expect(progress.open).toBe(0);

    await expect(withNotification('Verdict: Setting up…', () => Promise.reject(new Error('refused')))).rejects.toThrow('refused');
    expect(progress.open).toBe(0);
  });
});
