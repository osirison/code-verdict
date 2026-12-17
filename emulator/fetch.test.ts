import { afterEach, describe, expect, it, vi } from 'vitest';
import { GitLabEmulator } from './engine';
import { emulatorFetch } from './fetch';

const URL = 'https://gitlab.emulator.local/api/v4/version';
const INIT = { headers: { authorization: 'Bearer glpat-emulator' } };

afterEach(() => vi.useRealTimers());

describe('emulatorFetch latency', () => {
  it('adds no wait and no timer at the default 0', async () => {
    vi.useFakeTimers();
    const fetch = emulatorFetch(new GitLabEmulator({ seed: 1 }));
    const response = await fetch(URL, INIT);
    expect(response.status).toBeLessThan(500);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('holds the response for exactly latencyMs', async () => {
    vi.useFakeTimers();
    const fetch = emulatorFetch(new GitLabEmulator({ seed: 1 }), { latencyMs: 300 });
    let settled = false;
    const pending = fetch(URL, INIT).then((response) => {
      settled = true;
      return response;
    });
    await vi.advanceTimersByTimeAsync(299);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);
    expect((await pending).status).toBeLessThan(500);
  });

  it('rejects a negative or non-numeric latency', () => {
    const emulator = new GitLabEmulator({ seed: 1 });
    expect(() => emulatorFetch(emulator, { latencyMs: -1 })).toThrow(RangeError);
    expect(() => emulatorFetch(emulator, { latencyMs: Number.NaN })).toThrow(RangeError);
  });
});
