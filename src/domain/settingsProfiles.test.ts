import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_HARNESS_POLICY, normalizeHarnessPolicy } from './harnessPolicy';
import {
  PROFILE_NAMES,
  PROFILE_TABLE,
  PROFILED_SETTING_KEYS,
  isUsableProfiledValue,
  mergeMostThorough,
  parseRepositories,
  profileLayer,
  profileValues,
  repositoryKey,
  repositoryLayers,
  resolveProfiledSetting,
  type LayeredValue,
  type SettingLayer,
} from './settingsProfiles';

const manifest = JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8')) as {
  contributes: { configuration: { properties: Record<string, Record<string, unknown>> } };
};
const properties = manifest.contributes.configuration.properties;

const builtIn = (values: Record<string, unknown>): SettingLayer => ({ kind: 'builtIn', label: 'built-in', values });
const you = (values: Record<string, unknown>): SettingLayer => ({ kind: 'you', label: 'you', values });

describe('the profile table', () => {
  it('Standard is exactly the declared default of every profiled key in package.json', () => {
    const standard = profileValues('standard');
    for (const key of PROFILED_SETTING_KEYS) {
      expect(standard[key], key).toEqual(properties[`codeVerdict.harness.${key}`]?.default);
    }
  });

  it('the table typed into the codeVerdict.profile description in package.json matches PROFILE_TABLE, row by row', () => {
    const description = String(properties['codeVerdict.profile']?.markdownDescription);
    const rows = new Map<string, string[]>();
    for (const line of description.split('\n')) {
      const match = /^\| `harness\.(\w+)` \| (.+) \|$/.exec(line);
      if (match?.[1] !== undefined && match[2] !== undefined) rows.set(match[1], match[2].split('|').map((cell) => cell.trim()));
    }
    expect([...rows.keys()].sort()).toEqual([...PROFILED_SETTING_KEYS].sort());
    for (const row of PROFILE_TABLE) {
      expect(rows.get(row.settingKey), row.settingKey).toEqual([String(row.quick), String(row.standard), String(row.thorough)]);
    }
  });

  it('Standard also equals the code defaults the policy falls back to', () => {
    const standard = profileValues('standard');
    expect(normalizeHarnessPolicy({
      maxElapsedMsPerAttempt: (standard.maxElapsedSecondsPerAttempt as number) * 1000,
      maxModelTurnsPerAttempt: standard.maxModelTurnsPerAttempt,
      maxToolRequestsPerAttempt: standard.maxToolRequestsPerAttempt,
      maxEvidenceBytesPerAttempt: (standard.maxEvidenceMegabytesPerAttempt as number) * 1024 * 1024,
      maxActivityEventsPerAttempt: standard.maxActivityEventsPerAttempt,
      scopeInvestigationToChangedFiles: standard.scopeInvestigationToChangedFiles,
    })).toEqual(DEFAULT_HARNESS_POLICY);
    expect(standard.requireInspectionMinRisk).toBe('medium');
  });

  it('the codeVerdict.profile enum in package.json is exactly the table, defaulting to standard, user settings only', () => {
    const profile = properties['codeVerdict.profile'];
    expect(profile?.enum).toEqual([...PROFILE_NAMES]);
    expect(profile?.default).toBe('standard');
    expect(profile?.scope).toBe('application');
    expect((profile?.enumDescriptions as unknown[]).length).toBe(PROFILE_NAMES.length);
    expect(typeof profile?.markdownDescription).toBe('string');
  });

  it('the codeVerdict.repositories schema in package.json allows exactly profile plus the profiled keys, and nothing else', () => {
    const repositories = properties['codeVerdict.repositories'] as {
      type: string;
      default: unknown;
      scope: string;
      additionalProperties: { type: string; additionalProperties: boolean; properties: Record<string, { enum?: unknown[] }> };
    };
    expect(repositories.type).toBe('object');
    expect(repositories.default).toEqual({});
    expect(repositories.scope).toBe('application');
    expect(repositories.additionalProperties.type).toBe('object');
    expect(repositories.additionalProperties.additionalProperties).toBe(false);
    expect(Object.keys(repositories.additionalProperties.properties).sort()).toEqual(
      ['profile', ...PROFILED_SETTING_KEYS.map((key) => `harness.${key}`)].sort(),
    );
    expect(repositories.additionalProperties.properties.profile?.enum).toEqual([...PROFILE_NAMES]);
  });

  it('each profiled key description says the default shown is Standard and a profile may set another value', () => {
    for (const key of PROFILED_SETTING_KEYS) {
      expect(String(properties[`codeVerdict.harness.${key}`]?.description), key).toContain(
        'The default shown is the Standard profile; a profile may set another value.',
      );
    }
  });

  it('keeps severity floor, categories, confidence, instructions and effort out of every profile', () => {
    expect(PROFILE_TABLE.map((row) => row.settingKey)).toEqual([...PROFILED_SETTING_KEYS]);
    expect(PROFILED_SETTING_KEYS).toHaveLength(7);
    for (const key of PROFILED_SETTING_KEYS) expect(key.startsWith('context')).toBe(false);
  });
});

describe('usable values', () => {
  it('accept what normalizeHarnessPolicy accepts: a fractional number is usable (floored later), zero, text and NaN are not', () => {
    expect(isUsableProfiledValue('maxModelTurnsPerAttempt', 10.5)).toBe(true);
    expect(isUsableProfiledValue('maxModelTurnsPerAttempt', 0)).toBe(false);
    expect(isUsableProfiledValue('maxModelTurnsPerAttempt', '40')).toBe(false);
    expect(isUsableProfiledValue('maxModelTurnsPerAttempt', Number.NaN)).toBe(false);
    expect(isUsableProfiledValue('requireInspectionMinRisk', 'low')).toBe(true);
    expect(isUsableProfiledValue('requireInspectionMinRisk', 'none')).toBe(false);
    expect(isUsableProfiledValue('scopeInvestigationToChangedFiles', false)).toBe(true);
    expect(isUsableProfiledValue('scopeInvestigationToChangedFiles', 'false')).toBe(false);
  });
});

describe('with no profile anywhere, the chain gives what get() plus normalization gave', () => {
  const key = 'maxModelTurnsPerAttempt';
  const fallback = 64;
  // get() is: workspace, else global, else the default in effect (declared, or one another extension contributed).
  const matrix: Array<{ name: string; def?: unknown; global?: unknown; workspace?: unknown; expected: unknown }> = [
    { name: 'default only', def: 64, expected: 64 },
    { name: 'contributed default differs', def: 50, expected: 50 },
    { name: 'global beats default', def: 64, global: 40, expected: 40 },
    { name: 'workspace beats global', def: 64, global: 40, workspace: 30, expected: 30 },
    { name: 'workspace alone', def: 64, workspace: 30, expected: 30 },
    { name: 'unusable global, declared default: today falls to the code default', def: 64, global: 'x', expected: 64 },
    { name: 'unusable global, contributed default: today falls to the code default, not the contributed one', def: 50, global: 'x', expected: 64 },
    { name: 'unusable workspace does not fall through to global', def: 64, global: 40, workspace: 0, expected: 64 },
  ];
  for (const row of matrix) {
    it(row.name, () => {
      const layers = [builtIn({ [key]: row.def }), you({ [key]: row.workspace ?? row.global })];
      expect(resolveProfiledSetting(key, layers, fallback).value).toBe(row.expected);
    });
  }
});

describe('the layer chain', () => {
  const key = 'maxModelTurnsPerAttempt';
  const base = builtIn({ [key]: 64 });
  const myProfile = profileLayer('your profile', 'quick');
  const repositories = parseRepositories({
    'GitLab.com/Group/App': { profile: 'thorough' },
    'gitlab.com/group/tuned': { profile: 'quick', 'harness.maxModelTurnsPerAttempt': 77 },
    'gitlab.com/group/bad': { 'harness.maxModelTurnsPerAttempt': 'lots' },
  });
  const repo = (name: string) => repositoryLayers(name, repositories.get(name)!);

  it('your profile beats the built-in value', () => {
    const resolved = resolveProfiledSetting(key, [base, myProfile], 64);
    expect(resolved).toMatchObject({ value: 32, kind: 'profile', label: 'your profile quick' });
  });

  it('your own change beats your profile', () => {
    const resolved = resolveProfiledSetting(key, [base, myProfile, you({ [key]: 40 })], 64);
    expect(resolved).toMatchObject({ value: 40, kind: 'you' });
  });

  it('the repository profile beats your change, and your change still holds in another repository', () => {
    const mine = [base, you({ [key]: 40 })];
    expect(resolveProfiledSetting(key, [...mine, ...repo('gitlab.com/group/app')], 64)).toMatchObject({
      value: 128,
      kind: 'profile',
      label: 'repository gitlab.com/group/app profile thorough',
    });
    expect(resolveProfiledSetting(key, mine, 64).value).toBe(40);
  });

  it('a single-key change in the repository beats that repository profile', () => {
    const resolved = resolveProfiledSetting(key, [base, ...repo('gitlab.com/group/tuned')], 64);
    expect(resolved).toMatchObject({ value: 77, kind: 'repository', label: 'repository gitlab.com/group/tuned' });
  });

  it('an unusable repository value falls to the next lower layer and is reported with its own layer', () => {
    const resolved = resolveProfiledSetting(key, [base, myProfile, you({ [key]: 40 }), ...repo('gitlab.com/group/bad')], 64);
    expect(resolved.value).toBe(40);
    expect(resolved.kind).toBe('you');
    expect(resolved.rejected).toEqual([{ label: 'repository gitlab.com/group/bad', value: 'lots' }]);
  });

  it('a layer that sets nothing is skipped', () => {
    const resolved = resolveProfiledSetting('maxToolRequestsPerAttempt', [base, myProfile, you({}), ...repo('gitlab.com/group/app')], 256);
    expect(resolved.value).toBe(512);
  });

  it('accepts one extra layer above the repository, for ticket settings later', () => {
    const ticket: SettingLayer = { kind: 'repository', label: 'ticket', values: { [key]: 99 } };
    const resolved = resolveProfiledSetting(key, [base, you({ [key]: 40 }), ...repo('gitlab.com/group/tuned'), ticket], 64);
    expect(resolved.value).toBe(99);
  });

  it('repository keys are lower-case host/path and match case-insensitively', () => {
    expect(repositoryKey('GitLab.com:8443', 'Group/App')).toBe('gitlab.com:8443/group/app');
    expect([...repositories.keys()]).toContain('gitlab.com/group/app');
  });

  it('ignores unknown keys, wrong-typed entries and unknown profile names inside a repositories value', () => {
    const parsed = parseRepositories({
      'a/b': { profile: 'extreme', 'harness.maxPromptKilobytesPerTurn': 1, 'harness.maxModelTurnsPerAttempt': 5 },
      'c/d': 'thorough',
    });
    expect(repositoryLayers('a/b', parsed.get('a/b')!).map((layer) => layer.values)).toEqual([{ maxModelTurnsPerAttempt: 5 }]);
    expect(parsed.has('c/d')).toBe(false);
    expect(parseRepositories(undefined).size).toBe(0);
    expect(parseRepositories([1, 2]).size).toBe(0);
  });
});

describe('a changeset takes the most thorough value of its repositories', () => {
  const resolvedAt = (repoKey: string, overrides: Record<string, unknown>): { repoKey: string; resolved: LayeredValue } => ({
    repoKey,
    resolved: resolveProfiledSetting(
      'maxModelTurnsPerAttempt',
      [builtIn({ maxModelTurnsPerAttempt: 64 }), ...repositoryLayers(repoKey, parseRepositories({ [repoKey]: overrides }).get(repoKey)!)],
      64,
    ),
  });

  it('higher number wins, and the result names the repository whose value won', () => {
    const merged = mergeMostThorough('maxModelTurnsPerAttempt', [
      resolvedAt('h/a', { profile: 'quick' }),
      resolvedAt('h/b', { profile: 'thorough' }),
      resolvedAt('h/c', {}),
    ]);
    expect(merged.value).toBe(128);
    expect(merged.label).toBe('repository h/b profile thorough');
  });

  it('lower risk floor wins; false beats true', () => {
    const risk = (floor: string) => ({ repoKey: floor, resolved: { value: floor, kind: 'repository' as const, label: floor, rejected: [] } });
    expect(mergeMostThorough('requireInspectionMinRisk', [risk('high'), risk('low'), risk('medium')]).value).toBe('low');
    const scope = (value: boolean) => ({ repoKey: String(value), resolved: { value, kind: 'repository' as const, label: String(value), rejected: [] } });
    expect(mergeMostThorough('scopeInvestigationToChangedFiles', [scope(true), scope(false)]).value).toBe(false);
  });

  it('does not depend on member order, ties included', () => {
    const members = [
      resolvedAt('h/z', { profile: 'thorough' }),
      resolvedAt('h/a', { profile: 'thorough' }),
      resolvedAt('h/m', { profile: 'quick' }),
    ];
    const forward = mergeMostThorough('maxModelTurnsPerAttempt', members);
    const backward = mergeMostThorough('maxModelTurnsPerAttempt', [...members].reverse());
    expect(backward).toEqual(forward);
    expect(forward.label).toBe('repository h/a profile thorough');
  });
});
