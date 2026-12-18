/**
 * The "All settings" section of the Settings screen (C74 part 2): every `codeVerdict.*` setting this
 * extension declares, once, in a group. Pure and `vscode`-free like the HTML module that renders it.
 *
 * A row is either `generic` (it has no control elsewhere on the screen, so the one row renderer in
 * `settingsHtml.ts` draws it from this table), `existing` (a control the screen already had, kept as
 * its own region and only listed here so the count and the groups are complete) or `pointer` (a
 * setting edited in the Review profile region above, shown here with where it is edited).
 * `allSettings.test.ts` ties this table to `package.json`, so a setting added there without a row
 * here fails, and so does a row for a setting that is gone.
 */

export type SettingGroupId =
  | 'review'
  | 'timeouts'
  | 'budget'
  | 'recovery'
  | 'context'
  | 'triage'
  | 'notifications'
  | 'agents'
  | 'changesets'
  | 'connection'
  | 'debugging'
  | 'profile';

export const SETTING_GROUPS: ReadonlyArray<{ id: SettingGroupId; title: string; note?: string }> = [
  { id: 'review', title: 'Review depth (set by the profile)' },
  { id: 'timeouts', title: 'Model timeouts and concurrency' },
  { id: 'budget', title: 'Budget split' },
  { id: 'recovery', title: 'Recovery and history' },
  { id: 'context', title: 'Context' },
  { id: 'triage', title: 'Triage and summary' },
  { id: 'notifications', title: 'Notifications' },
  { id: 'agents', title: 'Agents' },
  { id: 'changesets', title: 'Changesets' },
  { id: 'connection', title: 'Connection setup' },
  { id: 'debugging', title: 'Debugging', note: 'For diagnosing problems only; raw payloads can hold code and secrets.' },
  { id: 'profile', title: 'Profile settings' },
];

export type SettingKind = 'boolean' | 'number' | 'enum' | 'string';

interface RowBase {
  /** The setting's name after `codeVerdict.`, exactly as in `package.json`. */
  readonly key: string;
  readonly group: SettingGroupId;
}

export interface GenericSettingRow extends RowBase {
  readonly control: 'generic';
  readonly label: string;
  readonly hint: string;
  readonly kind: SettingKind;
  /** The declared default, shown when nothing sets the setting. */
  readonly default: boolean | number | string;
  readonly min?: number;
  readonly max?: number;
  readonly options?: readonly string[];
}

export interface ExistingSettingRow extends RowBase {
  readonly control: 'existing';
}

export interface PointerSettingRow extends RowBase {
  readonly control: 'pointer';
  readonly label: string;
  readonly hint: string;
}

export type SettingRow = GenericSettingRow | ExistingSettingRow | PointerSettingRow;

function existing(group: SettingGroupId, ...keys: string[]): ExistingSettingRow[] {
  return keys.map((key) => ({ key, group, control: 'existing' as const }));
}

export const SETTING_ROWS: readonly SettingRow[] = [
  // Review depth: the seven keys a profile sets. Six have controls in the Harness region.
  ...existing(
    'review',
    'harness.maxElapsedSecondsPerAttempt',
    'harness.maxModelTurnsPerAttempt',
    'harness.maxToolRequestsPerAttempt',
    'harness.maxEvidenceMegabytesPerAttempt',
    'harness.maxActivityEventsPerAttempt',
    'harness.requireInspectionMinRisk',
  ),
  {
    key: 'harness.scopeInvestigationToChangedFiles',
    group: 'review',
    control: 'generic',
    label: 'Investigate only the changed files',
    hint: 'On: a review reads only the files the change touches. Off: it may read other files to check a finding.',
    kind: 'boolean',
    default: false,
  },
  // Model timeouts and concurrency.
  ...existing('timeouts', 'harness.maxPromptKilobytesPerTurn'),
  {
    key: 'agentRun.firstOutputSeconds',
    group: 'timeouts',
    control: 'generic',
    label: 'Wait for first output (seconds)',
    hint: 'How long the agent may take to start answering. 0 removes this limit.',
    kind: 'number',
    default: 300,
    min: 0,
  },
  {
    key: 'agentRun.inactivitySeconds',
    group: 'timeouts',
    control: 'generic',
    label: 'Silence before giving up (seconds)',
    hint: 'Give up when output has started and then stops for this long. 0 removes this limit.',
    kind: 'number',
    default: 90,
    min: 0,
  },
  {
    key: 'agentRun.ceilingSeconds',
    group: 'timeouts',
    control: 'generic',
    label: 'Check for progress every (seconds)',
    hint: 'Every this many seconds a run with no output at all is cancelled. 0 removes the check.',
    kind: 'number',
    default: 600,
    min: 0,
  },
  {
    key: 'agentRun.maxConcurrent',
    group: 'timeouts',
    control: 'generic',
    label: 'Reviews at once',
    hint: 'How many reviews may run together; the rest wait their turn. 0 removes the limit.',
    kind: 'number',
    default: 3,
    min: 0,
  },
  // Budget split.
  ...existing('budget', 'harness.highRiskReservePercent', 'harness.verificationReservePercent'),
  // Recovery and history.
  ...existing(
    'recovery',
    'harness.transientRetriesPerOperation',
    'harness.checkpointCadenceToolCalls',
    'harness.retainedCheckpointsPerLineage',
    'harness.terminalAttemptHistoryCount',
    'harness.terminalAttemptHistoryMaxAgeDays',
  ),
  // Context.
  ...existing(
    'context',
    'context.sectionBudget',
    'context.totalBudget',
    'context.maxLinkedItems',
    'context.includeTitle',
    'context.includeDescription',
    'context.includeLinkedItems',
    'contextUsage.enabled',
  ),
  // Triage and summary.
  {
    key: 'autoAdvance',
    group: 'triage',
    control: 'generic',
    label: 'Move on after a verdict',
    hint: 'After you decide on an item, open the next undecided one.',
    kind: 'boolean',
    default: true,
  },
  {
    key: 'agentVoice',
    group: 'triage',
    control: 'generic',
    label: 'Voice of the summary comment',
    hint: 'How the generated summary comment is worded.',
    kind: 'enum',
    default: 'terse',
    options: ['terse', 'explanatory', 'blunt'],
  },
  // Notifications.
  ...existing(
    'notifications',
    'notifications.quietMode',
    'notifications.events.agentFinished',
    'notifications.events.replyPosted',
    'notifications.events.authorPushed',
    'notifications.events.pipelineFailed',
    'notifications.events.reviewRequested',
    'notifications.events.mentioned',
    'notifications.events.threadStale',
    'notifications.digestCadence',
  ),
  {
    key: 'notifications.pollIntervalSeconds',
    group: 'notifications',
    control: 'generic',
    label: 'Check for updates every (seconds)',
    hint: 'Shortest gap between background checks, from 30 to 900. A large pod is checked less often than this.',
    kind: 'number',
    default: 60,
    min: 30,
    max: 900,
  },
  // Agents.
  ...existing('agents', 'agentLocations'),
  // Changesets.
  {
    key: 'changesets.trailer',
    group: 'changesets',
    control: 'generic',
    label: 'Changeset trailer',
    hint: 'The line in a commit message or description that joins change requests into a changeset.',
    kind: 'string',
    default: 'Part-of:',
  },
  {
    key: 'changesets.branchDetection',
    group: 'changesets',
    control: 'generic',
    label: 'Suggest a changeset from branch names',
    hint: 'Suggest one when change requests across repositories share a source branch name.',
    kind: 'boolean',
    default: true,
  },
  // Connection setup.
  {
    key: 'instanceUrl',
    group: 'connection',
    control: 'generic',
    label: 'Instance URL',
    hint: 'Base URL of the platform instance. Empty uses the platform\'s own host. The token is never a setting.',
    kind: 'string',
    default: '',
  },
  // Debugging.
  {
    key: 'showDemoAgent',
    group: 'debugging',
    control: 'generic',
    label: 'Offer the demo agent',
    hint: 'Adds an agent that calls no model and makes up findings, for trying the screens.',
    kind: 'boolean',
    default: false,
  },
  {
    key: 'trace.api',
    group: 'debugging',
    control: 'generic',
    label: 'Log every API request',
    hint: 'Writes each request and response, credentials redacted, to the "Verdict: API" output channel.',
    kind: 'boolean',
    default: false,
  },
  {
    key: 'trace.rawPayloads',
    group: 'debugging',
    control: 'generic',
    label: 'Log raw model prompts and replies',
    hint: 'Writes the full prompt and reply, unredacted, to the agent trace output channel.',
    kind: 'boolean',
    default: false,
  },
  {
    key: 'trace.timing',
    group: 'debugging',
    control: 'generic',
    label: 'Log where each click spends its time',
    hint: 'Writes action and stage names with milliseconds to the "Verdict: Timing" output channel.',
    kind: 'boolean',
    default: false,
  },
  // Profile settings: edited in the Review profile region, so listed here and not repeated.
  {
    key: 'profile',
    group: 'profile',
    control: 'pointer',
    label: 'Review profile',
    hint: 'Edited in the Review profile section above.',
  },
  {
    key: 'repositories',
    group: 'profile',
    control: 'pointer',
    label: 'Repository settings',
    hint: 'Edited in the Review profile section above: pick a repository next to Editing.',
  },
];

export function genericRows(group?: SettingGroupId): GenericSettingRow[] {
  return SETTING_ROWS.filter((row): row is GenericSettingRow => row.control === 'generic' && (group === undefined || row.group === group));
}

export function rowsInGroup(group: SettingGroupId): SettingRow[] {
  return SETTING_ROWS.filter((row) => row.group === group);
}

export function genericRow(key: string): GenericSettingRow | undefined {
  return genericRows().find((row) => row.key === key);
}

/**
 * Whether a value is one a generic row accepts, by its kind and bounds. The host checks this before
 * writing anything that came off a message, and the page applies the same bounds before posting.
 */
export function isAcceptableRowValue(row: GenericSettingRow, value: unknown): boolean {
  switch (row.kind) {
    case 'boolean':
      return typeof value === 'boolean';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value)
        && (row.min === undefined || value >= row.min)
        && (row.max === undefined || value <= row.max);
    case 'enum':
      return typeof value === 'string' && (row.options ?? []).includes(value);
    case 'string':
      return typeof value === 'string';
  }
}

/**
 * The warning both reserve rows show when the two percents add up to more than 100: the run then
 * falls back to the defaults for both, which `resolveReservePercents` (app/harnessBudgets.ts) does.
 * Takes the values the rows show, so it says what the person is looking at.
 */
export const RESERVE_PAIR_WARNING = 'These add up to more than 100, so both fall back to 20 and 15.';

export function reservePairWarning(highRiskPercent: number, verificationPercent: number): string | undefined {
  return highRiskPercent + verificationPercent > 100 ? RESERVE_PAIR_WARNING : undefined;
}
