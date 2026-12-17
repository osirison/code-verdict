## Why

Refresh in the sidebar and the palette read the shared store, so inside the freshness window they fetched nothing and repainted held data. A person who presses Refresh and sees old data concludes the button is broken; the dashboard refresh button was fixed for the same reason earlier. Separately, measured clicks waited on calls that could run side by side or were not needed: GitLab fetched pipelines after the merge-request list, GitHub fetched a pull request's files after the pull, and opening a review asked the platform again for lists the shared store already held. Redraws also repeated work: the changeset screen fetches every member's full diff (only for the +/- line counts) on every store notification, pod switch and webview reload, and the sidebar assigns whole documents again while its page is still arming (5 assignments on a cold open, 2 identical; 4 on a pod switch, 2 identical).

## What Changes

- **GitLab fetches pipelines beside the merge-request list.** Each repository's pipelines call starts together with its merge-request list instead of after it. Trade: a repository with no open merge requests now costs one extra pipelines call. The poll budget already counts a check query per repository, so the budget does not change.
- **GitHub fetches a pull request and its files together.** The files call starts with the pull call instead of after it.
- **Opening a review uses the fresh shared copy when it can.** A new `AppStore.peekFresh` returns held data only inside the freshness window and never starts a fetch. Opening a review takes the change request and the work items from it when it is fresh and holds that change request. Otherwise it fetches as before. The diff is always fetched fresh. The held work items are filtered to the change request's repository, so the review context is the same as with the per-repository fetch. The held copy is used only when its head matches the live diff's head; otherwise both lists are fetched live. The review flow gets the store through its deps in `extension.ts`.
- **Refresh always fetches.** The sidebar refresh, the palette "Verdict: Refresh" and (already) the dashboard refresh start one fetch of the active pod that ignores the freshness window. Refreshes that overlap share one fetch. "Up to date" still shows for a moment when nothing changed; a failed fetch is shown (sidebar notice line, error message for the palette).
- **Changeset screen keeps its line counts.** Each member's added/removed counts are kept against its change request ref, head commit and target branch. A load fetches a diff only for a member whose key is new or changed. The palette Refresh clears them, so it fetches one diff per member again.
- **Sidebar stops rebuilding the page.** While the page has not said it is ready, a patch or the end of a click no longer reassigns the document: the update is owed and goes out as one regions patch plus the busy keys when the page is ready. A data landing that renders what the page already shows is skipped. A webview reload still repaints in full from held state.
- **Timing suite.** The fake window gets `withProgress`, which the sidebar's clicks need (without it the sidebar refresh row measured an error notice, not the click). Cold-open expectation drops from 5 documents to 3. The harness gives the review flow the shared store, so the `dashboard:openCr` row shows the saved calls.

## Left over

Opening posted reviews from the shared copy: a one-line wiring change was refused; the cut is not in this change.

## Impact

- `app-state` spec: one requirement added; three requirements reworded so they agree with an explicit Refresh that fetches and with opening a review from held data.
- Code: `src/providers/gitlab/gitlabProvider.ts`, `src/providers/github/githubProvider.ts`, `src/app/appStore.ts`, `src/ui/reviewFlow.ts`, `src/ui/sidebar.ts`, `src/ui/changeset.ts`, `src/extension.ts`.
- Tests: `src/providers/gitlab/gitlab.test.ts`, `src/providers/github/github.emulator.test.ts`, `src/app/appStore.test.ts`, `src/ui/reviewFlow.test.ts`, `src/ui/sidebar.test.ts`, `src/extension.test.ts`, `src/ui/appStoreWiring.test.ts`.
- The timing harness: `src/testing/clickTiming.ts`, `src/testing/clickTiming.timing.ts`.
- Docs: `docs/ARCHITECTURE.md`, and this change's own files under `openspec/changes/cut-real-waits/`.
- No new setting, no new command, no change to what the store holds.
