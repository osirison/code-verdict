## Why

Refresh in the sidebar and the palette read the shared store, so inside the freshness window they fetched nothing and repainted held data. A person who presses Refresh and sees old data concludes the button is broken; the dashboard refresh button was fixed for the same reason earlier. Separately, measured redraws repeat work: the changeset screen fetches every member's full diff (only for the +/- line counts) on every store notification, pod switch and webview reload, and the sidebar assigns whole documents again while its page is still arming (5 assignments on a cold open, 2 identical; 4 on a pod switch, 2 identical).

## What Changes

- **Refresh always fetches.** The sidebar refresh, the palette "Verdict: Refresh" and (already) the dashboard refresh start one fetch of the active pod that ignores the freshness window. Refreshes that overlap share one fetch. "Up to date" still shows for a moment when nothing changed; a failed fetch is shown (sidebar notice line, error message for the palette).
- **Changeset screen keeps its line counts.** Each member's added/removed counts are kept against its change request ref, head commit and target branch. A load fetches a diff only for a member whose key is new or changed. The palette Refresh clears them, so it fetches one diff per member again.
- **Sidebar stops rebuilding the page.** While the page has not said it is ready, a patch or the end of a click no longer reassigns the document: the update is owed and goes out as one regions patch plus the busy keys when the page is ready. A data landing that renders what the page already shows is skipped. A webview reload still repaints in full from held state.
- **Timing suite.** The fake window gets `withProgress`, which the sidebar's clicks need (without it the sidebar refresh row measured an error notice, not the click). Cold-open expectation drops from 5 documents to 3.

Other work in the same card, by another builder (described here only; not part of this change's files):

- GitLab fetches each repository's pipelines beside its merge-request list instead of after it.
- GitHub fetches a pull request and its file list together.
- Opening a review and opening posted reviews use the shared copy when it is fresh and holds what they need, otherwise fetch as before.
- The diff is always fetched fresh.

## Impact

- `app-state` spec: one requirement added.
- Code: `src/ui/sidebar.ts`, `src/ui/changeset.ts`, `src/extension.ts`, the timing harness in `src/testing/`, `docs/ARCHITECTURE.md`.
- No new setting, no new command, no change to what the store holds.
