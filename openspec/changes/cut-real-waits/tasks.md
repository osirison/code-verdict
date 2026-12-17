## 1. Refresh always fetches

- [x] 1.1 Sidebar refresh goes through `AppStore.forceRefresh`, repaints, shows "Up to date" when nothing changed; a failed fetch reaches the click's error notice.
- [x] 1.2 Palette Refresh starts one forced fetch of the active pod, repaints the open screens, shows "Up to date" when nothing landed, and shows a failed fetch as an error message.
- [x] 1.3 Comments and documentation that said Refresh makes no platform call corrected (`docs/ARCHITECTURE.md`, the timing suite's `cmd:codeVerdict.refresh` row).
- [x] 1.4 Tests: fresh held data costs one fetch for sidebar and palette; overlapping Refreshes cost one; a failed fetch is shown.

## 2. Changeset screen redraws

- [x] 2.1 Keep each member's line counts keyed by ref, head commit and target branch; fetch diffs only for new or changed keys.
- [x] 2.2 `ChangesetPanel.refreshNow()` clears the kept counts and loads; the palette Refresh calls it, no other fan-out does.
- [x] 2.3 Tests: unchanged heads cost 0 diffs; one moved head costs 1; a moved target branch costs 1; the explicit Refresh costs one per member.

## 3. Sidebar whole-page rebuilds

- [x] 3.1 While the page is not ready, a patch or the end of a click is owed instead of reassigning the document; `verdictReady` sends one regions patch plus the busy keys.
- [x] 3.2 A data landing that renders the state the page already shows is not painted.
- [x] 3.3 Tests: whole-document assignments and identical ones counted on a cold open and a pod switch (identical 0); reload while ready still repaints in full.
- [x] 3.4 Timing harness: the fake window answers `withProgress`; cold-open expectation 3 documents, 0 identical.

## 4. GitLab pipelines beside the merge-request list

- [x] 4.1 Each repository's pipelines call starts together with its merge-request list, not after it.
- [x] 4.2 Test: the pipelines request starts before the merge-request list answers. Trade noted: a repository with no open merge requests costs one extra pipelines call; the poll budget already counts a check query per repository.

## 5. GitHub pull and files together

- [x] 5.1 The files call starts together with the pull call when the diff is fetched.
- [x] 5.2 Test: the files request starts before the pull answers, and the diff is the same as before.

## 6. AppStore.peekFresh

- [x] 6.1 `peekFresh` returns held data only inside the freshness window and never starts a fetch.
- [x] 6.2 Tests: nothing before any fetch; held data inside the window; nothing once stale; no fetch or revalidation is started.

## 7. Opening a review from the shared copy

- [x] 7.1 The review flow gets the shared store through its deps (`extension.ts`).
- [x] 7.2 Opening a review takes the change request and work items from `peekFresh` when the data is fresh and holds this change request; otherwise it fetches as before. The diff is always fetched fresh. Held work items are filtered to the change request's repository.
- [x] 7.2a The held copy is used only when its head matches the live diff's head; otherwise both lists are fetched live (a push inside the freshness window must not read as the branch having moved). Test: held head differs from the live diff, so one list call and one work-item call are made and no stale banner shows.
- [x] 7.3 Tests: fresh and holding makes no list calls and one diff call; stale, or fresh without this change request, fetches as before; the review context is the same as from a per-repository fetch, including a work item number clashing across repositories.
- [x] 7.4 Timing harness: the review flow deps get the shared store (not the posted reviews deps), so the `dashboard:openCr` row shows the saved calls.

## 8. Validation

- [x] 8.1 Touched test files, typecheck, lint and `npm run timing` pass.
- [ ] 8.2 `openspec validate cut-real-waits` was not run: it needs the repository as the working directory, and the builder environment cannot change directory. Run it before archiving.

## 9. Left over

- [ ] 9.1 Opening posted reviews from the shared copy: a one-line wiring change was refused; the cut is not in this change.
