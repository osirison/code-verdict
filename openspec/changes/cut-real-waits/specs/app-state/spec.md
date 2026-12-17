## ADDED Requirements

### Requirement: An explicit Refresh always fetches fresh data

An explicit Refresh — the dashboard refresh button, the sidebar refresh button, the palette command "Verdict: Refresh" and the refresh button on posted reviews — SHALL start a platform fetch for the data it refreshes, whatever the freshness window says. Refreshes that overlap SHALL share one fetch. A Refresh that fetches and finds nothing new SHALL say so for a moment. A Refresh whose fetch fails SHALL show the failure to the person.

#### Scenario: Refresh inside the freshness window

- **WHEN** the reviewer presses Refresh and the held data is inside the freshness window
- **THEN** one platform fetch is made
- **AND** the screens show what it returned

#### Scenario: Two Refreshes overlap

- **WHEN** the reviewer presses the sidebar refresh button and runs the palette Refresh while one fetch is in flight, or runs the palette Refresh twice
- **THEN** the pod is fetched once
- **AND** every Refresh ends when that fetch ends

#### Scenario: Refresh finds nothing new

- **WHEN** a Refresh's fetch returns data equivalent to what is held
- **THEN** "Up to date" is shown for a moment
- **AND** what the screens show does not change

#### Scenario: Refresh fails

- **WHEN** a Refresh's fetch fails
- **THEN** the failure is shown (in the sidebar's notice line for the sidebar button, as an error message for the palette command)
- **AND** the data already shown stays shown
- **AND** "Up to date" is not shown

#### Scenario: The changeset screen on an explicit Refresh

- **WHEN** the reviewer runs the palette Refresh while the changeset screen is open
- **THEN** every member's diff is fetched again for its line counts

#### Scenario: A redraw that is not a Refresh

- **WHEN** a pod switch, a landed review or a webview reload redraws the changeset screen and a member's head commit and target branch are unchanged
- **THEN** that member's diff is not fetched again

## MODIFIED Requirements

### Requirement: Platform data is fetched once and shared by every screen

The system SHALL hold one shared copy of a pod's platform data — its open change requests, work items and CI runs. A fetch made to satisfy one screen SHALL satisfy every other screen that needs the same data. Two screens needing the same pod's data at the same time SHALL result in one request to the platform, not one each. Opening a review MAY take the change request and the work items from the shared copy when it is inside the freshness window and holds that change request; the review's diff SHALL always be fetched fresh, and the held copy SHALL be used only when its head matches the live diff's head.

#### Scenario: Several screens want the same data at once

- **WHEN** an event causes the dashboard, the sidebar and the changeset screen to need the active pod's data at the same moment
- **THEN** exactly one set of platform requests is issued
- **AND** all three screens are served from its result

#### Scenario: A second screen opens while a fetch is in flight

- **WHEN** a screen opens while a fetch for the same pod is already in flight
- **THEN** no second fetch is started
- **AND** that screen is served by the in-flight fetch when it lands

#### Scenario: A screen opens shortly after another screen fetched

- **WHEN** a screen opens and the shared data for its pod was fetched within the freshness window
- **THEN** the screen is served from the held data
- **AND** no platform request is made

#### Scenario: Switching pods

- **WHEN** the active pod changes
- **THEN** data held for the previous pod is not shown for the new one
- **AND** the new pod's data is served under the same freshness rules — from held data when it is within the freshness window, fetched otherwise

#### Scenario: Opening a review from the shared copy

- **WHEN** the reviewer opens a review and the shared data is inside the freshness window and holds that change request
- **THEN** the change request and the work items of its repository are taken from the shared copy
- **AND** the review's diff is fetched from the platform
- **AND** opening the review starts no fetch of the shared data

#### Scenario: Opening a review when the shared copy cannot serve it

- **WHEN** the reviewer opens a review and the shared data is outside the freshness window, does not hold that change request, or holds it at a head that differs from the live diff's head
- **THEN** the change request and the work items are fetched from the platform as before

### Requirement: A screen opens on held data and revalidates behind it

When data for a screen is already held, the system SHALL show it immediately rather than making the reviewer wait for a fresh fetch. Held data that is outside the freshness window SHALL be revalidated in the background once shown; held data inside the window SHALL NOT be, except that an explicit Refresh SHALL fetch whatever the window says. When no data is held, the system SHALL show the screen's loading state rather than a blank screen.

#### Scenario: Re-opening a screen whose data has gone stale

- **WHEN** the reviewer returns to a screen whose data is held but outside the freshness window
- **THEN** the screen shows that data immediately, without a loading state
- **AND** a revalidation is issued behind it

#### Scenario: Re-opening a screen whose data is still fresh

- **WHEN** the reviewer returns to a screen whose data is held and inside the freshness window
- **THEN** the screen shows that data immediately
- **AND** no revalidation is issued

#### Scenario: Revalidation finds newer data

- **WHEN** a background revalidation returns data that differs from what is shown
- **THEN** the screen updates to the newer data

#### Scenario: Nothing is held yet

- **WHEN** the reviewer opens a screen for a pod whose data has never been fetched
- **THEN** the screen's loading state is shown while the fetch runs
- **AND** the screen is never blank

#### Scenario: Revalidation fails

- **WHEN** a background revalidation fails
- **THEN** the data already on screen remains shown
- **AND** the failure is reported without replacing the screen's content with an error

### Requirement: Data that has not changed notifies nobody

Before notifying any screen, the system SHALL compare newly fetched data with the data it already holds. Data that is equivalent to what is held SHALL cause no notification and no repaint anywhere, except that the screen on which the reviewer pressed an explicit Refresh MAY redraw the same content and SHALL say the data is up to date.

#### Scenario: A background poll finds nothing new

- **WHEN** a scheduled background poll returns data equivalent to what is held
- **THEN** no screen repaints
- **AND** no scroll position, focus or expanded section is disturbed

#### Scenario: Progress within an unchanged status

- **WHEN** a review run reports progress without its status changing
- **THEN** screens that show only the run's status do not repaint

#### Scenario: A poll finds a real change

- **WHEN** a scheduled background poll returns data that differs from what is held
- **THEN** every screen showing the affected data updates
