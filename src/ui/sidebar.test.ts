/**
 * The sidebar stops fetching on every triage action (issue #46 task 2.1-2.6).
 *
 * Before this change, `setActiveReview`/`setPendingReview`/`setThreads`/
 * `setActiveRoute`/`setActiveRuns` all called the same `render()` that a real
 * pod refresh uses — three platform requests and a full `webview.html`
 * rebuild for pod data that recording a verdict never touches. These tests
 * drive the real `VerdictSidebarProvider` against a fake connection that
 * counts calls, the way a reviewer would: resolve the view, let the initial
 * fetch land, then trigger triage-adjacent state changes and assert nothing
 * reaches the platform a second time.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { vi } from 'vitest';
import { clearProviders } from '../platform/registry';
import { registerBuiltInProviders } from '../registry';
import type { Pod } from '../domain/types';
import type { PodStore } from '../app/pods';
import type { PodData } from '../app/podQuery';
import type { ChangeRequest, WorkItem } from '../platform/types';
import { renderSidebarRegions, type SidebarActiveReview } from './sidebarHtml';
import { toSidebarViewState } from './sidebarState';

const world = vi.hoisted(() => ({
  calls: { changeRequests: 0, workItems: 0, ciRuns: 0 },
  crs: [] as ChangeRequest[],
  workItems: [] as WorkItem[],
  /** When set, every list call stalls behind it — for late-result races. */
  gate: undefined as Promise<void> | undefined,
}));

const view = vi.hoisted(() => ({
  html: '',
  /**
   * Every `webview.html` and `webview.options` assignment, in the order the
   * provider made them — what the missing-CSP test below reads. Order is the
   * whole assertion there, so a fake that only kept the latest value could
   * not express it.
   */
  assignments: [] as Array<{ member: 'html' | 'options'; html?: string }>,
  assignedOptions: undefined as unknown,
  postMessage: vi.fn(),
  messageHandler: undefined as ((message: unknown) => void) | undefined,
}));

/** C68: VS Code's own progress on the sidebar view, and the browser, as the tests below hold them open. */
const host = vi.hoisted(() => ({
  progress: { calls: [] as Array<Record<string, unknown>>, open: 0 },
  openExternal: undefined as undefined | (() => Promise<boolean>),
}));

vi.mock('vscode', () => ({
  Uri: {
    // Only ever passed to `webview.asWebviewUri`, which the fake view below
    // leaves undefined — the return value here is never dereferenced.
    joinPath: (...segments: unknown[]) => segments,
    parse: (value: string) => ({ toString: () => value }),
  },
  window: {
    withProgress: (options: Record<string, unknown>, task: () => Promise<unknown>) => {
      host.progress.calls.push(options);
      host.progress.open += 1;
      return Promise.resolve(task()).finally(() => { host.progress.open -= 1; });
    },
  },
  // changesetDetectionOptions (changesetOptions.ts) reads settings through
  // this on every data-path render() — needed even though this file never
  // asserts on changesets.
  workspace: {
    getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }),
  },
  commands: { executeCommand: vi.fn(() => Promise.resolve(undefined)) },
  env: { openExternal: () => (host.openExternal ? host.openExternal() : Promise.resolve(true)) },
}));

vi.mock('../app/connections', () => ({
  connectionForPod: () =>
    Promise.resolve({
      listOpenChangeRequests: async () => {
        world.calls.changeRequests += 1;
        if (world.gate) await world.gate;
        return world.crs;
      },
      listWorkItems: async () => {
        world.calls.workItems += 1;
        if (world.gate) await world.gate;
        return world.workItems;
      },
      listCiRuns: async () => {
        world.calls.ciRuns += 1;
        if (world.gate) await world.gate;
        return [];
      },
    }),
}));

function pod(): Pod {
  return {
    id: 'platform',
    name: 'Platform squad',
    providerId: 'github',
    instanceUrl: 'https://github.example',
    sources: [{ kind: 'repository', repoId: 'acme/repo' }],
    criteria: { severityFloor: 'minor', minConfidence: 70, categories: [], extraInstructions: '' },
    agentId: '',
    repos: [{ id: 'acme/repo', path: 'acme/repo', name: 'repo' }],
  };
}

function changeRequest(): ChangeRequest {
  return {
    ref: { repoId: 'acme/repo', number: '7' },
    title: 'Add per-tenant rate limiting',
    state: 'open',
    sourceBranch: 'feat/rate-limit',
    targetBranch: 'main',
    author: { username: 'author' },
    reviewers: [],
    webUrl: 'https://example.test/pr/7',
    updatedAt: '2026-08-20T09:00:00Z',
    headSha: 'aaaa',
  };
}

function activeReview(overrides: Partial<SidebarActiveReview> = {}): SidebarActiveReview {
  return {
    headline: '#7 · Add per-tenant rate limiting',
    refLabel: '#7',
    context: 'feat/rate-limit',
    agent: 'Copilot review',
    added: 10,
    removed: 2,
    counts: { accepted: 1, rejected: 0, skipped: 0, undecided: 0 },
    items: [
      { id: 'f1', title: 'Refresh token can race', file: 'src/auth.ts', severity: 'major', verdict: 'accepted', selected: true },
    ],
    ...overrides,
  };
}

/** A fake `vscode.WebviewView` — just enough surface for `resolveWebviewView`. */
function fakeWebviewView() {
  return {
    webview: {
      get html(): string {
        return view.html;
      },
      set html(value: string) {
        view.assignments.push({ member: 'html', html: value });
        view.html = value;
      },
      postMessage: view.postMessage,
      onDidReceiveMessage: (handler: (message: unknown) => void) => {
        view.messageHandler = handler;
        return { dispose: () => undefined };
      },
      set options(value: unknown) {
        view.assignments.push({ member: 'options' });
        view.assignedOptions = value;
      },
      get options(): unknown {
        return view.assignedOptions;
      },
      cspSource: 'test:',
      asWebviewUri: undefined,
    },
    onDidDispose: () => ({ dispose: () => undefined }),
  };
}

/** Drains the microtask queue — render()'s await chain (connectionForPod,
 * then fetchPodData's Promise.all) is several hops deep, more than a fixed
 * number of `await Promise.resolve()` reliably covers. */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function makeSidebar() {
  const { VerdictSidebarProvider } = await import('./sidebar.js');
  const { AppStore } = await import('../app/appStore.js');
  const activePod = pod();
  const podStore = { activePod, list: () => [activePod] } as unknown as PodStore;
  // The sidebar's data path reads this store (task 6.2), over the same
  // mocked connection module, so `world.calls` keeps counting the whole
  // path. The clock is the store's freshness clock — advancing it is how a
  // test moves the held entry outside the freshness window.
  const clock = { t: 1_000_000 };
  const appStore = new AppStore({
    podStore,
    secrets: {} as never,
    reviewHistory: { list: () => [] } as never,
    baseSeconds: () => 60,
    now: () => clock.t,
  });
  const sidebar = new VerdictSidebarProvider(podStore, {
    appStore,
    extensionUri: {} as never,
    globalState: { get: () => undefined, update: () => Promise.resolve() } as never,
    openCr: () => undefined,
  });
  sidebar.resolveWebviewView(fakeWebviewView() as never);
  // render() is async (it awaits the fake connection) — flush microtasks.
  await flush();
  // The webview's own REGIONS_SCRIPT would post this back; simulate it so
  // patch() takes the postMessage path rather than its not-ready fallback.
  view.messageHandler?.({ type: 'verdictReady' });
  return { sidebar, podStore, appStore, activePod, clock };
}

beforeEach(() => {
  registerBuiltInProviders();
  world.calls = { changeRequests: 0, workItems: 0, ciRuns: 0 };
  world.crs = [changeRequest()];
  world.workItems = [];
  world.gate = undefined;
  view.html = '';
  view.assignments = [];
  view.assignedOptions = undefined;
  view.postMessage.mockClear();
  view.messageHandler = undefined;
  host.progress = { calls: [], open: 0 };
  host.openExternal = undefined;
});

afterEach(() => clearProviders());

/**
 * The missing-CSP warning VS Code logged in a real session:
 *
 *     [info] ExtensionService#_doActivateExtension osirison.code-verdict,
 *       activationEvent: 'onView:codeVerdict.sidebar'
 *     [warning] osirison.code-verdict created a webview without a content
 *       security policy: https://aka.ms/vscode-webview-missing-csp
 *
 * Not one of our documents: every one of them carries the strict CSP
 * (`webviewCsp.test.ts` holds that line). The document without one was the
 * empty string the view is *created* with. `WebviewViewPane.activate()`
 * builds the webview with `contentOptions: {}` and `html: ""`; assigning
 * `webview.options` afterwards is a content-options change, and VS Code
 * answers a content-options change by re-sending the html it currently
 * holds — still `""` if nothing has been assigned yet. The webview parses
 * that empty document, finds no `<meta http-equiv="Content-Security-Policy">`
 * and posts `no-csp-found`, which the extension host logs against us.
 *
 * So the fix is ordering, and ordering is what this asserts: a document with
 * the CSP is assigned before the options are, so the first thing VS Code
 * ever parses for this view already carries one.
 */
describe('the first document VS Code parses (missing-CSP warning)', () => {
  it('assigns a CSP-bearing document before the webview options', async () => {
    await makeSidebar();

    const members = view.assignments.map((assignment) => assignment.member);
    expect(members.indexOf('html')).toBe(0);
    expect(members).toContain('options');

    const first = view.assignments[0]?.html ?? '';
    expect(first).toContain('<meta http-equiv="Content-Security-Policy"');
    // Script-free on purpose: the options assignment re-sends this same
    // document with scripts enabled, and render() can sit behind a cold
    // fetch for hundreds of milliseconds after that. A placeholder that
    // armed REGIONS_SCRIPT would post `verdictReady`, mark the view ready,
    // and let a patch in that window post regions into a document that has
    // none of their ids — dropped silently, which is the failure mode this
    // whole file's ready/patch handshake exists to avoid.
    expect(first).not.toContain('verdictReady');

    // A nonce per render, never one reused across them: the placeholder's
    // and the first real paint's must differ, or the policy is admitting a
    // value an earlier document already published.
    const nonces = view.assignments
      .filter((assignment) => assignment.member === 'html')
      .map((assignment) => /content="[^"]*'nonce-([a-f0-9]+)'/.exec(assignment.html ?? '')?.[1]);
    expect(nonces.length).toBeGreaterThan(1);
    expect(nonces.every((nonce) => typeof nonce === 'string' && nonce.length > 0)).toBe(true);
    expect(new Set(nonces).size).toBe(nonces.length);
  });

  it('carries the CSP on every document it ever assigns, not just the first', async () => {
    const { sidebar } = await makeSidebar();
    sidebar.setActiveReview(activeReview());
    sidebar.refresh();
    await flush();

    const documents = view.assignments.filter((assignment) => assignment.member === 'html');
    expect(documents.length).toBeGreaterThan(1);
    for (const document of documents) {
      expect(document.html).toContain('<meta http-equiv="Content-Security-Policy"');
    }
  });
});

describe('the sidebar stops fetching on every triage action', () => {
  it('paints the lists screen on the initial render, from one fetch', async () => {
    await makeSidebar();
    expect(world.calls).toEqual({ changeRequests: 1, workItems: 1, ciRuns: 1 });
    expect(view.html).toContain('Add per-tenant rate limiting');
  });

  it('recording a verdict patches the active-review region and issues zero platform calls', async () => {
    const { sidebar } = await makeSidebar();
    const htmlBefore = view.html;

    sidebar.setActiveReview(activeReview());

    // The whole point of task 2.1: no additional platform requests.
    expect(world.calls).toEqual({ changeRequests: 1, workItems: 1, ciRuns: 1 });
    // Patched in place, not a full document rebuild.
    expect(view.html).toBe(htmlBefore);
    expect(view.postMessage).toHaveBeenCalledTimes(1);
    const posted = view.postMessage.mock.calls[0]?.[0] as { type: string; regions: Record<string, string> };
    expect(posted.type).toBe('verdict:regions');
    expect(posted.regions['sidebar-active-review']).toContain('Refresh token can race');
    expect(posted.regions['sidebar-active-review']).toContain('#7 · Add per-tenant rate limiting');
  });

  it('recording ten verdicts in a row still issues zero platform calls', async () => {
    const { sidebar } = await makeSidebar();
    for (let i = 0; i < 10; i += 1) {
      sidebar.setActiveReview(activeReview({ counts: { accepted: i, rejected: 0, skipped: 0, undecided: 10 - i } }));
    }
    expect(world.calls).toEqual({ changeRequests: 1, workItems: 1, ciRuns: 1 });
    expect(view.postMessage).toHaveBeenCalledTimes(10);
  });

  it('a pending-review update, a thread update, a route change and an active-run update all patch and never fetch', async () => {
    const { sidebar } = await makeSidebar();

    sidebar.setPendingReview({ headline: '#7', context: 'feat/x', agent: 'agent', added: 1, removed: 0 });
    sidebar.setThreads({ headline: '#7', context: 'feat/x', summary: [], threads: [] });
    sidebar.setActiveRoute('dashboard');
    sidebar.setActiveRuns([{ key: 'k', label: '#7', lifecycle: 'investigating', elapsedMs: 0, progressMode: 'indeterminate', attention: 'none' }]);

    expect(world.calls).toEqual({ changeRequests: 1, workItems: 1, ciRuns: 1 });
    expect(view.postMessage).toHaveBeenCalledTimes(4);
  });

  it('clearing an active review falls back to the threads screen when threads are held (precedence)', async () => {
    const { sidebar } = await makeSidebar();
    sidebar.setThreads({ headline: '#7', context: 'feat/x', summary: [], threads: [{ id: 't1', title: 'A thread', meta: 'x.ts:1', status: 'awaiting', selected: false }] });
    sidebar.setActiveReview(activeReview());

    // Threads outrank triage — recomputed fresh each patch, so setting the
    // review while threads are held must not surface it underneath them.
    let posted = view.postMessage.mock.calls.at(-1)?.[0] as { regions: Record<string, string> };
    expect(posted.regions['sidebar-threads']).toContain('A thread');
    expect(posted.regions['sidebar-active-review']).toBe('');

    sidebar.setThreads(undefined);
    posted = view.postMessage.mock.calls.at(-1)?.[0] as { regions: Record<string, string> };
    expect(posted.regions['sidebar-threads']).toBe('');
    expect(posted.regions['sidebar-active-review']).toContain('Refresh token can race');

    expect(world.calls).toEqual({ changeRequests: 1, workItems: 1, ciRuns: 1 });
  });

  it('the change-request/work-item/CI-derived sections are byte-identical before and after triage', async () => {
    const { sidebar, podStore } = await makeSidebar();

    // Ground truth: what the lists screen should show, computed independently
    // from the exact data this test's fake connection served.
    const data: PodData = {
      pod: podStore.activePod as Pod,
      changeRequests: world.crs,
      workItems: world.workItems,
      ciRuns: [],
      fetchedAt: 0,
    };
    const expected = renderSidebarRegions(toSidebarViewState(data, [podStore.activePod as Pod]));

    sidebar.setActiveReview(activeReview());
    sidebar.setActiveReview(undefined);

    expect(world.calls).toEqual({ changeRequests: 1, workItems: 1, ciRuns: 1 });
    const lastPosted = view.postMessage.mock.calls.at(-1)?.[0] as { regions: Record<string, string> };
    // Lists (change requests + issues) and the nav's CR-derived count both
    // came from the same one fetch — a triage action, having never touched
    // either, must leave them exactly as they were.
    expect(lastPosted.regions['sidebar-active-review']).toBe(expected['sidebar-active-review']);
    expect(lastPosted.regions['sidebar-nav']).toBe(expected['sidebar-nav']);
  });

  it('a redraw inside the freshness window reads held data, fetches nothing, and does not reassign an identical document', async () => {
    const { sidebar } = await makeSidebar();
    const documentsBefore = view.assignments.filter((a) => a.member === 'html').length;
    view.postMessage.mockClear();

    sidebar.refresh();
    await flush();

    // The store serves a read inside the freshness window from the held copy
    // (`sidebar.refresh()` is a redraw; the ⟳ click is the one that fetches).
    expect(world.calls).toEqual({ changeRequests: 1, workItems: 1, ciRuns: 1 });
    // The held data renders what the page already shows (C75): no new document.
    expect(view.assignments.filter((a) => a.member === 'html')).toHaveLength(documentsBefore);
    expect(view.postMessage).not.toHaveBeenCalled();
    expect(view.html).toContain('Add per-tenant rate limiting');
  });

  it('a refresh past the window paints held data at once and revalidates behind it', async () => {
    const { sidebar, clock } = await makeSidebar();
    clock.t += 60_000;
    world.crs = [{ ...changeRequest(), title: 'Rename the tenant header' }];

    sidebar.refresh();
    // Stale-while-revalidate: the held copy is on screen before the fetch
    // lands — the reviewer never waits behind a revalidation.
    expect(view.html).toContain('Add per-tenant rate limiting');
    await flush();

    expect(world.calls).toEqual({ changeRequests: 2, workItems: 2, ciRuns: 2 });
    // The revalidation changed something, so the store's notification
    // repainted the lists from the new copy.
    expect(view.html).toContain('Rename the tenant header');
  });

  it('a poll that finds changed data repaints the sidebar without the sidebar fetching', async () => {
    const { appStore, activePod, clock } = await makeSidebar();
    clock.t += 60_000;
    world.crs = [{ ...changeRequest(), title: 'Rename the tenant header' }];

    // The notifier's tick, not a sidebar action (task 6.4).
    await appStore.revalidate(activePod);

    expect(world.calls).toEqual({ changeRequests: 2, workItems: 2, ciRuns: 2 });
    expect(view.html).toContain('Rename the tenant header');
  });

  it('a poll that finds nothing new repaints nothing', async () => {
    const { appStore, activePod, clock } = await makeSidebar();
    clock.t += 60_000;
    const htmlBefore = view.html;
    view.postMessage.mockClear();

    await appStore.revalidate(activePod);

    // The fetch happened — the data was stale — but nothing changed, so no
    // notification, no repaint, no disturbed view state (task 6.6).
    expect(world.calls).toEqual({ changeRequests: 2, workItems: 2, ciRuns: 2 });
    expect(view.html).toBe(htmlBefore);
    expect(view.postMessage).not.toHaveBeenCalled();
  });
});

describe('a stale result arriving late never overwrites a newer one', () => {
  it('a slow fetch for the previous pod lands after a pod switch and is discarded', async () => {
    const { VerdictSidebarProvider } = await import('./sidebar.js');
    const { AppStore } = await import('../app/appStore.js');
    const podA = pod();
    const podB: Pod = { ...pod(), id: 'gateway', name: 'Gateway squad', sources: [{ kind: 'repository', repoId: 'acme/gateway' }], repos: [{ id: 'acme/gateway', path: 'acme/gateway', name: 'gateway' }] };
    const pods = { active: podA };
    const podStore = { get activePod() { return pods.active; }, list: () => [podA, podB] } as unknown as PodStore;
    const appStore = new AppStore({
      podStore,
      secrets: {} as never,
      reviewHistory: { list: () => [] } as never,
      baseSeconds: () => 60,
      now: () => 1_000_000,
    });
    const sidebar = new VerdictSidebarProvider(podStore, {
      appStore,
      extensionUri: {} as never,
      globalState: { get: () => undefined, update: () => Promise.resolve() } as never,
      openCr: () => undefined,
    });

    // Pod A's fetch is slow: it starts, then stalls behind the gate.
    let open!: () => void;
    world.gate = new Promise<void>((resolve) => { open = resolve; });
    sidebar.resolveWebviewView(fakeWebviewView() as never);
    await Promise.resolve();
    await Promise.resolve();

    // The reviewer switches pods before it lands; pod B's fetch is fast.
    world.gate = undefined;
    pods.active = podB;
    world.crs = [{ ...changeRequest(), ref: { repoId: 'acme/gateway', number: '9' }, title: 'Harden the gateway timeout' }];
    sidebar.refresh();
    await flush();
    expect(view.html).toContain('Harden the gateway timeout');

    // Now pod A's slow fetch lands. Its result must not paint over pod B —
    // neither through render()'s sequence guard nor through the store
    // subscription, which is keyed to the active pod.
    world.crs = [changeRequest()];
    open();
    await flush();

    expect(view.html).toContain('Harden the gateway timeout');
    expect(view.html).not.toContain('Add per-tenant rate limiting');
    // The late result is still held for pod A itself — discarded from the
    // screen, not from the store.
    expect(appStore.peek('platform')?.changeRequests[0]?.title).toBe('Add per-tenant rate limiting');
  });
});

/**
 * Sidebar clicks answer at once and always end (C68). The page marks the clicked
 * control in the same frame; the host holds the busy keys and renders them into
 * every document it assigns, because a data landing reassigns the whole page and
 * wipes anything only the page knew. VS Code's progress bar on the view runs for
 * the clicks that wait on something. The reply is held open with a deferred
 * promise: the feedback must be up before it lands and gone after.
 */
describe('sidebar clicks answer at once and always end (C68)', () => {
  const SIDEBAR_VIEW = { location: { viewId: 'codeVerdict.sidebar' } };

  function gatewayPod(): Pod {
    return { ...pod(), id: 'gateway', name: 'Gateway squad', sources: [{ kind: 'repository', repoId: 'acme/gateway' }], repos: [{ id: 'acme/gateway', path: 'acme/gateway', name: 'gateway' }] };
  }

  async function makeTwoPodSidebar(options: { setActive?: (podId: string) => Promise<void>; upToDateMs?: number } = {}) {
    const { VerdictSidebarProvider } = await import('./sidebar.js');
    const { AppStore } = await import('../app/appStore.js');
    const podA = pod();
    const podB = gatewayPod();
    const pods = { active: podA, setActiveCalls: 0 };
    const podStore = {
      get activePod() { return pods.active; },
      list: () => [podA, podB],
      setActive: async (podId: string) => {
        pods.setActiveCalls += 1;
        await options.setActive?.(podId);
        pods.active = podId === podB.id ? podB : podA;
      },
    } as unknown as PodStore;
    const clock = { t: 1_000_000 };
    const appStore = new AppStore({
      podStore,
      secrets: {} as never,
      reviewHistory: { list: () => [] } as never,
      baseSeconds: () => 60,
      now: () => clock.t,
    });
    const sidebar = new VerdictSidebarProvider(podStore, {
      appStore,
      extensionUri: {} as never,
      globalState: { get: () => undefined, update: () => Promise.resolve() } as never,
      openCr: () => undefined,
      upToDateMs: options.upToDateMs ?? 20,
    } as never);
    sidebar.resolveWebviewView(fakeWebviewView() as never);
    return { sidebar, pods, clock, appStore };
  }

  /** The page armed and idle: every test below starts from a painted, ready sidebar. */
  async function readySidebar(options: Parameters<typeof makeTwoPodSidebar>[0] = {}) {
    const made = await makeTwoPodSidebar(options);
    await flush();
    view.messageHandler?.({ type: 'verdictReady' });
    view.postMessage.mockClear();
    return made;
  }

  function posted(type: string): Array<Record<string, unknown>> {
    return view.postMessage.mock.calls
      .map((call) => call[0] as Record<string, unknown>)
      .filter((message) => message.type === type);
  }

  it('a pod switch shows progress on the view, keeps its busy mark through a data landing, and ends with the switch', async () => {
    let finish!: () => void;
    const { pods, clock, appStore } = await readySidebar({ setActive: () => new Promise<void>((resolve) => { finish = resolve; }) });

    view.messageHandler?.({ type: 'selectPod', podId: 'gateway', busyKey: 'pod:gateway' });
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    expect(host.progress.calls).toEqual([SIDEBAR_VIEW]);
    expect(host.progress.open).toBe(1);

    // A data landing that changed something assigns the whole document again: the mark must be in it.
    clock.t += 3_600_000;
    world.crs = [{ ...changeRequest(), title: 'Rename the tenant header' }];
    await appStore.revalidate(pods.active);
    await flush();
    expect(view.html).toMatch(/data-busy="[^"]*pod:gateway/);

    finish();
    await flush();
    expect(host.progress.open).toBe(0);
    // The last document was painted before the click ended and is still
    // arming; the end of the click reaches the page as soon as it is ready,
    // as one patch, not as another whole document (C75).
    const documentsBefore = view.assignments.filter((a) => a.member === 'html').length;
    view.postMessage.mockClear();
    view.messageHandler?.({ type: 'verdictReady' });
    expect(posted('verdict:busy').at(-1)).toEqual({ type: 'verdict:busy', keys: [] });
    expect(view.assignments.filter((a) => a.member === 'html')).toHaveLength(documentsBefore);
  });

  it('a second click on a busy control is ignored', async () => {
    let finish!: () => void;
    const { pods } = await readySidebar({ setActive: () => new Promise<void>((resolve) => { finish = resolve; }) });

    view.messageHandler?.({ type: 'selectPod', podId: 'gateway', busyKey: 'pod:gateway' });
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    view.messageHandler?.({ type: 'selectPod', podId: 'gateway', busyKey: 'pod:gateway' });
    await flush();
    expect(pods.setActiveCalls).toBe(1);

    finish();
    await flush();
  });

  it('a cold open paints the loading placeholder once, even when a second read starts before the first lands', async () => {
    let open!: () => void;
    world.gate = new Promise<void>((resolve) => { open = resolve; });
    const { sidebar } = await makeTwoPodSidebar();
    await flush();
    sidebar.refresh();
    await flush();

    const placeholders = view.assignments.filter((a) => a.member === 'html' && a.html?.includes('Loading pull requests…'));
    expect(placeholders).toHaveLength(1);

    open();
    await flush();
    expect(view.html).not.toContain('Loading pull requests…');
    expect(view.html).toContain('Add per-tenant rate limiting');
  });

  /** The harness's reading of a rebuild: the whole document assigned again, nonces removed. */
  function documents(): string[] {
    return view.assignments
      .filter((a) => a.member === 'html')
      .map((a) => (a.html ?? '').replace(/nonce-[^'"\s;]+/g, 'nonce-X').replace(/nonce="[^"]*"/g, 'nonce="X"'));
  }
  function identicalDocuments(): number {
    const all = documents();
    return all.filter((html, index) => index > 0 && html === all[index - 1]).length;
  }

  it('a cold open assigns the document three times and never the same one twice, with changes arriving while the page arms', async () => {
    const { sidebar } = await makeTwoPodSidebar();
    // The fetch lands; the page that loads each document echoes verdictReady only later.
    sidebar.setActiveRoute(undefined);
    sidebar.setActiveRuns([]);
    await flush();
    sidebar.setActiveRuns([]);
    sidebar.refresh();
    await flush();

    // The script-free first document, the loading placeholder, the data.
    expect(documents()).toHaveLength(3);
    expect(identicalDocuments()).toBe(0);

    // What changed while the page armed arrives as one patch when it is ready.
    sidebar.setActiveRoute('dashboard');
    view.postMessage.mockClear();
    view.messageHandler?.({ type: 'verdictReady' });
    expect(posted('verdict:regions')).toHaveLength(1);
    expect(documents()).toHaveLength(3);
  });

  it('a pod switch assigns no identical document and none while the page arms', async () => {
    const { sidebar } = await readySidebar();
    const before = documents().length;
    world.crs = [{ ...changeRequest(), ref: { repoId: 'acme/gateway', number: '9' }, title: 'Harden the gateway timeout' }];

    view.messageHandler?.({ type: 'selectPod', podId: 'gateway', busyKey: 'pod:gateway' });
    sidebar.setActiveRuns([]);
    await flush();
    sidebar.setActiveRuns([]);
    await flush();

    // The loading placeholder, then the new pod's data.
    expect(documents().length - before).toBe(2);
    expect(identicalDocuments()).toBe(0);
    expect(view.html).toContain('Harden the gateway timeout');
  });

  it('a page that reloads while ready is repainted in full from held state', async () => {
    await readySidebar();
    const before = documents().length;

    view.messageHandler?.({ type: 'verdictReady' });

    expect(documents().length - before).toBe(1);
    expect(view.html).toContain('Add per-tenant rate limiting');
  });

  it('a pod switch names what it waits for before its fetch lands', async () => {
    await readySidebar();
    let open!: () => void;
    world.gate = new Promise<void>((resolve) => { open = resolve; });
    world.crs = [{ ...changeRequest(), ref: { repoId: 'acme/gateway', number: '9' }, title: 'Harden the gateway timeout' }];

    view.messageHandler?.({ type: 'selectPod', podId: 'gateway', busyKey: 'pod:gateway' });
    await flush();
    // The old pod's rows are gone and the list says what it is waiting for.
    expect(view.html).toContain('Loading pull requests…');
    expect(view.html).not.toContain('Add per-tenant rate limiting');
    expect(view.html).not.toContain('Harden the gateway timeout');

    open();
    await flush();
    expect(view.html).not.toContain('Loading pull requests…');
    expect(view.html).toContain('Harden the gateway timeout');
  });

  it('refresh shows progress and a stage line while it works, and ends without "Up to date" when it found something', async () => {
    // The first fetch is still on its way when the refresh is clicked.
    let open!: () => void;
    world.gate = new Promise<void>((resolve) => { open = resolve; });
    await makeTwoPodSidebar();
    await flush();
    // The loading placeholder is up and its page has armed.
    view.messageHandler?.({ type: 'verdictReady' });
    view.postMessage.mockClear();

    view.messageHandler?.({ type: 'refresh', busyKey: 'refresh' });
    await flush();
    expect(host.progress.calls).toEqual([SIDEBAR_VIEW]);
    expect(host.progress.open).toBe(1);
    expect(noticeTexts()).toContain('Checking for updates…');

    open();
    await flush();
    expect(host.progress.open).toBe(0);
    // The document the data landing assigned is still arming; once it is
    // ready it is told the stage line is over, and never "Up to date".
    view.postMessage.mockClear();
    view.messageHandler?.({ type: 'verdictReady' });
    expect(noticeTexts()).not.toContain('Checking for updates…');
    expect(noticeTexts()).not.toContain('Up to date');
    expect(view.html).toContain('Add per-tenant rate limiting');
  });

  /** Up to date is a notice patch while the page is armed, so read it from the posted regions. */
  function noticeTexts(): string {
    return posted('verdict:regions').map((message) => (message.regions as Record<string, string>)['sidebar-notice'] ?? '').join(' ');
  }

  it('a refresh over fresh held data fetches once, and answers "Up to date" for a moment when nothing changed', async () => {
    await readySidebar({ upToDateMs: 40 });
    const callsBefore = { ...world.calls };

    view.messageHandler?.({ type: 'refresh', busyKey: 'refresh' });
    await flush();
    expect(noticeTexts()).toContain('Up to date');
    expect(world.calls.changeRequests).toBe(callsBefore.changeRequests + 1);

    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(host.progress.open).toBe(0);
    expect(posted('verdict:regions').at(-1)?.regions).not.toHaveProperty('sidebar-notice', expect.stringContaining('Up to date'));
  });

  it('a refresh over fresh held data shows what the fetch found', async () => {
    await readySidebar({ upToDateMs: 40 });
    world.crs = [{ ...changeRequest(), title: 'Rename the tenant header' }];

    view.messageHandler?.({ type: 'refresh', busyKey: 'refresh' });
    await flush();
    expect(view.html).toContain('Rename the tenant header');
    expect(noticeTexts()).not.toContain('Up to date');
    expect(host.progress.open).toBe(0);
  });

  it('two refresh clicks during one fetch cost one fetch', async () => {
    await readySidebar({ upToDateMs: 20 });
    const callsBefore = world.calls.changeRequests;
    let open!: () => void;
    world.gate = new Promise<void>((resolve) => { open = resolve; });

    view.messageHandler?.({ type: 'refresh', busyKey: 'refresh' });
    view.messageHandler?.({ type: 'refresh', busyKey: 'refresh' });
    await flush();
    open();
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(world.calls.changeRequests).toBe(callsBefore + 1);
  });

  it('a refresh whose fetch fails shows the failure in the sidebar and ends', async () => {
    await readySidebar({ upToDateMs: 20 });
    let fail!: (error: Error) => void;
    world.gate = new Promise<void>((_resolve, reject) => { fail = reject; });

    view.messageHandler?.({ type: 'refresh', busyKey: 'refresh' });
    await flush();
    fail(new Error('offline'));
    await flush();

    expect(noticeTexts()).toContain('offline');
    expect(noticeTexts()).not.toContain('Up to date');
    expect(posted('verdict:busy').at(-1)).toEqual({ type: 'verdict:busy', keys: [] });
    expect(host.progress.open).toBe(0);
  });

  describe('refresh over a stale copy (the background fetch is still running)', () => {
    const OUTSIDE_THE_WINDOW = 3_600_000;

    /** Paints the held copy, moves the clock past its window and holds the revalidation open. */
    async function staleRefresh() {
      const made = await readySidebar({ upToDateMs: 40 });
      made.clock.t += OUTSIDE_THE_WINDOW;
      let land!: () => void;
      let fail!: (error: Error) => void;
      world.gate = new Promise<void>((resolve, reject) => { land = resolve; fail = reject; });
      view.messageHandler?.({ type: 'refresh', busyKey: 'refresh' });
      await flush();
      return { ...made, land, fail };
    }

    it('does not say "Up to date" before the background fetch lands', async () => {
      const { land } = await staleRefresh();
      expect(noticeTexts()).not.toContain('Up to date');
      expect(noticeTexts()).toContain('Checking for updates…');
      expect(host.progress.open).toBe(1);
      land();
      // Let the "Up to date" moment that follows end inside this test.
      await new Promise((resolve) => setTimeout(resolve, 120));
      expect(host.progress.open).toBe(0);
    });

    it('says "Up to date" once it lands with the same data', async () => {
      const { land } = await staleRefresh();
      land();
      await flush();
      expect(noticeTexts()).toContain('Up to date');
      await new Promise((resolve) => setTimeout(resolve, 120));
      expect(posted('verdict:regions').at(-1)?.regions).not.toHaveProperty('sidebar-notice', expect.stringContaining('Up to date'));
      expect(host.progress.open).toBe(0);
    });

    it('does not say "Up to date" once it lands with changed data', async () => {
      const { land } = await staleRefresh();
      world.crs = [{ ...changeRequest(), title: 'Rename the tenant header' }];
      land();
      await flush();
      expect(view.html).toContain('Rename the tenant header');
      expect(noticeTexts()).not.toContain('Up to date');
      expect(host.progress.open).toBe(0);
    });

    it('a failed fetch ends the refresh with the failure shown, not "Up to date"', async () => {
      const { fail } = await staleRefresh();
      fail(new Error('offline'));
      await flush();
      expect(noticeTexts()).not.toContain('Up to date');
      expect(noticeTexts()).toContain('offline');
      expect(host.progress.open).toBe(0);
    });
  });

  it('a click that fails shows the failure in the sidebar and ends: busy cleared, progress closed', async () => {
    await readySidebar({ setActive: () => Promise.reject(new Error('Could not save the pod')) });

    view.messageHandler?.({ type: 'selectPod', podId: 'gateway', busyKey: 'pod:gateway' });
    await flush();

    // The page is armed, so the failure arrives as a region patch, not a new document.
    const notices = posted('verdict:regions').map((message) => (message.regions as Record<string, string>)['sidebar-notice'] ?? '');
    expect(notices.join(' ')).toContain('Could not save the pod');
    expect(posted('verdict:busy').at(-1)).toEqual({ type: 'verdict:busy', keys: [] });
    expect(host.progress.open).toBe(0);
  });

  it('opening an issue is pressed until the browser answers, and a page that did not open says so', async () => {
    let land!: (opened: boolean) => void;
    host.openExternal = () => new Promise<boolean>((resolve) => { land = resolve; });
    await readySidebar();

    view.messageHandler?.({ type: 'openIssue', webUrl: 'https://github.example/acme/repo/issues/1', busyKey: 'issue:acme/repo#1' });
    await vi.waitFor(() => expect(land).toBeTypeOf('function'));
    expect(host.progress.open).toBe(1);

    land(false);
    await flush();
    expect(host.progress.open).toBe(0);
    const regions = posted('verdict:regions').map((message) => (message.regions as Record<string, string>)['sidebar-notice'] ?? '');
    expect(regions.join(' ')).toContain('Could not open the page');
    expect(posted('verdict:busy').at(-1)).toEqual({ type: 'verdict:busy', keys: [] });
  });

  it('opening a site link is pressed until the browser answers, and a page that did not open says so (C70)', async () => {
    let land!: (opened: boolean) => void;
    host.openExternal = () => new Promise<boolean>((resolve) => { land = resolve; });
    await readySidebar();

    view.messageHandler?.({ type: 'openWeb', url: 'https://github.example/acme/repo/pull/1', busyKey: 'web:https://github.example/acme/repo/pull/1' });
    await vi.waitFor(() => expect(land).toBeTypeOf('function'));
    expect(host.progress.open).toBe(1);

    land(false);
    await flush();
    expect(host.progress.open).toBe(0);
    const regions = posted('verdict:regions').map((message) => (message.regions as Record<string, string>)['sidebar-notice'] ?? '');
    expect(regions.join(' ')).toContain('Could not open the page');
    expect(posted('verdict:busy').at(-1)).toEqual({ type: 'verdict:busy', keys: [] });
  });

  it('an issue row with an address on another host is refused and VS Code is never asked (C70)', async () => {
    const opened = vi.fn(() => Promise.resolve(true));
    host.openExternal = opened;
    await readySidebar();

    view.messageHandler?.({ type: 'openIssue', webUrl: 'https://example.test/issues/1', busyKey: 'issue:acme/repo#1' });
    await flush();

    expect(opened).not.toHaveBeenCalled();
    const regions = posted('verdict:regions').map((message) => (message.regions as Record<string, string>)['sidebar-notice'] ?? '');
    expect(regions.join(' ')).toContain('Could not open the page');
  });

  it('a site link whose address is not a web address never reaches VS Code (C70)', async () => {
    const opened = vi.fn(() => Promise.resolve(true));
    host.openExternal = opened;
    await readySidebar();

    view.messageHandler?.({ type: 'openWeb', url: 'javascript:alert(1)', busyKey: 'web:x' });
    await flush();

    expect(opened).not.toHaveBeenCalled();
    const regions = posted('verdict:regions').map((message) => (message.regions as Record<string, string>)['sidebar-notice'] ?? '');
    expect(regions.join(' ')).toContain('Could not open the page');
  });

  it('opening an issue that opens clears the pressed mark and shows no notice', async () => {
    let land!: (opened: boolean) => void;
    host.openExternal = () => new Promise<boolean>((resolve) => { land = resolve; });
    await readySidebar();

    view.messageHandler?.({ type: 'openIssue', webUrl: 'https://github.example/acme/repo/issues/1', busyKey: 'issue:acme/repo#1' });
    await vi.waitFor(() => expect(land).toBeTypeOf('function'));
    land(true);
    await flush();

    const regions = posted('verdict:regions').map((message) => (message.regions as Record<string, string>)['sidebar-notice'] ?? '');
    expect(regions.join(' ')).not.toContain('Could not open the page');
    expect(posted('verdict:busy').at(-1)).toEqual({ type: 'verdict:busy', keys: [] });
  });
});
