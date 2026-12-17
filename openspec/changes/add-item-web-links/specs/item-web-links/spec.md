## ADDED Requirements

### Requirement: An item word opens its page on the site

Every pull or merge request, work item, pipeline and project that the extension shows by number or name SHALL open its page on the site when that number or name is clicked, except where this spec says otherwise. The link SHALL look the same everywhere, SHALL be underlined on hover and on keyboard focus, and SHALL show a visible focus ring. Its tooltip SHALL name the platform from the active provider's vocabulary, and SHALL use neutral words where no provider is at hand. Opening SHALL give the same pressed state and the same "Could not open the page" failure as every other external click.

#### Scenario: Clicking a number

- **WHEN** the reviewer clicks `!42` on a dashboard row
- **THEN** the merge request's page opens in the browser
- **AND** the link shows as pressed until the browser answers

#### Scenario: The page does not open

- **WHEN** the editor reports that the page could not be opened
- **THEN** the screen's error line says "Could not open the page"
- **AND** no pop-up is shown by the screen

### Requirement: Only web addresses are opened

The extension SHALL open an address a page hands over only when it is a string whose scheme is `http` or `https`. Any other scheme, any other value, and any malformed address SHALL end as "Could not open the page" without the editor being asked to open anything.

#### Scenario: A page posts a script or command address

- **WHEN** a page posts an `openWeb` message whose address starts with `javascript:`, `command:` or `file:`
- **THEN** nothing is opened
- **AND** the click ends with "Could not open the page"

### Requirement: A link inside a row does not open the row

In a row that opens a screen inside the extension, only the number, the pipeline status word and the project name SHALL be links. A click on a link SHALL open the site and SHALL NOT also open the screen. Enter on a focused link SHALL open the site and SHALL NOT also open the screen. A click anywhere else on the row, and Enter or Space on the row itself, SHALL open the screen as before. A row that holds a link SHALL NOT be a button element, because a link cannot sit inside a button; it SHALL be a focusable box with the button role that answers click, Enter and Space.

#### Scenario: Clicking the number on a dashboard row

- **WHEN** the reviewer clicks `!42` inside a dashboard change request row
- **THEN** exactly one message goes to the extension, and it opens the site
- **AND** the review screen does not open

#### Scenario: Pressing Enter on a link

- **WHEN** the reviewer presses Enter while a link inside a row has keyboard focus
- **THEN** the site opens
- **AND** the row's own screen does not open

#### Scenario: Clicking the rest of the row

- **WHEN** the reviewer clicks the title of a sidebar change request row
- **THEN** the review screen opens as before

### Requirement: No address means plain text

An item with no web address SHALL be shown as plain text and SHALL NOT be rendered as a link. In the demo pod, every item SHALL be plain text, because its addresses point at a host that does not exist.

#### Scenario: A pipeline without an address

- **WHEN** a change request's pipeline has no web address
- **THEN** its status word is plain text

#### Scenario: The demo pod

- **WHEN** the reviewer views the dashboard or sidebar of the demo pod
- **THEN** no number, status word, title or project name is a link

### Requirement: Project addresses are built from the host and the path

A project's address SHALL be built from the connection's host setting and the project path the pod holds. GitLab SHALL use the host setting without trailing slashes, a slash and the path. GitHub SHALL map `github.com`, `www.github.com` and `api.github.com` to `https://github.com/<path>`, and SHALL use any other host setting, without trailing slashes, as the site root. A provider with no site SHALL return no address. Nothing SHALL be stored per project for this, so pods saved before this change link too.

#### Scenario: A GitLab project

- **WHEN** the host setting is `https://gitlab.example/` and the path is `hve/platform/core`
- **THEN** the project's address is `https://gitlab.example/hve/platform/core`

#### Scenario: A GitHub Enterprise project

- **WHEN** the host setting is `https://ghe.example.test` and the path is `acme/core`
- **THEN** the project's address is `https://ghe.example.test/acme/core`

### Requirement: The dashboard links its items

The dashboard SHALL make these words links: the number on each change request row; the project name on change request rows and issue rows; the pipeline status word on a change request row, when the pipeline has an address; each issue's title; the id of each run in the "last 3" list, when the run has an address; and, in activity, the change request number in "updated" lines and the run id in pipeline lines when the run has an address. The filter chips SHALL stay filters.

#### Scenario: Activity lines

- **WHEN** activity shows "@kai updated !42 — Refactor token refresh"
- **THEN** `!42` is a link to the merge request
- **AND** the rest of the sentence is plain text

### Requirement: The sidebar links its change requests and review header

The sidebar's change request rows SHALL hold the number and the project name as links. Issue rows SHALL stay as they are: the whole row opens the site. During a review, the number in the sidebar's review header (pending, triage and posted threads) SHALL be a link when its address is known. A header that shows no number, such as a changeset's, SHALL stay plain text. A click on a sidebar link SHALL show progress on the sidebar view and a failure in the sidebar's notice line.

#### Scenario: A failed open from the sidebar

- **WHEN** the reviewer clicks a link in the sidebar and the editor cannot open the page
- **THEN** the sidebar's notice line says "Could not open the page"
- **AND** the link stops showing as pressed

### Requirement: The pipeline-failed pop-up says when its page does not open

The pipeline-failed pop-up SHALL keep its "Open pipeline" button. When the page does not open, the extension SHALL show a warning pop-up that says "Could not open the page".

#### Scenario: The button's page does not open

- **WHEN** the reviewer presses "Open pipeline" and the editor cannot open the page
- **THEN** a warning pop-up says "Verdict: Could not open the page"

### Requirement: The done screens link by number, not by a separate button

The review done screen SHALL NOT have a separate button that opens the site; the number in its heading SHALL be the link. The changeset done screen SHALL list each member's number as a link and SHALL NOT have the single button that opened one arbitrary member.

#### Scenario: Done screen after a review

- **WHEN** the reviewer submits a review
- **THEN** the heading reads "Review submitted to" followed by the number as a link
- **AND** there is no separate "open on the site" button

#### Scenario: Done screen after a changeset review

- **WHEN** the reviewer submits a review across three merge requests
- **THEN** the screen lists all three numbers, each a link to its own page

### Requirement: Some words stay plain

Filter chips, the setup project list, quick-pick rows, the status bar, review and thread pop-ups, run-step context chips, project names on cross-repo finding cards, merged or closed posted reviews, and linked items that were found by number but not read SHALL stay as they are, without links. Run-step context chips SHALL stay toggles.

#### Scenario: A context chip on the run step

- **WHEN** the reviewer clicks a linked-item chip on the run step
- **THEN** it is added to or removed from this run
- **AND** no page opens
