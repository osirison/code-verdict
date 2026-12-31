import * as vscode from 'vscode';
import { ALL_COMMAND_IDS, COMMANDS, INTERNAL_COMMANDS } from './commands';
import { AppStore } from './app/appStore';
import { detectChangesets } from './app/changesets';
import { isDebugBootstrapPodActive, runDebugBootstrap } from './app/debugBootstrap';
import { ManualChangesetStore } from './app/manualChangesets';
import { PodStore } from './app/pods';
import { connectionForPod } from './app/connections';
import { deleteTokenIfUnused } from './app/storage';
import { repoIdsOf } from './app/podQuery';
import type { Pod, PodSource } from './domain/types';
import { getProvider, listRealProviders } from './platform/registry';
import { repoCountOf, stageText, UP_TO_DATE_MS } from './ui/vocab';
import { clickErrorText } from './ui/clickFeedback';
import { ReviewHistory } from './app/reviewHistory';
import { ReviewRunStore } from './app/reviewRuns';
import { ReviewRunManager } from './app/reviewRunManager';
import { isTerminalLifecycle } from './domain/harnessLifecycle';
import { pruneClosedRetained, runKeyForChangeset, runKeyForCr } from './app/retainedReview';
import { RunStatusGate } from './app/runStatusGate';
import { revalidateAttachments } from './app/attachments';
import { countPromptTokens, discoverModels, installAgentTraceFile, runHarnessModelTurn, sharedAgentTraceSink } from './app/lmAgent';
import { createHarnessRunStore } from './app/harnessRunStore';
import { formatTimeOfDay } from './app/traceClock';
import {
  buildAttemptDiagnosticsReport,
  buildDiagnosticsNotFoundReport,
  renderAttemptDiagnosticsText,
  renderDiagnosticsNotFoundText,
  type DiagnosticsNotFoundReason,
  type DiagnosticsSourceRecord,
} from './app/harnessDiagnostics';
import {
  findRecentDiagnosticsCandidates,
  mergeLiveDiagnosticsCandidates,
  selectDiagnosticsCandidate,
  summarizeDiagnosticsDiscovery,
  type DiagnosticsCandidate,
  type IdentifyDiagnosticsTarget,
} from './app/harnessDiagnosticsSource';
import { createReviewHarnessFactory, type HarnessRuntimeDeps } from './app/harnessRuntime';
import { getDebugAuthBypass } from './debugAuth';
import { setSessionProvider } from './app/connections';
import { setApiTraceSink } from './app/apiTrace';
import { setClickTimingSink } from './ui/clickTiming';
import { getSignInOptions, needsSignInChoice, type SignInOption } from './signInFlow';
import { createDemoInvestigationSource, registerBuiltInProviders, SAMPLE_DATA_PROVIDER_ID } from './registry';
import { DashboardPanel } from './ui/dashboard';
import { ChangesetPanel } from './ui/changeset';
import { createReviewedDiffReader } from './app/reviewedDiff';
import { registerReviewedRevisionDocuments } from './ui/reviewedRevisionDocument';
import { ChangesetReviewPanel } from './ui/changesetReview';
import { OnboardingPanel } from './ui/onboarding';
import { PostedReviewsPanel } from './ui/postedReviews';
import type { DashboardDeps } from './ui/dashboardState';
import { ReviewFlowPanel } from './ui/reviewFlow';
import { SettingsPanel } from './ui/settings';
import { announceProfilesOnce } from './ui/profilesIntro';
import { VerdictSidebarProvider, VerdictStatusBar } from './ui/sidebar';
import type { SidebarActiveReview, SidebarPendingReview, SidebarThreads } from './ui/sidebarHtml';
import { toSidebarActiveRuns } from './ui/sidebarState';
import { createDemoPod } from './app/demoPod';
import { TuningPanel } from './ui/tuning';
import { AppSurface } from './ui/appSurface';
import { changesetDetectionOptions } from './ui/changesetOptions';
import { routeToActiveReviewCommand } from './ui/flowCommands';
import { lookUp, withNotification, withWindowProgress } from './ui/outsideFeedback';
import { pickChangesetMembers } from './ui/changesetPicker';
import { readPollIntervalSeconds, VerdictNotifier } from './ui/notifier';
import { removeDeadSettings } from './ui/settingsMigration';
import { resolveAttemptSettings } from './ui/harnessPolicyOptions';
import { objectCacheRoot } from './localgit/objectCache';
import { createObjectCache, type ObjectCache } from './localgit/objectAcquisition';

/** `codeVerdict.showRunDiagnostics`'s bounded on-disk archive — see `writeDiagnosticsReportToDisk`'s own comment. */
const MAX_RETAINED_DIAGNOSTICS_REPORTS = 20;

/** `codeVerdict.showRunDiagnostics`'s own three write destinations, named once rather than at every call site that reports on them. */
const DIAGNOSTICS_DESTINATIONS = 'the "Verdict: Run diagnostics" channel and the "Code Verdict: Agent Trace" channel';

/**
 * A process-wide monotonic counter, never a wall-clock read for uniqueness (`harnessAttempt.ts`'s
 * own `nextRequestId` uses this exact pattern) — two invocations of this command close enough in
 * time to share the same millisecond-resolution timestamp must still get two distinct filenames,
 * or the second write would silently overwrite the first and the retention bound below would never
 * actually have anything to prune.
 */
let diagnosticsReportSequence = 0;

/**
 * `codeVerdict.showRunDiagnostics` writes its rendered output to disk on every invocation —
 * a found report, a not-found one, or one built from the `resolutionFailed` catch branch — never
 * only to the output channel. The channel is the one surface a reviewer's own report of "still
 * empty after rebuilding" could not be explained from here, so this command no longer depends on
 * it being the only place the answer lands: a file under `ExtensionContext.logUri` always exists
 * without any prompt (VS Code guarantees the directory, and `createDirectory` below is idempotent
 * if a prior activation already made it), and the notification names its path plainly enough to
 * copy. One file per invocation holds both the exact rendered text and the same JSON "Save as
 * JSON…" would have produced, so opening the one path shows everything — never two files to hunt
 * down. Bounded to `MAX_RETAINED_DIAGNOSTICS_REPORTS`, oldest first, in the same spirit as the
 * harness's own retention discipline elsewhere (`HarnessPolicy.retainedCheckpointsPerLineage`/
 * `terminalAttemptHistoryCount` — a small fixed count, never unbounded growth). Metadata only,
 * like everything else this command writes: the file is exactly the rendered text and report
 * object this command already shows in the channel or offers through "Save as JSON…" — never a
 * prompt, a model reply, hidden reasoning, a secret, or a full tool payload beyond what those two
 * already carry.
 *
 * Never lets a write failure break the command: the channel is populated and shown regardless, and
 * a disk problem here is reported honestly in the same notification rather than raising a second
 * error dialog. Returns the saved path on success, `undefined` on any failure.
 */
async function writeDiagnosticsReportToDisk(
  context: vscode.ExtensionContext,
  text: string,
  json: unknown,
  kind: 'found' | 'not-found',
): Promise<string | undefined> {
  try {
    const dir = vscode.Uri.joinPath(context.logUri, 'run-diagnostics');
    await vscode.workspace.fs.createDirectory(dir);
    // ISO-timestamp-prefixed, `:`/`.` swapped for `-` (both are invalid in a Windows filename) —
    // sorts chronologically as a plain string, which `pruneOldDiagnosticsReports` below relies on.
    // The zero-padded sequence number disambiguates two writes sharing one millisecond, without
    // disturbing that chronological sort (see `diagnosticsReportSequence`'s own comment).
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    diagnosticsReportSequence += 1;
    const file = vscode.Uri.joinPath(dir, `${stamp}-${String(diagnosticsReportSequence).padStart(6, '0')}-${kind}.txt`);
    const body = `${text}\n\n---- JSON ----\n${JSON.stringify(json, null, 2)}\n`;
    await vscode.workspace.fs.writeFile(file, Buffer.from(body, 'utf8'));
    await pruneOldDiagnosticsReports(dir);
    return file.fsPath;
  } catch {
    return undefined;
  }
}

/** Best-effort housekeeping only, called after a write already landed — a listing/delete failure here must never be reported as the write itself having failed. */
async function pruneOldDiagnosticsReports(dir: vscode.Uri): Promise<void> {
  try {
    const entries = await vscode.workspace.fs.readDirectory(dir);
    const names = entries
      .filter(([name, type]) => type === vscode.FileType.File && name.endsWith('.txt'))
      .map(([name]) => name)
      .sort();
    const excess = names.length - MAX_RETAINED_DIAGNOSTICS_REPORTS;
    if (excess <= 0) return;
    for (const name of names.slice(0, excess)) {
      await vscode.workspace.fs.delete(vscode.Uri.joinPath(dir, name));
    }
  } catch {
    // Stays best-effort — see this function's own doc comment.
  }
}

/**
 * Part 4's "make the channel irrelevant" fix: the user has reported four times that "Verdict: Run
 * diagnostics" prints nothing, and headless verification against the built bundle cannot reproduce
 * it — the handler resolves, renders, writes and shows on every path, on the found and not-found
 * branches alike. Rather than guess at a fifth cause, this writes the exact same rendered `text`
 * `runDiagnosticsChannel` shows a second time, into "Code Verdict: Agent Trace" — the channel the
 * user has confirmed they can read. Clearly delimited with a start/end marker sharing one
 * timestamp, so a long-lived channel that also carries `AgentTrace`'s own request/response lines
 * never leaves the report's own boundaries ambiguous. Never a substitute for the dedicated channel
 * or the on-disk file (`writeDiagnosticsReportToDisk`) — this is a third destination, not a
 * replacement for the other two. Best-effort: a problem writing here must never be why the command
 * itself fails, matching every other secondary destination this command writes to.
 */
function writeDiagnosticsReportToAgentTrace(text: string, now: () => number): void {
  try {
    const sink = sharedAgentTraceSink();
    const stamp = formatTimeOfDay(now());
    sink.appendLine(`${stamp} ===== BEGIN Verdict: Run diagnostics report =====`);
    sink.appendLine(text);
    sink.appendLine(`${stamp} ===== END Verdict: Run diagnostics report =====`);
  } catch {
    // Best-effort — see this function's own doc comment.
  }
}

/**
 * Settles "is this a stale build?" by looking rather than by arguing (this fix's own brief): the
 * user has rebuilt several times across this and earlier fixes, and a stale build has twice been
 * the suspect. `context.extension.packageJSON.version` is the version VS Code itself loaded for
 * this running extension — never re-read from disk, no new dependency, no shell call. The bundle's
 * own last-modified time is added when it can be read the same zero-dependency way
 * (`workspace.fs.stat`, already used elsewhere in this file): the version alone stays `0.0.1`
 * across every dev rebuild, so on its own it cannot tell two builds apart — the bundle's mtime can.
 * Written once, at activation, so it is the first line in a channel that otherwise only gets a line
 * per model call — best-effort, like every other line this file writes into a shared channel.
 */
async function writeBuildIdentityToAgentTrace(context: vscode.ExtensionContext, now: () => number): Promise<void> {
  try {
    const version = context.extension?.packageJSON?.version ?? 'unknown';
    let builtNote = '';
    try {
      const main = context.extension?.packageJSON?.main as string | undefined;
      if (main) {
        const stat = await vscode.workspace.fs.stat(vscode.Uri.joinPath(context.extensionUri, main));
        if (typeof stat.mtime === 'number' && Number.isFinite(stat.mtime)) {
          builtNote = `, bundle built ${new Date(stat.mtime).toISOString()}`;
        }
      }
    } catch {
      // No stat available (e.g. a filesystem that does not report mtime) — the version alone is
      // still worth recording.
    }
    // Point the shared sink at a file BEFORE the first line is written, so the activation banner —
    // the line that settles which build is running — is itself in the file. VS Code's own capture
    // of the output channel is buffered and lands minutes late; this one is written synchronously,
    // which is what makes a hung or looping run readable while it is still going.
    let traceFileNote = '';
    try {
      const path = installAgentTraceFile(context.logUri.fsPath);
      traceFileNote = `, trace file ${path}`;
    } catch {
      // A log directory that cannot be written to leaves the output channel exactly as it was.
    }
    sharedAgentTraceSink().appendLine(`${formatTimeOfDay(now())} ===== Code Verdict v${version}${builtNote}${traceFileNote} activated =====`);
  } catch {
    // Never break activation over a diagnostic line.
  }
}

/**
 * Runs the dead-settings sweep with this file's two existing report surfaces: a
 * single summary toast (the shape `notifier.runsInterrupted` already uses for
 * the other thing activation does on its own) and a durable line in the same
 * "Code Verdict: Agent Trace" channel the build-identity banner above writes
 * to. Both stay silent when there was nothing to remove.
 *
 * Wrapped as a whole in addition to the per-write catches inside the migration:
 * a settings cleanup must never be able to fail an activation, and that has to
 * hold even for a failure the module itself did not anticipate.
 */
async function removeDeadSettingsAtActivation(now: () => number): Promise<void> {
  try {
    await removeDeadSettings({
      notify: (message) => void vscode.window.showInformationMessage(`Verdict: ${message}`),
      trace: (line) => {
        try {
          sharedAgentTraceSink().appendLine(`${formatTimeOfDay(now())} ${line}`);
        } catch {
          // Best-effort, like every other line this file writes into a shared channel.
        }
      },
    });
  } catch {
    // Never break activation over settings housekeeping — see this function's own doc comment.
  }
}

/**
 * The one-time notice for review profiles (`ui/profilesIntro.ts`): said once to someone who already
 * changed a review limit, with a button that opens the Settings screen. It writes no setting, and
 * `announceProfilesOnce` swallows its own failures, so it can never be what stops an activation.
 */
async function announceProfilesAtActivation(state: vscode.Memento): Promise<void> {
  await announceProfilesOnce(state, {
    notify: (message, ...actions) => vscode.window.showInformationMessage(`Verdict: ${message}`, ...actions),
    // `editCriteria` is the command that opens the Settings screen. A refusal is swallowed: the notice is
    // housekeeping, and a rejection nobody awaits would otherwise be an unhandled one.
    openSettings: () => {
      Promise.resolve(vscode.commands.executeCommand(COMMANDS.editCriteria)).catch(() => undefined);
    },
  });
}

/** `codeVerdict.showRunDiagnostics`'s secondary notification for a not-found report — short, pointing at the channel for the real detail, never a replacement for it. */
function hintForNotFound(reason: DiagnosticsNotFoundReason): string {
  switch (reason.kind) {
    case 'noPodConnected':
      return 'connect first — run "Verdict: Sign in".';
    case 'noMatchingRuns':
      return 'no run matched the active pod.';
    case 'pickerDismissed':
      return 'no run was chosen.';
    case 'resolutionFailed':
      return 'looking up runs for this pod failed.';
  }
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  registerBuiltInProviders();

  // The one wall clock this file reads — every line this module writes into either trace channel
  // (the two API-trace status lines below, the run-diagnostics report copy, the build-identity
  // line) leads with `formatTimeOfDay(traceNow())`, never a bare inline `Date.now()`/`new Date()`
  // read, matching `apiTrace.ts`/`agentTrace.ts`'s own injected-clock pattern.
  const traceNow = (): number => Date.now();

  // `registerBuiltInProviders` built the providers over a traced fetch; this
  // is where those lines go. The channel is created whether or not tracing is
  // on, so "Verdict: Show API trace" always has something to reveal — the
  // setting switches the sink, and with no sink the wrapper is inert.
  const apiTraceChannel = vscode.window.createOutputChannel('Verdict: API');
  // `typeof`, not `get('trace.api', false)`: that default covers a missing key
  // only, so any other value in settings.json reached `setApiTraceSink` and was
  // read truthily. This switch turns on logging of full request and response
  // bodies into a channel VS Code captures into its own log directory, so a
  // malformed value must resolve to off — the shipped default — rather than to
  // whatever it happens to coerce to.
  const apiTracingEnabled = (): boolean =>
    vscode.workspace.getConfiguration('codeVerdict').get<unknown>('trace.api') === true;
  // "Verdict: Show API trace" itself has no early return that skips `show(true)` — unlike run
  // diagnostics, this command was never silently producing nothing. But an empty channel with the
  // explanation living only in a notification the reviewer can miss is the same shape of confusion,
  // so a request never yet traced still gets one line in the channel, not only a toast. Tracked here
  // rather than read back off the channel (`vscode.OutputChannel` has no such read), and only ever
  // set, never cleared — this channel is a running log across the whole session, never `clear()`-ed.
  let apiTraceHasEverEmitted = false;
  const applyApiTraceSetting = (): void => {
    setApiTraceSink(
      apiTracingEnabled()
        ? {
            appendLine: (line: string) => {
              apiTraceHasEverEmitted = true;
              apiTraceChannel.appendLine(line);
            },
          }
        : undefined,
    );
  };
  applyApiTraceSetting();
  context.subscriptions.push(
    apiTraceChannel,
    // The sink is module state in `apiTrace.ts` and outlives the channel it
    // points at; drop it with the channel rather than leave a disposed one wired.
    new vscode.Disposable(() => setApiTraceSink(undefined)),
  );

  // The click timing log (C68): the same shape as the API trace above. The
  // channel always exists, so it is in the Output picker whether or not the
  // setting is on; there is deliberately no palette command for it (the
  // palette is pinned). `=== true` for the same reason as `trace.api`.
  const timingChannel = vscode.window.createOutputChannel('Verdict: Timing');
  const applyClickTimingSetting = (): void => {
    setClickTimingSink(
      vscode.workspace.getConfiguration('codeVerdict').get<unknown>('trace.timing') === true
        ? { appendLine: (line: string) => timingChannel.appendLine(line) }
        : undefined,
    );
  };
  applyClickTimingSetting();
  context.subscriptions.push(
    timingChannel,
    new vscode.Disposable(() => setClickTimingSink(undefined)),
  );

  // House style of the API trace channel above: created whether or not there is
  // anything to show yet, so "Verdict: Show run diagnostics" always has a place
  // to reveal its output.
  const runDiagnosticsChannel = vscode.window.createOutputChannel('Verdict: Run diagnostics');
  context.subscriptions.push(runDiagnosticsChannel);

  // Task 7.8 of `add-local-git-investigation`: the local source's object cache
  // is brought back inside its bound at activation as well as after each
  // acquisition. Without the activation pass, a machine that reviewed a hundred
  // repositories and was then left alone stays over its bound until the next
  // review — the one case where nothing else is going to run.
  //
  // Scheduled rather than awaited, and deliberately not part of what `activate`
  // resolves on: it walks directories, and no command needs a bounded cache
  // before it can be registered. It creates nothing — a cache root that was
  // never written to is scanned as empty — skips any repository an attempt
  // holds a lease on, and swallows its own errors, which is the same rule
  // `agentTraceFile.ts` follows for the same reason: storage housekeeping must
  // never be able to fail a review.
  //
  // One cache object for the window, shared with source selection below (task
  // 9.1): the eviction pass and every acquisition a review makes must agree
  // about the root, the policy and the lock, and two objects built from the
  // same root would only agree by coincidence. The object itself is still built
  // on first use rather than here, so activation opens no directory and reads
  // no file — but the *root path* is taken here, eagerly, and that is a change.
  //
  // It used to be computed inside the getter, as
  // `objectCacheRoot(context.globalStorageUri.fsPath)`. For the eviction pass
  // below, "first use" is inside a timer callback, so that made the timer — not
  // activation — the thing that dereferenced the extension context. A full test
  // run failed once with
  //
  //     src/extension.test.ts — TypeError: Cannot read properties of undefined (reading 'fsPath')
  //
  // and passed on retry, which is what made it read as a flake. It is not one.
  // The retry only changed whether the timer got to fire before its context was
  // torn down; in a real window the same shape is the extension host reading a
  // property off a context that is being disposed, during shutdown, from a
  // callback nothing is waiting on. Activation is the one moment the context is
  // known good, so the string is captured then and the timer closes over a
  // string rather than over the context.
  const objectCacheRootPath = objectCacheRoot(context.globalStorageUri.fsPath);
  let sharedObjectCache: ObjectCache | undefined;
  const objectCache = (): ObjectCache => (sharedObjectCache ??= createObjectCache({ root: objectCacheRootPath }));
  const objectCacheEviction = setTimeout(() => {
    // The guard is around the whole body, not only the promise. `.catch()`
    // attaches to the promise `evict()` returns, so it can only ever cover a
    // rejection — if `objectCache()` itself throws, which is precisely what the
    // failure above was, there is no promise yet and the exception leaves a
    // timer callback with nothing above it to catch it. Under test that is a
    // reported unhandled error; in a real window it is an unhandled exception
    // in the extension host during activation, which is the part a user sees.
    // The difference between the two fixes is the difference between "an
    // eviction did not run" and "an exception escaped into the host".
    try {
      void objectCache()
        .evict()
        .catch(() => undefined);
    } catch {
      // Swallowed for the reason stated above: storage housekeeping must never
      // be able to fail anything. The cost of losing this pass is that the
      // cache stays over its bound until the next acquisition, which runs the
      // very same eviction again.
    }
  }, 0);
  context.subscriptions.push(new vscode.Disposable(() => clearTimeout(objectCacheEviction)));

  // The user has rebuilt several times over the course of this and earlier fixes, and a stale
  // build has twice been the suspect — a line here settles that by looking rather than by arguing.
  // `sharedAgentTraceSink()` is called here (rather than waiting for the first model call) so the
  // channel exists in the Output picker from activation, and this line is the first thing in it.
  void writeBuildIdentityToAgentTrace(context, traceNow);

  // Seven settings this extension used to declare are gone from the manifest
  // (`ui/settingsMigration.ts`), which turns every copy left in a user's
  // settings.json into an unknown-setting warning on a key they were told was a
  // setting. Swept here on every activation rather than once behind a stored
  // flag: a stale key can arrive later in a workspace file opened for the first
  // time, and inspecting before writing makes an already-clean configuration
  // cost nothing and say nothing.
  //
  // Scheduled and swallowed, exactly like the build-identity line above and the
  // cache eviction before it: this is housekeeping, and no part of it may be
  // what stops the extension starting.
  void removeDeadSettingsAtActivation(traceNow);

  // Review profiles are new, and some people already changed review limits: say once that those
  // changes are kept (`ui/profilesIntro.ts`). Scheduled and swallowed like the sweep above.
  void announceProfilesAtActivation(context.globalState);

  // The session bridge: `connections.ts` stays vscode-free, so the editor's
  // account API is injected here. A provider that declares the 'session' mode
  // for a host gets its token from whichever account VS Code holds for it.
  setSessionProvider(async (providerId, _instanceUrl, opts = {}) => {
    const declared = getProvider(providerId).host.session;
    if (!declared) return undefined;
    try {
      const session = await vscode.authentication.getSession(
        declared.editorProviderId,
        [...declared.scopes],
        // Onboarding may prompt for an account; a later connection may not.
        { createIfNone: opts.createIfNone === true },
      );
      return session?.accessToken;
    } catch {
      // No account, or the user dismissed the prompt: fall through to the
      // provider's next declared mode rather than failing the connection here.
      return undefined;
    }
  });
  const podStore = new PodStore(context.globalState);
  const secrets = context.secrets;
  const reviewHistory = new ReviewHistory(context.globalState);
  const reviewRuns = new ReviewRunStore(context.globalState);

  /**
   * One shared, freshness-tracked copy of each pod's platform data (design
   * D1–D5). Every screen reads this instead of fetching its own copy, and the
   * notifier's poll drives its revalidation. The poll-interval setting is
   * injected as a read so the store stays `vscode`-free and picks up a
   * changed setting on the next freshness check, not the next window.
   */
  const appStore = new AppStore({
    podStore,
    secrets,
    reviewHistory,
    baseSeconds: () => readPollIntervalSeconds(),
  });

  /**
   * The last lifecycle seen per run, so a progress emission — four a second
   * on a streaming run — cannot be mistaken for a state change. Task 14.4:
   * keyed on `record.lifecycle` rather than the coarser legacy `status`
   * (`planning`/`investigating`/`verifying`/`completing` all collapse to
   * one `'running'` status) — the dashboard row's pill now names the live
   * phase, so a phase advance that used to repaint nothing now refreshes
   * the row that phase actually belongs to. `RunStatusGate` (task 10.1)
   * extracted the guard so it is unit-testable on its own; it is generic so
   * this lifecycle-keyed use and its own `RunStatus`-keyed test share one
   * implementation.
   */
  const runStatusGate = new RunStatusGate(isTerminalLifecycle);

  /**
   * The harness's own bounded store (task 11.1), built once here over the
   * same `context.globalState` `ReviewRunManager` already reads its own
   * internal copy from (see that module's `harnessRunStore` field doc
   * comment — the two instances share every underlying key, so a checkpoint
   * written through this one is exactly what the manager's activation sweep
   * below, and any future resume compatibility check, finds). Nothing on the
   * live execution path wrote a checkpoint here before this pass (task
   * 15.7) — the sweep and resume compatibility had no production data.
   */
  const harnessRunStore = createHarnessRunStore(context.globalState, { now: () => Date.now() });

  /**
   * The real `ReviewHarnessFactory` (task 15.7, the runtime cutover):
   * assembles a live `ReviewRunSnapshot`, a provider-backed tool dispatcher
   * (through `harnessAttempt.ts`'s own `createHostToolDispatcher` wiring),
   * the real model seam (`./app/harnessModelSeam.ts`, over
   * `runHarnessModelTurn`'s existing streaming/cancellation path), and the
   * real synthesis/verification collaborator — every collaborator built and
   * tested in sections 1-14, assembled for the first time. Every shipped
   * entry point (built-in agent, discovered agent, demo agent, individual
   * review, changeset review, first run, rerun) reaches a review only
   * through `runManager.trigger`, which drives this one factory — there is
   * no shipped path left that reaches the deprecated one-shot runners (task
   * 10.8) — the old `{lm, demo}` compatibility shape `reviewRunManager.ts`
   * still accepts remains only that module's own test fixture.
   */
  const harnessRuntimeDeps: HarnessRuntimeDeps = {
    podStore,
    secrets,
    discoverModel: async (modelId) => (await discoverModels()).find((model) => model.id === modelId),
    countTokens: (modelId, text) => countPromptTokens(modelId, text),
    runTurn: (modelId, prompt, options) => runHarnessModelTurn(modelId, prompt, options),
    revalidateAttachments,
    harnessRunStore,
    // Task 9.1/9.2: where the investigation source gets its objects. A review
    // fetches the pinned head and its target branch into it before any model
    // work, computes the merge base there, and refuses with a stated reason
    // when it cannot — there is no provider to fall back to. A getter, like
    // `policy` below: the cache is built the first time a review actually needs
    // one, never at activation.
    get objectCache() {
      return objectCache();
    },
    // The one pod whose change exists in no repository gets its source handed
    // to it; every other pod gets `undefined` and reads from a local object
    // store or refuses. This is the only place that decision is made.
    //
    // Keyed on the *pod's provider*, which is the thing that decides whether a
    // change exists in a repository. It used to be keyed on the run's `demo`
    // flag, and that flag is set from the selected *agent* — so choosing the
    // demo agent on a real GitHub or GitLab change request handed the review
    // the built-in sample dataset. The sample registry is keyed by head sha, so
    // a real head missed every entry: the manifest answered notFound, every
    // read answered unavailable, and the run could not complete. The demo agent
    // is now behind `codeVerdict.showDemoAgent` (`builtInAgents`) rather than on
    // every pod, but wherever it is offered it runs against whatever the pod's
    // own source is — it produces findings from the diff bytes it reads through
    // the ordinary tool calls, so a real diff is exactly what it wants.
    investigationSource: ({ providerId }) => (providerId === SAMPLE_DATA_PROVIDER_ID ? createDemoInvestigationSource() : undefined),
    // A function, not values read once at activation: the runtime calls it once
    // per attempt built (`HarnessRuntimeDeps.resolveAttemptSettings`), so a
    // setting changed in the settings panel applies to the reviewer's next run
    // without a window reload.
    //
    // One call hands back the policy, the risk coverage rules and where each
    // value came from, for the repositories the run touches: the pod gives the
    // host and each repository's path, which is what a profile or a
    // per-repository setting is looked up by (`ui/harnessPolicyOptions.ts`).
    // These used to be two getters, which is two reads of a live configuration
    // during one assembly and how a trace block ends up naming limits the
    // attempt is not running on.
    resolveAttemptSettings: (scope) => resolveAttemptSettings(scope, (podId) => podStore.get(podId)),
    // A getter, and it has to be: `installAgentTraceFile` above re-points the
    // shared sink at `agent-trace.log` during activation, so a sink captured
    // into this object literal would be the bare output channel — and the
    // configuration block, the one thing a reviewer reads back after a run has
    // ended, would be the only line missing from the file.
    get trace() {
      return sharedAgentTraceSink();
    },
  };

  /**
   * Runs live here, for the window's lifetime — not on the panel that started
   * them. Constructed before any panel so a review triggered from one screen is
   * still running when the reviewer is on another.
   */
  const runManager = new ReviewRunManager({
    workspaceState: context.workspaceState,
    globalState: context.globalState,
    runners: createReviewHarnessFactory(harnessRuntimeDeps),
    onChange: (record) => {
      // The run list and the status bar's runs segment both read live run
      // state, so one fan-out keeps them from drifting apart — both are
      // cheap: local state, rendered into a webview or a native status bar
      // item. Task 14.3/14.5 (design.md D14): the same `RunProjection`
      // mapping (`toSidebarActiveRuns`) feeds both, computed once — not a
      // second, call-site-local read of `RunRecord` for the status bar.
      const active = runManager.active();
      const activeRuns = toSidebarActiveRuns(active);
      sidebar.setActiveRuns(activeRuns);
      statusBar.setActiveRuns(activeRuns);

      // The dashboard is NOT cheap: `refreshIfOpen` refetches the whole pod.
      // Progress arrives at the 250 ms floor, so refreshing on every emission
      // would issue four platform fetches a second per streaming run — worse
      // than the burst the notifier's focus throttle exists to prevent. Only
      // a lifecycle change moves a row's pill, so only a lifecycle change
      // refreshes (task 14.4: the dashboard now names the live phase, not
      // only queued-vs-running, so a phase advance must refresh too).
      if (!runStatusGate.changed(record.key, record.lifecycle)) return;
      void DashboardPanel.refreshIfOpen();
    },
    onRunRecorded: () => repaintReviewSurfaces(),
    onReviewReady: (info) => notifier.reviewReady(info),
    // Task 14.7: the `failed`/`cancelled` counterpart to `onReviewReady` —
    // `onReviewReady` already covers `succeeded` (complete or partial).
    onRunOutcome: (info) => notifier.runEnded(info),
  });

  // Before anything paints. A `vscode.lm` stream cannot be reattached after the
  // extension host stops, so whatever was running when the last window closed is
  // gone; recording it as interrupted is how the change request avoids reading
  // exactly as it would have if no review had ever been started on it. The
  // promise is captured (task 14.7), not fired-and-forgotten, so the summary
  // notification below can be raised once `notifier` exists further down —
  // the sweep itself still starts at this exact point in activation, now
  // through the manager's own `sweepInterrupted` (task 15.7) so it consults
  // the same `harnessRunStore` a live run actually wrote checkpoints into,
  // not just the crude in-flight marker `sweepInterruptedRuns` always had on
  // its own (see that function's own doc comment on what an empty store gave
  // it before this pass).
  const interruptedSweep = runManager.sweepInterrupted();

  const changesetOptions = () => changesetDetectionOptions(context.globalState, podStore.activePod?.id);

  /**
   * Every surface that reads review state, repainted. A submit and a finished
   * run are different events (a clean run posts nothing), but both change
   * exactly these four views, so they share one fan-out rather than drifting.
   *
   * What this fan-out no longer does is fetch (task 6.4): pod data reaches
   * every surface through its own `appStore` subscription, so these calls
   * repaint from the held copy — one shared revalidation at most, where each
   * used to issue its own pod fetch. The fan-out itself must stay, because
   * the events it carries are local — run records and review history — and
   * the store holds pod platform data only, so it can never announce them.
   */
  const repaintReviewSurfaces = (): void => {
    sidebar.refresh();
    void DashboardPanel.refreshIfOpen();
    ChangesetPanel.refreshIfOpen();
    TuningPanel.refreshIfOpen();
  };

  /** One shared pod read → the detected changesets, with the current settings applied. */
  const detectForActivePod = async () => {
    const pod = podStore.activePod;
    if (!pod) return [];
    const read = appStore.read(pod);
    const data = read.data ?? (await read.fetch!);
    return detectChangesets(pod, data.changeRequests, data.workItems, changesetOptions());
  };

  /**
   * What the review screens draw their diff from (issue #70): the revision the
   * review read, taken from local git through the same source selection a run
   * uses — the shared object cache, and the demo pod's own supplied sample
   * source — and never the forge's current diff.
   */
  const reviewedDiffs = createReviewedDiffReader({
    objectCache: () => objectCache(),
    suppliedSource: ({ providerId }) => (providerId === SAMPLE_DATA_PROVIDER_ID ? createDemoInvestigationSource() : undefined),
  });
  // Shutdown gives back every hold an open review screen still has on the store.
  context.subscriptions.push(new vscode.Disposable(() => reviewedDiffs.dispose()));

  // The read-only scheme the in-editor view opens the reviewed head's file through.
  context.subscriptions.push(registerReviewedRevisionDocuments());

  const flowDeps = {
    podStore,
    appStore,
    secrets,
    workspaceState: context.workspaceState,
    globalState: context.globalState,
    runs: runManager,
    reviewedDiffs,
    onSubmitted: () => repaintReviewSurfaces(),
    onSidebarState: (state?: SidebarActiveReview) => {
      sidebar.setActiveReview(state);
      statusBar.setActiveReview(state);
    },
    onSidebarPending: (state?: SidebarPendingReview) => sidebar.setPendingReview(state),
    // §15 entry point "a member MR" — resolved after the review paints.
    changesetForCr: async (ref: { repoId: string; number: string }) => {
      const found = (await detectForActivePod()).find((changeset) =>
        changeset.members.some((member) => member.ref.repoId === ref.repoId && member.ref.number === ref.number),
      );
      return found ? { id: found.id, name: found.name, memberCount: found.members.length } : undefined;
    },
    openChangeset: (changesetId: string) => openChangeset(changesetId),
  };

  const statusBar = new VerdictStatusBar();

  const notifier = new VerdictNotifier({
    podStore,
    appStore,
    secrets,
    reviewHistory,
    onBadgeCount: (count) => statusBar.setNotifications(count),
    onPollPaused: (pause) => statusBar.setPollPaused(pause),
    openReview: (ref) => void ReviewFlowPanel.open(flowDeps, ref),
    openPostedReviews: (ref) => void PostedReviewsPanel.show(postedDeps, ref),
  });

  const useDemoPod = async (): Promise<void> => {
    try {
      const pod = await createDemoPod(podStore);
      sidebar.refresh();
      void vscode.window.showInformationMessage(
        `Verdict: "${pod.name}" runs on built-in sample data — connect a real platform whenever you are ready.`,
      );
      await openDashboard();
    } catch (e) {
      void vscode.window.showErrorMessage(
        `Verdict: could not create the demo pod — ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  };

  const sidebar = new VerdictSidebarProvider(podStore, {
    appStore,
    extensionUri: context.extensionUri,
    globalState: context.globalState,
    openCr: (ref) => void ReviewFlowPanel.open(flowDeps, ref),
    openChangeset: (changesetId) => openChangeset(changesetId),
    createChangeset: () => void createManualChangeset(),
    selectFinding: (itemId) => {
      ReviewFlowPanel.selectItem(itemId);
      ChangesetReviewPanel.selectItem(itemId);
    },
    selectThread: (threadId) => PostedReviewsPanel.selectThread(threadId),
    cancelRun: (key) => runManager.cancel(key),
    useDemoPod: () => void useDemoPod(),
    onPodChanged: () => {
      void DashboardPanel.refreshIfOpen();
      ChangesetPanel.refreshIfOpen();
      TuningPanel.refreshIfOpen();
    },
  });
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('codeVerdict.sidebar', sidebar),
    statusBar,
    AppSurface.onDidChangeRoute((route) => sidebar.setActiveRoute(route)),
  );

  const postedDeps = {
    podStore,
    secrets,
    globalState: context.globalState,
    openReviewFlow: (ref: { repoId: string; number: string }) =>
      void ReviewFlowPanel.open(flowDeps, ref),
    onSidebarThreads: (threads?: SidebarThreads) => sidebar.setThreads(threads),
  };

  const changesetReviewDeps = {
    podStore,
    appStore,
    secrets,
    workspaceState: context.workspaceState,
    globalState: context.globalState,
    runs: runManager,
    reviewedDiffs,
    openSingle: (ref: { repoId: string; number: string }) => void ReviewFlowPanel.open(flowDeps, ref),
    openDashboard: () => void openDashboard(),
    onSubmitted: () => repaintReviewSurfaces(),
    onSidebarState: (state?: SidebarActiveReview) => {
      sidebar.setActiveReview(state);
      statusBar.setActiveReview(state);
    },
  };

  const changesetPanelDeps = {
    podStore,
    appStore,
    secrets,
    globalState: context.globalState,
    workspaceState: context.workspaceState,
    openCr: (ref: { repoId: string; number: string }) => void ReviewFlowPanel.open(flowDeps, ref),
    openReview: (id: string, selectItemId?: string) => void ChangesetReviewPanel.open(changesetReviewDeps, id, selectItemId),
    openDashboard: () => void openDashboard(),
  };

  const openChangeset = (changesetId: string): void => {
    void ChangesetPanel.show(changesetPanelDeps, changesetId);
  };

  /**
   * The manual detection route (handoff §16): pick MRs from the pod — or
   * paste an MR URL, which the quick pick matches against each row's webUrl —
   * then name the group. Stored per pod; detection stays a suggestion-maker.
   */
  const createManualChangeset = async (): Promise<void> => {
    const pod = podStore.activePod;
    if (!pod) {
      void vscode.window.showInformationMessage('Verdict: connect first — run "Verdict: Sign in".');
      return;
    }
    try {
      const read = appStore.read(pod);
      const vocabulary = getProvider(pod.providerId).vocabulary;
      // The picker opens at once and shows its own busy state while the pod's
      // data loads (C68); it is handed the data as a promise, never awaited here first.
      const picked = await pickChangesetMembers(pod, read.data !== undefined ? Promise.resolve(read.data) : read.fetch!);
      if (!picked || picked.length === 0) return;
      if (picked.length < 2) {
        void vscode.window.showWarningMessage(`Verdict: a changeset needs at least two ${vocabulary.changeRequestNounPlural}.`);
        return;
      }
      const name = await vscode.window.showInputBox({
        title: 'Name the changeset',
        value: picked[0]?.crTitle ?? '',
        prompt: 'Shown on the dashboard band and the changeset screen',
      });
      if (!name?.trim()) return;
      const record = await new ManualChangesetStore(context.globalState).add(
        pod.id,
        name.trim(),
        picked.map((item) => item.ref),
      );
      sidebar.refresh();
      await DashboardPanel.refreshIfOpen();
      openChangeset(record.id);
    } catch (e) {
      void vscode.window.showErrorMessage(`Verdict: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const dashboardDeps: DashboardDeps = {
    submittedRefs: () => reviewHistory.submittedRefs(),
    reviewRuns: () => reviewRuns.byRef(),
    // Task 14.4 (design.md D14): the manager's own per-target projection —
    // `activeByKey` is "keyed for the dashboard, which already looks its
    // rows up this way" (its own doc comment) — never a dashboard-local
    // `'running' | 'queued'` collapse that reported every phase the same.
    activeRuns: () => new Map([...runManager.activeByKey()].map(([key, record]) => [key, record.projection])),
    onPodChanged: () => sidebar.refresh(),
    pruneRetained: (repoIds, openRefs) =>
      void pruneClosedRetained(context.workspaceState, repoIds, openRefs),
    changesetOptions,
    openCr: (ref, submitted) => {
      if (submitted) {
        void PostedReviewsPanel.show(postedDeps, ref);
        return;
      }
      void ReviewFlowPanel.open(flowDeps, ref);
    },
    openChangeset,
    createChangeset: () => void createManualChangeset(),
  };

  const openDashboard = async (): Promise<void> => {
    if (!podStore.activePod) {
      void vscode.window.showInformationMessage(
        'Verdict: connect first — run "Verdict: Sign in".',
      );
      return;
    }
    await DashboardPanel.show(podStore, appStore, dashboardDeps);
  };

  /**
   * What is running, and a way to stop one. A quick pick rather than a screen:
   * the reviewer reaches this from the status bar while working on something
   * else, and the whole question is "what is going, and do I still want it".
   */
  const showActiveRuns = async (): Promise<void> => {
    const active = runManager.active();
    if (active.length === 0) {
      void vscode.window.showInformationMessage('Verdict: no reviews are running.');
      return;
    }
    const picked = await vscode.window.showQuickPick(
      active.map((record) => ({
        label: record.input.refLabel,
        description: record.status === 'queued'
          ? 'queued — waiting for a free slot'
          : `running for ${Math.round((Date.now() - (record.startedAt ?? record.queuedAt)) / 1000)}s`,
        detail: record.input.agentLabel,
        key: record.key,
      })),
      { title: 'Verdict: reviews running', placeHolder: 'Pick one to cancel it' },
    );
    if (picked) runManager.cancel(picked.key);
  };

  /**
   * `codeVerdict.showRunDiagnostics`'s disk-fallback scoping: which of `HarnessRunStore`'s
   * lineages belong to the pod currently active, and what to call each one — the same repo
   * membership `repoIdsOf` already answers for a live fetch, and the same `vocabulary.formatCrRef`
   * every other ref label in this file already reuses (`switchPod`, `showActiveRuns`'s own
   * `record.input.refLabel` was built with it too, upstream in `ui/*.ts`).
   */
  const identifyDiagnosticsTargetForPod = (pod: Pod): IdentifyDiagnosticsTarget => {
    const repoIds = new Set(repoIdsOf(pod));
    const vocabulary = getProvider(pod.providerId).vocabulary;
    return (snapshot) => {
      const members = snapshot.members.filter(
        (member) => member.providerId === pod.providerId && member.instanceUrl === pod.instanceUrl && repoIds.has(member.ref.repoId),
      );
      const first = members[0];
      if (!first) return undefined; // no member of this snapshot belongs to the active pod
      if (snapshot.targetKind === 'cr') {
        return { targetKey: runKeyForCr(first.ref), refLabel: vocabulary.formatCrRef(first.ref.number) };
      }
      return {
        targetKey: runKeyForChangeset(snapshot.changesetId ?? snapshot.lineageId),
        refLabel: members.map((member) => vocabulary.formatCrRef(member.ref.number)).join(' · '),
      };
    };
  };

  const bootstrapFromDebugBypass = async (): Promise<void> => {
    const bypass = getDebugAuthBypass(context.extensionMode);
    if (!bypass) {
      void vscode.window.showWarningMessage('Verdict: the debug auth bypass is not enabled.');
      return;
    }
    try {
      const pod = await withNotification('Verdict: Setting up the pod…', () => runDebugBootstrap(bypass, podStore, secrets));
      sidebar.refresh();
      void vscode.window.showInformationMessage(
        `Verdict: connected to ${bypass.instanceUrl} as @${pod.username ?? 'you'} — "${pod.name}" watches ${repoCountOf(getProvider(pod.providerId).vocabulary, pod.repos?.length ?? 0)}.`,
      );
      await openDashboard();
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      void vscode.window.showErrorMessage(`Verdict: ${message}`);
    }
  };

  const signIn = async (): Promise<void> => {
    const options = getSignInOptions(getDebugAuthBypass(context.extensionMode) !== null, listRealProviders());
    let chosen: SignInOption | undefined = options[0];
    if (needsSignInChoice(options)) {
      const picked = await vscode.window.showQuickPick(
        options.map((option) => ({ label: option.label, detail: option.description, option })),
        { title: 'Verdict: sign in', placeHolder: 'Which platform does this pod watch?' },
      );
      if (!picked) return;
      chosen = picked.option;
    }
    if (chosen?.flow === 'debug') {
      await bootstrapFromDebugBypass();
      return;
    }
    OnboardingPanel.show({
      podStore,
      secrets,
      providerId: chosen?.providerId,
      onComplete: () => {
        sidebar.refresh();
        void openDashboard();
      },
    });
  };

  const switchPod = async (): Promise<void> => {
    const pods = podStore.list();
    if (pods.length === 0) {
      void vscode.window.showInformationMessage('Verdict: no pods yet — sign in first.');
      return;
    }
    const picked = await vscode.window.showQuickPick(
      pods.map((p) => ({ label: p.name, description: p.instanceUrl, id: p.id })),
      { placeHolder: 'Switch pod' },
    );
    if (!picked) return;
    await podStore.setActive(picked.id);
    sidebar.refresh();
    await DashboardPanel.refreshIfOpen();
    ChangesetPanel.refreshIfOpen();
    TuningPanel.refreshIfOpen();
  };

  /**
   * "Verdict: Delete pod". `podId` arrives from the sidebar's per-row control;
   * from the palette it is absent and the pod is picked here. The dispatch
   * loop types every handler as `() => …`, so the parameter is invisible to
   * that Record — `executeCommand` still forwards it at runtime.
   */
  const deletePod = async (podId?: string): Promise<void> => {
    const pods = podStore.list();
    if (pods.length === 0) {
      void vscode.window.showInformationMessage('Verdict: no pods to delete.');
      return;
    }
    let chosenId = podId;
    if (chosenId === undefined) {
      const picked = await vscode.window.showQuickPick(
        pods.map((p) => ({ label: p.name, description: p.instanceUrl, id: p.id })),
        { placeHolder: 'Delete pod' },
      );
      if (!picked) return;
      chosenId = picked.id;
    }
    const target = pods.find((p) => p.id === chosenId);
    // A sidebar row can outlive its pod by one repaint — deleting twice is a
    // no-op here rather than a confirmation prompt for nothing.
    if (!target) return;

    // Modal: this destroys local state and the token behind it, and a toast
    // that can be missed is not consent.
    const confirmed = await vscode.window.showWarningMessage(
      `Delete the pod "${target.name}"? Its saved changeset groups go with it. Reviews you already submitted stay in your history.`,
      { modal: true },
      'Delete',
    );
    if (confirmed !== 'Delete') return;

    // Its runs have nowhere to land: the pod that named the target is gone.
    // A pod *switch* deliberately does not do this — a run keeps the pod it was
    // triggered under, which is what the snapshot in `RunInput` is for.
    runManager.cancelForPod(target.id);
    await podStore.remove(target.id);
    // Drop the store's held copy now (task 5.5). The store bounds its entries
    // to PodStore on access, but with no pod left nothing below would ever
    // read it again — and the demo and debug pods are re-created under fixed
    // ids, which must start empty, never on a deleted pod's data.
    appStore.forget(target.id);
    // Keyed by pod id and naming repositories only that pod resolved: orphaned
    // the moment it goes.
    await new ManualChangesetStore(context.globalState).removePod(target.id);
    // Tokens are keyed provider + host, never per pod (storage.ts), so this
    // drops the secret only when no surviving pod reads the same one.
    await deleteTokenIfUnused(secrets, target, podStore.list());
    // Review history is deliberately KEPT. Those entries record reviews
    // actually posted to the platform — they outlive a local pod, they still
    // back the posted-review screen and the tuning scorecard, and deleting a
    // pod must not rewrite what the team can already see on the server.

    sidebar.refresh();
    await DashboardPanel.refreshIfOpen();
    ChangesetPanel.refreshIfOpen();
    TuningPanel.refreshIfOpen();
    void vscode.window.showInformationMessage(
      podStore.list().length === 0
        ? `Verdict: deleted "${target.name}". No pods left — run "Verdict: Sign in" to make one.`
        : `Verdict: deleted "${target.name}".`,
    );
  };

  /**
   * "Verdict: Add project to pod" — accepts a URL, a project id or a group id
   * (naming doc). Group sources store the resolved project ids, never "all",
   * so a project added to the group later cannot silently join the pod.
   */
  const addProject = async (): Promise<void> => {
    const pod = podStore.activePod;
    if (!pod) {
      void vscode.window.showInformationMessage('Verdict: no pod yet — sign in first.');
      return;
    }
    const provider = getProvider(pod.providerId);
    const input = await vscode.window.showInputBox({
      title: `Add a ${provider.vocabulary.repoNoun} to "${pod.name}"`,
      prompt: provider.host.sourceInputHint,
      placeHolder: provider.host.sourceInputPlaceholder,
    });
    if (!input?.trim()) return;
    try {
      // The lookup is the slow part, so it runs under a cancellable notification
      // (C68). Cancelling does not abort the request in flight; it means "do not act on the answer".
      const looked = await lookUp(async (token) => {
        const connection = await connectionForPod(pod, secrets);
        const answer = await connection.resolveSource(input.trim());
        return token.isCancellationRequested ? undefined : answer;
      });
      if (looked === undefined) return;
      const resolved = looked;
      if (resolved.kind === 'noMatch' || resolved.kind === 'notVisible') {
        void vscode.window.showWarningMessage(
          resolved.kind === 'notVisible'
            ? `Verdict: ${resolved.id} is not visible with this pod's token.`
            : `Verdict: nothing matched "${input.trim()}".`,
        );
        return;
      }
      const repositories = resolved.kind === 'group' ? resolved.repositories : [resolved.repo];
      const source: PodSource =
        resolved.kind === 'group'
          ? { kind: 'group', groupId: resolved.group.id, repoIds: repositories.map((r) => r.id) }
          : { kind: 'repository', repoId: resolved.repo.id };
      const known = new Set(repoIdsOf(pod));
      const added = repositories.filter((repo) => !known.has(repo.id));
      if (added.length === 0) {
        void vscode.window.showInformationMessage(
          `Verdict: that ${provider.vocabulary.repoNoun} is already in this pod.`,
        );
        return;
      }
      // A new Pod, not a mutation: `list()` copies the array but not the pods
      // inside it, so editing this object in place would edit the store's
      // cached state behind its back.
      await podStore.upsert({
        ...pod,
        sources: [...pod.sources, source],
        repos: [
          ...(pod.repos ?? []),
          ...added.map((repo) => ({ id: repo.id, path: repo.path, name: repo.name })),
        ],
      });
      sidebar.refresh();
      await DashboardPanel.refreshIfOpen();
      void vscode.window.showInformationMessage(
        `Verdict: added ${added.length === 1 ? added[0]?.path ?? repoCountOf(provider.vocabulary, 1) : repoCountOf(provider.vocabulary, added.length)} to "${pod.name}".`,
      );
    } catch (e) {
      void vscode.window.showErrorMessage(
        `Verdict: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  };

  /**
   * A pod's own live (running/queued) attempts, reshaped as `DiagnosticsCandidate`s so
   * `selectDiagnosticsCandidate` can weigh them against disk-derived ones. `runManager.active()`
   * already scopes to "not yet terminal" (D2); this only adds the pod filter `RunInput.podId`
   * already carries — never `identifyDiagnosticsTargetForPod`'s `ReviewRunSnapshot` matching, which
   * a live record in its first moments has no snapshot on disk to run that match against at all.
   */
  const liveDiagnosticsCandidatesForPod = (pod: Pod): DiagnosticsCandidate[] =>
    runManager
      .active()
      .filter((record) => record.input.podId === pod.id)
      .map((record) => ({
        targetKey: record.key,
        refLabel: record.input.refLabel,
        lineageId: record.lineageId,
        attempt: record.attempt,
        lifecycle: record.lifecycle,
        completeness: record.completeness,
        occurredAt: new Date(record.startedAt ?? record.queuedAt).toISOString(),
        record,
      }));

  /**
   * Writes and shows a found `codeVerdict.showRunDiagnostics` report, then — only afterward —
   * offers a way to see a different candidate instead. Never the other order: the defect this
   * closes is exactly a picker asked *before* the command's first write, which a reviewer whose
   * attention is on the very run being asked about may never resolve, leaving the write pending
   * forever with nothing to show for it (see `selectDiagnosticsCandidate`'s own doc comment for the
   * evidence this was traced to). Recurses into itself when a different run is picked, so "Pick a
   * different run…" keeps working for as many times as the reviewer wants to switch.
   */
  const reportFoundDiagnosticsRecord = async (
    record: DiagnosticsSourceRecord,
    offerOthers: readonly DiagnosticsCandidate[],
  ): Promise<void> => {
    const report = buildAttemptDiagnosticsReport(record, () => new Date().toISOString());
    const text = renderAttemptDiagnosticsText(report);
    runDiagnosticsChannel.clear();
    const savedPath = await writeDiagnosticsReportToDisk(context, text, report, 'found');
    runDiagnosticsChannel.appendLine(text);
    runDiagnosticsChannel.show(true);
    writeDiagnosticsReportToAgentTrace(text, traceNow);
    const savedNote = savedPath ? ` Also saved to ${savedPath}.` : ' (a copy could not be saved to disk.)';
    // The interesting cases are long — offered, never forced, so a quick glance at the channel
    // above never waits on this prompt. "Pick a different run…" only appears once there is one to
    // offer, and it is an action on an already-delivered report, never a gate on delivering it.
    const choice = await vscode.window.showInformationMessage(
      `Verdict: run diagnostics ready — written to ${DIAGNOSTICS_DESTINATIONS}.${savedNote}`,
      ...(offerOthers.length > 0 ? ['Pick a different run…'] : []),
      'Save as JSON…',
    );
    if (choice === 'Save as JSON…') {
      const uri = await vscode.window.showSaveDialog({
        filters: { JSON: ['json'] },
        defaultUri: vscode.Uri.file(`verdict-run-diagnostics-${report.runId}-attempt-${report.attempt}.json`),
      });
      if (uri) await vscode.workspace.fs.writeFile(uri, Buffer.from(JSON.stringify(report, null, 2), 'utf8'));
    } else if (choice === 'Pick a different run…') {
      const picked = await vscode.window.showQuickPick(
        offerOthers.map((candidate) => ({
          label: candidate.refLabel,
          description: `${candidate.lifecycle} (${candidate.completeness}) — ran ${new Date(candidate.occurredAt).toLocaleString()}`,
          candidate,
        })),
        { title: 'Verdict: run diagnostics', placeHolder: 'Which run should this report on instead?' },
      );
      if (picked) {
        const live = runManager.get(picked.candidate.targetKey);
        const nextRecord =
          live && live.lineageId === picked.candidate.lineageId && live.attempt === picked.candidate.attempt
            ? live
            : picked.candidate.record;
        await reportFoundDiagnosticsRecord(nextRecord, offerOthers.filter((candidate) => candidate !== picked.candidate));
      }
    }
  };

  const handlers: Partial<Record<string, () => Promise<void> | void>> = {
    [COMMANDS.openDashboard]: openDashboard,
    [COMMANDS.addProject]: addProject,
    [COMMANDS.openReview]: () => {
      // Naming doc: "Verdict: Open review" is the triage tab for the
      // active MR — or the changeset review when that is what's running.
      if (!ReviewFlowPanel.revealIfOpen() && !ChangesetReviewPanel.revealIfOpen()) {
        void vscode.window.showInformationMessage(
          'Verdict: no active review — open a change request from the dashboard first.',
        );
      }
    },
    // Window progress while it works (C68). An explicit Refresh always fetches
    // the active pod once (`AppStore.forceRefresh` ignores the freshness window
    // and joins a fetch already running), shared by every open screen: the
    // screens repaint held data at once and the store's notification repaints
    // them when the fetch changed something. When no new data landed it says
    // "Up to date" for a moment; a failed fetch is shown as an error message.
    [COMMANDS.refresh]: () => withWindowProgress(`Verdict: ${stageText('checkingForUpdates')}`, async (progress) => {
      let landed = 0;
      let failure: { error: unknown } | undefined;
      const watch = appStore.subscribe(() => { landed += 1; });
      try {
        const pod = podStore.activePod;
        const forced = pod
          ? appStore.forceRefresh(pod).then(() => undefined, (error: unknown) => { failure = { error }; })
          : undefined;
        const sidebarDone = sidebar.reload();
        await DashboardPanel.refreshIfOpen();
        // The explicit Refresh also drops the changeset screen's kept line counts.
        ChangesetPanel.refreshNow();
        TuningPanel.refreshIfOpen();
        await sidebarDone;
        await forced;
      } finally {
        watch.dispose();
      }
      if (failure) {
        void vscode.window.showErrorMessage(`Verdict: ${clickErrorText(failure.error)}`);
        return;
      }
      if (landed === 0) {
        progress.report({ message: stageText('upToDate') });
        await new Promise((resolve) => setTimeout(resolve, UP_TO_DATE_MS));
      }
    }),
    [COMMANDS.signIn]: signIn,
    [COMMANDS.newPod]: signIn,
    [COMMANDS.switchPod]: switchPod,
    [COMMANDS.deletePod]: deletePod,
    [COMMANDS.editCriteria]: () => SettingsPanel.show({ podStore, secrets, objectCache }),
    [COMMANDS.selectAgent]: () => TuningPanel.show({ podStore, globalState: context.globalState }),
    [COMMANDS.showApiTrace]: () => {
      // `true` keeps focus where it was: this is a diagnostic to glance at,
      // usually while something else is failing.
      apiTraceChannel.show(true);
      if (!apiTracingEnabled()) {
        // The channel gets its own line, not only the notification below: a toast can be missed,
        // and an empty panel with no explanation in it is exactly the confusion run diagnostics had.
        if (!apiTraceHasEverEmitted) {
          apiTraceHasEverEmitted = true;
          apiTraceChannel.appendLine(`${formatTimeOfDay(traceNow())} Verdict: API tracing is off, so nothing has been recorded yet. Switch on "codeVerdict.trace.api" and the next request will appear here.`);
        }
        void vscode.window.showInformationMessage(
          'Verdict: API tracing is off — switch on "codeVerdict.trace.api" and the next request appears here.',
        );
      } else if (!apiTraceHasEverEmitted) {
        apiTraceHasEverEmitted = true;
        apiTraceChannel.appendLine(`${formatTimeOfDay(traceNow())} Verdict: API tracing is on — no request has been made yet this session.`);
      }
    },
    /**
     * Every branch below sets exactly one of `record` (a found attempt) or `notFound` (a
     * `DiagnosticsNotFoundReport` naming why nothing was found), and there is exactly one place,
     * after the branching, that reports on `record` or writes `notFound` — no path through this
     * handler can reach that point having written nothing, because nothing before it returns early.
     *
     * That alone is not sufficient, and headless verification of it was the mistake an earlier
     * version of this fix made: a real reproduction (a live run's own state, a growing
     * synchronously-written trace file, and VS Code's own per-channel capture) traced the actual
     * silent no-op to `showQuickPick` itself — asked, as it used to be, *before* this handler's
     * first write, whenever more than one candidate existed (routine: any pod with more than one
     * past review already has this). A picker the reviewer does not immediately answer never
     * dismisses on its own just because focus moves elsewhere in the same window, so that first
     * write — and with it the channel, the disk file, and the trace marker — stayed pending
     * indefinitely: indistinguishable, from the reviewer's seat, from the command doing nothing at
     * all. `selectDiagnosticsCandidate` (`harnessDiagnosticsSource.ts`) is what removes the picker
     * from this handler's write path — it always resolves a candidate outright, offering the choice
     * only afterward, from `reportFoundDiagnosticsRecord`'s own completion notification.
     */
    [COMMANDS.showRunDiagnostics]: async () => {
      const now = () => new Date().toISOString();
      const openReviewPanelsCount = (): number => (ReviewFlowPanel.isOpen() ? 1 : 0) + (ChangesetReviewPanel.isOpen() ? 1 : 0);
      let record: DiagnosticsSourceRecord | undefined;
      let notFound: ReturnType<typeof buildDiagnosticsNotFoundReport> | undefined;
      let pickAnother: readonly DiagnosticsCandidate[] = [];

      try {
        // Whichever review panel is open, single-CR or changeset, still holding its own live
        // `RunRecord` — mirrors the "no active review" fallback the palette's other review-tab
        // commands already use. This is the freshest source there is (a live `CheckpointInfo`, and
        // `completionEvaluation`/`failure`, neither of which is ever persisted), but it is gone the
        // moment a run ends and its panel is closed, dismissed, or the window reloads — exactly when
        // diagnostics are actually wanted (`harnessDiagnosticsSource.ts`'s own file header).
        record = ReviewFlowPanel.activeRunRecord() ?? ChangesetReviewPanel.activeRunRecord();

        if (!record) {
          const openReviewPanels = openReviewPanelsCount();
          const pod = podStore.activePod;

          if (!pod) {
            notFound = buildDiagnosticsNotFoundReport(
              {
                reason: { kind: 'noPodConnected' },
                openReviewPanels,
                // No pod to match lineages against — `identify` omitted, never a fabricated match count.
                discovery: summarizeDiagnosticsDiscovery(harnessRunStore.lineageKeyCount(), harnessRunStore.listLineages()),
              },
              now,
            );
          } else {
            const identify = identifyDiagnosticsTargetForPod(pod);
            const lineages = harnessRunStore.listLineages();
            const diskCandidates = findRecentDiagnosticsCandidates(lineages, identify);
            const liveCandidates = liveDiagnosticsCandidatesForPod(pod);
            const candidates = mergeLiveDiagnosticsCandidates(diskCandidates, liveCandidates);
            const podIdentity = { name: pod.name, providerId: pod.providerId, instanceUrl: pod.instanceUrl };

            // Never a `showQuickPick` gate here — see this command's own doc comment. A live run
            // for this pod is preferred outright when it is the only one; otherwise the newest
            // candidate is, and everything else becomes `pickAnother`'s post-write offer instead.
            const selection = selectDiagnosticsCandidate(candidates, new Set(liveCandidates.map((c) => c.targetKey)));
            if (!selection) {
              notFound = buildDiagnosticsNotFoundReport(
                {
                  reason: { kind: 'noMatchingRuns' },
                  pod: podIdentity,
                  openReviewPanels,
                  discovery: summarizeDiagnosticsDiscovery(harnessRunStore.lineageKeyCount(), lineages, identify),
                },
                now,
              );
            } else {
              pickAnother = selection.others;
              // `ReviewRunManager` keeps a failed record until its screen dismisses it (`settle`
              // only ever drops `succeeded`/`cancelled`) — a panel-closed-but-window-alive failure
              // still has the fuller live record in memory even though no panel is showing it.
              // Preferred only when it is still the *same* attempt the selection resolved, so a
              // different, newer run in flight for this target is never silently substituted for
              // the one just chosen.
              const live = runManager.get(selection.chosen.targetKey);
              record =
                live && live.lineageId === selection.chosen.lineageId && live.attempt === selection.chosen.attempt
                  ? live
                  : selection.chosen.record;
            }
          }
        }
      } catch (e) {
        // A target can throw while resolving (an unregistered provider, a malformed pod) — the one
        // failure mode none of the branches above name. The channel still gets something rather than
        // nothing: `Error.message` only, never a stack trace, never the thrown value's full shape.
        //
        // Every value gathered here is read defensively and on its own: whatever just threw could be
        // any of `podStore.activePod`, a panel's `isOpen`, or the run store, so none of those reads
        // may be trusted un-guarded a second time — an exception escaping this catch block would
        // reach the caller with the channel still unwritten, resurrecting the exact bug this fix
        // exists to close, only on a rarer path.
        record = undefined;
        let pod: { name: string; providerId: string; instanceUrl: string } | undefined;
        try {
          const active = podStore.activePod;
          if (active) pod = { name: active.name, providerId: active.providerId, instanceUrl: active.instanceUrl };
        } catch {
          // Stays undefined — an honest "could not even tell if a pod is connected", never a guess.
        }
        let openReviewPanels = 0;
        try {
          openReviewPanels = openReviewPanelsCount();
        } catch {
          // Stays 0.
        }
        let discovery: ReturnType<typeof summarizeDiagnosticsDiscovery> = { totalLineageKeys: 0, unparsedLineageKeys: 0, parsedLineages: 0, rejected: [] };
        try {
          // No `identify` here even when `pod` resolved above: reaching this catch means resolution
          // itself is untrustworthy, so a per-pod match count would risk compounding one failure into
          // a second, fabricated one. Same reasoning `summarizeDiagnosticsDiscovery`'s own `identify`
          // parameter being optional already encodes for "no pod to match against".
          discovery = summarizeDiagnosticsDiscovery(harnessRunStore.lineageKeyCount(), harnessRunStore.listLineages());
        } catch {
          // Stays all-zero — `unparsedLineageKeys`/`parsedLineages` both 0 keeps the report's own
          // arithmetic invariant (`unparsedLineageKeys === totalLineageKeys - parsedLineages`) true
          // rather than mixing a real count with two fabricated zeroes.
        }

        notFound = buildDiagnosticsNotFoundReport(
          { reason: { kind: 'resolutionFailed', message: e instanceof Error ? e.message : String(e) }, pod, openReviewPanels, discovery },
          now,
        );
      }

      // The one place either report reaches the channel — every branch above set exactly one of
      // `record`/`notFound`, and none of them may skip past this, and neither branch below awaits
      // anything before its first write: `reportFoundDiagnosticsRecord` writes before it ever shows
      // a notification, and the not-found branch has no interactive step at all. No user input
      // stands between invocation and the first write, on any path.
      if (record) {
        await reportFoundDiagnosticsRecord(record, pickAnother);
      } else {
        const text = renderDiagnosticsNotFoundText(notFound!);
        runDiagnosticsChannel.clear();
        const savedPath = await writeDiagnosticsReportToDisk(context, text, notFound!, 'not-found');
        runDiagnosticsChannel.appendLine(text);
        runDiagnosticsChannel.show(true);
        writeDiagnosticsReportToAgentTrace(text, traceNow);
        const savedNote = savedPath ? ` Also saved to ${savedPath}.` : ' (a copy could not be saved to disk.)';
        void vscode.window.showInformationMessage(
          `Verdict: ${hintForNotFound(notFound!.reason)} See ${DIAGNOSTICS_DESTINATIONS} for detail.${savedNote}`,
        );
      }
    },
  };

  for (const id of ALL_COMMAND_IDS) {
    const handler =
      handlers[id] ??
      ((arg?: unknown) => {
        // Review-tab commands (A/R/S, J/K, generate, submit …) route to the
        // active review panel first — single-CR or changeset, whichever holds
        // the surface. VS Code's first argument rides along: the in-diff
        // comment thread's Accept / Reject / Skip buttons pass the thread.
        if (ReviewFlowPanel.handleCommand(id, arg)) return;
        if (ChangesetReviewPanel.handleCommand(id, arg)) return;
        // Neither panel took it. Say why in plain words: no review open, a review open
        // but its tab is not the one in front, or the tab is in front and there is
        // no finding yet to act on.
        const flowOpen = ReviewFlowPanel.isOpen();
        const changesetOpen = ChangesetReviewPanel.isOpen();
        let text = 'Verdict: there is no finding to act on yet.';
        if (!flowOpen && !changesetOpen) {
          text = 'Verdict: open a review first.';
        } else if (
          (flowOpen && !ReviewFlowPanel.isCommandTargetActive()) ||
          (changesetOpen && !ChangesetReviewPanel.isCommandTargetActive())
        ) {
          text = 'Verdict: click the review tab first.';
        }
        void vscode.window.showInformationMessage(text);
      });
    context.subscriptions.push(vscode.commands.registerCommand(id, handler));
  }

  // Not in the palette (the naming doc's 21 commands reserve openReview
  // for triage) — the sidebar row, dashboard rows and "Track replies"
  // reach Posted reviews through this internal id.
  context.subscriptions.push(
    vscode.commands.registerCommand(
      INTERNAL_COMMANDS.postedReviews,
      (focusRef?: { repoId: string; number: string }) =>
        void PostedReviewsPanel.show(postedDeps, focusRef),
    ),
  );

  // The rest of the triage keyboard map (handoff §6: ⇧A, U, 1–4). These
  // are keys, not palette entries, so they stay out of contributes.commands
  // and route to whichever review panel currently holds verdict.reviewFocus.
  for (const id of [
    INTERNAL_COMMANDS.acceptCommentOnly,
    INTERNAL_COMMANDS.undoVerdict,
    INTERNAL_COMMANDS.jumpSeverity,
  ]) {
    context.subscriptions.push(
      vscode.commands.registerCommand(id, (arg?: unknown) => {
        routeToActiveReviewCommand(id, arg, [
          {
            isActive: () => ReviewFlowPanel.isCommandTargetActive(),
            handle: (command, value) => ReviewFlowPanel.handleCommand(command, value),
          },
          {
            isActive: () => ChangesetReviewPanel.isCommandTargetActive(),
            handle: (command, value) => ChangesetReviewPanel.handleCommand(command, value),
          },
        ]);
      }),
    );
  }

  // `?` / the status bar's "? keys" — the keyboard overlay lives in whatever
  // screen the app surface shows (spec §12: "triggered by ? anywhere").
  context.subscriptions.push(
    vscode.commands.registerCommand(INTERNAL_COMMANDS.keyboardHelp, () => {
      if (!AppSurface.postToActive({ type: 'verdict:showKeys' })) {
        void vscode.window.showInformationMessage(
          'Verdict keys — \u2303\u21e7\u2325 (\u2318\u21e7\u2325 on macOS) plus A accept · M comment-only · R reject · S skip · J/K move · 1–4 severity · U undo. The plain letters also work on the triage screen when you are not typing. Open any Verdict screen for the full map.',
        );
      }
    }),
    vscode.commands.registerCommand(INTERNAL_COMMANDS.addContext, () => {
      routeToActiveReviewCommand(INTERNAL_COMMANDS.addContext, undefined, [
        {
          isActive: () => ReviewFlowPanel.isCommandTargetActive(),
          handle: (command, value) => ReviewFlowPanel.handleCommand(command, value),
        },
        {
          isActive: () => ChangesetReviewPanel.isCommandTargetActive(),
          handle: (command, value) => ChangesetReviewPanel.handleCommand(command, value),
        },
      ]);
    }),
    vscode.commands.registerCommand(INTERNAL_COMMANDS.showNotifications, () =>
      void notifier.showPending(),
    ),
    vscode.commands.registerCommand(INTERNAL_COMMANDS.cancelRun, (key?: string) => {
      if (typeof key === 'string') runManager.cancel(key);
    }),
    // The status bar's running-review segment: list what is in flight, and let
    // one be cancelled from the pick. Reachable with no Verdict screen open,
    // which is the state a background run is most likely to be in.
    vscode.commands.registerCommand(INTERNAL_COMMANDS.showActiveRuns, () => void showActiveRuns()),
    vscode.workspace.onDidChangeConfiguration((event) => {
      // A cadence change re-aims the pending digest flush; per-event modes
      // and quiet hours are read at delivery time and need no push.
      if (event.affectsConfiguration('codeVerdict.notifications.digestCadence')) {
        notifier.center.reschedule();
      }
      // Toggling tracing takes effect on the next request, not the next
      // window: the wrapper reads the sink per call.
      if (event.affectsConfiguration('codeVerdict.trace.api')) applyApiTraceSetting();
      if (event.affectsConfiguration('codeVerdict.trace.timing')) applyClickTimingSetting();
    }),
    notifier,
  );
  notifier.start();
  // Task 14.7: one summary notification for whatever the activation sweep
  // above closed as interrupted — never one toast per target, and never
  // ahead of `notifier` existing to raise it.
  void interruptedSweep.then((count) => notifier.runsInterrupted(count));

  // F5 with the debug env vars set (see .vscode/launch.json): reconnect only
  // when the emulator pod is already the selected pod, so a plain "Run
  // Extension" launch with no emulator started does not toast a connection
  // failure on every activation. The first session on a fresh profile picks
  // the pod up through "Verdict: sign in" -> the debug option instead. Fire
  // and forget — activation must not block on network I/O.
  const bypass = getDebugAuthBypass(context.extensionMode);
  if (bypass && isDebugBootstrapPodActive(bypass, podStore)) {
    void bootstrapFromDebugBypass();
  }
}

export function deactivate(): void {}
