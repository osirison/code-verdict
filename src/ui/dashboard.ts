import * as crypto from 'node:crypto';
import * as vscode from 'vscode';
import { COMMANDS } from '../commands';
import type { AppStore } from '../app/appStore';
import type { PodStore } from '../app/pods';
import { repoIdsOf } from '../app/podQuery';
import type { DashboardMessage } from './dashboardHtml';
import { renderDashboardBody, renderDashboardErrorHtml, renderDashboardHtml, renderDashboardLoadingHtml, renderFallbackHtml, renderLoadFailure } from './dashboardHtml';
import type { DashboardDeps } from './dashboardState';
import { toViewState } from './dashboardState';
import { AppSurface, type AppRoute } from './appSurface';
import { tryGetProvider } from '../platform/registry';
import { NEUTRAL_VOCABULARY } from '../platform/provider';
import { openWebLink } from './openPage';
import { repoCountOf, stageText, UP_TO_DATE_MS } from './vocab';

export class DashboardPanel {
  private static current: DashboardPanel | undefined;

  static async show(podStore: PodStore, appStore: AppStore, deps: DashboardDeps = {}): Promise<void> {
    if (DashboardPanel.current && !DashboardPanel.current.disposed) {
      AppSurface.reveal();
      await DashboardPanel.current.refresh();
      return;
    }
    // Naming doc: the editor tab reads "Verdict: Dashboard".
    const route = AppSurface.show('dashboard', 'Verdict: Dashboard');
    DashboardPanel.current = new DashboardPanel(route, podStore, appStore, deps);
    await DashboardPanel.current.refresh();
  }

  static async refreshIfOpen(): Promise<void> {
    await DashboardPanel.current?.refresh();
  }

  private disposed = false;
  private refreshSeq = 0;
  /** How many times the store has told this screen that data changed (a refresh that adds none found nothing new). */
  private landed = 0;
  /** First refresh on this instance paints the loading skeleton (#39); see refresh(). */
  private painted = false;
  /** The store subscription below — dropped with the route, or a dead
   * dashboard would keep repainting the panel over whatever replaced it. */
  private readonly storeWatch: { dispose(): void };

  private constructor(
    private readonly route: AppRoute,
    private readonly podStore: PodStore,
    private readonly appStore: AppStore,
    private readonly deps: DashboardDeps,
  ) {
    // Pod data now reaches this screen through the store (task 6.4): a poll
    // or another screen's fetch that changed the active pod's data repaints
    // the dashboard from the held copy — the refresh below finds a fresh
    // entry and issues nothing. Guarded by pod id so a late revalidation for
    // a pod no longer active cannot repaint over the active pod's screen.
    this.storeWatch = appStore.subscribe((data) => {
      if (this.disposed) return;
      this.landed += 1;
      if (data.pod.id === this.podStore.activePod?.id) void this.refresh();
    });
    route.onLeave(() => {
      this.disposed = true;
      this.storeWatch.dispose();
      if (DashboardPanel.current === this) DashboardPanel.current = undefined;
    });
    // The document reloaded underneath this route (issue #39 follow-up) —
    // e.g. "Developer: Reload Webviews" recreates the webview from the
    // stored (possibly stale) html. `painted` is already true, so this
    // re-fetches and repaints in full rather than reshowing the skeleton.
    route.onReload(() => void this.refresh());
    // The first stage names the platform's own nouns: a pod switch's is the
    // pod being switched to, which is not the active pod yet.
    route.onStageVocabulary((rawMessage) => {
      const message = rawMessage as { type?: unknown; podId?: unknown };
      const target = message.type === 'selectPod'
        ? this.podStore.list().find((candidate) => candidate.id === message.podId)
        : undefined;
      const pod = target ?? this.podStore.activePod;
      return pod ? tryGetProvider(pod.providerId)?.vocabulary : undefined;
    });
    // Handlers return their work (C68): the dispatcher tells the page the click
    // is done only once the screen shows the result or its own error state.
    route.onMessage(async (rawMessage) => {
      const message = rawMessage as DashboardMessage;
      switch (message.type) {
        case 'refresh':
          await this.refreshNow();
          break;
        case 'switchPod':
          void vscode.commands.executeCommand(COMMANDS.switchPod);
          break;
        case 'selectPod':
          await this.selectPod(message.podId);
          break;
        case 'addRepos':
          void vscode.commands.executeCommand(COMMANDS.addProject);
          break;
        case 'filters':
          void vscode.window.showInformationMessage(
            'Verdict: dashboard filters beyond scope and repository arrive with issue #8.',
          );
          break;
        case 'openCr':
          if (this.deps.openCr) {
            this.deps.openCr({ repoId: message.repoId, number: message.number }, message.submitted);
          } else {
            void vscode.commands.executeCommand(COMMANDS.openReview);
          }
          break;
        case 'openChangeset':
          this.deps.openChangeset?.(message.changesetId);
          break;
        case 'openWeb':
          // Not caught here: a page that did not open ends the click with the
          // error on the stage line (see PageNotOpenedError).
          await openWebLink(this.podStore.activePod, message.url);
          break;
        case 'newChangeset':
          this.deps.createChangeset?.();
          break;
      }
    });
  }

  /**
   * The ⟳ button. Distinct from `refresh()` because a person asking for fresh
   * data must always get a fetch — see `AppStore.forceRefresh`.
   */
  async refreshNow(): Promise<void> {
    const pod = this.podStore.activePod;
    if (!pod) {
      await this.refresh();
      return;
    }
    const landedBefore = this.landed;
    // A failure is not swallowed: it rejects, the dispatcher answers the
    // click `ok: false` with the reason, and the stage line shows it with Retry.
    await this.appStore.forceRefresh(pod);
    await this.refresh();
    // The store tells subscribers only when data changed, so no landing means
    // the fetch found nothing new. Say so for a moment: no extra platform call.
    if (this.landed === landedBefore && !this.disposed) {
      this.route.stage(stageText('upToDate'));
      await new Promise((resolve) => setTimeout(resolve, this.deps.upToDateMs ?? UP_TO_DATE_MS));
    }
  }

  /** Pod menu pick: the old pod's rows go, a placeholder names the wait, a failure is shown here. */
  private async selectPod(podId: string): Promise<void> {
    try {
      await this.podStore.setActive(podId);
      this.deps.onPodChanged?.();
    } catch (e) {
      this.showLoadFailure(e);
      return;
    }
    await this.refresh({ placeholder: true });
  }

  private showLoadFailure(e: unknown): void {
    const pod = this.podStore.activePod;
    if (!pod) return;
    const vocabulary = tryGetProvider(pod.providerId)?.vocabulary ?? NEUTRAL_VOCABULARY;
    this.route.setHtml(renderDashboardErrorHtml(
      pod.name,
      repoCountOf(vocabulary, repoIdsOf(pod).length),
      renderLoadFailure(e, vocabulary),
      crypto.randomBytes(16).toString('hex'),
    ));
  }

  async refresh(options: { placeholder?: boolean } = {}): Promise<void> {
    // Guard both races: writes after disposal throw, and a slow older fetch
    // must never repaint over a newer one (e.g. after a pod switch).
    const seq = ++this.refreshSeq;
    const canRender = (): boolean => !this.disposed && seq === this.refreshSeq;

    const pod = this.podStore.activePod;
    if (!pod) {
      if (canRender()) {
        this.route.setHtml(renderFallbackHtml(
          '<p>No pod configured. Run "Verdict: Sign in" first.</p>',
        ));
      }
      return;
    }
    // The store serves this read (task 6.1): held data paints at once — even
    // a stale entry, which revalidates behind the paint, the subscription in
    // the constructor repainting if that changed anything. Only a pod never
    // fetched leaves the reviewer waiting on the interactive fetch below.
    const read = this.appStore.read(pod);
    // First paint on navigation (#39): the pod name and a repo-count meta
    // line are known synchronously, so show the real header immediately
    // instead of leaving the previous screen frozen for the whole fetch. A
    // fresh DashboardPanel is created on every navigation to the dashboard
    // (AppSurface.activate leaves the previous route), so painted === false
    // means exactly "arrived here by navigation" — the ⟳ refresh button
    // never re-triggers this skeleton. Skipped when the store holds data:
    // held data must paint immediately, not behind a loading state.
    // A pod switch (C68) also shows it: the old pod's rows must not stay up
    // while the new pod's data is fetched.
    if ((!this.painted || options.placeholder) && !read.data) {
      const vocabulary = tryGetProvider(pod.providerId)?.vocabulary ?? NEUTRAL_VOCABULARY;
      this.route.setHtml(renderDashboardLoadingHtml(
        pod.name,
        repoCountOf(vocabulary, repoIdsOf(pod).length),
        crypto.randomBytes(16).toString('hex'),
        stageText('loadingChangeRequests', vocabulary),
      ));
    }
    this.painted = true;
    try {
      const data = read.data ?? (await read.fetch!);
      if (!canRender()) return;
      const nonce = crypto.randomBytes(16).toString('hex');
      const submitted = this.deps.submittedRefs?.() ?? new Set<string>();
      const podOptions = this.podStore.list().map((candidate) => ({
        id: candidate.id,
        name: candidate.name,
        active: candidate.id === pod.id,
        meta: repoCountOf(
          tryGetProvider(candidate.providerId)?.vocabulary ?? NEUTRAL_VOCABULARY,
          repoIdsOf(candidate).length,
        ),
      }));
      // The one place that already knows which change requests are still open,
      // for the repositories this pod covers. A retained review for one that
      // closed is not going to be re-opened to read.
      void this.deps.pruneRetained?.(repoIdsOf(pod), data.changeRequests.map((cr) => cr.ref));
      const state = toViewState(
        { ...data, podOptions },
        Date.now(),
        submitted,
        this.deps.changesetOptions?.(),
        this.deps.reviewRuns?.(),
        this.deps.activeRuns?.(),
      );
      // Patch the region in place rather than replacing the whole document
      // (#39) — falling back to setHtml only when the page has not yet
      // signalled ready is exactly today's always-full-render behaviour.
      if (!this.route.postRegions({ 'db-body': renderDashboardBody(state) })) {
        this.route.setHtml(renderDashboardHtml(state, nonce));
      }
    } catch (e) {
      if (!canRender()) return;
      // The failure is told in the provider's own nouns, the same way the
      // loading skeleton above resolves them, with a Retry (C68).
      this.showLoadFailure(e);
    }
  }
}
