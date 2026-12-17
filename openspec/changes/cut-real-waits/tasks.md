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

## 4. Validation

- [x] 4.1 Touched test files, typecheck, lint and `npm run timing` pass.
- [ ] 4.2 `openspec validate cut-real-waits` was not run: it needs the repository as the working directory, and the builder environment cannot change directory. Run it before archiving.
