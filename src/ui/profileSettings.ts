/**
 * The configuration side of the Review profile region (C74 part 2): reads the layers with `inspect()`
 * into the plain data `domain/settingsProfiles.ts` works on, and lists the repositories a pod offers.
 * The writes live next to the message handlers in `settings.ts`; this file only reads.
 *
 * Why `inspect()` and not `get()`: `get()` folds the declared default and every scope into one value,
 * so a value the user set equal to the default cannot be told from one they never touched, and a
 * workspace value hides the user's own. `codeVerdict.profile` and `codeVerdict.repositories` are
 * application-scoped: only the user's own `globalValue` is read, and never merged with another scope.
 */
import * as vscode from 'vscode';
import {
  PROFILED_SETTING_KEYS,
  isProfileName,
  parseRepositories,
  rawRepositoryName,
  type EditedLayer,
  type KeyLayerMap,
  type KeyLayerValues,
  type ProfileScreenInput,
  type ProfiledSettingKey,
} from '../domain/settingsProfiles';
import { repositoryKeyFor, type PodRepositoryFacts } from './harnessPolicyOptions';

function section(): vscode.WorkspaceConfiguration {
  return vscode.workspace.getConfiguration('codeVerdict');
}

/** `codeVerdict.repositories` exactly as the user typed it, for editing and for the settings.json preview. */
export function readRawRepositories(): unknown {
  return section().inspect<unknown>('repositories')?.globalValue;
}

/** What the screen needs of the configuration to describe a layer: one `inspect()` per profiled key, plus the profile and the map. */
export function readProfileInput(): ProfileScreenInput {
  const config = section();
  const keys = {} as Record<ProfiledSettingKey, KeyLayerValues>;
  for (const key of PROFILED_SETTING_KEYS) {
    const inspected = config.inspect<unknown>(`harness.${key}`);
    keys[key] = { builtIn: inspected?.defaultValue, global: inspected?.globalValue, workspace: inspected?.workspaceValue };
  }
  const profile = config.inspect<unknown>('profile')?.globalValue;
  return {
    youProfile: isProfileName(profile) ? profile : undefined,
    keys: keys as KeyLayerMap,
    repositories: parseRepositories(readRawRepositories()),
  };
}

export interface RepositoryOption {
  /** `<host>/<path>`, lower case: the key the entry is stored under. */
  readonly key: string;
  /** What the person reads: the repository's path on the host. */
  readonly label: string;
}

/** The repositories of a pod that can be picked, each with the key its settings are stored under. A bad instance URL means none. */
export function repositoryOptions(pod: PodRepositoryFacts): RepositoryOption[] {
  const options: RepositoryOption[] = [];
  const seen = new Set<string>();
  for (const repo of pod.repos ?? []) {
    const key = repositoryKeyFor(pod, repo.id);
    if (key === undefined || seen.has(key)) continue;
    seen.add(key);
    options.push({ key, label: repo.path });
  }
  return options;
}

/** The layer the person asked to edit, if it is still one they can edit: You, a repository of this pod, or one that already has an entry. */
export function resolveEditedLayer(requested: string, pod: PodRepositoryFacts, input: ProfileScreenInput): EditedLayer {
  if (requested === 'you') return { kind: 'you' };
  const known = repositoryOptions(pod).some((option) => option.key === requested) || input.repositories.has(requested);
  return known ? { kind: 'repository', key: requested } : { kind: 'you' };
}

/**
 * Every `codeVerdict.*` setting this extension declares, without the prefix. The settings.json preview
 * looks for the user's own value of each. A test ties this list to `package.json`, so a setting added
 * there without being listed here fails rather than going missing from the preview.
 */
export const DECLARED_SETTING_KEYS: readonly string[] = [
  'instanceUrl',
  'agentLocations',
  'showDemoAgent',
  'autoAdvance',
  'context.sectionBudget',
  'context.totalBudget',
  'context.maxLinkedItems',
  'context.includeTitle',
  'context.includeDescription',
  'context.includeLinkedItems',
  'contextUsage.enabled',
  'profile',
  'repositories',
  'harness.maxElapsedSecondsPerAttempt',
  'harness.maxModelTurnsPerAttempt',
  'harness.maxToolRequestsPerAttempt',
  'harness.maxPromptKilobytesPerTurn',
  'harness.maxEvidenceMegabytesPerAttempt',
  'harness.highRiskReservePercent',
  'harness.verificationReservePercent',
  'harness.transientRetriesPerOperation',
  'harness.checkpointCadenceToolCalls',
  'harness.retainedCheckpointsPerLineage',
  'harness.maxActivityEventsPerAttempt',
  'harness.terminalAttemptHistoryCount',
  'harness.terminalAttemptHistoryMaxAgeDays',
  'harness.requireInspectionMinRisk',
  'harness.scopeInvestigationToChangedFiles',
  'agentVoice',
  'agentRun.firstOutputSeconds',
  'agentRun.inactivitySeconds',
  'agentRun.ceilingSeconds',
  'agentRun.maxConcurrent',
  'notifications.quietMode',
  'notifications.events.agentFinished',
  'notifications.events.replyPosted',
  'notifications.events.authorPushed',
  'notifications.events.pipelineFailed',
  'notifications.events.reviewRequested',
  'notifications.events.mentioned',
  'notifications.events.threadStale',
  'notifications.digestCadence',
  'notifications.pollIntervalSeconds',
  'changesets.trailer',
  'changesets.branchDetection',
  'trace.api',
  'trace.timing',
  'trace.rawPayloads',
];

/**
 * What settings.json holds for the edited layer, as the file would show it: for You, every
 * `codeVerdict.*` value the user set in their own settings (and nothing else, so a default is never
 * shown as if it were typed); for a repository, its entry in `codeVerdict.repositories`, as typed.
 */
export function readPreview(editing: EditedLayer): Record<string, unknown> {
  const config = section();
  if (editing.kind === 'repository') {
    const raw = readRawRepositories();
    const name = rawRepositoryName(raw, editing.key);
    return name === undefined ? {} : { 'codeVerdict.repositories': { [name]: (raw as Record<string, unknown>)[name] } };
  }
  const preview: Record<string, unknown> = {};
  for (const key of DECLARED_SETTING_KEYS) {
    const value = config.inspect<unknown>(key)?.globalValue;
    if (value !== undefined) preview[`codeVerdict.${key}`] = value;
  }
  return preview;
}

/** The user's own list of agent folders: the Global value only, never the merged list that includes a workspace's entries. */
export function readOwnAgentLocations(): string[] {
  const value = section().inspect<unknown>('agentLocations')?.globalValue;
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
}
