/**
 * Review profiles (C74): Quick, Standard and Thorough, set once for the user and, optionally, per
 * repository, over the seven harness settings that decide how much a review reads.
 *
 * Pure and `vscode`-free, like the rest of `src/domain`: the reader in `ui/harnessPolicyOptions.ts`
 * turns configuration into plain layer records and this module resolves them.
 *
 * ## One table, and Standard is today
 *
 * `PROFILE_TABLE` is the only place a profile's numbers live. Standard equals the declared defaults
 * in `package.json` (a test asserts it), so choosing Standard changes nothing a reviewer has not
 * already been running. Thorough's evidence size and activity-event count are provisional: a later
 * change tests checkpoints at those sizes and may lower them, which is one edit to this table.
 *
 * Profiles set only these seven keys. They never set the severity floor, categories, confidence,
 * extra instructions or thinking effort, and the three `context.*` budgets are left out because the
 * harness review path does not apply them today.
 *
 * ## The chain, per repository, lowest layer first
 *
 * 0 built-in (what `inspect().defaultValue` reports, so a default contributed by another extension
 * keeps winning exactly as it does today); 1 your profile; 2 your own single-setting change (the
 * value `get()` returns today); 3 the repository's profile; 4 the repository's single-setting
 * changes; optionally more layers above 4 for ticket settings, which this module accepts and does not
 * store. The nearest layer that sets a usable value wins. A layer that sets nothing is skipped. An
 * unusable value falls to the next lower layer and is reported as rejected with the layer it came
 * from.
 *
 * One departure from "fall to the next lower layer", on purpose: if a value was rejected and the next
 * lower layer is the built-in one, the result is the code default, not `inspect().defaultValue`.
 * That is what `normalizeHarnessPolicy` does today for an unusable value, and Standard must be
 * today's behaviour exactly.
 *
 * ## A changeset
 *
 * Each member resolves its own chain; per key the most thorough value wins (`mergeMostThorough`). It
 * does not depend on member order, so the same changeset always gets the same settings.
 */
import { isRiskLevel, RISK_LEVELS, type RiskLevel } from './harnessCoverage';
import { isPositiveFiniteNumber } from './harnessPolicy';

export const PROFILE_NAMES = ['quick', 'standard', 'thorough'] as const;
export type ProfileName = (typeof PROFILE_NAMES)[number];

export function isProfileName(value: unknown): value is ProfileName {
  return (PROFILE_NAMES as readonly unknown[]).includes(value);
}

export type ProfileValue = number | boolean | RiskLevel;

interface ProfileRow {
  /** The name after `codeVerdict.harness.`. */
  readonly settingKey: string;
  readonly quick: ProfileValue;
  readonly standard: ProfileValue;
  readonly thorough: ProfileValue;
}

/** Quick / Standard / Thorough, in setting units. The one place to change a profile. */
export const PROFILE_TABLE = [
  { settingKey: 'maxElapsedSecondsPerAttempt', quick: 900, standard: 1800, thorough: 3600 },
  { settingKey: 'maxModelTurnsPerAttempt', quick: 32, standard: 64, thorough: 128 },
  { settingKey: 'maxToolRequestsPerAttempt', quick: 128, standard: 256, thorough: 512 },
  { settingKey: 'maxEvidenceMegabytesPerAttempt', quick: 4, standard: 8, thorough: 16 },
  { settingKey: 'maxActivityEventsPerAttempt', quick: 1000, standard: 1000, thorough: 2000 },
  { settingKey: 'requireInspectionMinRisk', quick: 'high', standard: 'medium', thorough: 'low' },
  { settingKey: 'scopeInvestigationToChangedFiles', quick: true, standard: false, thorough: false },
] as const satisfies readonly ProfileRow[];

export type ProfiledSettingKey = (typeof PROFILE_TABLE)[number]['settingKey'];

export const PROFILED_SETTING_KEYS: readonly ProfiledSettingKey[] = PROFILE_TABLE.map((row) => row.settingKey);

export function isProfiledSettingKey(key: string): key is ProfiledSettingKey {
  return (PROFILED_SETTING_KEYS as readonly string[]).includes(key);
}

/** One profile's value for every profiled key. */
export function profileValues(name: ProfileName): Record<ProfiledSettingKey, ProfileValue> {
  const values = {} as Record<ProfiledSettingKey, ProfileValue>;
  for (const row of PROFILE_TABLE) values[row.settingKey] = row[name];
  return values;
}

/**
 * Whether a value is one the policy would accept for this key. The same tests `normalizeHarnessPolicy`
 * and `normalizeRequireInspectionMinRisk` apply, not a second opinion: a fractional number is usable
 * (the policy floors it), zero, text and `NaN` are not.
 */
export function isUsableProfiledValue(key: ProfiledSettingKey, value: unknown): boolean {
  if (key === 'requireInspectionMinRisk') return isRiskLevel(value);
  if (key === 'scopeInvestigationToChangedFiles') return typeof value === 'boolean';
  return isPositiveFiniteNumber(value);
}

export type LayerKind = 'builtIn' | 'you' | 'profile' | 'repository';

/** One layer of the chain as plain data. `values` is keyed by the name after `codeVerdict.harness.`. */
export interface SettingLayer {
  readonly kind: LayerKind;
  /** What the trace calls the layer: `your profile thorough`, `repository gitlab.com/group/app`. */
  readonly label: string;
  readonly values: Readonly<Partial<Record<string, unknown>>>;
}

export interface RejectedValue {
  readonly label: string;
  readonly value: unknown;
}

/** One profiled key as resolved: the value, the layer it came from, and every unusable value passed over on the way. */
export interface LayeredValue {
  readonly value: unknown;
  readonly kind: LayerKind;
  readonly label: string;
  readonly rejected: readonly RejectedValue[];
}

/** A profile as a layer; `prefix` is `your profile` or `repository <key> profile`. */
export function profileLayer(prefix: string, name: ProfileName): SettingLayer {
  return { kind: 'profile', label: `${prefix} ${name}`, values: profileValues(name) };
}

/**
 * Resolves one key over `layers` (lowest first). `fallback` is the code default in setting units,
 * used when no layer holds a usable value.
 */
export function resolveProfiledSetting(
  settingKey: ProfiledSettingKey,
  layers: readonly SettingLayer[],
  fallback: unknown,
): LayeredValue {
  const rejected: RejectedValue[] = [];
  for (let index = layers.length - 1; index >= 0; index -= 1) {
    const layer = layers[index]!;
    const value = layer.values[settingKey];
    if (value === undefined) continue;
    // After a rejection the built-in layer is not consulted: `normalizeHarnessPolicy` falls an
    // unusable value to the code default, and that is today's behaviour.
    if (layer.kind === 'builtIn' && rejected.length > 0) continue;
    if (isUsableProfiledValue(settingKey, value)) return { value, kind: layer.kind, label: layer.label, rejected };
    rejected.push({ label: layer.label, value });
  }
  return { value: fallback, kind: 'builtIn', label: 'built-in', rejected };
}

/** Whether `candidate` is strictly more thorough than `current` for this key. */
function moreThorough(settingKey: ProfiledSettingKey, candidate: unknown, current: unknown): boolean {
  if (settingKey === 'requireInspectionMinRisk') {
    if (!isRiskLevel(candidate) || !isRiskLevel(current)) return false;
    return RISK_LEVELS.indexOf(candidate) < RISK_LEVELS.indexOf(current);
  }
  if (settingKey === 'scopeInvestigationToChangedFiles') return candidate === false && current === true;
  return typeof candidate === 'number' && typeof current === 'number' && candidate > current;
}

/**
 * The most thorough value among a changeset's members: the higher number, the lower risk floor,
 * `false` over `true`. Members are visited in sorted repository-key order and a later one replaces
 * the current winner only when strictly more thorough, so a tie goes to the first key in sorted
 * order whatever order the members arrived in.
 */
export function mergeMostThorough(
  settingKey: ProfiledSettingKey,
  members: readonly { readonly repoKey: string; readonly resolved: LayeredValue }[],
): LayeredValue {
  const ordered = [...members].sort((left, right) => (left.repoKey < right.repoKey ? -1 : left.repoKey > right.repoKey ? 1 : 0));
  let winner = ordered[0]!.resolved;
  const rejected: RejectedValue[] = [];
  for (const { resolved } of ordered) {
    if (moreThorough(settingKey, resolved.value, winner.value)) winner = resolved;
    for (const entry of resolved.rejected) {
      if (!rejected.some((seen) => seen.label === entry.label && Object.is(seen.value, entry.value))) rejected.push(entry);
    }
  }
  return { ...winner, rejected };
}

/** `<host>/<repository path>`, lower-case: the key a repository is listed under in `codeVerdict.repositories`. `host` keeps a port. */
export function repositoryKey(host: string, path: string): string {
  return `${host}/${path}`.toLowerCase();
}

/** What one `codeVerdict.repositories` entry sets, after dropping everything this module does not read. */
export interface RepositoryEntry {
  readonly profile?: ProfileName;
  /** Keyed by the name after `codeVerdict.harness.`; values are as typed and judged usable at resolve time. */
  readonly values: Readonly<Partial<Record<string, unknown>>>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Reads the raw `codeVerdict.repositories` value (the user's own, never merged across scopes) into a map
 * keyed by lower-case repository key. An entry that is not an object, a profile name that is not
 * one of ours, and any key beyond `profile` and the seven profiled keys are dropped. Keys that
 * differ only by case collapse to the first in sorted order.
 */
export function parseRepositories(raw: unknown): ReadonlyMap<string, RepositoryEntry> {
  const entries = new Map<string, RepositoryEntry>();
  if (!isPlainObject(raw)) return entries;
  for (const name of Object.keys(raw).sort()) {
    const value = raw[name];
    if (!isPlainObject(value)) continue;
    const key = name.toLowerCase();
    if (entries.has(key)) continue;
    const values: Record<string, unknown> = {};
    for (const [field, fieldValue] of Object.entries(value)) {
      if (!field.startsWith('harness.')) continue;
      const settingKey = field.slice('harness.'.length);
      if (isProfiledSettingKey(settingKey)) values[settingKey] = fieldValue;
    }
    entries.set(key, isProfileName(value.profile) ? { profile: value.profile, values } : { values });
  }
  return entries;
}

/** Layers 3 and 4 for one repository: its profile, then its single-key changes. A part that sets nothing is left out. */
export function repositoryLayers(key: string, entry: RepositoryEntry): SettingLayer[] {
  const layers: SettingLayer[] = [];
  if (entry.profile) layers.push(profileLayer(`repository ${key} profile`, entry.profile));
  if (Object.keys(entry.values).length > 0) layers.push({ kind: 'repository', label: `repository ${key}`, values: entry.values });
  return layers;
}

/**
 * ## What the Settings screen shows for the layer being edited (C74 part 2)
 *
 * Pure, like everything above: `ui/settings.ts` reads configuration with `inspect()` into
 * `ProfileScreenInput` and `ui/settingsHtml.ts` words the result with the provider's vocabulary, so
 * nothing here names a platform noun. "Layer being edited" is You (all repositories) or one
 * repository, and every view below is about that one layer: its profile, its single changes, and the
 * values of other layers that its own values hide.
 */
export const PROFILE_LABELS: Readonly<Record<ProfileName, string>> = {
  quick: 'Quick',
  standard: 'Standard',
  thorough: 'Thorough',
};

/** One line per profile. No platform noun: the screen's own words around it carry the vocabulary. */
export const PROFILE_DESCRIPTIONS: Readonly<Record<ProfileName, string>> = {
  quick: 'Quicker, shallower reviews: less time, fewer turns and tool calls, only high-risk files must be read, and the investigation stays within the changed files.',
  standard: "Today's behaviour: every setting at its default.",
  thorough: 'Slower, deeper reviews: more time, turns and tool calls, every changed file must be read, and the investigation may read beyond the changed files.',
};

/** What `inspect()` reports for one profiled key, by scope. `undefined` means that scope sets nothing. */
export interface KeyLayerValues {
  readonly builtIn: unknown;
  readonly global: unknown;
  readonly workspace: unknown;
}

export type KeyLayerMap = Readonly<Record<ProfiledSettingKey, KeyLayerValues>>;

export interface ProfileScreenInput {
  /** `codeVerdict.profile` as the user set it; `undefined` when unset (the built-in values are Standard's). */
  readonly youProfile: ProfileName | undefined;
  readonly keys: KeyLayerMap;
  /** `codeVerdict.repositories` read from the user's own value. */
  readonly repositories: ReadonlyMap<string, RepositoryEntry>;
}

export type EditedLayer = { readonly kind: 'you' } | { readonly kind: 'repository'; readonly key: string };

/** Where a single change is stored: your user settings, the open folder's settings, or a repository's entry. */
export type ChangeScope = 'global' | 'workspace' | 'repository';
export type ChangeFrom = 'you' | 'workspace' | 'repository';
/** What Reset would fall back to: a profile, or the user's own value that sits lower in the chain. */
export type ResetSource = ProfileName | 'you';

export interface ProfileChoice {
  readonly name: ProfileName;
  readonly label: string;
  readonly description: string;
  readonly active: boolean;
}

export interface ChangedRow {
  readonly key: ProfiledSettingKey;
  readonly value: unknown;
  readonly usable: boolean;
  readonly scope: ChangeScope;
  readonly from: ChangeFrom;
  readonly resetTo: { readonly source: ResetSource; readonly value: unknown };
  /** Set when the value equals what Reset would give. */
  readonly sameAs?: ResetSource;
}

/** A value of the edited layer's neighbour that is not used because something nearer sets the key. */
export interface HiddenValue {
  readonly key: ProfiledSettingKey;
  readonly yours: unknown;
  readonly by: 'workspace' | 'profile' | 'repository';
  readonly byName?: ProfileName;
  readonly theirs: unknown;
  /** The repository that sets it, when the layer being edited is You. */
  readonly repository?: string;
}

export interface ProfileScreenView {
  readonly editing: EditedLayer;
  /** The profile that applies at the edited layer, and who set it. */
  readonly inForce: { readonly name: ProfileName; readonly from: 'builtIn' | 'you' | 'repository' };
  /** Your own profile, which a repository without one of its own follows. */
  readonly yours: { readonly name: ProfileName; readonly from: 'builtIn' | 'you' };
  readonly choices: readonly ProfileChoice[];
  /** A repository can drop its own profile and use yours. */
  readonly offerNone: boolean;
  readonly noneActive: boolean;
  readonly changes: readonly ChangedRow[];
  readonly hidden: readonly HiddenValue[];
  /** Keys of the repositories that have an entry setting anything; filled only when editing You. */
  readonly repositoriesWithSettings: readonly string[];
}

function sameValue(left: unknown, right: unknown): boolean {
  return Object.is(left, right);
}

/** Layers 0 and 1: the built-in values, then your profile when you chose one. */
function lowLayers(input: ProfileScreenInput): SettingLayer[] {
  const builtIn: Record<string, unknown> = {};
  for (const key of PROFILED_SETTING_KEYS) builtIn[key] = input.keys[key].builtIn;
  const layers: SettingLayer[] = [{ kind: 'builtIn', label: 'built-in', values: builtIn }];
  if (input.youProfile) layers.push(profileLayer('your profile', input.youProfile));
  return layers;
}

/** What `get()` reads without a resource: the workspace value if set, else the user's. */
function youValue(input: ProfileScreenInput, key: ProfiledSettingKey): unknown {
  const { workspace, global } = input.keys[key];
  return workspace !== undefined ? workspace : global;
}

function youLayer(values: Record<string, unknown>): SettingLayer {
  return { kind: 'you', label: 'you', values };
}

function sourceOf(layered: LayeredValue): ResetSource {
  if (layered.kind === 'profile') {
    const name = layered.label.split(' ').pop();
    return isProfileName(name) ? name : 'standard';
  }
  return layered.kind === 'you' ? 'you' : 'standard';
}

function changedRow(
  key: ProfiledSettingKey,
  value: unknown,
  scope: ChangeScope,
  layersBelow: readonly SettingLayer[],
): ChangedRow {
  const below = resolveProfiledSetting(key, layersBelow, profileValues('standard')[key]);
  const source = sourceOf(below);
  return {
    key,
    value,
    usable: isUsableProfiledValue(key, value),
    scope,
    from: scope === 'global' ? 'you' : scope,
    resetTo: { source, value: below.value },
    ...(sameValue(value, below.value) ? { sameAs: source } : {}),
  };
}

/** Entries that set anything at all, sorted. */
function entriesWithSettings(input: ProfileScreenInput): Array<[string, RepositoryEntry]> {
  return [...input.repositories.entries()]
    .filter(([, entry]) => entry.profile !== undefined || Object.keys(entry.values).length > 0)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

/** What a repository entry sets for one key, and through which part of the entry, if it sets a usable value. */
function entrySets(entry: RepositoryEntry, key: ProfiledSettingKey): { by: 'profile' | 'repository'; byName?: ProfileName; value: unknown } | undefined {
  const own = entry.values[key];
  if (own !== undefined) return isUsableProfiledValue(key, own) ? { by: 'repository', value: own } : undefined;
  if (entry.profile) return { by: 'profile', byName: entry.profile, value: profileValues(entry.profile)[key] };
  return undefined;
}

export function profileScreenView(input: ProfileScreenInput, editing: EditedLayer): ProfileScreenView {
  const entry = editing.kind === 'repository' ? input.repositories.get(editing.key) : undefined;
  const youName = input.youProfile ?? 'standard';
  const youFrom = input.youProfile ? ('you' as const) : ('builtIn' as const);
  const repoProfile = entry?.profile;
  const inForce = repoProfile ? { name: repoProfile, from: 'repository' as const } : { name: youName, from: youFrom };
  const choices = PROFILE_NAMES.map((name) => ({
    name,
    label: PROFILE_LABELS[name],
    description: PROFILE_DESCRIPTIONS[name],
    active: editing.kind === 'you' ? name === youName : name === repoProfile,
  }));

  const changes: ChangedRow[] = [];
  const hidden: HiddenValue[] = [];
  const low = lowLayers(input);

  if (editing.kind === 'you') {
    for (const key of PROFILED_SETTING_KEYS) {
      const { global, workspace } = input.keys[key];
      if (workspace !== undefined) {
        // Removing the workspace value leaves the user's own value (if any) in force.
        changes.push(changedRow(key, workspace, 'workspace', [...low, youLayer({ [key]: global })]));
        if (global !== undefined && !sameValue(global, workspace)) hidden.push({ key, yours: global, by: 'workspace', theirs: workspace });
      } else if (global !== undefined) {
        changes.push(changedRow(key, global, 'global', low));
      }
    }
    for (const [repository, repoEntry] of entriesWithSettings(input)) {
      for (const key of PROFILED_SETTING_KEYS) {
        const yours = youValue(input, key);
        const sets = entrySets(repoEntry, key);
        if (yours === undefined || !sets || sameValue(yours, sets.value)) continue;
        hidden.push({ key, yours, by: sets.by, ...(sets.byName ? { byName: sets.byName } : {}), theirs: sets.value, repository });
      }
    }
  } else if (entry) {
    const base = [...low, youLayer(Object.fromEntries(PROFILED_SETTING_KEYS.map((key) => [key, youValue(input, key)])))];
    for (const key of PROFILED_SETTING_KEYS) {
      const value = entry.values[key];
      if (value === undefined) continue;
      const below = entry.profile ? [...base, profileLayer('repository profile', entry.profile)] : base;
      changes.push(changedRow(key, value, 'repository', below));
    }
    for (const key of PROFILED_SETTING_KEYS) {
      const yours = youValue(input, key);
      const sets = entrySets(entry, key);
      if (yours === undefined || !sets || sameValue(yours, sets.value)) continue;
      hidden.push({ key, yours, by: sets.by, ...(sets.byName ? { byName: sets.byName } : {}), theirs: sets.value });
    }
  }

  return {
    editing,
    inForce,
    yours: { name: youName, from: youFrom },
    choices,
    offerNone: editing.kind === 'repository',
    noneActive: editing.kind === 'repository' && repoProfile === undefined,
    changes,
    hidden,
    repositoriesWithSettings: editing.kind === 'you' ? entriesWithSettings(input).map(([key]) => key) : [],
  };
}

/** Where the value in force for one key comes from, as the All settings rows say it. */
export type ValueFrom =
  | { readonly kind: 'builtIn' | 'you' | 'workspace' | 'repository' }
  | { readonly kind: 'profile'; readonly name: ProfileName };

/**
 * The value one profiled key has at the layer being edited, who set it, and whether that layer has a
 * single change of its own to Reset. Walks the same chain `profileScreenView` does: built-in, your
 * profile, your change (the folder's value if set, else yours), then, for a repository, its profile and
 * its own changes.
 */
export function profiledSettingInForce(
  input: ProfileScreenInput,
  editing: EditedLayer,
  key: ProfiledSettingKey,
): { value: unknown; from: ValueFrom; resettable: boolean } {
  const entry = editing.kind === 'repository' ? input.repositories.get(editing.key) : undefined;
  const layers = [...lowLayers(input), youLayer({ [key]: youValue(input, key) }), ...(entry && editing.kind === 'repository' ? repositoryLayers(editing.key, entry) : [])];
  const resolved = resolveProfiledSetting(key, layers, profileValues('standard')[key]);
  const { workspace, global } = input.keys[key];
  let from: ValueFrom;
  if (resolved.kind === 'profile') from = { kind: 'profile', name: sourceOf(resolved) === 'you' ? 'standard' : (sourceOf(resolved) as ProfileName) };
  else if (resolved.kind === 'you') from = { kind: workspace !== undefined ? 'workspace' : 'you' };
  else from = { kind: resolved.kind };
  const resettable = editing.kind === 'you' ? workspace !== undefined || global !== undefined : entry?.values[key] !== undefined;
  return { value: resolved.value, from, resettable };
}

/**
 * The keys a switch to `next` would change the value of, among those the edited layer has single
 * changes for. Empty when `next` is already the profile set at that layer, or nothing would differ.
 * A change equal to the new profile's value is not a conflict: nothing is lost whichever way it goes.
 */
export function conflictingChanges(input: ProfileScreenInput, editing: EditedLayer, next: ProfileName): ProfiledSettingKey[] {
  const entry = editing.kind === 'repository' ? input.repositories.get(editing.key) : undefined;
  const current = editing.kind === 'you' ? input.youProfile : entry?.profile;
  if (current === next) return [];
  const wanted = profileValues(next);
  return PROFILED_SETTING_KEYS.filter((key) => {
    const set = editing.kind === 'you'
      ? [input.keys[key].global, input.keys[key].workspace]
      : [entry?.values[key]];
    return set.some((value) => value !== undefined && !sameValue(value, wanted[key]));
  });
}

/** The name an entry is stored under in the raw value, matched the way `parseRepositories` matches it: ignoring case, first in sorted order. */
export function rawRepositoryName(raw: unknown, key: string): string | undefined {
  if (!isPlainObject(raw)) return undefined;
  return Object.keys(raw).sort().find((name) => name.toLowerCase() === key && isPlainObject(raw[name]));
}

export interface RepositoryEdit {
  /** A profile to set, or `'none'` to remove the entry's profile. Left alone when absent. */
  readonly profile?: ProfileName | 'none';
  /** Single changes to remove from the entry. */
  readonly dropKeys?: readonly ProfiledSettingKey[];
  /** Single changes to set in the entry, by the name after `codeVerdict.harness.`. Applied after `dropKeys`. */
  readonly setValues?: Readonly<Partial<Record<ProfiledSettingKey, unknown>>>;
}

/**
 * A copy of the raw `codeVerdict.repositories` value with one repository's entry edited, ready to
 * write back to the user's settings. It works on the raw value, never on what `parseRepositories`
 * returned: that drops fields this module does not read and lowercases every key, and writing it back
 * would delete what the user typed. The entry is matched the way `parseRepositories` matches it
 * (case-insensitively, the first in sorted order) and a new one is made under the lower-case key. An
 * entry left with nothing in it is dropped; an empty map comes back as `undefined`, which removes
 * the setting.
 */
export function editRepositories(raw: unknown, key: string, edit: RepositoryEdit): Record<string, unknown> | undefined {
  const map: Record<string, unknown> = isPlainObject(raw) ? { ...raw } : {};
  const existing = rawRepositoryName(raw, key);
  const name = existing ?? key;
  const entry: Record<string, unknown> = existing !== undefined && isPlainObject(map[existing]) ? { ...(map[existing] as Record<string, unknown>) } : {};
  if (edit.profile === 'none') delete entry.profile;
  else if (edit.profile !== undefined) entry.profile = edit.profile;
  for (const dropped of edit.dropKeys ?? []) delete entry[`harness.${dropped}`];
  for (const [setKey, value] of Object.entries(edit.setValues ?? {})) {
    if (value !== undefined) entry[`harness.${setKey}`] = value;
  }
  if (Object.keys(entry).length === 0) delete map[name];
  else map[name] = entry;
  return Object.keys(map).length === 0 ? undefined : map;
}
