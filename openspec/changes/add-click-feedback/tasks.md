## 1. Shared mechanism

- [ ] 1.1 Page script in `src/ui/theme.ts`: wrap `window.verdictVscode.postMessage`, stamp a `clickId` on messages posted during a click or key activation, mark the control busy before the post, ignore clicks on a busy control.
- [ ] 1.2 `#app-stage` stage line in the shell: 100 ms appearance delay, seconds count after 2 s, "Still waiting" after 15 s, error with Retry and dismiss on a failed done.
- [ ] 1.3 `REGIONS_SCRIPT` re-applies busy marks after every patch and drops marks whose control is gone on route entry.
- [ ] 1.4 Shared pressed style and `.is-busy` style in `VERDICT_BASE_CSS` (class-based, no inline style).
- [ ] 1.5 `AppSurface` dispatcher: widen the message handler type, send the first stage, wait for all handlers to settle, send `verdict:done` (also on failure, also for `appBack`), tolerate a closed panel, ignore `verdict:clickTiming`.
- [ ] 1.6 Action table (`src/ui/clickFeedback.ts`): one entry per `<screen>:<message type>` with the page flags, the first stage and whether it is retryable; stage wording in `src/ui/vocab.ts`.
- [ ] 1.7 Test that fails when a message type has no table entry (completed with the remaining screens).

## 2. Timing log

- [ ] 2.1 Setting `codeVerdict.trace.timing` in `package.json` and both tables in `docs/SETTINGS.md`.
- [ ] 2.2 Timing module with an injected sink and clock; "Verdict: Timing" output channel created always; page durations received as `verdict:clickTiming`.
- [ ] 2.3 A "first feedback" column in `npm run timing`.

## 3. Review screens

- [ ] 3.1 Review screen stages: load, run (two stages), submit, re-anchor, approve; `run` and `submit` hand back "done" when their progress screen shows.
- [ ] 3.2 Changeset review: the same stages, an outer catch, and load errors shown in place with Retry.

## 4. Remaining screens and clicks outside the panel

- [ ] 4.1 Settings, dashboard and sidebar pod switch, posted reviews, setup, tuning and changeset placeholders, stages and errors in place.
- [ ] 4.2 Window, notification and sidebar progress for clicks outside the panel; busy pickers.
- [ ] 4.3 A refresh that finds nothing new answers "Up to date".

## 5. Docs

- [ ] 5.1 Document the feedback rule and the wire protocol in `docs/ARCHITECTURE.md`.
