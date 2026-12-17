## 1. Shared mechanism

- [x] 1.1 Page script in `src/ui/theme.ts`: wrap `window.verdictVscode.postMessage`, stamp a `clickId` on messages posted during a click or key activation, mark the control busy before the post, ignore clicks on a busy control.
- [x] 1.2 `#app-stage` stage line in the shell: 100 ms appearance delay, seconds count after 2 s, "Still waiting" after 15 s, error with Retry and dismiss on a failed done.
- [x] 1.3 `REGIONS_SCRIPT` re-applies busy marks after every patch and drops marks whose control is gone on route entry.
- [x] 1.4 Shared pressed style and `.is-busy` style in `VERDICT_BASE_CSS` (class-based, no inline style).
- [x] 1.5 `AppSurface` dispatcher: widen the message handler type, send the first stage, wait for all handlers to settle, send `verdict:done` (also on failure, also for `appBack`), tolerate a closed panel, ignore `verdict:clickTiming`.
- [x] 1.6 Action table (`src/ui/clickFeedback.ts`): one entry per `<screen>:<message type>` with the page flags, the first stage and whether it is retryable; stage wording in `src/ui/vocab.ts`. Entries exist for the review and changeset review screens, `dashboard:refresh` and `app:appBack`; every other message type gets the default (local, no stage).
- [x] 1.7 Test that fails when a message type has no table entry (completed with the remaining screens).

## 2. Timing log

- [x] 2.1 Setting `codeVerdict.trace.timing` in `package.json` and both tables in `docs/SETTINGS.md`.
- [x] 2.2 Timing module (`src/ui/clickTiming.ts`) with an injected sink and clock; "Verdict: Timing" output channel created always; page durations received as `verdict:clickTiming`.
- [x] 2.3 A "first feedback" column in `npm run timing`.

## 3. Review screens

- [x] 3.1 Review screen stages: load (Retry), run (two stages), submit, re-anchor, approve; `run` and `submit` hand back "done" when their progress screen shows.
- [x] 3.2 Changeset review: the same stages (no model-check stage, no Submitting screen), an outer catch, and load errors shown in place with Retry.

## 4. Remaining screens and clicks outside the panel

- [x] 4.1 Settings, dashboard and sidebar pod switch, posted reviews, setup, tuning and changeset placeholders, stages and errors in place. (The sidebar pod switch shows "Loading <change requests>…" in place of the lists, and a failed click shows in the sidebar's notice line.)
- [x] 4.2 Window, notification and sidebar progress for clicks outside the panel; busy pickers. (Add project and sign-in notifications, palette Refresh window progress, the sidebar view's progress bar and its host-held pressed mark, busy pickers for new changeset and symbol search, host-made click ids, external links.)
- [x] 4.3 A refresh that finds nothing new answers "Up to date" (dashboard button, sidebar refresh, palette Refresh; none fetches more than before).
- [ ] 4.4 Review and changeset review click failures reach the stage-line error (today both screens catch, show a pop-up and answer done with success).

## 5. Docs

- [x] 5.1 Document the feedback rule and the wire protocol in `docs/ARCHITECTURE.md`.
