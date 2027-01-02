## MODIFIED Requirements

### Requirement: Context size is shown before the run

The system SHALL show an indication of how much of the selected model's input capacity the review's opening prompt will use, updating as items are added and removed, and SHALL warn as the capacity is approached. The opening prompt is what the review sends when it starts: the framing and instructions, the change request title and description the reviewer left switched on, and the attachments. It SHALL be measured with the same builder and renderer the run uses. It SHALL NOT include the diffs, which the review reads afterwards through tools, and SHALL NOT include linked work item text, which a review does not send when it starts (the agent can still look an item up itself, unless the reviewer removed it on the Run screen). Data the review only fetches once it starts (commits, discussion, repository policy files) is not counted, and neither is the list of every changed file that the opening prompt carries, so the figure under-counts a change with many files. The indicator SHALL be suppressible by setting.

#### Scenario: Usage indicator

- **WHEN** a reviewer adds an attachment
- **THEN** the indicator updates to reflect the larger prompt

#### Scenario: Large diff, short description

- **WHEN** a change request has a very large diff and a short description
- **THEN** the indicator does not count the diff text

#### Scenario: A switched-off description

- **WHEN** a reviewer switches off the description on the Run screen
- **THEN** the indicator shrinks by the description's size

#### Scenario: Approaching capacity

- **WHEN** the assembled prompt reaches a high proportion of the model's input capacity
- **THEN** the indicator renders in a warning state and says quality may decline

#### Scenario: Model capacity unknown or no model selected

- **WHEN** the model's input capacity cannot be determined, or the selected agent does not use a model
- **THEN** the indicator is hidden rather than showing a wrong or zero figure

#### Scenario: Indicator disabled

- **WHEN** the reviewer has disabled the indicator by setting
- **THEN** it is not shown, and what the review sends is unchanged

#### Scenario: Shortened copy

- **WHEN** the run capped or summarized a description to make the opening prompt fit
- **THEN** the review screen says the agent saw a shortened copy, from a record the run saved with its result
- **AND** a description the run sent whole shows no such notice, however long it is
- **AND** a result saved before that record existed shows no such notice

### Requirement: Budgets and auto-context sources are configurable

Each auto-derived source SHALL have a persistent default for whether it is included. The settings `codeVerdict.context.sectionBudget`, `codeVerdict.context.totalBudget` and `codeVerdict.context.maxLinkedItems` SHALL remain accepted so existing settings files stay valid, and SHALL NOT change what a review sends: the description goes whole unless the whole request is too large, and linked work item text is not sent when the review starts (the agent can still look an item up itself, unless the reviewer removed it on the Run screen). The description is shortened only when the provider could not return the details in full, when the details with commits and discussion are over the tool result size limit (which replaces them with a short summary), or when the opening prompt would not fit the model's input limit or the per-turn request limit; none of these is tied to the three settings. The Settings screen and the setting descriptions SHALL say so. A value that is missing or unusable SHALL fall back to the documented default rather than blocking the run.

#### Scenario: Raising a budget

- **WHEN** a reviewer changes the per-section budget, to 1 or to a larger value than the default, and runs a review of a change request with a 13,000-character description
- **THEN** the agent receives the whole description, exactly as with the default value

#### Scenario: Turning a source off by default

- **WHEN** a reviewer sets linked work items to be excluded by default
- **THEN** new runs start with those items absent from the context area
- **AND** they can still be added back for a single run

#### Scenario: Unusable setting value

- **WHEN** a budget setting is negative, non-numeric or absent
- **THEN** the documented default is used for that budget
- **AND** the run is not blocked
