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
