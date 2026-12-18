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
