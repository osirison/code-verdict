import { afterEach, describe, expect, it } from 'vitest';
import { formatTimeOfDay } from '../app/traceClock';
import { recordPageClick, setClickTimingSink, startHostClick, type ClickTimingSink } from './clickTiming';

// clickTiming imports nothing from `vscode`: no `vi.mock('vscode')` here, just
// a plain in-memory sink and an injected clock, like apiTrace.test.ts.
function sink(): ClickTimingSink & { lines: string[] } {
  const lines: string[] = [];
  return { lines, appendLine: (line: string) => { lines.push(line); } };
}

/** A clock the test moves by hand. */
function clock(start = Date.UTC(2026, 10, 25, 12, 0, 0)): { now: () => number; advance: (ms: number) => void } {
  let t = start;
  return { now: () => t, advance: (ms: number) => { t += ms; } };
}

afterEach(() => setClickTimingSink(undefined));

describe('the timing log (codeVerdict.trace.timing)', () => {
  it('records nothing, and costs no timer, with no sink', () => {
    expect(startHostClick('review:run', clock().now)).toBeUndefined();
    expect(() => recordPageClick({ action: 'review:run', firstFeedbackMs: 3, doneMs: 9 })).not.toThrow();
  });

  it('writes one line per stage and one for done, each led by the time of day, with action, stage and milliseconds', () => {
    const out = sink();
    setClickTimingSink(out);
    const c = clock();
    const click = startHostClick('review:run', c.now)!;
    click.stage('Preparing the review…');
    c.advance(120);
    click.stage('Checking the model…');
    c.advance(480);
    click.done(true);

    expect(out.lines).toHaveLength(3);
    const prefix = (ms: number): string => formatTimeOfDay(Date.UTC(2026, 10, 25, 12, 0, 0) + ms);
    expect(out.lines[0]).toBe(`${prefix(0)} review:run host stage "Preparing the review…" at 0 ms`);
    expect(out.lines[1]).toBe(`${prefix(120)} review:run host stage "Checking the model…" at 120 ms`);
    expect(out.lines[2]).toBe(`${prefix(600)} review:run host done ok after 600 ms`);
  });

  it('says failed when the click failed', () => {
    const out = sink();
    setClickTimingSink(out);
    const c = clock();
    const click = startHostClick('dashboard:refresh', c.now)!;
    c.advance(30);
    click.done(false);
    expect(out.lines.at(-1)).toMatch(/dashboard:refresh host done failed after 30 ms$/);
  });

  it('writes the page report as durations only', () => {
    const out = sink();
    setClickTimingSink(out);
    const c = clock();
    recordPageClick({ action: 'review:run', firstFeedbackMs: 42, doneMs: 250 }, c.now);
    expect(out.lines).toEqual([
      `${formatTimeOfDay(c.now())} review:run page first feedback 42 ms, done 250 ms`,
    ]);
  });

  it('ignores a report whose action is not in the table or whose numbers are not finite', () => {
    const out = sink();
    setClickTimingSink(out);
    recordPageClick({ action: 'review:a private title', firstFeedbackMs: 1, doneMs: 2 });
    recordPageClick({ action: 'review:run', firstFeedbackMs: Number.NaN, doneMs: 2 });
    recordPageClick({ action: 'review:run', firstFeedbackMs: 1, doneMs: Number.POSITIVE_INFINITY });
    recordPageClick({ action: 'review:run', firstFeedbackMs: '1', doneMs: 2 });
    recordPageClick('review:run');
    recordPageClick(undefined);
    expect(out.lines).toEqual([]);
  });

  it('never writes anything but the action id, stage names and numbers: extra fields stay out', () => {
    const out = sink();
    setClickTimingSink(out);
    recordPageClick({
      action: 'review:run', firstFeedbackMs: 1, doneMs: 2,
      title: 'Fix the login bug', url: 'https://platform.example/x', typed: 'my secret words',
    });
    expect(out.lines).toHaveLength(1);
    expect(out.lines[0]).not.toContain('login');
    expect(out.lines[0]).not.toContain('https://');
    expect(out.lines[0]).not.toContain('secret');
  });

  it('a sink that throws never breaks the click', () => {
    setClickTimingSink({ appendLine: () => { throw new Error('channel gone'); } });
    const click = startHostClick('review:run')!;
    expect(() => { click.stage('Working…'); click.done(true); }).not.toThrow();
    expect(() => recordPageClick({ action: 'review:run', firstFeedbackMs: 1, doneMs: 2 })).not.toThrow();
  });

  it('is off again as soon as the sink is removed', () => {
    const out = sink();
    setClickTimingSink(out);
    setClickTimingSink(undefined);
    expect(startHostClick('review:run')).toBeUndefined();
    expect(out.lines).toEqual([]);
  });
});
