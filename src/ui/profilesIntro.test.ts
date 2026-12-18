/**
 * C74: the one-time notice for people who already changed review limits before profiles existed. It is
 * shown at most once, only when there is something to say, and it never writes a setting.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { KeyValueStore } from '../app/storage';

const cfg = vi.hoisted(() => ({
  global: new Map<string, unknown>(),
  workspace: new Map<string, unknown>(),
  update: vi.fn(),
  failInspect: false,
}));

vi.mock('vscode', () => ({
  workspace: {
    getConfiguration: () => ({
      inspect: (key: string) => {
        if (cfg.failInspect) throw new Error('settings are unavailable');
        return { globalValue: cfg.global.get(key), workspaceValue: cfg.workspace.get(key) };
      },
      update: cfg.update,
    }),
  },
}));

import { PROFILES_INTRODUCED_KEY, announceProfilesOnce } from './profilesIntro';

function memento(initial: Record<string, unknown> = {}): KeyValueStore & { writes: Array<[string, unknown]> } {
  const data = new Map(Object.entries(initial));
  const writes: Array<[string, unknown]> = [];
  return {
    writes,
    get: <T>(key: string) => data.get(key) as T | undefined,
    update: (key: string, value: unknown) => {
      writes.push([key, value]);
      data.set(key, value);
      return Promise.resolve();
    },
  };
}

function sinks(answer: string | undefined = undefined) {
  return {
    notify: vi.fn((_message: string, ..._actions: string[]) => Promise.resolve(answer)),
    openSettings: vi.fn(),
  };
}

beforeEach(() => {
  cfg.global.clear();
  cfg.workspace.clear();
  cfg.update.mockReset();
  cfg.failInspect = false;
});

describe('the profiles first-run notice', () => {
  it('is shown once to someone who changed a review limit, and says their changes are kept on top of Standard', async () => {
    cfg.global.set('harness.maxModelTurnsPerAttempt', 40);
    const state = memento();
    const out = sinks();
    await announceProfilesOnce(state, out);

    expect(out.notify).toHaveBeenCalledTimes(1);
    const [message, ...actions] = out.notify.mock.calls[0]!;
    expect(message).toContain('kept as your own changes on top of Standard');
    expect(actions).toEqual(['Open Settings']);
    expect(state.get(PROFILES_INTRODUCED_KEY)).toBe(true);
  });

  it('counts a workspace value as well as a user value', async () => {
    cfg.workspace.set('harness.requireInspectionMinRisk', 'low');
    const out = sinks();
    await announceProfilesOnce(memento(), out);
    expect(out.notify).toHaveBeenCalledTimes(1);
  });

  it('is not shown when none of the seven keys is set, and the marker is set so it never comes later', async () => {
    cfg.global.set('harness.maxPromptKilobytesPerTurn', 100);
    cfg.global.set('notifications.quietMode', true);
    const state = memento();
    const out = sinks();
    await announceProfilesOnce(state, out);

    expect(out.notify).not.toHaveBeenCalled();
    expect(state.get(PROFILES_INTRODUCED_KEY)).toBe(true);

    cfg.global.set('harness.maxModelTurnsPerAttempt', 40);
    await announceProfilesOnce(state, out);
    expect(out.notify).not.toHaveBeenCalled();
  });

  it('is shown at most once across activations', async () => {
    cfg.global.set('harness.maxModelTurnsPerAttempt', 40);
    const state = memento();
    const out = sinks();
    await announceProfilesOnce(state, out);
    await announceProfilesOnce(state, out);
    await announceProfilesOnce(state, out);
    expect(out.notify).toHaveBeenCalledTimes(1);
    expect(state.writes).toEqual([[PROFILES_INTRODUCED_KEY, true]]);
  });

  it('sets the marker when it shows the message, not when the person answers', async () => {
    cfg.global.set('harness.maxModelTurnsPerAttempt', 40);
    const state = memento();
    const out = { notify: vi.fn(() => new Promise<string | undefined>(() => undefined)), openSettings: vi.fn() };
    void announceProfilesOnce(state, out);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(out.notify).toHaveBeenCalledTimes(1);
    expect(state.get(PROFILES_INTRODUCED_KEY)).toBe(true);
  });

  it('Open Settings opens the screen, and any other answer does not', async () => {
    cfg.global.set('harness.maxModelTurnsPerAttempt', 40);
    const opened = sinks('Open Settings');
    await announceProfilesOnce(memento(), opened);
    expect(opened.openSettings).toHaveBeenCalledTimes(1);

    const dismissed = sinks(undefined);
    await announceProfilesOnce(memento(), dismissed);
    expect(dismissed.openSettings).not.toHaveBeenCalled();
  });

  it('writes no setting, in any of the cases', async () => {
    cfg.global.set('harness.maxModelTurnsPerAttempt', 40);
    await announceProfilesOnce(memento(), sinks('Open Settings'));
    await announceProfilesOnce(memento(), sinks());
    cfg.global.clear();
    await announceProfilesOnce(memento(), sinks());
    expect(cfg.update).not.toHaveBeenCalled();
  });

  it('leaves the marker unset when the settings cannot be read, so the next activation tries again', async () => {
    cfg.failInspect = true;
    const state = memento();
    const out = sinks();
    await expect(announceProfilesOnce(state, out)).resolves.toBeUndefined();
    expect(out.notify).not.toHaveBeenCalled();
    expect(state.writes).toEqual([]);
  });
});
