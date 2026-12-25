/**
 * The notifier's cadence: what it costs, when it stands down, and how often it
 * says so. The delivery paths (toasts, quick picks) are covered through the
 * notification engine's own tests; these are about the poll itself.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CRITERIA } from '../domain/criteria';
import type { Pod } from '../domain/types';
import { ScmError } from '../platform/errors';
import type { ScmProvider } from '../platform/provider';
import { clearProviders, registerProvider } from '../platform/registry';
import { GITHUB_VOCABULARY } from '../testing/specFixtures';
import { AppStore } from '../app/appStore';
import type { PodStore } from '../app/pods';
import type { ReviewHistory } from '../app/reviewHistory';
import type { SecretStore } from '../app/storage';
import { STALE_SNAPSHOT_MS } from '../app/notificationCenter';
import { pollIntervalMs } from '../app/pollSchedule';
import { NOTIFICATION_EVENTS } from '../domain/notifications';

const world = vi.hoisted(() => ({
  polls: 0,
  intents: [] as Array<string | undefined>,
  warnings: [] as string[],
  infos: [] as string[],
  failWith: undefined as unknown,
  focus: undefined as undefined | ((state: { focused: boolean }) => void),
  crs: [] as unknown[],
  settings: {} as Record<string, unknown>,
  /** What the next information pop-up resolves to (the button the person pressed). */
  pick: undefined as string | undefined,
  opened: [] as string[],
  openAnswer: true as boolean,
}));

vi.mock('vscode', () => ({
  window: {
    onDidChangeWindowState: (handler: (state: { focused: boolean }) => void) => {
      world.focus = handler;
      return { dispose: (): void => undefined };
    },
    showInformationMessage: (message: string) => {
      world.infos.push(message);
      return Promise.resolve(world.pick);
    },
    showWarningMessage: (message: string) => {
      world.warnings.push(message);
      return Promise.resolve(undefined);
    },
    showQuickPick: () => Promise.resolve(undefined),
  },
  workspace: {
    // Empty by default, so every test that does not set a key sees exactly
    // what the old fixed `(_key, fallback) => fallback` mock gave it.
    getConfiguration: () => ({
      get: (key: string, fallback: unknown) => (key in world.settings ? world.settings[key] : fallback),
    }),
  },
  env: {
    openExternal: (uri: string) => {
      world.opened.push(uri);
      return Promise.resolve(world.openAnswer);
    },
  },
  Uri: { parse: (value: string) => value },
  ViewColumn: { One: 1 },
  commands: { executeCommand: () => undefined },
}));

vi.mock('../app/connections', () => ({
  connectionForPod: (_pod: unknown, _secrets: unknown, opts?: { intent?: string }) => {
    world.intents.push(opts?.intent);
    return Promise.resolve({
      listOpenChangeRequests: () => {
        world.polls += 1;
        return world.failWith === undefined ? Promise.resolve(world.crs) : Promise.reject(world.failWith);
      },
      listWorkItems: () => Promise.resolve([]),
      listCiRuns: () => Promise.resolve([]),
      listThreads: () => Promise.resolve([]),
    });
  },
}));

const PROVIDER = {
  id: 'test',
  displayName: 'GitHub',
  vocabulary: GITHUB_VOCABULARY,
  authModesFor: () => ['token'],
  connect: () => {
    throw new Error('the connection is mocked');
  },
} as unknown as ScmProvider;

/** One open change request, optionally naming the pod owner a reviewer. */
function changeRequest(reviewers: string[]) {
  return {
    ref: { repoId: 'acme/repo-0', number: '7' },
    title: 'Add per-tenant rate limiting',
    state: 'open' as const,
    sourceBranch: 'feat/rate-limit',
    targetBranch: 'main',
    author: { username: 'author' },
    reviewers: reviewers.map((username) => ({ username })),
    webUrl: 'https://example.test/pr/7',
    updatedAt: '2026-08-20T09:00:00Z',
    headSha: 'aaaa',
  };
}

function pod(repoCount: number): Pod {
  return {
    id: 'pod-1',
    username: 'me',
    name: 'Platform',
    providerId: 'test',
    instanceUrl: 'https://example.test',
    sources: Array.from({ length: repoCount }, (_, i) => ({
      kind: 'repository' as const,
      repoId: `acme/repo-${i}`,
    })),
    criteria: DEFAULT_CRITERIA,
    agentId: 'demo',
  };
}

const rateLimited = (seconds?: number): ScmError =>
  new ScmError('rateLimited', 'API rate limit exceeded for user ID 1', { retryAfterSeconds: seconds });

let dispose: (() => void) | undefined;

async function notifierFor(repoCount = 1) {
  const { VerdictNotifier } = await import('./notifier.js');
  const onPollPaused = vi.fn();
  // The store bounds its entries to `list()` on every access (task 5.5).
  const podStore: { activePod: Pod; list: () => Pod[] } = {
    activePod: pod(repoCount),
    list: () => [podStore.activePod],
  };
  const reviewHistory = {
    list: () => [],
    submittedRefs: () => new Set<string>(),
  } as unknown as ReviewHistory;
  // A real store over the same mocked connection module (task 6.3): what the
  // poll spends at the platform is now what the store spends, so `world`
  // keeps counting the whole path, intent included.
  const appStore = new AppStore({
    podStore: podStore as unknown as PodStore,
    secrets: {} as unknown as SecretStore,
    reviewHistory,
    baseSeconds: () => 60,
  });
  const notifier = new VerdictNotifier({
    podStore: podStore as unknown as PodStore,
    appStore,
    secrets: {} as unknown as SecretStore,
    reviewHistory,
    onBadgeCount: () => undefined,
    onPollPaused,
    openReview: () => undefined,
    openPostedReviews: () => undefined,
  });
  dispose = () => notifier.dispose();
  return { notifier, onPollPaused, podStore };
}

describe('the poll that stands down', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    world.polls = 0;
    world.intents = [];
    world.warnings = [];
    world.infos = [];
    world.failWith = undefined;
    world.focus = undefined;
    world.crs = [];
    world.settings = {};
    clearProviders();
    registerProvider(PROVIDER);
  });

  afterEach(() => {
    dispose?.();
    dispose = undefined;
    vi.useRealTimers();
  });

  it('declares itself background so the provider can hold a reserve', async () => {
    const { notifier } = await notifierFor();
    notifier.start();
    await vi.advanceTimersByTimeAsync(0);
    // This poll runs on a schedule nobody asked for. It must not be what
    // spends the last requests before the user opens a review. The intent
    // now rides the store's revalidation (task 6.3a) — this asserts the
    // whole path, notifier → store → connection, still declares it;
    // appStore.test.ts pins the store's half against its own fake factory.
    expect(world.intents).toEqual(['background']);
  });

  it('skips polls while the window is exhausted, then resumes by itself', async () => {
    const { notifier, onPollPaused } = await notifierFor();
    world.failWith = rateLimited(300);

    notifier.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(world.polls).toBe(1);
    expect(onPollPaused).toHaveBeenCalledWith(
      expect.objectContaining({ platformName: 'GitHub', resumesAt: expect.any(Number) as number }),
    );

    // Five ordinary intervals pass. Polling into a shut window is what turns
    // one refusal into a refusal a minute for the rest of the window.
    await vi.advanceTimersByTimeAsync(299_000);
    expect(world.polls).toBe(1);

    world.failWith = undefined;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(world.polls).toBe(2);
    expect(onPollPaused).toHaveBeenLastCalledWith(undefined);
  });

  it('stands down for a minute when the platform named no reset', async () => {
    const { notifier } = await notifierFor();
    world.failWith = rateLimited(undefined);

    notifier.start();
    await vi.advanceTimersByTimeAsync(0);
    world.failWith = undefined;
    // A minute, because that is what a secondary limit sends when it sends
    // anything. Guessing an hour would silence a pod over a passing burst.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(world.polls).toBe(1);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(world.polls).toBe(2);
  });

  it('tells the user once per exhaustion, not once per refused poll', async () => {
    const { notifier } = await notifierFor();
    world.failWith = rateLimited(60);

    notifier.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(world.warnings).toHaveLength(1);
    expect(world.warnings[0]).toContain('GitHub');

    // The resume attempt is refused too. That is the same episode, and a
    // second toast for it is the nagging this exists to avoid.
    await vi.advanceTimersByTimeAsync(65_000);
    await vi.advanceTimersByTimeAsync(65_000);
    expect(world.polls).toBe(3);
    expect(world.warnings).toHaveLength(1);

    // Only a poll that succeeds ends the episode — and the next one is new.
    world.failWith = undefined;
    await vi.advanceTimersByTimeAsync(65_000);
    world.failWith = rateLimited(60);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(world.warnings).toHaveLength(2);
  });

  it('ignores a window focus that lands inside the pause', async () => {
    const { notifier } = await notifierFor();
    world.failWith = rateLimited(300);

    notifier.start();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(30_000);
    world.focus?.({ focused: true });
    await vi.advanceTimersByTimeAsync(0);

    // Focus is throttled at 15s, so this would have polled. The pause outranks
    // the throttle: an exhausted budget answers a focus poll exactly as it
    // answered the last one.
    expect(world.polls).toBe(1);
    expect(world.warnings).toHaveLength(1);
  });

  it('does not carry one pod\u2019s exhausted window over to another pod', async () => {
    const { notifier, podStore } = await notifierFor();
    world.failWith = rateLimited(3_000);

    notifier.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(world.polls).toBe(1);

    // Another pod is another host, or at least another token, and its budget
    // is its own. Inheriting this pause would silence it for the rest of an
    // hour it had nothing to do with.
    world.failWith = undefined;
    podStore.activePod = { ...pod(1), id: 'pod-2' };
    // Past the focus throttle, but nowhere near the paused pod's reset.
    await vi.advanceTimersByTimeAsync(20_000);
    world.focus?.({ focused: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(world.polls).toBe(2);
  });

  it('polls a large pod less often, because one poll of it costs more', async () => {
    const { notifier } = await notifierFor(20);
    notifier.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(world.polls).toBe(1);

    // 20 repositories cost 80 requests a poll; at 60s that is 4,800 an hour,
    // the whole authenticated budget spent on notifications.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(world.polls).toBe(1);
    await vi.advanceTimersByTimeAsync(180_000);
    expect(world.polls).toBe(2);
  });

  it('keeps the configured floor for a pod small enough to deserve it', async () => {
    const { notifier } = await notifierFor(1);
    notifier.start();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(world.polls).toBe(2);
  });
});

describe('the cadence has to stay inside the window the engine still diffs', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    world.polls = 0;
    world.intents = [];
    world.warnings = [];
    world.infos = [];
    world.failWith = undefined;
    world.focus = undefined;
    world.crs = [];
    world.settings = {};
    clearProviders();
    registerProvider(PROVIDER);
  });

  afterEach(() => {
    dispose?.();
    dispose = undefined;
    vi.useRealTimers();
  });

  /**
   * The engine re-baselines silently across a gap it reads as a pod waking up.
   * A pod big enough to earn an interval wider than that gap would therefore
   * poll forever and derive nothing — not fewer notifications, none, with
   * every poll still paid for. This is the test that keeps the two numbers
   * tied together; raise the cap or lower the window and it fails here.
   */
  it('still derives events for a pod whose earned interval exceeds the default stale window', async () => {
    const { notifier } = await notifierFor(60);
    const earned = pollIntervalMs({ repoCount: 60, submittedReviews: 0, baseSeconds: 60 });
    expect(earned).toBeGreaterThan(STALE_SNAPSHOT_MS);

    world.crs = [changeRequest([])];
    notifier.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(world.polls).toBe(1);

    // One earned interval later the pod owner is added as a reviewer.
    world.crs = [changeRequest(['me'])];
    await vi.advanceTimersByTimeAsync(earned);
    expect(world.polls).toBe(2);
    expect(world.infos.join(' ')).toContain('Review requested');
  });

  /**
   * The deliberate behaviour change of task 6.3, continuing what #50 started:
   * a focus poll that lands while the held data is younger than the pod's own
   * interval is served from the store and issues nothing. The 15s throttle
   * still gates how often the poll *runs* (pinned below with a cold store);
   * the freshness window now gates what a permitted poll *spends*.
   */
  it('a focus poll inside the freshness window issues no platform fetch', async () => {
    const { notifier } = await notifierFor(1);
    notifier.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(world.polls).toBe(1);

    await vi.advanceTimersByTimeAsync(15_000);
    world.focus?.({ focused: true });
    await vi.advanceTimersByTimeAsync(0);
    // The poll ran — the throttle allowed it — but the store served the
    // 15-second-old data instead of paying for it again.
    expect(world.polls).toBe(1);

    // The tick the focus poll re-armed lands one interval later, at 75s,
    // where the data is 75s old — past the window, so it fetches.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(world.polls).toBe(2);
  });

  /**
   * The freshness window and the scheduled interval are the same number, so
   * the comparison has to be strict (`now - fetchedAt < window`): served on
   * `<=`, the scheduled tick would find "fresh" data at every boundary and
   * the notifier would never fetch again.
   */
  it('the scheduled tick at exactly the interval boundary still fetches', async () => {
    const { notifier } = await notifierFor(1);
    notifier.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(world.polls).toBe(1);

    // The tick fires at exactly pollIntervalMs after the fetch that stamped
    // the entry — age === window, which must count as stale.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(world.polls).toBe(2);
  });

  /**
   * The engine diffs snapshot content against the previous snapshot, not
   * object identity, so a poll the store served from the held copy derives
   * nothing — same content — and must not disturb the baseline: the next
   * tick that carries a real change still surfaces exactly that change.
   */
  it('a poll served from held data derives no events and leaves the baseline intact', async () => {
    const { notifier } = await notifierFor(1);
    world.crs = [changeRequest([])];
    notifier.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(world.polls).toBe(1);

    await vi.advanceTimersByTimeAsync(15_000);
    world.focus?.({ focused: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(world.polls).toBe(1);
    expect(world.infos).toEqual([]);

    // One rescheduled tick later the pod owner was added as a reviewer.
    world.crs = [changeRequest(['me'])];
    await vi.advanceTimersByTimeAsync(60_000);
    expect(world.polls).toBe(2);
    expect(world.infos.join(' ')).toContain('Review requested');
  });

  it('a small pod keeps the 15s focus gap when there is anything to fetch', async () => {
    const { notifier } = await notifierFor(1);
    // Nothing gets held: every permitted poll reaches the platform, which is
    // what makes the 15s gap itself observable now that a healthy window
    // makes a permitted focus poll free.
    world.failWith = new Error('offline');
    notifier.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(world.polls).toBe(1);

    await vi.advanceTimersByTimeAsync(15_000);
    world.focus?.({ focused: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(world.polls).toBe(2);
  });

  /**
   * The focus path is the one the scheduled cadence does not bound. A flat 15s
   * gap against a 240s interval is 16 polls where the allowance budgeted one:
   * an hour of Alt-Tab on this pod issued ~19,000 requests against 1,200.
   * The store holds nothing here (the fetches fail), so each permitted poll
   * still reaches the platform and the gap stays observable.
   */
  it('scales the focus gap with the pod, so a focus flurry cannot outrun the allowance', async () => {
    const { notifier } = await notifierFor(20);
    world.failWith = new Error('offline');
    notifier.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(world.polls).toBe(1);

    // A quarter of the 240s this pod earned. Every focus before that is refused.
    for (let i = 0; i < 3; i += 1) {
      await vi.advanceTimersByTimeAsync(15_000);
      world.focus?.({ focused: true });
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(world.polls).toBe(1);

    await vi.advanceTimersByTimeAsync(15_000);
    world.focus?.({ focused: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(world.polls).toBe(2);
  });
});

/**
 * Task 14.7 (spec `review-run-activity`: "the notification distinguishes
 * complete, partial, failed, and cancelled outcomes"). `reviewReady` and
 * `runEnded` are local events — no poll involved — routed straight through
 * the notification engine under its ordinary `agentFinished` policy
 * (default `Interrupt`, delivered as a toast the mocked `vscode.window.
 * showInformationMessage` records into `world.infos`).
 */
describe('terminal notifications distinguish complete, partial, failed, cancelled and interrupted (task 14.7)', () => {
  beforeEach(() => {
    world.infos = [];
    world.warnings = [];
    clearProviders();
    registerProvider(PROVIDER);
  });

  afterEach(() => {
    dispose?.();
    dispose = undefined;
  });

  it('says "ready" for a complete result', async () => {
    const { notifier } = await notifierFor();
    notifier.reviewReady({ ref: { repoId: 'acme/repo-0', number: '7' }, refLabel: '!7', itemCount: 3, podId: 'pod-1', completeness: 'complete' });
    expect(world.infos).toEqual(['Review ready · 3 items on !7']);
  });

  it('never says "ready" for a partial result — a succeeded outcome can still be incomplete (D2)', async () => {
    const { notifier } = await notifierFor();
    notifier.reviewReady({ ref: { repoId: 'acme/repo-0', number: '7' }, refLabel: '!7', itemCount: 2, podId: 'pod-1', completeness: 'partial' });
    expect(world.infos).toEqual(['Partial results · 2 items on !7']);
    expect(world.infos[0]).not.toContain('ready');
  });

  it('reports a failed run, naming the findings kept as a partial when there were any', async () => {
    const { notifier } = await notifierFor();
    notifier.runEnded({ lifecycle: 'failed', completeness: 'partial', refLabel: '!7', ref: { repoId: 'acme/repo-0', number: '7' }, podId: 'pod-1', findingCount: 2 });
    expect(world.infos).toEqual(['Review failed · 2 findings kept as partial · !7']);
  });

  it('reports a failed run with nothing validated, naming no finding count', async () => {
    const { notifier } = await notifierFor();
    notifier.runEnded({ lifecycle: 'failed', completeness: 'none', refLabel: '!7', ref: { repoId: 'acme/repo-0', number: '7' }, podId: 'pod-1' });
    expect(world.infos).toEqual(['Review failed · !7']);
  });

  it('reports a cancelled run distinctly from a failed one, never as a timeout or a clean review', async () => {
    const { notifier } = await notifierFor();
    notifier.runEnded({ lifecycle: 'cancelled', completeness: 'none', refLabel: '!7', ref: { repoId: 'acme/repo-0', number: '7' }, podId: 'pod-1' });
    expect(world.infos).toEqual(['Review cancelled · !7']);
  });

  it('summarizes activation\'s interrupted sweep once, not one toast per target, and says nothing when nothing was interrupted', async () => {
    const { notifier } = await notifierFor();
    notifier.runsInterrupted(0);
    expect(world.infos).toEqual([]);
    notifier.runsInterrupted(3);
    expect(world.infos).toEqual(['3 reviews interrupted by the restart']);
  });
});

/**
 * The read path for `codeVerdict.notifications.*` — what a malformed value in
 * settings.json resolves to. Separate from the poll tests above because it
 * never starts a notifier: `normalizeNotificationPrefs` is pure and
 * `readNotificationPrefs` is one configuration read.
 */
describe('notification preference read path', () => {
  beforeEach(() => {
    world.settings = {};
  });

  it('resolves every event, quiet mode and the cadence to their declared defaults when nothing is configured', async () => {
    const { readNotificationPrefs } = await import('./notifier.js');
    expect(readNotificationPrefs()).toEqual({
      modes: Object.fromEntries(NOTIFICATION_EVENTS.map((event) => [event.key, event.defaultMode])),
      quietMode: false,
      digestCadence: 'End of day',
    });
  });

  it('passes a configured value through when it is one of the declared ones', async () => {
    const { readNotificationPrefs } = await import('./notifier.js');
    world.settings['notifications.events.agentFinished'] = 'Off';
    world.settings['notifications.quietMode'] = true;
    world.settings['notifications.digestCadence'] = 'Hourly';
    const prefs = readNotificationPrefs();
    expect(prefs.modes.agentFinished).toBe('Off');
    expect(prefs.quietMode).toBe(true);
    expect(prefs.digestCadence).toBe('Hourly');
  });

  // The sharp one. An unlisted mode used to reach `NotificationCenter.deliver`,
  // whose `switch` has a case per declared mode and no `default` — so the
  // notification fell off the end and was delivered nowhere. A typo therefore
  // read as `Off`, the quietest possible mode, when the reviewer had been
  // trying to configure the event at all. It must read as that event's own
  // default instead, which for `agentFinished` is the loudest one.
  it('reads an undeclared mode as that event\'s own default, never as the silent Off the old switch fell through to', async () => {
    const { readNotificationPrefs, normalizeNotificationPrefs } = await import('./notifier.js');
    world.settings['notifications.events.agentFinished'] = 'interrupt';
    expect(readNotificationPrefs().modes.agentFinished).toBe('Interrupt');
    for (const bad of ['Loud', '', 0, true, null, { mode: 'Off' }, ['Off']]) {
      expect(normalizeNotificationPrefs({ modes: { pipelineFailed: bad } }).modes.pipelineFailed, String(bad))
        .toBe('Digest');
    }
  });

  // Quiet mode was used truthily by `routeNotification`, so any non-empty
  // string switched quiet hours on and demoted every Interrupt to a badge —
  // the opposite of the shipped default, from a value that is not a boolean at
  // all. A falsy non-boolean has to land on the default too, not merely happen
  // to look like it: `false` and "fell back to false" must not be the same
  // code path by accident, which is why `'Off'` (truthy) is asserted here.
  it('reads a non-boolean quiet mode as off rather than letting a truthy string demote every interrupt', async () => {
    const { normalizeNotificationPrefs } = await import('./notifier.js');
    for (const bad of ['true', 'Off', 1, 0, null, {}, []]) {
      expect(normalizeNotificationPrefs({ quietMode: bad }, ).quietMode, String(bad)).toBe(false);
    }
  });

  // `nextDigestFlush` already treats an unrecognized cadence as End of day, so
  // the schedule was never wrong — the settings panel was: it marks its active
  // chip with `===`, so an unlisted value showed no cadence selected while one
  // was in force. Normalizing at the read is what makes the two agree.
  it('reads an undeclared cadence as End of day, the same one the flush schedule already used', async () => {
    const { normalizeNotificationPrefs } = await import('./notifier.js');
    for (const bad of ['hourly', 'Weekly', 17, null, {}]) {
      expect(normalizeNotificationPrefs({ digestCadence: bad }).digestCadence, String(bad)).toBe('End of day');
    }
  });

  // Per-field fallback, not all-or-nothing: one bad key must not discard the
  // six good ones beside it, and must not leave a partly-built prefs object.
  it('falls back only the malformed field, leaving every well-formed neighbour configured', async () => {
    const { readNotificationPrefs } = await import('./notifier.js');
    world.settings['notifications.events.agentFinished'] = 'nonsense';
    world.settings['notifications.events.mentioned'] = 'Interrupt';
    world.settings['notifications.quietMode'] = 'yes';
    world.settings['notifications.digestCadence'] = 'Hourly';
    const prefs = readNotificationPrefs();
    expect(prefs.modes.agentFinished).toBe('Interrupt');
    expect(prefs.modes.mentioned).toBe('Interrupt');
    expect(prefs.quietMode).toBe(false);
    expect(prefs.digestCadence).toBe('Hourly');
  });
});

describe('the pipeline-failed pop-up (C70)', () => {
  beforeEach(() => {
    world.warnings = [];
    world.infos = [];
    world.opened = [];
    world.openAnswer = true;
    world.pick = 'Open pipeline';
    clearProviders();
    registerProvider({ ...PROVIDER, vocabulary: { ...GITHUB_VOCABULARY, ciNoun: 'pipeline' } } as unknown as ScmProvider);
  });

  afterEach(() => {
    dispose?.();
    dispose = undefined;
    world.pick = undefined;
    clearProviders();
  });

  async function showPipelinePopup(webUrl = 'https://example.test/acme/repo/actions/runs/9') {
    const { notifier } = await notifierFor();
    (notifier as unknown as { toast(n: unknown): void }).toast({ key: 'pipelineFailed', title: 'Pipeline failed · e2e', webUrl });
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  it('keeps the Open pipeline button and opens the page', async () => {
    await showPipelinePopup();
    expect(world.infos).toEqual(['Pipeline failed · e2e']);
    expect(world.opened).toEqual(['https://example.test/acme/repo/actions/runs/9']);
    expect(world.warnings).toEqual([]);
  });

  it('warns "Could not open the page" when VS Code did not open it', async () => {
    world.openAnswer = false;
    await showPipelinePopup();
    expect(world.warnings).toEqual(['Verdict: Could not open the page']);
  });

  it('warns the same way for an address that is not a web address, without asking VS Code', async () => {
    await showPipelinePopup('javascript:alert(1)');
    expect(world.opened).toEqual([]);
    expect(world.warnings).toEqual(['Verdict: Could not open the page']);
  });
});
