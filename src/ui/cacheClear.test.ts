/**
 * Clearing the local cache from Settings: the confirm, the wording, and
 * the size shown afterwards.
 *
 * The host module is driven with a mocked `vscode` (only the modal) and a
 * wrapped `clearObjectCache`, so what is asserted here is the contract with the
 * person: nothing is removed unless the modal answered with exactly the button.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ObjectCacheClearOutcome } from '../localgit/objectCache';

const ui = vi.hoisted(() => ({
  warn: vi.fn(),
  clear: vi.fn(),
}));

vi.mock('vscode', () => ({
  window: { showWarningMessage: ui.warn },
}));

vi.mock('../localgit/objectCache', () => ({
  clearObjectCache: ui.clear,
}));

import { CLEAR_BUTTON, CLEAR_CACHE_TITLE, CLEARING_TEXT, clearCacheAfterConfirm, describeClearOutcome, formatSize } from './cacheClear';

const POLICY = {} as never;
const CACHE = { root: '/some/object-cache', policy: POLICY };

function outcome(overrides: Partial<ObjectCacheClearOutcome> = {}): ObjectCacheClearOutcome {
  return { removed: 0, inUse: 0, failed: 0, leftAlone: 0, bytesFreed: 0, ...overrides };
}

beforeEach(() => {
  ui.warn.mockReset();
  ui.clear.mockReset();
  ui.clear.mockResolvedValue(outcome());
});

describe('the confirm', () => {
  it('asks in a modal, with the exact button, before anything is cleared', async () => {
    ui.warn.mockResolvedValue(undefined);
    await clearCacheAfterConfirm(() => CACHE, () => undefined);
    expect(ui.warn).toHaveBeenCalledTimes(1);
    const [title, options, ...buttons] = ui.warn.mock.calls[0] as [string, { modal: boolean; detail: string }, ...string[]];
    expect(title).toBe(CLEAR_CACHE_TITLE);
    expect(options.modal).toBe(true);
    expect(options.detail).toContain('settings, pods and sign-in are kept');
    expect(buttons).toEqual([CLEAR_BUTTON]);
  });

  it.each([undefined, 'Cancel', 'clear cache', ''])('removes nothing when the modal answers %j', async (answer) => {
    ui.warn.mockResolvedValue(answer);
    const onClearing = vi.fn();
    const getCache = vi.fn(() => CACHE);
    const result = await clearCacheAfterConfirm(getCache, onClearing);
    expect(result).toEqual({ confirmed: false });
    expect(getCache).not.toHaveBeenCalled();
    expect(ui.clear).not.toHaveBeenCalled();
    expect(onClearing).not.toHaveBeenCalled();
  });

  it('clears the cache it was given, after saying so, when the answer is exactly the button', async () => {
    ui.warn.mockResolvedValue(CLEAR_BUTTON);
    ui.clear.mockResolvedValue(outcome({ removed: 3, bytesFreed: 1536 }));
    const order: string[] = [];
    ui.clear.mockImplementation(() => {
      order.push('clear');
      return Promise.resolve(outcome({ removed: 3, bytesFreed: 1536 }));
    });
    const result = await clearCacheAfterConfirm(() => CACHE, () => order.push('clearing'));
    expect(order).toEqual(['clearing', 'clear']);
    expect(ui.clear).toHaveBeenCalledWith(CACHE.root, CACHE.policy);
    expect(result).toEqual({ confirmed: true, line: 'Freed about 1.5 KB. Removed 3 repositories.' });
  });

  it('ignores a second clear while the first one is still asking or working, and allows one afterwards', async () => {
    let answer: (value: string | undefined) => void = () => undefined;
    ui.warn.mockImplementationOnce(
      () =>
        new Promise<string | undefined>((resolve) => {
          answer = resolve;
        }),
    );
    const first = clearCacheAfterConfirm(() => CACHE, () => undefined);

    // Released in finally: a failed assertion must not leave the guard held for the tests after it.
    try {
      const second = await clearCacheAfterConfirm(() => CACHE, () => undefined);
      expect(second).toEqual({ confirmed: false });
      expect(ui.warn).toHaveBeenCalledTimes(1);
    } finally {
      answer(undefined);
    }
    expect(await first).toEqual({ confirmed: false });

    ui.warn.mockResolvedValue(undefined);
    await clearCacheAfterConfirm(() => CACHE, () => undefined);
    expect(ui.warn).toHaveBeenCalledTimes(2);
  });

  it('frees the guard when the clear throws', async () => {
    ui.warn.mockResolvedValue(CLEAR_BUTTON);
    ui.clear.mockRejectedValueOnce(new Error('disk'));
    await expect(clearCacheAfterConfirm(() => CACHE, () => undefined)).rejects.toThrow('disk');
    ui.warn.mockResolvedValue(undefined);
    await clearCacheAfterConfirm(() => CACHE, () => undefined);
    expect(ui.warn).toHaveBeenCalledTimes(2);
  });

  it('says what it is doing with the single ellipsis character', () => {
    expect(CLEARING_TEXT).toBe('Clearing the cache…');
  });
});

describe('what it says afterwards', () => {
  it('reports the space freed and the repositories removed, singular and plural', () => {
    expect(describeClearOutcome(outcome({ removed: 1, bytesFreed: 2048 }))).toBe('Freed about 2.0 KB. Removed 1 repository.');
    expect(describeClearOutcome(outcome({ removed: 3, bytesFreed: 1.2 * 1024 * 1024 * 1024 }))).toBe('Freed about 1.2 GB. Removed 3 repositories.');
  });

  it('counts what an open or running review kept, singular for one and plural for more', () => {
    expect(describeClearOutcome(outcome({ removed: 2, inUse: 1, bytesFreed: 1024 }))).toBe(
      'Freed about 1.0 KB. Removed 2 repositories. Kept 1 repository that a review is using.',
    );
    expect(describeClearOutcome(outcome({ inUse: 2 }))).toBe('Nothing was removed. Kept 2 repositories that reviews are using.');
    expect(describeClearOutcome(outcome({ inUse: 7 }))).toBe('Nothing was removed. Kept 7 repositories that reviews are using.');
  });

  it('reports a failed delete and a folder it could not identify only when there is one', () => {
    expect(describeClearOutcome(outcome({ failed: 1 }))).toBe('Nothing was removed. Could not remove 1 repository.');
    expect(describeClearOutcome(outcome({ failed: 2 }))).toBe('Nothing was removed. Could not remove 2 repositories.');
    expect(describeClearOutcome(outcome({ leftAlone: 1 }))).toBe('Nothing was removed. Left 1 folder it could not identify.');
    expect(describeClearOutcome(outcome({ leftAlone: 2 }))).toBe('Nothing was removed. Left 2 folders it could not identify.');
    expect(describeClearOutcome(outcome({ removed: 1, bytesFreed: 10, leftAlone: 1 }))).toBe(
      'Freed about 10 bytes. Removed 1 repository. Left 1 folder it could not identify.',
    );
  });

  it('says plainly when there was nothing to clear', () => {
    expect(describeClearOutcome(outcome())).toBe('The cache was already empty.');
  });

  it('says when it refused because the cache folder is a link, or could not be read', () => {
    expect(describeClearOutcome(outcome({ refused: 'rootIsLink' }))).toBe('The cache folder is a link to another place, so nothing was removed.');
    expect(describeClearOutcome(outcome({ refused: 'unreadable' }))).toBe('The cache folder could not be read, so nothing was removed.');
  });
});

describe('formatSize', () => {
  it('counts in 1024s with one decimal from KB up', () => {
    expect(formatSize(0)).toBe('0 bytes');
    expect(formatSize(1)).toBe('1 byte');
    expect(formatSize(1023)).toBe('1023 bytes');
    expect(formatSize(1024)).toBe('1.0 KB');
    expect(formatSize(1536)).toBe('1.5 KB');
    expect(formatSize(5 * 1024 * 1024)).toBe('5.0 MB');
    expect(formatSize(2 * 1024 * 1024 * 1024)).toBe('2.0 GB');
  });

  it('never shows 1024.0 of a unit', () => {
    expect(formatSize(1024 * 1024 - 1)).toBe('1.0 MB');
  });

  it('keeps GB as the largest unit and survives nonsense', () => {
    expect(formatSize(3 * 1024 ** 4)).toBe('3072.0 GB');
    expect(formatSize(-5)).toBe('0 bytes');
    expect(formatSize(Number.NaN)).toBe('0 bytes');
  });
});
