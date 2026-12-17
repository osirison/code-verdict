## Why

Most clicks in the extension show nothing when pressed. Only the dashboard refresh button has a busy state; no other control changes on press, nothing uses the editor's own progress display, and no loading screen says what it is waiting for. Measured blank waits (under a simulated 300 ms per platform call, 3 s to the model's first output): opening Settings shows nothing for 600 ms (2 s on a slow platform), switching pod leaves the old pod's list up for 600 ms, sending a reply shows nothing for 300 ms. Refresh in the sidebar and the palette usually fetches nothing and redraws the same screen, so the click looks dead.

Failures are worse. Six screens' click handlers (Settings, setup, Tuning, sidebar, changeset, changeset review) and the dashboard pod switch have no error handling, so a failure shows nothing at all. The dashboard refresh hides its errors. The two changeset screens show a pop-up and jump to the dashboard.

The extension's own work (building the page) costs under 5 ms even for 1,750 items. The waits are the platform, the model, and screens that do not paint before they wait. So the fix is to answer at once, say what is being waited for, and always end.

The existing `ui-responsiveness` requirement "A screen is never blank while it waits" already asks for a loading state that names what it is waiting for. Today it is unmet, and it says nothing about the control the reviewer pressed.

## What Changes

- **Pressed at once.** The page marks the pressed control busy in the same task, before it tells the extension. One shared pressed style for every button.
- **A stage line.** One line at the top of the panel, outside the screen content, read out by screen readers, with a thin moving bar. It names the stage ("Loading the diff...") and shows only if the click is not done within 100 ms. After 2 s it adds a seconds count. After 15 s with no news it says it is still waiting.
- **Every click is answered.** The extension answers every click with a "done", also when the work fails. For long actions (run, submit and their retries) "done" means the screen has switched to its own progress view.
- **Placeholders before any wait.** Every screen paints a placeholder that names what it waits for before its first wait.
- **Errors where they happened.** The stage line turns into the error in plain words, with Retry where it fits. The bare error page, the hidden dashboard refresh error and the changeset pop-up-and-jump are replaced with the review screen's existing error panel.
- **Outside the panel.** Palette, keyboard chords, status bar and sidebar clicks use the editor's own progress display.
- **A refresh that finds nothing new still answers.** Pressed state, "Checking for updates...", then "Up to date".
- **Opt-in timing log.** Setting `codeVerdict.trace.timing` (off by default) writes action name, stage names and milliseconds to the "Verdict: Timing" output channel. No titles, refs, links, paths or typed text.

No existing requirement is removed. "A screen is never blank while it waits" gains scenarios (MODIFIED), and the rest is added.

## Impact

- `ui-responsiveness` spec: one requirement modified, seven added.
- Webview protocol: page messages posted during a click carry a `clickId`; the extension answers with `verdict:stage` and `verdict:done`; the page reports `verdict:clickTiming` (durations only).
- New setting `codeVerdict.trace.timing`, documented in `docs/SETTINGS.md`. No new palette command.
- Screens: every screen's message handler returns its promise so `done` is sent when the work ends.
