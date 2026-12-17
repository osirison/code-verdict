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
- **AND** no screen repaints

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
