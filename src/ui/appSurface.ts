import * as crypto from 'node:crypto';
import * as vscode from 'vscode';
import { renderShellDocument } from './appShell';
import { extractRouteRegions } from './theme';
import { clickAction, clickActionKey, clickErrorText } from './clickFeedback';
import { recordPageClick, startHostClick, type HostClickTimer } from './clickTiming';
import { stageText, type Vocabulary } from './vocab';

/**
 * A screen's message handler. It may return its promise: the dispatcher waits
 * for every handler to settle and then tells the page the click is done (C68),
 * so a handler that returns `void` is answered as soon as it returns. Screens
 * move over one by one by returning their promise instead of `void`ing it.
 */
type MessageHandler = (message: unknown) => void | Promise<unknown>;

/** Click ids the host makes start with this; a page's own are `<salt>-<n>`, which cannot (see `CLICK_SCRIPT`). */
const HOST_CLICK_PREFIX = 'h:';

export interface AppRoute {
  readonly panel: vscode.WebviewPanel;
  onMessage(handler: MessageHandler): void;
  /**
   * Posts a later stage line for the click this route is handling right now
   * ("Checking the model..." after the first stage the action table gave it).
   * Text comes from `stageText` in `vocab.ts`. Goes to the newest click of
   * this route that is not done; does nothing when there is none (a handler
   * running for a palette command, a debounce, or after done).
   */
  stage(text: string): void;
  /**
   * Tells the dispatcher which platform's words the first stage of a click on
   * this route uses ("Loading merge requests…" on GitLab). Asked with the
   * click's message, before any handler runs, so a pod switch can answer with
   * the pod being switched to; `undefined` keeps the neutral words.
   */
  onStageVocabulary(resolve: (message: unknown) => Vocabulary | undefined): void;
  /**
   * A click the host makes itself: a palette command, key chord or status-bar
   * segment acting on this screen. The page posted nothing, so the host makes the
   * click id (`h:` prefix, which the page recognises) and answers it exactly like
   * a page click: the action table's first stage (or "Working…"), the handlers
   * run with the bare message, then done. Resolves when done is sent; never
   * rejects (a failure becomes done with `ok: false`). Does nothing when this
   * route is no longer the active one.
   */
  command(message: unknown): Promise<void>;
  onLeave(handler: () => void): void;
  /**
   * Fires when this route's document reloads out from under it — "Developer:
   * Reload Webviews", or dragging the Verdict tab into another editor group.
   * VS Code recreates the webview from the *stored* `webview.html`, which a
   * region patch never touches (only `setHtml` does), so the recreated DOM
   * is whatever was last full-rendered — stale once a patch has landed since.
   * Its REGIONS_SCRIPT re-arms and posts `verdictReady` again; arriving
   * while the surface already thought it was ready means exactly that a
   * reload happened, not a duplicate signal. `ready` is reset to false
   * first, so a handler's normal repaint path (refresh()/render()) falls
   * back to a full `setHtml` — which reassigns the whole shell — on its
   * own; no separate "force full" signal needed anywhere (issue #39
   * follow-up).
   */
  onReload(handler: () => void): void;
  /**
   * Shows this route's page. Under the resident shell (design D7) this no
   * longer means assigning the document it is given: when the loaded shell
   * has signalled ready, the route's content and breadcrumb are lifted out
   * of the rendered document (its `renderPage` markers) and patched into
   * `#app-route`/`#app-breadcrumb` — navigation stops paying for a full
   * document per route. When the shell is not ready — first paint, after a
   * reload, after a marker-less fallback page took over — the shell document
   * (the union of every route's CSS and script, `appShell.ts`) is assigned
   * whole with this route's content already in place, and the route is
   * marked not-ready until the new page's REGIONS_SCRIPT echoes back
   * `verdictReady` (#39). A document without the markers
   * (`renderFallbackHtml`'s script-free error pages) is assigned verbatim.
   */
  setHtml(html: string): void;
  /**
   * Patches only the named regions into the currently-loaded page instead of
   * a full document replace — the fix for #39 (navigation waiting on a fetch
   * left the previous screen frozen the whole time).
   *
   * Returns false when the page has not yet signalled ready, and also when
   * `#app-route` currently holds a different route's content (this route was
   * just navigated to, so its region ids are not in the DOM for a patch to
   * find); the caller must fall back to a full `setHtml()` — which itself
   * patches when it can — so readiness is never load-bearing for
   * correctness, only for avoiding an unnecessary full render.
   *
   * A patch queued by a route that is no longer `AppSurface.active` (the
   * reviewer navigated away while the fetch was in flight) is dropped
   * silently and this still returns true: falling back to setHtml() here
   * would repaint whatever screen is now showing with this stale route's
   * html, which is worse than doing nothing.
   */
  postRegions(regions: Record<string, string>): boolean;
}

interface ActiveRoute {
  id: string;
  /** The tab title from `AppSurface.show`, reused as the shell document's <title>. */
  title: string;
  handlers: MessageHandler[];
  /** Click ids the page has sent for this route and not yet been answered, oldest first. */
  pendingClicks: string[];
  leaveHandlers: Array<() => void>;
  /** Names the platform's words for a click's first stage (`AppRoute.onStageVocabulary`). */
  stageVocabulary?: (message: unknown) => Vocabulary | undefined;
  /** Fired when a second `verdictReady` arrives while already `ready` (#39 follow-up). */
  reloadHandlers: Array<() => void>;
  back?: () => void;
}

export class AppSurface {
  private static current: AppSurface | undefined;
  private static readonly routeListeners = new Set<(route?: string) => void>();

  static show(id: string, title: string, back?: () => void): AppRoute {
    const surface = AppSurface.current ??= new AppSurface();
    const route = surface.activate(id, title, back);
    return {
      panel: surface.panel,
      onMessage: (handler) => surface.active?.handlers.push(handler),
      stage: (text) => {
        const clickId = route.pendingClicks.at(-1);
        if (clickId === undefined) return;
        surface.clickTimers.get(clickId)?.stage(text);
        surface.post({ type: 'verdict:stage', clickId, stage: text });
      },
      onStageVocabulary: (resolve) => {
        if (surface.active) surface.active.stageVocabulary = resolve;
      },
      command: async (message) => {
        if (surface.active !== route) return;
        const body = typeof message === 'object' && message !== null ? message : {};
        await surface.dispatch({ ...body, clickId: `${HOST_CLICK_PREFIX}${++surface.hostClicks}` });
      },
      onLeave: (handler) => surface.active?.leaveHandlers.push(handler),
      onReload: (handler) => surface.active?.reloadHandlers.push(handler),
      setHtml: (html) => {
        const regions = extractRouteRegions(html);
        if (regions && surface.ready) {
          // The navigation patch (task 8.4): the shell is loaded and armed,
          // so entering a route swaps #app-route and the breadcrumb instead
          // of the incoming route assigning a document. This is the whole
          // point of the resident shell — the union CSS and scripts stay
          // loaded, and only the route's markup crosses the IPC boundary.
          surface.loadedRouteId = route.id;
          // routeKey rides the navigation patch only, never postRegions
          // (task 9.4): it is what lets the page save the departed route's
          // view state and reapply this route's, keyed by the same id the
          // surface routes by. A same-route setHtml carries it too and the
          // page sees no change — deliberately, so a full re-render of the
          // showing screen is a patch like any other, not a route entry.
          void surface.panel.webview.postMessage({
            type: 'verdict:regions',
            routeKey: route.id,
            regions: { 'app-breadcrumb': regions.crumb, 'app-route': regions.route },
          });
          return;
        }
        // Not ready (first paint, post-reload, or a fallback page holds the
        // webview): assign a full document — the shell with this route's
        // content already in place, so nothing waits on a patch the page
        // could not receive yet. A marker-less page (renderFallbackHtml) is
        // assigned verbatim; it carries no REGIONS_SCRIPT, so readiness
        // stays down and the next marked render assigns a fresh shell.
        surface.ready = false;
        surface.loadedRouteId = regions ? route.id : undefined;
        surface.panel.webview.html = regions
          ? renderShellDocument({
            title: route.title,
            nonce: crypto.randomBytes(16).toString('hex'),
            regions,
            routeKey: route.id,
          })
          : html;
      },
      postRegions: (regions) => {
        if (surface.active !== route) return true;
        if (!surface.ready || surface.loadedRouteId !== route.id) return false;
        void surface.panel.webview.postMessage({ type: 'verdict:regions', regions });
        return true;
      },
    };
  }

  static reveal(): boolean {
    if (!AppSurface.current) return false;
    AppSurface.current.panel.reveal();
    return true;
  }

  /**
   * Reveal the surface and post into whatever screen is active (the `? keys`
   * status-bar segment reaches the keyboard overlay this way). Reveal first —
   * posting into a hidden panel would open nothing the user can see.
   */
  static postToActive(message: unknown): boolean {
    const surface = AppSurface.current;
    if (!surface) return false;
    surface.panel.reveal();
    void surface.panel.webview.postMessage(message);
    return true;
  }

  static onDidChangeRoute(listener: (route?: string) => void): vscode.Disposable {
    AppSurface.routeListeners.add(listener);
    return { dispose: () => AppSurface.routeListeners.delete(listener) };
  }

  private readonly panel = vscode.window.createWebviewPanel(
    'codeVerdict.app',
    'Verdict',
    vscode.ViewColumn.One,
    { enableScripts: true, retainContextWhenHidden: true },
  );
  private active?: ActiveRoute;
  /**
   * Whether the loaded document's REGIONS_SCRIPT has armed itself. A
   * property of THIS SURFACE, not of the active route (task 8.3): under the
   * resident shell the document survives navigation, so readiness carried on
   * the route — reset per route change, as it was before D7 — would make the
   * first patch after every navigation report not-ready and fall back to a
   * full assignment, rebuilding the per-route documents the shell exists to
   * remove while appearing to work. Reset only when a document is actually
   * assigned or the webview reports it was recreated.
   */
  private ready = false;
  /**
   * Which route's content currently occupies `#app-route`. Gates
   * `postRegions`: after a navigation the shell is armed but still shows the
   * previous route, so a patch aimed at the incoming route's region ids
   * would find nothing and silently leave the old screen up — the mismatch
   * makes it report not-ready instead, and the setHtml fallback swaps the
   * route in.
   */
  private loadedRouteId?: string;
  /** Host-side timers for clicks in flight; empty unless `codeVerdict.trace.timing` is on. */
  private readonly clickTimers = new Map<string, HostClickTimer>();
  /** Counts the clicks the host made itself (`AppRoute.command`); gives each its own id. */
  private hostClicks = 0;

  private constructor() {
    this.panel.webview.onDidReceiveMessage((message: unknown) => this.dispatch(message));
    this.panel.onDidDispose(() => {
      this.leaveActiveRoute();
      AppSurface.current = undefined;
      AppSurface.notifyRoute();
    });
  }

  /** Posts to the page; a panel that is already gone is not an error. */
  private post(message: unknown): void {
    try {
      void Promise.resolve(this.panel.webview.postMessage(message)).catch(() => undefined);
    } catch {
      // Disposed webview: nobody is left to tell.
    }
  }

  /**
   * One message from the page. Synchronous for the ready handshake and back
   * (tests and callers rely on their effect landing in the same tick); a click
   * (a message carrying `clickId`) is answered with a first stage before any
   * handler runs and a `verdict:done` once every handler has settled, success
   * or failure (C68). A message without a clickId is never answered, and a
   * failing handler for it rejects as it always did.
   */
  private async dispatch(message: unknown): Promise<void> {
    if (isReadyMessage(message)) {
      // The armed signal from REGIONS_SCRIPT (#39). Return early like
      // appBack below — never fall through to route handlers, or every
      // page load would also dispatch as a message to whatever screen is
      // active. Never a click, so it gets no done.
      if (this.active) {
        if (this.ready) {
          // A second arrival while already ready is not a duplicate — the
          // document was recreated out from under this route (see
          // AppRoute.onReload above). Reset readiness first so a handler's
          // own repaint falls back to setHtml rather than trusting this
          // fresh, possibly-stale DOM to accept a patch.
          this.ready = false;
          for (const handler of this.active.reloadHandlers) handler();
        } else {
          this.ready = true;
        }
      }
      return;
    }
    // The page's own duration report: not a click, not for any screen.
    if (isTimingMessage(message)) {
      recordPageClick(message);
      return;
    }

    const route = this.active;
    const clickId = clickIdOf(message);
    const body = clickId === undefined ? message : withoutClickId(message);
    if (clickId !== undefined && route) {
      route.pendingClicks.push(clickId);
      const key = clickActionKey(route.id, typeOf(body));
      const timer = startHostClick(key);
      if (timer) this.clickTimers.set(clickId, timer);
      // The first stage goes out before any handler runs, so the page has
      // the words in hand if the click is still pending 100 ms later.
      // A click the host made has no page control to mark, so the stage is how
      // the page learns of it at all: a command with no stage of its own says
      // "Working…" and the page shows the line only if it is still pending 100 ms on.
      const first = clickAction(key).stage ?? (clickId.startsWith(HOST_CLICK_PREFIX) ? 'working' : undefined);
      if (first !== undefined) {
        // A resolver that throws must not cost the click its answer.
        let vocabulary: Vocabulary | undefined;
        try {
          vocabulary = route.stageVocabulary?.(body);
        } catch {
          vocabulary = undefined;
        }
        const text = stageText(first, vocabulary);
        timer?.stage(text);
        this.post({ type: 'verdict:stage', clickId, stage: text });
      }
    }

    let failure: { reason: unknown } | undefined;
    try {
      if (isBackMessage(body)) {
        route?.back?.();
      } else {
        // Same tick, same order as before; a handler that throws
        // synchronously becomes a rejection like any other.
        const results = (route?.handlers ?? []).map((handler) => {
          try {
            return Promise.resolve(handler(body));
          } catch (error) {
            return Promise.reject(error);
          }
        });
        const settled = await Promise.allSettled(results);
        const rejected = settled.find((result): result is PromiseRejectedResult => result.status === 'rejected');
        if (rejected) failure = { reason: rejected.reason };
      }
    } catch (error) {
      failure = { reason: error };
    } finally {
      if (clickId !== undefined) {
        const pending = route?.pendingClicks;
        const at = pending?.indexOf(clickId) ?? -1;
        if (pending && at >= 0) pending.splice(at, 1);
        this.clickTimers.get(clickId)?.done(!failure);
        this.clickTimers.delete(clickId);
        this.post(failure
          ? { type: 'verdict:done', clickId, ok: false, error: clickErrorText(failure.reason) }
          : { type: 'verdict:done', clickId, ok: true });
      }
    }
    // Without a clickId nobody is told, so the failure stays loud: it rejects
    // out of the listener exactly as the handler's own rejection used to.
    if (failure && clickId === undefined) throw failure.reason;
  }

  /**
   * Switches the active route. Deliberately does NOT touch `this.ready`
   * (task 8.4): the shell document survives the route change, so the
   * incoming route's first render — every screen renders immediately on
   * entry — goes through its `setHtml`, which patches `#app-route` and the
   * breadcrumb into the armed shell instead of assigning a document. The
   * `loadedRouteId` mismatch is what routes that try `postRegions` first
   * bounce off, into that same setHtml fallback.
   */
  private activate(id: string, title: string, back?: () => void): ActiveRoute {
    if (this.active?.id !== id) {
      this.leaveActiveRoute();
      this.active = { id, title, handlers: [], pendingClicks: [], leaveHandlers: [], reloadHandlers: [], back };
    } else {
      this.active.back = back;
      this.active.title = title;
    }
    this.panel.title = title;
    this.panel.reveal(vscode.ViewColumn.One, true);
    AppSurface.notifyRoute(id.split(':')[0]);
    return this.active;
  }

  private static notifyRoute(route?: string): void {
    for (const listener of AppSurface.routeListeners) listener(route);
  }

  private leaveActiveRoute(): void {
    const route = this.active;
    this.active = undefined;
    for (const handler of route?.leaveHandlers ?? []) handler();
  }
}

function isBackMessage(message: unknown): boolean {
  return typeof message === 'object' && message !== null && 'type' in message
    && (message as { type?: unknown }).type === 'appBack';
}

function isTimingMessage(message: unknown): boolean {
  return typeOf(message) === 'verdict:clickTiming';
}

function typeOf(message: unknown): string {
  const type = typeof message === 'object' && message !== null ? (message as { type?: unknown }).type : undefined;
  return typeof type === 'string' ? type : '';
}

/** The page's click id, when it is a sane string; anything else is treated as no click. */
function clickIdOf(message: unknown): string | undefined {
  if (typeof message !== 'object' || message === null) return undefined;
  const id = (message as { clickId?: unknown }).clickId;
  return typeof id === 'string' && id.length > 0 && id.length <= 64 ? id : undefined;
}

function withoutClickId(message: unknown): unknown {
  const rest = { ...(message as Record<string, unknown>) };
  delete rest.clickId;
  return rest;
}

function isReadyMessage(message: unknown): boolean {
  return typeof message === 'object' && message !== null && 'type' in message
    && (message as { type?: unknown }).type === 'verdictReady';
}