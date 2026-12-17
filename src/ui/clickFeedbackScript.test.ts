/**
 * The shared click-feedback script (C68), executed rather than grepped: the
 * real shell in jsdom, with a screen's click listener standing in for the
 * review screen's. Proves what only a running page can: the busy mark is on
 * the control before the message leaves, a busy control swallows a second
 * click, the stage line's timings, and that a region patch cannot wipe a
 * pending click's mark.
 *
 * jsdom's window timers are replaced with a hand-driven clock in
 * `beforeParse` (the same place the other page tests stub `scrollTo`), so the
 * 99 ms / 100 ms boundary is exact and no real time passes. The host API stub
 * is frozen, like the real `acquireVsCodeApi()` result, so a script that
 * assigned over `postMessage` instead of replacing the object would fail here.
 */
import { JSDOM, VirtualConsole } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { NEUTRAL_VOCABULARY } from '../platform/provider';
import { renderShellDocument } from './appShell';
import { renderDashboardBody } from './dashboardHtml';
import { renderPage } from './theme';

interface Posted {
  message: Record<string, unknown>;
  /** aria-busy of #go at the moment the post happened. */
  busyAtPost: string | null;
}

interface FakeClock {
  now: number;
  advance(ms: number): void;
}

function fakeClock(window: Window): FakeClock {
  const timers = new Map<number, { at: number; fn: () => void; every?: number }>();
  let nextId = 1;
  const clock: FakeClock = {
    now: 0,
    advance(ms: number): void {
      const target = clock.now + ms;
      for (;;) {
        let due: [number, { at: number; fn: () => void; every?: number }] | undefined;
        for (const entry of timers.entries()) {
          if (entry[1].at <= target && (!due || entry[1].at < due[1].at)) due = entry;
        }
        if (!due) break;
        clock.now = due[1].at;
        if (due[1].every === undefined) timers.delete(due[0]);
        else due[1].at += due[1].every;
        due[1].fn();
      }
      clock.now = target;
    },
  };
  const w = window as unknown as Record<string, unknown>;
  w.setTimeout = (fn: () => void, delay = 0) => {
    const id = nextId++;
    timers.set(id, { at: clock.now + delay, fn });
    return id;
  };
  w.setInterval = (fn: () => void, delay = 0) => {
    const id = nextId++;
    timers.set(id, { at: clock.now + delay, fn, every: Math.max(1, delay) });
    return id;
  };
  w.clearTimeout = (id: number) => { timers.delete(id); };
  w.clearInterval = (id: number) => { timers.delete(id); };
  Object.defineProperty(window.performance, 'now', { value: () => clock.now });
  return clock;
}

const ROUTE = `<div class="route-flow">
  <button id="go" type="button">Go</button>
  <button id="pick" type="button">Pick</button>
  <button id="nav1" type="button">One</button>
  <button id="nav2" type="button">Two</button>
  <button id="flush" type="button">Flush</button>
  <input id="typed" type="text">
</div>`;

/** What a screen's own delegated listener does: one click, one message. */
const SCREEN_LISTENERS = `
  document.addEventListener('click', (ev) => {
    const b = ev.target.closest('button');
    if (!b) return;
    const v = window.verdictVscode;
    if (b.id === 'go') v.postMessage({ type: 'run', instructions: 'private words' });
    if (b.id === 'pick') v.postMessage({ type: 'select', itemId: 'f1' });
    if (b.id === 'nav1') v.postMessage({ type: 'backToDashboard' });
    if (b.id === 'nav2') v.postMessage({ type: 'openTuning' });
    if (b.id === 'flush') { v.postMessage({ type: 'commitInstructions', text: 'x' }); v.postMessage({ type: 'run' }); }
  });
  document.addEventListener('input', (ev) => {
    if (ev.target.id === 'typed') window.verdictVscode.postMessage({ type: 'setInstructions', text: 'abc' });
  });
`;

function load(
  routeKey = 'review',
  screen: { route: string; listeners: string } = { route: ROUTE, listeners: SCREEN_LISTENERS },
): { dom: JSDOM; posted: Posted[]; clock: FakeClock; raw: Record<string, unknown>[] } {
  const posted: Posted[] = [];
  const raw: Record<string, unknown>[] = [];
  let clock!: FakeClock;
  const dom: JSDOM = new JSDOM(
    renderShellDocument({ title: 'Verdict', nonce: 'nonce123', regions: { crumb: '', route: screen.route }, routeKey }),
    {
      runScripts: 'dangerously',
      virtualConsole: new VirtualConsole(),
      beforeParse(window) {
        clock = fakeClock(window as unknown as Window);
        (window as unknown as { acquireVsCodeApi: () => unknown }).acquireVsCodeApi = () => Object.freeze({
          postMessage: (message: Record<string, unknown>) => {
            raw.push(message);
            // The timing report is not a click; keep it out of the click log.
            if (message.type === 'verdict:clickTiming') return;
            posted.push({
              message,
              busyAtPost: window.document.getElementById('go')?.getAttribute('aria-busy') ?? null,
            });
          },
          getState: () => undefined,
          setState: () => undefined,
        });
      },
    },
  );
  dom.window.eval(screen.listeners);
  posted.length = 0;
  return { dom, posted, clock, raw };
}

function click(dom: JSDOM, id: string): void {
  dom.window.document.getElementById(id)!
    .dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
}

function host(dom: JSDOM, data: Record<string, unknown>): void {
  dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data }));
}

function stage(dom: JSDOM): { active: boolean; text: string } {
  const el = dom.window.document.getElementById('app-stage')!;
  return {
    active: el.classList.contains('is-active'),
    text: dom.window.document.getElementById('app-stage-text')?.textContent ?? '',
  };
}

const clickIdOf = (p: Posted | undefined): string => String(p?.message.clickId);

describe('the pressed mark', () => {
  it('is on the control before postMessage is called, and a work action is also aria-disabled', () => {
    const { dom, posted } = load();
    click(dom, 'go');
    expect(posted).toHaveLength(1);
    expect(posted[0]!.busyAtPost).toBe('true');
    const go = dom.window.document.getElementById('go')!;
    expect(go.classList.contains('is-busy')).toBe(true);
    expect(go.getAttribute('aria-disabled')).toBe('true');
    // aria-disabled, never the disabled attribute: keyboard focus stays.
    expect(go.hasAttribute('disabled')).toBe(false);
    expect(typeof posted[0]!.message.clickId).toBe('string');
    expect(posted[0]!.message.type).toBe('run');
  });

  it('a local action is marked busy but not aria-disabled', () => {
    const { dom, posted } = load();
    click(dom, 'pick');
    const pick = dom.window.document.getElementById('pick')!;
    expect(posted).toHaveLength(1);
    expect(pick.getAttribute('aria-busy')).toBe('true');
    expect(pick.hasAttribute('aria-disabled')).toBe(false);
  });

  it('a second click on a busy control posts nothing', () => {
    const { dom, posted } = load();
    click(dom, 'go');
    click(dom, 'go');
    expect(posted).toHaveLength(1);
  });

  it('done clears the mark, and the control works again', () => {
    const { dom, posted } = load();
    click(dom, 'go');
    host(dom, { type: 'verdict:done', clickId: clickIdOf(posted[0]), ok: true });
    const go = dom.window.document.getElementById('go')!;
    expect(go.hasAttribute('aria-busy')).toBe(false);
    expect(go.hasAttribute('aria-disabled')).toBe(false);
    expect(go.classList.contains('is-busy')).toBe(false);
    click(dom, 'go');
    expect(posted).toHaveLength(2);
    expect(posted[1]!.message.clickId).not.toBe(posted[0]!.message.clickId);
  });

  it('survives a regions patch: the redrawn control is still busy', () => {
    const { dom, posted } = load();
    click(dom, 'go');
    host(dom, {
      type: 'verdict:regions',
      regions: { 'app-route': '<div class="route-flow"><button id="go" type="button">Go again</button></div>' },
    });
    const go = dom.window.document.getElementById('go')!;
    expect(go.textContent).toBe('Go again');
    expect(go.getAttribute('aria-busy')).toBe('true');
    expect(go.classList.contains('is-busy')).toBe(true);
    host(dom, { type: 'verdict:done', clickId: clickIdOf(posted[0]), ok: true });
    expect(go.hasAttribute('aria-busy')).toBe(false);
  });

  it('a navigation patch drops the marks of controls that are gone, and the stage line with them', () => {
    const { dom, clock } = load();
    click(dom, 'nav1');
    clock.advance(150);
    expect(stage(dom).active).toBe(true);
    host(dom, {
      type: 'verdict:regions',
      routeKey: 'dashboard',
      regions: { 'app-route': '<div class="route-dashboard"><p>Dashboard</p></div>' },
    });
    expect(stage(dom).active).toBe(false);
  });

  it('for navigation the newest click wins', () => {
    const { dom, posted } = load();
    click(dom, 'nav1');
    click(dom, 'nav2');
    expect(posted).toHaveLength(2);
    const one = dom.window.document.getElementById('nav1')!;
    const two = dom.window.document.getElementById('nav2')!;
    expect(one.hasAttribute('aria-busy')).toBe(false);
    expect(two.getAttribute('aria-busy')).toBe('true');
    // The older click's done is ignored; the newer one clears.
    host(dom, { type: 'verdict:done', clickId: clickIdOf(posted[0]), ok: true });
    expect(two.getAttribute('aria-busy')).toBe('true');
    host(dom, { type: 'verdict:done', clickId: clickIdOf(posted[1]), ok: true });
    expect(two.hasAttribute('aria-busy')).toBe(false);
  });
});

/**
 * The dashboard's pod menu: the real screen's controls, with no id and no
 * `data-busy-key`, posting a work action. A pod pick repaints the dashboard
 * (a patch of the same route) while the pick is still pending.
 */
describe('a control with neither an id nor a busy key, redrawn while its click is pending', () => {
  const podMenu = (name: string): string => `<div class="route-dashboard">${renderDashboardBody({
    vocabulary: NEUTRAL_VOCABULARY,
    podName: 'Platform squad',
    meta: '1 repository',
    scopeCounts: { you: 0, them: 0 },
    stats: { waitingOnYou: 0, aiCoverage: { reviewed: 0, total: 0 }, pipelinesFailing: 0, projectsInPod: 1 },
    fetchedLabel: '14:32',
    projects: [],
    rows: [],
    issues: [],
    activity: [],
    pipelines: [],
    podOptions: [{ id: 'pod-2', name, active: false, meta: '1 repository' }],
  })}</div>`;
  const POD_MENU = podMenu('Payments squad');
  // No listener of the test's own: the resident shell already carries the dashboard's real one.
  const POD_LISTENERS = '';

  it('is still busy after the patch, and a second press posts nothing', () => {
    const { dom, posted } = load('dashboard', { route: POD_MENU, listeners: POD_LISTENERS });
    const press = (): void => {
      dom.window.document.querySelector('[data-pod-id="pod-2"]')!
        .dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
    };
    press();
    expect(posted).toHaveLength(1);

    host(dom, { type: 'verdict:regions', routeKey: 'dashboard', regions: { 'app-route': podMenu('Payments squad (loading)') } });
    const redrawn = dom.window.document.querySelector('[data-pod-id="pod-2"]')!;
    expect(redrawn.textContent).toContain('Payments squad (loading)');
    expect(redrawn.getAttribute('aria-busy')).toBe('true');

    press();
    expect(posted).toHaveLength(1);

    host(dom, { type: 'verdict:done', clickId: clickIdOf(posted[0]), ok: true });
    expect(dom.window.document.querySelector('[data-pod-id="pod-2"]')!.hasAttribute('aria-busy')).toBe(false);
  });
});

describe('what carries a clickId', () => {
  it('typing carries none, and neither does a timer-fired post after a click', () => {
    const { dom, posted, clock } = load();
    const typed = dom.window.document.getElementById('typed') as HTMLInputElement;
    typed.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    expect(posted).toHaveLength(1);
    expect(posted[0]!.message).toEqual({ type: 'setInstructions', text: 'abc' });
    posted.length = 0;
    click(dom, 'pick');
    clock.advance(5);
    dom.window.eval("setTimeout(() => window.verdictVscode.postMessage({ type: 'select', itemId: 'late' }), 40)");
    clock.advance(50);
    expect(posted).toHaveLength(2);
    expect(posted[1]!.message).toEqual({ type: 'select', itemId: 'late' });
  });

  it('the ready signal, the timing report and draft flushes carry none; the click that flushed them does', () => {
    const { dom, posted } = load();
    click(dom, 'flush');
    expect(posted).toHaveLength(2);
    expect(posted[0]!.message).toEqual({ type: 'commitInstructions', text: 'x' });
    expect(typeof posted[1]!.message.clickId).toBe('string');
    expect(posted[1]!.message.type).toBe('run');
  });

  it('the wrapper replaces the API object: getState and setState still forward', () => {
    const { dom } = load();
    const api = (dom.window as unknown as { verdictVscode: { getState: () => unknown; setState: (s: unknown) => unknown } }).verdictVscode;
    expect(typeof api.getState).toBe('function');
    expect(typeof api.setState).toBe('function');
  });
});

describe('the stage line', () => {
  it('is hidden at 99 ms and shown at 100 ms, then names the stage', () => {
    const { dom, posted, clock } = load();
    click(dom, 'go');
    host(dom, { type: 'verdict:stage', clickId: clickIdOf(posted[0]), stage: 'Preparing the review…' });
    clock.advance(99);
    expect(stage(dom).active).toBe(false);
    clock.advance(1);
    expect(stage(dom).active).toBe(true);
    expect(stage(dom).text).toContain('Preparing the review…');
    const el = dom.window.document.getElementById('app-stage')!;
    expect(el.getAttribute('role')).toBe('status');
    expect(el.getAttribute('aria-live')).toBe('polite');
  });

  it('never appears when done lands before 100 ms', () => {
    const { dom, posted, clock } = load();
    click(dom, 'go');
    clock.advance(50);
    host(dom, { type: 'verdict:done', clickId: clickIdOf(posted[0]), ok: true });
    clock.advance(500);
    expect(stage(dom).active).toBe(false);
  });

  it('counts seconds from 2 s and says it is still waiting at 15 s', () => {
    const { dom, posted, clock } = load();
    click(dom, 'go');
    host(dom, { type: 'verdict:stage', clickId: clickIdOf(posted[0]), stage: 'Checking the model…' });
    clock.advance(1999);
    expect(stage(dom).text).not.toMatch(/\d+ s\b/);
    clock.advance(1001);
    expect(stage(dom).text).toMatch(/3 s\b/);
    clock.advance(11_999);
    expect(stage(dom).text).not.toContain('Still waiting');
    clock.advance(1);
    expect(stage(dom).text).toContain('Still waiting on');
    expect(stage(dom).text).toContain('Checking the model');
  });

  it('shows a later stage for the same click', () => {
    const { dom, posted, clock } = load();
    click(dom, 'go');
    host(dom, { type: 'verdict:stage', clickId: clickIdOf(posted[0]), stage: 'Preparing the review…' });
    clock.advance(200);
    host(dom, { type: 'verdict:stage', clickId: clickIdOf(posted[0]), stage: 'Checking the model…' });
    expect(stage(dom).text).toContain('Checking the model…');
  });

  it('done clears it', () => {
    const { dom, posted, clock } = load();
    click(dom, 'go');
    clock.advance(300);
    expect(stage(dom).active).toBe(true);
    host(dom, { type: 'verdict:done', clickId: clickIdOf(posted[0]), ok: true });
    expect(stage(dom).active).toBe(false);
    clock.advance(20_000);
    expect(stage(dom).active).toBe(false);
  });

  it('ok:false shows the error and Retry, and Retry posts the same message as a new click', () => {
    const { dom, posted, clock } = load();
    click(dom, 'go');
    host(dom, { type: 'verdict:done', clickId: clickIdOf(posted[0]), ok: false, error: 'The platform did not answer.' });
    expect(stage(dom).active).toBe(true);
    expect(stage(dom).text).toContain('The platform did not answer.');
    const retry = dom.window.document.getElementById('app-stage-retry') as HTMLElement;
    expect(retry.hidden).toBe(false);
    // The failed click's control is free again.
    expect(dom.window.document.getElementById('go')!.hasAttribute('aria-busy')).toBe(false);
    retry.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(posted).toHaveLength(2);
    expect(posted[1]!.message.type).toBe('run');
    expect(posted[1]!.message.instructions).toBe('private words');
    expect(posted[1]!.message.clickId).not.toBe(posted[0]!.message.clickId);
    clock.advance(1);
  });

  it('an error can be dismissed, and a failure on an action that is not retryable offers no Retry', () => {
    const { dom, posted } = load();
    click(dom, 'pick');
    host(dom, { type: 'verdict:done', clickId: clickIdOf(posted[0]), ok: false, error: 'Nope.' });
    expect((dom.window.document.getElementById('app-stage-retry') as HTMLElement).hidden).toBe(true);
    const dismiss = dom.window.document.getElementById('app-stage-dismiss') as HTMLElement;
    dismiss.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(stage(dom).active).toBe(false);
  });
});

describe('the timing report', () => {
  it('sends durations only, from the page clock, after done', () => {
    const { dom, posted, clock, raw } = load();
    clock.advance(1000);
    click(dom, 'go');
    clock.advance(40);
    host(dom, { type: 'verdict:stage', clickId: clickIdOf(posted[0]), stage: 'Preparing the review…' });
    clock.advance(210);
    host(dom, { type: 'verdict:done', clickId: clickIdOf(posted[0]), ok: true });
    const report = raw.at(-1)!;
    expect(report).toEqual({ type: 'verdict:clickTiming', action: 'review:run', firstFeedbackMs: 40, doneMs: 250 });
  });
});

/**
 * A click the host makes itself (palette, key chord, status bar; C68): the page
 * never posted anything, so it learns of the click from the first stage, whose
 * id is host-made (`h:` prefix). No control is marked, and no timing is reported
 * (there is no page click to time).
 */
describe('a click the host made (palette, key chord, status bar)', () => {
  it('shows the stage line from 100 ms on, with no control marked busy', () => {
    const { dom, clock } = load();
    host(dom, { type: 'verdict:stage', clickId: 'h:1', stage: 'Preparing the review…' });
    clock.advance(99);
    expect(stage(dom).active).toBe(false);
    clock.advance(1);
    expect(stage(dom).active).toBe(true);
    expect(stage(dom).text).toContain('Preparing the review…');
    expect(dom.window.document.querySelectorAll('[aria-busy]')).toHaveLength(0);
  });

  it('done clears it, and the page reports no timing for it', () => {
    const { dom, clock, raw } = load();
    host(dom, { type: 'verdict:stage', clickId: 'h:2', stage: 'Working…' });
    clock.advance(300);
    expect(stage(dom).active).toBe(true);
    host(dom, { type: 'verdict:done', clickId: 'h:2', ok: true });
    expect(stage(dom).active).toBe(false);
    clock.advance(20_000);
    expect(stage(dom).active).toBe(false);
    expect(raw.filter((m) => m.type === 'verdict:clickTiming')).toEqual([]);
  });

  it('never appears when done lands before 100 ms', () => {
    const { dom, clock } = load();
    host(dom, { type: 'verdict:stage', clickId: 'h:3', stage: 'Working…' });
    clock.advance(50);
    host(dom, { type: 'verdict:done', clickId: 'h:3', ok: true });
    clock.advance(500);
    expect(stage(dom).active).toBe(false);
  });

  it('a later stage for the same host click replaces the line', () => {
    const { dom, clock } = load();
    host(dom, { type: 'verdict:stage', clickId: 'h:4', stage: 'Preparing the review…' });
    clock.advance(200);
    host(dom, { type: 'verdict:stage', clickId: 'h:4', stage: 'Checking the model…' });
    expect(stage(dom).text).toContain('Checking the model…');
  });

  it('a failed done shows the error', () => {
    const { dom, clock } = load();
    host(dom, { type: 'verdict:stage', clickId: 'h:5', stage: 'Working…' });
    clock.advance(200);
    host(dom, { type: 'verdict:done', clickId: 'h:5', ok: false, error: 'The model refused' });
    expect(stage(dom).active).toBe(true);
    expect(stage(dom).text).toContain('The model refused');
  });

  it('a stage for an id the page never made and the host did not mark is still ignored', () => {
    const { dom, clock } = load();
    host(dom, { type: 'verdict:stage', clickId: 'stale-9', stage: 'Working…' });
    clock.advance(500);
    expect(stage(dom).active).toBe(false);
  });
});

describe('the shell carries the stage line, pages without a host do not', () => {
  it('puts #app-stage outside the swapped regions', () => {
    const { dom } = load();
    const stageEl = dom.window.document.getElementById('app-stage')!;
    expect(stageEl.closest('#app-route')).toBeNull();
    expect(stageEl.closest('#app-breadcrumb')).toBeNull();
  });

  it('an embedded page (the sidebar) gets no click script and no stage line', () => {
    const html = renderPage({ title: 'x', nonce: 'n', css: '', body: '<p>side</p>', script: 'const a = 1;', embedded: true });
    expect(html).not.toContain('id="app-stage"');
    expect(html).not.toContain('verdict:done');
  });
});
