/**
 * The Posted-reviews panel (spec §9): joins the review history with live
 * discussions, one connection per pod, statuses derived per thread.
 */
import * as crypto from 'node:crypto';
import * as vscode from 'vscode';
import { connectionForPod } from '../app/connections';
import type { PodStore } from '../app/pods';
import type { PostedReviewView } from '../app/postedReviews';
import { ThreadFlags, buildPostedReview, composeSecondOpinion, crKey } from '../app/postedReviews';
import { ReviewHistory } from '../app/reviewHistory';
import { repoPageUrl, webLinkFor } from '../app/webLinks';
import type { KeyValueStore, SecretStore } from '../app/storage';
import { getProvider } from '../platform/registry';
import { NEUTRAL_VOCABULARY } from '../platform/provider';
import { formatAge } from './dashboardState';
import { renderFallbackHtml } from './dashboardHtml';
import type { PostedMessage, PostedRow, PostedViewState } from './postedReviewsHtml';
import { renderPostedReviewsHtml, renderPostedReviewsRegions } from './postedReviewsHtml';
import {
  buildPostedRows,
  concedeThreadView,
  countArchived,
  countWaitingOnYou,
  patchThreadInRows,
  replyDraftKey,
  replyThreadView,
  resolveThreadView,
  selectedPostedRow,
  visiblePostedRows,
} from './postedReviewsState';
import { AppSurface, type AppRoute } from './appSurface';
import { openWebLink, PageNotOpenedError } from './openPage';
import { stageText } from './vocab';
import type { SidebarThread, SidebarThreads } from './sidebarHtml';
import { COMMANDS } from '../commands';

export interface PostedReviewsDeps {
  podStore: PodStore;
  secrets: SecretStore;
  globalState: KeyValueStore;
  /** Re-run agent on the fix — routes back into the review flow. */
  openReviewFlow: (ref: { repoId: string; number: string }) => void;
  /** Spec §9: the sidebar mirrors this screen's threads while it is open. */
  onSidebarThreads?: (threads?: SidebarThreads) => void;
}

export class PostedReviewsPanel {
  private static current: PostedReviewsPanel | undefined;

  static async show(
    deps: PostedReviewsDeps,
    focusRef?: { repoId: string; number: string },
  ): Promise<void> {
    if (PostedReviewsPanel.current && !PostedReviewsPanel.current.disposed) {
      PostedReviewsPanel.current.focusRef = focusRef;
      AppSurface.reveal();
      await PostedReviewsPanel.current.refresh();
      return;
    }
    const route = AppSurface.show('posted', 'Verdict: Posted reviews', () => void vscode.commands.executeCommand(COMMANDS.openDashboard));
    PostedReviewsPanel.current = new PostedReviewsPanel(route, deps);
    PostedReviewsPanel.current.focusRef = focusRef;
    await PostedReviewsPanel.current.refresh();
  }

  static async refreshIfOpen(): Promise<void> {
    await PostedReviewsPanel.current?.refresh();
  }

  private disposed = false;
  private refreshSeq = 0;
  /** First refresh on this instance paints the loading skeleton (#39); see refresh(). */
  private painted = false;
  private focusRef?: { repoId: string; number: string };
  private pod?: ReturnType<PodStore['list']>[number];
  /** Every row, archived included — the filter narrows this at render time. */
  private rows: PostedRow[] = [];
  /**
   * The filter lives here rather than in the page, unlike the dashboard's
   * scope/repo chips: those only hide DOM nodes, while the visible set here
   * decides which review is selected, which threads the detail panel renders
   * and what the sidebar mirrors. A page-side filter would leave all three
   * pointing at a row nobody can see.
   */
  private showArchived = false;
  /** Selection by ref, so it survives the filter changing the visible set. */
  private selectedRef?: { repoId: string; number: string };
  private expandedThreadId?: string;
  private opinions: Record<string, string> = {};
  /** threadId → why its last resolve, reopen, concede or reply failed; cleared by the next try or a fetch. */
  private threadErrors: Record<string, string> = {};
  /**
   * `replyDraftKey(...)` → in-progress reply text (issue #46 task 9.3): the
   * only copy of a half-typed reply once patching (task 7.4) replaces
   * `refresh()`'s full rebuild — without it, patching one thread's status
   * would re-render every reply field, including ones the reviewer is
   * mid-typing, from nothing. Pruned in `refresh()` against the threads a
   * real fetch actually returns, never here: a local patch neither adds nor
   * removes a thread, so it has no basis for deciding one has disappeared.
   */
  private replyDrafts: Record<string, string> = {};
  /**
   * `replyDraftKey(...)` of every reply whose platform call has not answered
   * yet. Static, because the call outlives the panel that made it: leaving the
   * screen disposes the panel, and the one made on return must still know.
   */
  private static readonly sendingReplies = new Set<string>();

  private constructor(
    private readonly route: AppRoute,
    private readonly deps: PostedReviewsDeps,
  ) {
    route.onLeave(() => {
      this.disposed = true;
      this.deps.onSidebarThreads?.(undefined);
      if (PostedReviewsPanel.current === this) PostedReviewsPanel.current = undefined;
    });
    // The document reloaded underneath this route (issue #39 follow-up) —
    // e.g. "Developer: Reload Webviews" recreates the webview from the
    // stored (possibly stale) html. this.rows/this.pod are already fetched,
    // so a plain re-render (falling back to setHtml since readiness was
    // just reset) is enough — no need to hit the network again.
    route.onReload(() => this.render());
    route.onMessage((message) => this.onMessage(message as PostedMessage));
  }

  private visibleRows(): PostedRow[] {
    return visiblePostedRows(this.rows, this.showArchived);
  }

  /**
   * The selected row as the page draws it — resolved against the visible
   * rows through the same helper the renderer calls, so a thread action can
   * never target a review other than the one on screen. A selection that has
   * become archived while the filter is off is not visible, and falls back
   * to the first visible row: that is the report's own request, since the
   * archived review is no longer something to act on.
   */
  private selectedRow(): PostedRow | undefined {
    return selectedPostedRow(this.visibleRows(), this.selectedRef);
  }

  private selectedView(): PostedReviewView | undefined {
    return this.selectedRow()?.view;
  }

  private async onMessage(m: PostedMessage): Promise<void> {
    try {
      // These two are the only controls the loading skeleton renders, and
      // neither needs a pod: refresh() resolves one itself, and leaving the
      // screen needs no connection. Behind the guard below they were dead
      // for the whole fetch window while looking like they worked (#39).
      // Inside the try, so #41's invariant still holds for them: every
      // message goes through one place where a rejection cannot vanish.
      if (m.type === 'backToDashboard') {
        void vscode.commands.executeCommand('codeVerdict.openDashboard');
        return;
      }
      if (m.type === 'refresh') {
        await this.refresh();
        return;
      }
      // A site link on the page (C70). Not caught here: a page that did not open
      // ends the click with the error on the stage line (see PageNotOpenedError).
      if (m.type === 'openWeb') {
        await openWebLink(this.pod ?? this.deps.podStore.activePod, m.url);
        return;
      }
      // The pod captured at refresh time — never pair a freshly-switched
      // pod's connection with rows fetched for the previous one.
      const pod = this.pod;
      if (!pod) return;
      const view = this.selectedView();
      // A new try wipes the thread's last failure; the catch below sets it again.
      if (m.type === 'resolve' || m.type === 'concede' || m.type === 'reply') delete this.threadErrors[m.threadId];
      switch (m.type) {
        case 'selectReview':
          this.selectedRef = { repoId: m.repoId, number: m.number };
          this.expandedThreadId = undefined;
          this.render();
          return;
        case 'toggleArchived':
          // Render-only: every row already carries `archived` from the last
          // fetch, so revealing them is a filter change, never a refetch.
          // The selection is a ref, so it survives the visible set changing.
          this.showArchived = !this.showArchived;
          this.render();
          return;
        case 'toggleThread':
          this.expandedThreadId = this.expandedThreadId === m.threadId ? undefined : m.threadId;
          this.render();
          return;
        case 'resolve': {
          if (!view) return;
          // The table's first stage says "Resolving"; a reopen is the same message.
          if (!m.resolved) this.route.stage(stageText('reopening'));
          const connection = await connectionForPod(pod, this.deps.secrets);
          await connection.resolveThread(
            { repoId: view.repoId, number: view.crNumber },
            m.threadId,
            m.resolved,
          );
          if (!m.resolved) {
            await new ThreadFlags(this.deps.globalState).unconcede(
              crKey(view.repoId, view.crNumber),
              m.threadId,
            );
          }
          // Patch this one thread instead of refetching the whole history
          // (task 7.4) — the action already succeeded on the platform, and
          // nothing else on screen depends on data this thread's own status
          // and counts do not feed into.
          this.rows = patchThreadInRows(this.rows, view.repoId, view.crNumber, m.threadId, (t) =>
            resolveThreadView(t, m.resolved, pod.username ?? 'you'),
          );
          this.render();
          return;
        }
        case 'concede': {
          if (!view) return;
          // Resolve on the platform FIRST — the local flag only lands once
          // the resolution stuck, so a failure leaves no phantom concede.
          const connection = await connectionForPod(pod, this.deps.secrets);
          await connection.resolveThread(
            { repoId: view.repoId, number: view.crNumber },
            m.threadId,
            true,
          );
          await new ThreadFlags(this.deps.globalState).concede(
            crKey(view.repoId, view.crNumber),
            m.threadId,
          );
          this.rows = patchThreadInRows(this.rows, view.repoId, view.crNumber, m.threadId, concedeThreadView);
          this.render();
          return;
        }
        case 'reply': {
          if (!view) return;
          const draftKey = replyDraftKey(view.repoId, view.crNumber, m.threadId);
          // One send per thread at a time: a second 'reply' while the first is
          // unanswered is the same text posted to the platform twice. The page
          // keeps no send state, so this is the only guard, and it is static:
          // leaving the screen disposes the panel but not the call in flight,
          // and a fresh panel must still see it.
          if (PostedReviewsPanel.sendingReplies.has(draftKey)) return;
          PostedReviewsPanel.sendingReplies.add(draftKey);
          let ok = false;
          let remainder = '';
          try {
            const connection = await connectionForPod(pod, this.deps.secrets);
            await connection.replyToThread(
              { repoId: view.repoId, number: view.crNumber },
              m.threadId,
              m.text,
            );
            ok = true;
            // A send that reached the platform is what makes the sent text on
            // the held draft stale (task 7.4b). Taken off under the key
            // captured at send, not the current selection, and by prefix with
            // the page's own trim rule: text typed since stays, and a draft
            // that no longer starts with the sent text is left alone.
            const held = this.replyDrafts[draftKey]?.trimStart();
            if (held?.startsWith(m.text)) {
              const rest = held.slice(m.text.length).trimStart();
              if (rest) this.replyDrafts[draftKey] = rest;
              else delete this.replyDrafts[draftKey];
            }
            // What the draft is now. The patch below paints it, and it reaches
            // the page before the settled note, so the note carries it: a field
            // that already equals it has had the sent text taken off.
            remainder = this.replyDrafts[draftKey] ?? '';
            this.rows = patchThreadInRows(this.rows, view.repoId, view.crNumber, m.threadId, (t) =>
              replyThreadView(t, pod.username ?? 'you', m.text, new Date().toISOString()),
            );
            this.render();
          } finally {
            // Whatever happened, the send is over: release the thread and tell
            // the page (it takes the sent text off the field on success).
            PostedReviewsPanel.sendingReplies.delete(draftKey);
            this.replySettled(m.threadId, m.text, ok, remainder);
          }
          return;
        }
        case 'replyDraft':
          // Render-only, and deliberately so (D8): a per-keystroke (debounced)
          // message must never trigger a re-render of the region holding the
          // field it came from, or every commit would fight the caret it is
          // supposed to protect. Matches `editSummary`/`setNote`
          // (src/ui/reviewFlow.ts) returning here instead of falling through
          // to a tail render.
          if (view) this.replyDrafts[replyDraftKey(view.repoId, view.crNumber, m.threadId)] = m.text;
          return;
        case 'secondOpinion': {
          const thread = view?.threads.find((t) => t.threadId === m.threadId);
          if (thread) {
            this.opinions[m.threadId] = composeSecondOpinion(thread);
            this.expandedThreadId = m.threadId;
            this.render();
          }
          return;
        }
        case 'rerun':
          if (view) this.deps.openReviewFlow({ repoId: view.repoId, number: view.crNumber });
          return;
      }
    } catch (e) {
      // Not a failure of the screen: the stage line says it (see PageNotOpenedError).
      if (e instanceof PageNotOpenedError) throw e;
      const reason = e instanceof Error ? e.message : String(e);
      // On the thread where it happened (C68), as well as the pop-up.
      if (m.type === 'resolve' || m.type === 'concede' || m.type === 'reply') {
        this.threadErrors[m.threadId] = reason;
        this.expandedThreadId = m.threadId;
        this.render();
      }
      void vscode.window.showErrorMessage(`Verdict: ${reason}`);
    }
  }

  /**
   * Tells the page a reply's platform call has ended, and with what text. The
   * page owns the field: a patch cannot take the sent text off a focused field
   * it is watching, so this is the one way it learns the send is over.
   * Sent even after this panel was disposed: leaving the screen does not end
   * the call, and the shared webview is still there to hear it (a page with no
   * field for the thread ignores it). A webview that is itself gone throws,
   * and a failed delivery must not take the message handler down with it.
   */
  private replySettled(threadId: string, text: string, ok: boolean, remainder: string): void {
    try {
      void Promise.resolve(
        this.route.panel.webview.postMessage({ type: 'verdict:replySettled', threadId, text, ok, remainder }),
      ).catch(() => undefined);
    } catch {
      // The webview is disposed; nothing is left to tell.
    }
  }

  async refresh(): Promise<void> {
    const seq = ++this.refreshSeq;
    const canRender = (): boolean => !this.disposed && seq === this.refreshSeq;
    const pod = this.deps.podStore.activePod;
    if (!pod) {
      if (canRender()) {
        this.route.setHtml(renderFallbackHtml('<p>No pod configured.</p>'));
      }
      return;
    }
    try {
      const vocabulary = getProvider(pod.providerId).vocabulary;
      const history = new ReviewHistory(this.deps.globalState)
        .list()
        .filter((r) => r.podId === pod.id)
        .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
      // First paint on navigation (#39): ReviewHistory is local and
      // synchronous, so refLabel/project/age are already known — show them
      // as a skeleton immediately instead of leaving the previous screen
      // frozen for the whole fetch. A fresh PostedReviewsPanel is created on
      // every navigation here (AppSurface.activate leaves the previous
      // route), so painted === false means exactly "arrived here by
      // navigation" — the ⟳ refresh button never re-triggers this skeleton.
      if (!this.painted) {
        const now = Date.now();
        this.route.setHtml(renderPostedReviewsHtml(
          {
            vocabulary,
            podName: pod.name,
            now,
            waitingOnYouTotal: 0,
            rows: [],
            // Nothing local knows what is archived yet — that answer comes
            // from the open-CR list below — so the skeleton shows every
            // history entry and claims no archived count.
            showArchived: this.showArchived,
            archivedCount: 0,
            opinions: {},
            replyDrafts: {},
            loading: true,
            pendingRows: history.map((entry) => ({
              refLabel: vocabulary.formatCrRef(entry.crNumber),
              project: pod.repos?.find((r) => r.id === entry.repoId)?.name ?? entry.repoId,
              age: formatAge(entry.submittedAt, now),
            })),
          },
          crypto.randomBytes(16).toString('hex'),
        ));
        this.painted = true;
      }
      const connection = await connectionForPod(pod, this.deps.secrets);
      const flags = new ThreadFlags(this.deps.globalState);
      // The open-CR list and every buildPostedReview() call are independent
      // reads — run them concurrently instead of waiting on the list before
      // starting the fan-out (today's sequential order was pure latency,
      // #39).
      const [crs, views] = await Promise.all([
        connection.listOpenChangeRequests([...new Set(history.map((r) => r.repoId))]),
        Promise.all(
          history.map((entry) =>
            buildPostedReview(
              connection,
              entry,
              pod.username ?? 'you',
              flags.conceded(crKey(entry.repoId, entry.crNumber)),
            ),
          ),
        ),
      ]);
      const now = Date.now();
      // The open-CR list was already being fetched for the row titles; it
      // also answers "is this review's change request still open", which is
      // the whole archive signal (see buildPostedRows).
      const rows = buildPostedRows(
        history.map((entry, i) => ({
          view: views[i] as PostedReviewView,
          refLabel: vocabulary.formatCrRef(entry.crNumber),
          project: pod.repos?.find((r) => r.id === entry.repoId)?.name ?? entry.repoId,
          age: formatAge(entry.submittedAt, now),
          projectUrl: repoPageUrl(pod, entry.repoId),
        })),
        crs,
        (url) => webLinkFor(pod, url),
      );
      if (!canRender()) return;
      this.pod = pod;
      this.rows = rows;
      this.threadErrors = {};
      // Drop drafts for threads a real fetch no longer returns (task 9.3) —
      // only a real fetch knows the current thread set; a local patch
      // (resolve/concede/reply) never adds or removes one, so it has no basis
      // for deciding a thread is gone. Without this, a draft for a thread that
      // disappears from the data — its change request left history, or the
      // platform discussion itself vanished — would sit in memory forever.
      const liveDraftKeys = new Set(
        rows.flatMap((r) => r.view.threads.map((t) => replyDraftKey(r.view.repoId, r.view.crNumber, t.threadId))),
      );
      for (const key of Object.keys(this.replyDrafts)) {
        if (!liveDraftKeys.has(key)) delete this.replyDrafts[key];
      }
      if (this.focusRef) {
        const wanted = this.focusRef;
        const match = rows.find(
          (r) => r.view.repoId === wanted.repoId && r.view.crNumber === wanted.number,
        );
        if (match) {
          // "Track replies" and the dashboard's submitted rows jump straight
          // to one review. An archived one is still reachable that way — the
          // reveal turns the filter on rather than selecting a hidden row and
          // showing the reviewer an unrelated one.
          if (match.archived) this.showArchived = true;
          this.selectedRef = { repoId: match.view.repoId, number: match.view.crNumber };
        }
        this.focusRef = undefined;
      }
      // Commit whatever the render is about to draw, so after every refresh
      // the stored selection *is* the drawn one. The fallback inside
      // selectedPostedRow is first-visible-row, which moves when the filter
      // widens the visible set — leaving the ref unresolved (never selected
      // yet, left the history on a pod switch or a cleared store, or archived
      // out from under the filter by this very refresh) would make the next
      // toggleArchived click move the selection instead of only lengthening
      // the list. A toggle stays display-only: it never calls refresh, so a
      // deliberate selection still survives hide-then-reveal.
      const resolved = selectedPostedRow(this.visibleRows(), this.selectedRef);
      this.selectedRef = resolved
        ? { repoId: resolved.view.repoId, number: resolved.view.crNumber }
        : undefined;
      this.render();
    } catch (e) {
      if (!canRender()) return;
      // The error panel with Retry, inside the shell (C68) — not a bare page.
      const state: PostedViewState = {
        vocabulary: getProvider(pod.providerId).vocabulary,
        podName: pod.name,
        now: Date.now(),
        waitingOnYouTotal: 0,
        rows: [],
        showArchived: false,
        archivedCount: 0,
        opinions: {},
        replyDrafts: {},
        loadError: e instanceof Error ? e.message : String(e),
      };
      this.route.setHtml(renderPostedReviewsHtml(state, crypto.randomBytes(16).toString('hex')));
    }
  }

  /** Select a thread from the sidebar list — expands it on this screen. */
  static selectThread(threadId: string): void {
    const panel = PostedReviewsPanel.current;
    if (!panel || panel.disposed) return;
    // Searched across every row, archived included: the sidebar mirrors this
    // screen, and a thread it offers has to be reachable. An archived hit
    // turns the filter on — the same reveal focusRef performs — instead of
    // selecting a row the list is hiding.
    const match = panel.rows.find((row) =>
      row.view.threads.some((thread) => thread.threadId === threadId),
    );
    if (!match) return;
    if (match.archived) panel.showArchived = true;
    panel.selectedRef = { repoId: match.view.repoId, number: match.view.crNumber };
    panel.expandedThreadId = threadId;
    panel.render();
    AppSurface.reveal();
  }

  private publishSidebarThreads(): void {
    const row = this.selectedRow();
    const view = row?.view;
    if (!view) {
      this.deps.onSidebarThreads?.(undefined);
      return;
    }
    const count = (status: SidebarThread['status']): number =>
      view.threads.filter((thread) => thread.status === status).length;
    const summary = ([
      ['awaiting', 'waiting on you'],
      ['replied', 'replied'],
      ['resolved', 'resolved'],
      ['conceded', 'conceded'],
      ['stale', 'anchor lost'],
    ] as Array<[SidebarThread['status'], string]>)
      .filter(([status]) => count(status) > 0)
      .map(([status, label]) => ({ status, label: `${count(status)} ${label}` }));
    this.deps.onSidebarThreads?.({
      headline: `${row?.refLabel ?? view.crNumber} · ${row?.title ?? ''}`.trim(),
      // The number links for an open review only; an archived row holds no address (C70).
      refLabel: row?.refLabel,
      webUrl: row?.webUrl,
      context: `${row?.project ?? view.repoId} · ${view.agentLabel}`,
      summary,
      threads: view.threads.map((thread) => ({
        id: thread.threadId,
        title: thread.title,
        meta: thread.file ? `${thread.file}${thread.line ? `:${thread.line}` : ''}` : thread.status,
        status: thread.status,
        selected: thread.threadId === this.expandedThreadId,
      })),
    });
  }

  private render(): void {
    if (this.disposed) return;
    this.publishSidebarThreads();
    const renderPod = this.pod ?? this.deps.podStore.activePod;
    const visible = this.visibleRows();
    const state: PostedViewState = {
      vocabulary: renderPod ? getProvider(renderPod.providerId).vocabulary : NEUTRAL_VOCABULARY,
      podName: renderPod?.name ?? '',
      now: Date.now(),
      // Over the visible rows, not all of them: a thread left open on a
      // change request that has already merged or closed is not work the
      // reviewer can act on, and a badge counting unreachable threads is the
      // same complaint the archiving fixes, in the header instead of the list.
      waitingOnYouTotal: countWaitingOnYou(visible),
      rows: visible,
      showArchived: this.showArchived,
      archivedCount: countArchived(this.rows),
      selectedRef: this.selectedRef,
      expandedThreadId: this.expandedThreadId,
      opinions: this.opinions,
      replyDrafts: this.replyDrafts,
      threadErrors: this.threadErrors,
    };
    // Patch the two regions in place rather than replacing the whole
    // document (#39) — a plain selection (selectReview/toggleThread/
    // secondOpinion/selectThread) used to rebuild the entire page. Falling
    // back to setHtml only when the page has not yet signalled ready is
    // exactly today's always-full-render behaviour.
    if (!this.route.postRegions(renderPostedReviewsRegions(state))) {
      this.route.setHtml(renderPostedReviewsHtml(state, crypto.randomBytes(16).toString('hex')));
    }
  }
}
