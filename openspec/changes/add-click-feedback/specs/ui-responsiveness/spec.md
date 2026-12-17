## MODIFIED Requirements

### Requirement: A screen is never blank while it waits

A screen that must wait on data before it can show its content SHALL show a loading state that names what it is waiting for, and SHALL replace it with content when the data arrives. A slower request that finishes after a newer one SHALL NOT overwrite the newer result. A screen SHALL paint that loading state before its first wait, so the previous screen never stays up and frozen while a request is in flight.

#### Scenario: Opening a screen with nothing held

- **WHEN** the reviewer opens a screen whose data must be fetched
- **THEN** a loading state is shown immediately
- **AND** it is replaced by the content when the fetch lands

#### Scenario: A stale result arrives late

- **WHEN** a fetch finishes after a later fetch for the same screen has already been shown
- **THEN** the later result stays on screen
- **AND** the earlier result is discarded

#### Scenario: Opening settings

- **WHEN** the reviewer opens the settings screen
- **THEN** a placeholder that names what it is checking is shown before the connection check starts
- **AND** the previous screen is not left up while the check runs

#### Scenario: Switching to another pod

- **WHEN** the reviewer picks another pod while the new pod's data is not held
- **THEN** the list shows a placeholder that names what it is loading
- **AND** the previous pod's rows are not shown as if they belonged to the new pod

## ADDED Requirements

### Requirement: A click is acknowledged in the same frame

A control that starts work SHALL show that it was pressed before the extension is told about the click. The page SHALL mark the control busy in the same task as the click, before the message to the extension is posted. A control that starts platform or model work SHALL also be marked as disabled to assistive technology without losing keyboard focus, and a further click on a busy control SHALL be ignored. For navigation the newest click SHALL win. Every button SHALL share one pressed style. A redraw of the screen SHALL NOT wipe the busy mark of a click that is still pending.

#### Scenario: Pressing a control that starts work

- **WHEN** the reviewer presses Run review
- **THEN** the control is marked busy before the message that starts the review leaves the page
- **AND** keyboard focus stays on the control

#### Scenario: Pressing a busy control again

- **WHEN** the reviewer presses a control that is still busy
- **THEN** no second message is sent

#### Scenario: A redraw lands while the click is pending

- **WHEN** the screen is redrawn while a pressed control's click has not finished
- **THEN** the redrawn control is still marked busy

#### Scenario: Typing is not a click

- **WHEN** a message is posted by a typing debounce, a timer or a draft save
- **THEN** it carries no click identity and shows no feedback

### Requirement: A stage line names what the click is waiting for

A click that is not finished 100 ms after it was pressed SHALL show a stage line at the top of the panel, outside the screen content, announced politely to screen readers and with a thin moving bar. The line SHALL name the current stage in plain words, taking platform nouns from the active platform's vocabulary. After 2 s it SHALL add a seconds count. After 15 s with no news it SHALL say that it is still waiting and on what. It SHALL clear when the click is done. A click that finishes within 100 ms SHALL NOT make the line flicker.

#### Scenario: A slow click

- **WHEN** a pressed click is not done after 100 ms
- **THEN** the stage line appears with the stage name

#### Scenario: A fast click

- **WHEN** a pressed click is done before 100 ms
- **THEN** the stage line never appears

#### Scenario: A long wait

- **WHEN** a click is still not done after 2 s
- **THEN** the stage line shows how many seconds have passed
- **AND** after 15 s with no news it says it is still waiting on the stage

#### Scenario: A later stage

- **WHEN** the extension reports a later stage for the same click
- **THEN** the stage line shows the later stage

### Requirement: Every click ends with a done answer

The extension SHALL answer every click with a done message once all handlers for it have finished, whether they succeeded or failed. A click's done message SHALL be sent even when the work fails, and SHALL NOT throw when the panel has been closed. Page messages that are not clicks (the ready signal and the timing report) SHALL get no done. For a long action (run review, submit and their retries) done SHALL mean that the screen has switched to its own progress view, not that the work has finished; from there the existing progress display takes over.

#### Scenario: A handler succeeds

- **WHEN** the handler for a click finishes
- **THEN** the extension sends done for that click

#### Scenario: A handler fails

- **WHEN** the handler for a click fails
- **THEN** the extension sends done with a failure and an error in plain words
- **AND** the error text contains no stack trace, address or token

#### Scenario: Starting a review

- **WHEN** the reviewer presses Run review
- **THEN** a stage naming the preparation is shown before the model check finishes
- **AND** done is sent only after the running screen is showing

#### Scenario: Submitting a review

- **WHEN** the reviewer presses Submit
- **THEN** a stage naming the saving of decisions is shown first
- **AND** done is sent when the submitting screen is showing, before the posting ends

#### Scenario: The panel is closed

- **WHEN** the panel is closed while a click is pending
- **THEN** its busy marks and stage line are gone with it
- **AND** sending the answer does not raise an error

### Requirement: A failed click shows its error where it happened

A failed click SHALL turn the stage line into the error in plain words, with a Retry that sends the same message again when the action is safe to repeat, and SHALL be dismissible. A screen that fails to load SHALL show the review screen's error panel with Retry in place, SHALL NOT replace the screen with a bare unstyled page, and SHALL NOT show a pop-up and jump to another screen. A handler failure SHALL NOT be silent.

#### Scenario: A click fails

- **WHEN** a click's done answer reports a failure
- **THEN** the stage line shows the error
- **AND** a Retry is offered when the action is marked retryable

#### Scenario: Retrying

- **WHEN** the reviewer presses Retry on a failed click
- **THEN** the same message is sent again as a new click

#### Scenario: A changeset fails to load

- **WHEN** the changeset review cannot load its data
- **THEN** the error is shown in place with Retry
- **AND** no pop-up is shown and the reviewer is not sent to the dashboard

### Requirement: Clicks outside the panel use the editor's progress display

An action started outside the panel (the palette, a keyboard chord, the status bar or the sidebar) SHALL show progress through the editor's own progress display for as long as it waits. Adding a project and the sign-in setup SHALL use a notification with cancel. A refresh SHALL use window progress. Sidebar work SHALL use the sidebar's own progress bar. A picker whose list is still loading SHALL show as busy.

#### Scenario: Refreshing from the palette

- **WHEN** the reviewer runs Refresh from the palette
- **THEN** window progress is shown until the refresh ends

#### Scenario: Adding a project

- **WHEN** the reviewer adds a project
- **THEN** a notification with a cancel button is shown while the lookup runs

### Requirement: A refresh that finds nothing new still answers

A refresh SHALL answer the click even when nothing changed. The control SHALL show pressed, the stage line SHALL say that it is checking for updates, and when nothing changed the answer SHALL say it is up to date for a moment. This SHALL cost no platform calls beyond what the refresh already makes.

#### Scenario: Nothing changed

- **WHEN** the reviewer presses refresh and the data is the same as before
- **THEN** the control shows pressed and the stage line says it is checking for updates
- **AND** it then says the data is up to date

### Requirement: The reviewer can opt in to a timing log

The extension SHALL provide a setting `codeVerdict.trace.timing`, off by default, that writes one line per click stage to an output channel named "Verdict: Timing". Each line SHALL start with the time of day and contain only the action name, stage names and milliseconds. It SHALL NOT contain titles, references, links, paths or text the user typed. The page SHALL measure click-to-first-feedback and click-to-done itself and send durations only; page and extension clocks SHALL NOT be mixed. The extension SHALL add no palette command for it, and the channel SHALL be reachable from the editor's Output picker.

#### Scenario: The setting is off

- **WHEN** the reviewer clicks while the setting is off
- **THEN** nothing is written to the timing channel

#### Scenario: The setting is on

- **WHEN** the reviewer clicks while the setting is on
- **THEN** a line with the time of day, the action name and the milliseconds is written to the timing channel

#### Scenario: Private text stays out

- **WHEN** a click carries a title, a link or typed text
- **THEN** none of it appears in the timing channel
