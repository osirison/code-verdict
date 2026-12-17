/**
 * The opt-in click timing log (C68, `codeVerdict.trace.timing`): where a click's
 * time went, one line per stage, for reading on a real machine with a real
 * platform and a real model.
 *
 * Same shape as `apiTrace.ts`: a module-level sink wired by `extension.ts`
 * (the "Verdict: Timing" output channel) and absent by default and in tests,
 * which is what makes everything here inert; no `vscode` import; the clock is
 * injected (`now`, defaulting to `Date.now`) and every line leads with
 * `formatTimeOfDay`, so it lines up by eye with "Verdict: API".
 *
 * What a line may hold is deliberately narrow: the action id (a key of the
 * action table, never a title or a ref), stage names (the fixed wording in
 * `vocab.ts`) and milliseconds. Nothing the user typed, no link, no path.
 *
 * Two clocks, never mixed: the extension times only its own stages here; the
 * page reports durations it measured itself (`performance.now()`), because
 * under remote editing the page and the extension run on different machines.
 */
import { formatTimeOfDay } from '../app/traceClock';
import { isClickAction } from './clickFeedback';

/** Anything that accepts one line of text. `vscode.OutputChannel` satisfies this structurally. */
export interface ClickTimingSink {
  appendLine(line: string): void;
}

let currentSink: ClickTimingSink | undefined;

/** Wired at activation and re-wired when `codeVerdict.trace.timing` changes. */
export function setClickTimingSink(sink: ClickTimingSink | undefined): void {
  currentSink = sink;
}

function emit(sink: ClickTimingSink, now: () => number, text: string): void {
  try {
    sink.appendLine(`${formatTimeOfDay(now())} ${text}`);
  } catch {
    // A channel that is gone must never break the click it was timing.
  }
}

export interface HostClickTimer {
  /** A stage this click reached, with the milliseconds since the click arrived. */
  stage(name: string): void;
  /** The click ended; `ok` is false when a handler failed. */
  done(ok: boolean): void;
}

/**
 * Starts timing one click on the extension side. Returns undefined when the
 * log is off or the action is not in the table, so the caller pays nothing and
 * carries no timer.
 */
export function startHostClick(action: string, now: () => number = Date.now): HostClickTimer | undefined {
  const sink = currentSink;
  if (!sink || !isClickAction(action)) return undefined;
  const startedAt = now();
  return {
    stage: (name) => emit(sink, now, `${action} host stage "${name.slice(0, 80)}" at ${now() - startedAt} ms`),
    done: (ok) => emit(sink, now, `${action} host done ${ok ? 'ok' : 'failed'} after ${now() - startedAt} ms`),
  };
}

/**
 * The page's own report for a finished click (`verdict:clickTiming`). The page
 * is not trusted with what reaches the log: the action must be a key of the
 * table and both numbers finite, and only those three values are ever written.
 */
export function recordPageClick(report: unknown, now: () => number = Date.now): void {
  const sink = currentSink;
  if (!sink || typeof report !== 'object' || report === null) return;
  const { action, firstFeedbackMs, doneMs } = report as Record<string, unknown>;
  if (typeof action !== 'string' || !isClickAction(action)) return;
  if (typeof firstFeedbackMs !== 'number' || !Number.isFinite(firstFeedbackMs)) return;
  if (typeof doneMs !== 'number' || !Number.isFinite(doneMs)) return;
  emit(sink, now, `${action} page first feedback ${Math.round(firstFeedbackMs)} ms, done ${Math.round(doneMs)} ms`);
}
