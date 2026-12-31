## ADDED Requirements

### Requirement: Review profiles set seven run settings at once

The extension SHALL offer a user setting `codeVerdict.profile` with the values `quick`, `standard` and `thorough`. A profile SHALL set exactly these seven settings: `harness.maxElapsedSecondsPerAttempt`, `harness.maxModelTurnsPerAttempt`, `harness.maxToolRequestsPerAttempt`, `harness.maxEvidenceMegabytesPerAttempt`, `harness.maxActivityEventsPerAttempt`, `harness.requireInspectionMinRisk` and `harness.scopeInvestigationToChangedFiles`. It SHALL NOT set the severity floor, categories, confidence, extra instructions, thinking effort or any other setting. The values SHALL come from one table: Quick 900 s, 32 turns, 128 tool calls, 4 MB, 1000 events, `high`, changed files only; Standard 1800 s, 64, 256, 8 MB, 1000, `medium`, not limited; Thorough 3600 s, 128, 512, 16 MB, 2000, `low`, not limited.

#### Scenario: A profile is chosen

- **WHEN** the user's setting `codeVerdict.profile` is `thorough` and the user has changed none of the seven settings
- **THEN** a review runs with 128 turns, 512 tool calls, 3600 seconds, 16 MB of evidence, 2000 activity events, every file required to be read, and no limit to the changed files

#### Scenario: Only the user's own settings choose a profile

- **WHEN** a workspace or folder settings file sets `codeVerdict.profile` or `codeVerdict.repositories`
- **THEN** that value is ignored

### Requirement: Standard equals today's behaviour

Every value in the Standard profile SHALL equal the declared default of its setting. With no profile chosen, or Standard chosen, and no repository entry, a review SHALL run on the same policy and risk coverage rules as it did before profiles existed. It SHALL write the same agent trace lines too, unless `codeVerdict.repositories` has at least one entry: then the trace also names, for each repository of the review, the key that was looked up and whether an entry was found.

#### Scenario: No profile

- **WHEN** no profile is chosen and `codeVerdict.repositories` is empty or not set
- **THEN** the resolved policy and risk coverage rules are those the settings alone gave
- **AND** the agent trace block has no layer, no note and no passed-over lines

#### Scenario: Repositories are listed but none matches

- **WHEN** no profile is chosen and `codeVerdict.repositories` has entries, none for the repository under review
- **THEN** the values are still those the settings alone gave
- **AND** the agent trace names the repository key that was looked up and says no entry was found, so a renamed repository is visible

### Requirement: The nearest layer wins

For each profiled setting the value SHALL be taken from the nearest usable layer. From furthest to nearest the layers are: the built-in default, the user's profile, the user's own change (the workspace value if present, else the user value), the repository's profile, and the repository's own change of that setting.

#### Scenario: A repository profile is nearer than the user's own change

- **WHEN** the user set `harness.maxModelTurnsPerAttempt` to 40 and `codeVerdict.repositories` puts one repository on `thorough`
- **THEN** a review of that repository runs on 128 turns
- **AND** a review of any other repository runs on 40

#### Scenario: A repository's own change beats its profile

- **WHEN** an entry has `"profile": "thorough"` and `"harness.maxModelTurnsPerAttempt": 48`
- **THEN** a review of that repository runs on 48 turns and, for the other six settings, on Thorough's values

### Requirement: A repository is found by host and path, ignoring case

`codeVerdict.repositories` SHALL map the key `<host>/<repository path>` to an entry. The host SHALL keep a port if the server URL has one. Matching SHALL ignore upper and lower case. A repository the pod has no path for, or one renamed on the server, SHALL get no repository settings, and this SHALL NOT fail the review. The agent trace SHALL name the key that was looked up, or say that none could be.

#### Scenario: Different case

- **WHEN** the entry is written `GitLab.com/Group/App` and the repository is `gitlab.com/group/app`
- **THEN** the entry applies

#### Scenario: No path for the repository

- **WHEN** `codeVerdict.repositories` has entries and the pod has no path for a repository of the target
- **THEN** the review runs on the user's layers alone
- **AND** the trace has a policy note saying the repository's settings were not looked up because its path is unknown

### Requirement: A changeset takes the most thorough value

When a target spans several repositories, each repository SHALL resolve its own layers, and for each profiled setting the most thorough of those values SHALL be used. The result SHALL NOT depend on the order of the repositories.

#### Scenario: Two repositories

- **WHEN** one repository resolves to 64 turns and another to 128
- **THEN** the review runs on 128 turns, whichever repository is listed first

### Requirement: An unusable value falls through and is reported

A value in any layer that the policy could not use (a wrong type, zero or negative, a profile name that is not one of ours) SHALL be passed over, and the next layer down SHALL supply the value. The agent trace SHALL say which layer's value was passed over and what it was.

#### Scenario: A bad repository value

- **WHEN** an entry sets `harness.maxModelTurnsPerAttempt` to `-5` and the user's profile gives 128
- **THEN** the review runs on 128 turns
- **AND** the trace line for that setting says the repository's `-5` was rejected and not used

### Requirement: One settings read per attempt

A review attempt SHALL read configuration once and obtain from that one read the policy, the risk coverage rules and where each value came from, on a fresh attempt and on a resumed one. The policy and the rules SHALL NOT come from different reads.

#### Scenario: Settings change during assembly

- **WHEN** the settings are edited while an attempt is being assembled
- **THEN** the attempt runs entirely on the values of its one read

### Requirement: The agent trace says where each value came from

For a value taken from a profile or from a repository's own change, the trace line SHALL name the layer (for example `your profile thorough` or `repository gitlab.com/group/app`). The count line SHALL count such values apart from `settings.json`.

#### Scenario: A repository on Thorough

- **WHEN** a repository's entry puts it on `thorough`
- **THEN** each of the seven lines shows the repository and profile as its source

### Requirement: Nothing is written to settings on upgrade

Reading a profile or a repository entry SHALL NOT write to any settings file. Installing a version with profiles SHALL NOT change any key in the user's settings.

#### Scenario: Resolving settings

- **WHEN** settings are resolved with and without a profile
- **THEN** no configuration update is made

### Requirement: The repository hold follows the attempt's time limit

The lease that holds a cached repository against eviction SHALL record its own stale time, the larger of the cache policy's lease time and the attempt's time limit in force. The reader of leases SHALL honour that record, and SHALL use the cache policy's time for a record that has none.

#### Scenario: A 60-minute attempt

- **WHEN** an attempt allowed 60 minutes took a lease and has not refreshed it for 45 minutes, and an eviction on the default policy checks it
- **THEN** the lease is live and the repository is kept
- **AND** after more than 60 minutes without a refresh it is stale and may be removed

#### Scenario: A default attempt

- **WHEN** an attempt on the default limit took a lease and has not refreshed it for more than 30 minutes
- **THEN** the lease is stale

#### Scenario: An older lease file

- **WHEN** a lease file written before the field existed is read
- **THEN** it is judged by the cache policy's lease time, as before

### Requirement: The Settings screen has a Review profile region with an Editing switch

The Settings screen SHALL show, right after the connection line, a Review profile region with an Editing switch that picks the layer being changed: You (every repository), or one repository of the active pod, named in the provider's word for it. The region SHALL show the three profiles with the one in force marked and who set it (built-in, you, or the repository). Choosing who to edit SHALL write no setting. A layer that is neither You nor a repository the pod or the settings know SHALL fall back to You.

#### Scenario: A repository is picked

- **WHEN** the person picks a repository next to Editing
- **THEN** the region shows that repository's profile and its single changes
- **AND** no configuration update is made

#### Scenario: A layer the screen does not know

- **WHEN** a message names a layer that is neither You nor a known repository
- **THEN** the screen edits You

#### Scenario: A repository chooses a profile

- **WHEN** a repository is being edited and a profile is chosen
- **THEN** that repository's entry in `codeVerdict.repositories` holds the profile and no other entry changes
- **AND** choosing "None: use your own" removes the profile from the entry, and the entry when nothing else is in it

### Requirement: Switching profile asks before it overrides single changes

A switch to a profile that would give a different value to a setting the edited layer has a single change for SHALL ask first, naming how many settings are affected and listing each with the current value and the profile's. Keeping the changes SHALL set the profile only. Using the profile's values SHALL also remove those changes at that layer only. Dismissing the question SHALL change nothing. No question SHALL be asked when every such change already equals the profile's value.

#### Scenario: Keep my changes

- **WHEN** the layer has a change that differs from the new profile and the person keeps their changes
- **THEN** only the profile is written

#### Scenario: Use the profile's values

- **WHEN** the person chooses the profile's values
- **THEN** the profile is written and the layer's differing single changes are removed, and no other layer is touched

#### Scenario: The question is dismissed

- **WHEN** the question is closed without an answer
- **THEN** nothing is written and the click ends

### Requirement: A Changed list with Reset at the layer being edited

The Review profile region SHALL list the single changes the edited layer has: each with its value, where it is stored (you, this folder's settings, or the repository) and a Reset that says what the setting falls back to. Reset SHALL remove the value at that layer only: for You the folder's value when one is set, otherwise the user's; for a repository the key inside its entry, dropping the entry when nothing else is left in it. The scope SHALL be worked out from what is set at the time of the click and never taken from the message. A value of another layer that the edited layer's own value hides SHALL be named.

#### Scenario: You have a folder value over your own

- **WHEN** both a folder value and a user value are set and Reset is pressed
- **THEN** the folder value is removed and the user value shows again

#### Scenario: A repository's last single change

- **WHEN** Reset removes the only key of a repository's entry
- **THEN** the entry is dropped, and `codeVerdict.repositories` is removed when it is then empty

### Requirement: All settings lists every setting once, in groups

The Settings screen SHALL have one folded section titled "All settings" with the number of settings, placed after the Review profile region and before the privacy paragraph. It SHALL hold every `codeVerdict.*` setting `package.json` declares exactly once, in these groups: Review depth (set by the profile), Model timeouts and concurrency, Budget split, Recovery and history, Context, Triage and summary, Notifications, Agents, Changesets, Connection setup, Debugging and Profile settings. A setting with no control elsewhere on the screen SHALL be drawn by one row renderer from a table, showing the value in force and where it comes from (built-in, you, this folder's settings, or for the seven profiled settings a profile or the repository), with a Reset that removes the value at the layer being edited. The two profile settings SHALL be shown with where they are edited and no control of their own. The Debugging group SHALL say it is for diagnosing problems only and that raw payloads can hold code and secrets. A test SHALL fail when a setting is declared without a row, or a row is listed for a setting that is not declared.

#### Scenario: Every setting is on the screen once

- **WHEN** the screen is rendered
- **THEN** each of the declared settings appears in exactly one row

#### Scenario: A value that is not allowed

- **WHEN** a row's control posts a value outside its kind or bounds, or a key the table does not edit
- **THEN** nothing is written and the click ends

#### Scenario: The section survives a redraw

- **WHEN** a region inside the section is redrawn after a change
- **THEN** the section stays open or folded as it was, and the filter text stays in its box

### Requirement: Rows follow the layer being edited

While a repository is being edited, the seven profiled settings SHALL write that repository's entry in `codeVerdict.repositories` through the same helper Reset uses, only with a value the profile chain accepts, and SHALL show the value that repository gets. Every other row SHALL be disabled and say it applies to you only, and a message to write one SHALL write nothing. While You is edited, writes SHALL go to the user's settings.

#### Scenario: A profiled number for a repository

- **WHEN** a repository is edited and a profiled number is set
- **THEN** only that repository's entry changes and no `harness.*` user setting is written

#### Scenario: Another setting while a repository is edited

- **WHEN** a repository is edited and a message sets a setting that is not profiled
- **THEN** nothing is written

### Requirement: The All settings rows can be filtered by name

The All settings section SHALL have a filter box that hides the rows whose name does not contain the text typed and the groups left with no row. It SHALL work in the page alone, with no round trip to the host, and SHALL apply again after a region is redrawn.

#### Scenario: Typing, then a redraw

- **WHEN** text is typed in the filter box and a region is then redrawn with fresh rows
- **THEN** the redrawn rows that do not match are hidden

### Requirement: The settings.json preview shows only what the person set

The preview SHALL show, for You, the `codeVerdict.*` values in the user's own settings and nothing else, so a default or another layer's value is never shown as typed; for a repository, its entry in `codeVerdict.repositories` as typed. Every control that writes a setting SHALL repaint it.

#### Scenario: Nothing set

- **WHEN** the user has set no `codeVerdict.*` value
- **THEN** the preview is empty

### Requirement: Agent folders write only the user's own list

Adding or removing an agent folder SHALL read and write the user's own `codeVerdict.agentLocations` value, never the merged list that includes a workspace's entries, so a workspace's folders are never copied into user settings.

#### Scenario: A workspace also lists a folder

- **WHEN** a folder is added while a workspace lists another
- **THEN** the user's list is written with the user's entries and the new folder only

### Requirement: A first-run notice says kept limits stay on top of Standard

When the extension first runs with profiles and any of the seven profiled settings is set in the user's or the folder's settings, it SHALL show one notice that those limits are kept as single changes on top of Standard. The notice SHALL be shown once, SHALL be remembered in the extension's own storage, and SHALL write no setting. When none is set there SHALL be no notice, and the marker is still stored.

#### Scenario: Second start

- **WHEN** the extension starts again after the notice was shown
- **THEN** no notice is shown

### Requirement: Opening Settings runs the two live checks side by side

Opening the Settings screen SHALL run the connection check and the agent-folder scan together, each painting its own region when it is done, and neither waiting for the other. The access token SHALL be read once and handed to the connection. One failing or hanging SHALL NOT take the other's result away, and the click SHALL end when both have ended.

#### Scenario: The scan is slow

- **WHEN** the folder scan has not finished and the connection check has
- **THEN** the connection line shows its result and the status line names the scan

### Requirement: The two reserve percents warn when they add up to more than 100

When the high-risk reserve and the final-verification reserve, as shown, add up to more than 100, both rows SHALL say "These add up to more than 100, so both fall back to 20 and 15." At exactly 100 or under they SHALL say nothing.

#### Scenario: 60 and 50

- **WHEN** the two are 60 and 50
- **THEN** both rows show the warning

#### Scenario: 60 and 40

- **WHEN** the two are 60 and 40
- **THEN** neither row shows it
