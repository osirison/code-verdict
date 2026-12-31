/**
 * C74 part 2, the pure half of the Settings screen: what the "Review profile" region shows for the
 * layer being edited, which single changes a profile switch would override, and how a repository's
 * entry in `codeVerdict.repositories` is edited without touching anything else in it.
 */
import { describe, expect, it } from 'vitest';
import {
  PROFILED_SETTING_KEYS,
  conflictingChanges,
  editRepositories,
  parseRepositories,
  profileScreenView,
  profiledSettingInForce,
  type KeyLayerMap,
  type ProfileScreenInput,
  type ProfiledSettingKey,
} from './settingsProfiles';

const BUILT_IN: Record<ProfiledSettingKey, unknown> = {
  maxElapsedSecondsPerAttempt: 1800,
  maxModelTurnsPerAttempt: 64,
  maxToolRequestsPerAttempt: 256,
  maxEvidenceMegabytesPerAttempt: 8,
  maxActivityEventsPerAttempt: 1000,
  requireInspectionMinRisk: 'medium',
  scopeInvestigationToChangedFiles: false,
};

function keys(set: Partial<Record<ProfiledSettingKey, { global?: unknown; workspace?: unknown }>> = {}): KeyLayerMap {
  const map = {} as Record<ProfiledSettingKey, { builtIn: unknown; global: unknown; workspace: unknown }>;
  for (const key of PROFILED_SETTING_KEYS) {
    map[key] = { builtIn: BUILT_IN[key], global: set[key]?.global, workspace: set[key]?.workspace };
  }
  return map;
}

function input(overrides: {
  youProfile?: ProfileScreenInput['youProfile'];
  set?: Parameters<typeof keys>[0];
  repositories?: unknown;
} = {}): ProfileScreenInput {
  return {
    youProfile: overrides.youProfile,
    keys: keys(overrides.set),
    repositories: parseRepositories(overrides.repositories),
  };
}

const YOU = { kind: 'you' } as const;
const repo = (key: string) => ({ kind: 'repository', key }) as const;

describe('the profile region for "You"', () => {
  it('marks Standard from built-in when no profile is chosen', () => {
    const view = profileScreenView(input(), YOU);
    expect(view.inForce).toEqual({ name: 'standard', from: 'builtIn' });
    expect(view.choices.map((c) => [c.name, c.active])).toEqual([['quick', false], ['standard', true], ['thorough', false]]);
    expect(view.offerNone).toBe(false);
    expect(view.choices.every((c) => c.description.length > 0)).toBe(true);
  });

  it('marks the chosen profile from you', () => {
    const view = profileScreenView(input({ youProfile: 'thorough' }), YOU);
    expect(view.inForce).toEqual({ name: 'thorough', from: 'you' });
    expect(view.choices.find((c) => c.active)?.name).toBe('thorough');
  });

  it('lists each profiled key with a single change, with its layer and where Reset goes', () => {
    const view = profileScreenView(input({
      youProfile: 'thorough',
      set: { maxModelTurnsPerAttempt: { global: 40 }, maxToolRequestsPerAttempt: { workspace: 300, global: 100 } },
    }), YOU);
    expect(view.changes.map((c) => [c.key, c.value, c.scope, c.from])).toEqual([
      ['maxModelTurnsPerAttempt', 40, 'global', 'you'],
      ['maxToolRequestsPerAttempt', 300, 'workspace', 'workspace'],
    ]);
    expect(view.changes[0]!.resetTo).toEqual({ source: 'thorough', value: 128 });
    // Removing the workspace value leaves the user's own 100 in force, so that is what Reset names.
    expect(view.changes[1]!.resetTo).toEqual({ source: 'you', value: 100 });
  });

  it('says "same as" when the value equals what Reset would give', () => {
    const view = profileScreenView(input({ set: { maxModelTurnsPerAttempt: { global: 64 } } }), YOU);
    expect(view.changes[0]).toMatchObject({ sameAs: 'standard', resetTo: { source: 'standard', value: 64 } });
  });

  it('names a user value a workspace value hides, and a value a repository profile hides', () => {
    const view = profileScreenView(input({
      set: { maxModelTurnsPerAttempt: { global: 40, workspace: 50 }, maxToolRequestsPerAttempt: { global: 100 } },
      repositories: { 'GitLab.com/Group/App': { profile: 'thorough' } },
    }), YOU);
    expect(view.hidden).toEqual([
      { key: 'maxModelTurnsPerAttempt', yours: 40, by: 'workspace', theirs: 50 },
      // The workspace 50 is the user's value in force, and the repository's Thorough hides that in turn.
      { key: 'maxModelTurnsPerAttempt', yours: 50, by: 'profile', byName: 'thorough', theirs: 128, repository: 'gitlab.com/group/app' },
      { key: 'maxToolRequestsPerAttempt', yours: 100, by: 'profile', byName: 'thorough', theirs: 512, repository: 'gitlab.com/group/app' },
    ]);
  });

  it('does not call a value hidden when the layer above sets the same number', () => {
    const view = profileScreenView(input({
      set: { maxModelTurnsPerAttempt: { global: 128 } },
      repositories: { 'gitlab.com/g/a': { profile: 'thorough' } },
    }), YOU);
    expect(view.hidden).toEqual([]);
  });

  it('lists the repositories that have their own settings', () => {
    const view = profileScreenView(input({
      repositories: { 'gitlab.com/g/b': { profile: 'quick' }, 'gitlab.com/g/a': { 'harness.maxModelTurnsPerAttempt': 9 }, 'gitlab.com/g/c': {} },
    }), YOU);
    expect(view.repositoriesWithSettings).toEqual(['gitlab.com/g/a', 'gitlab.com/g/b']);
  });
});

describe('the profile region for one repository', () => {
  const key = 'gitlab.com/group/app';

  it('offers "none: use your own", marked when the entry has no profile', () => {
    const view = profileScreenView(input({ youProfile: 'quick' }), repo(key));
    expect(view.offerNone).toBe(true);
    expect(view.noneActive).toBe(true);
    expect(view.inForce).toEqual({ name: 'quick', from: 'you' });
    expect(view.choices.some((c) => c.active)).toBe(false);
  });

  it('marks the repository profile from the repository', () => {
    const view = profileScreenView(input({ repositories: { [key]: { profile: 'thorough' } } }), repo(key));
    expect(view.noneActive).toBe(false);
    expect(view.inForce).toEqual({ name: 'thorough', from: 'repository' });
    expect(view.choices.find((c) => c.active)?.name).toBe('thorough');
  });

  it('lists the entry\'s single changes and where Reset goes', () => {
    const view = profileScreenView(input({
      repositories: { [key]: { profile: 'quick', 'harness.maxModelTurnsPerAttempt': 70, 'harness.requireInspectionMinRisk': 'low' } },
    }), repo(key));
    expect(view.changes.map((c) => [c.key, c.value, c.scope, c.from])).toEqual([
      ['maxModelTurnsPerAttempt', 70, 'repository', 'repository'],
      ['requireInspectionMinRisk', 'low', 'repository', 'repository'],
    ]);
    expect(view.changes[0]!.resetTo).toEqual({ source: 'quick', value: 32 });
  });

  it('without a repository profile, Reset falls back to your own chain', () => {
    const view = profileScreenView(input({
      youProfile: 'thorough',
      set: { maxModelTurnsPerAttempt: { global: 99 } },
      repositories: { [key]: { 'harness.maxModelTurnsPerAttempt': 70, 'harness.maxToolRequestsPerAttempt': 512 } },
    }), repo(key));
    expect(view.changes[0]!.resetTo).toEqual({ source: 'you', value: 99 });
    expect(view.changes[1]).toMatchObject({ sameAs: 'thorough', resetTo: { source: 'thorough', value: 512 } });
  });

  it('names your own value that this repository\'s profile hides', () => {
    const view = profileScreenView(input({
      set: { maxModelTurnsPerAttempt: { global: 40 } },
      repositories: { [key]: { profile: 'thorough' } },
    }), repo(key));
    expect(view.hidden).toEqual([
      { key: 'maxModelTurnsPerAttempt', yours: 40, by: 'profile', byName: 'thorough', theirs: 128 },
    ]);
  });

  it('marks an unusable single change', () => {
    const view = profileScreenView(input({ repositories: { [key]: { 'harness.maxModelTurnsPerAttempt': 0 } } }), repo(key));
    expect(view.changes[0]).toMatchObject({ value: 0, usable: false });
  });
});

describe('which single changes a profile switch would override', () => {
  it('counts only the changes the new profile would give a different value', () => {
    const data = input({ set: { maxModelTurnsPerAttempt: { global: 40 }, maxToolRequestsPerAttempt: { global: 512 }, maxEvidenceMegabytesPerAttempt: { workspace: 5 } } });
    expect(conflictingChanges(data, YOU, 'thorough')).toEqual(['maxModelTurnsPerAttempt', 'maxEvidenceMegabytesPerAttempt']);
  });

  it('reads a repository\'s own entry', () => {
    const data = input({ set: { maxModelTurnsPerAttempt: { global: 40 } }, repositories: { 'gitlab.com/g/a': { 'harness.maxToolRequestsPerAttempt': 9 } } });
    expect(conflictingChanges(data, repo('gitlab.com/g/a'), 'quick')).toEqual(['maxToolRequestsPerAttempt']);
  });

  it('asks nothing when the profile is already the one set at that layer', () => {
    const data = input({ youProfile: 'thorough', set: { maxModelTurnsPerAttempt: { global: 40 } } });
    expect(conflictingChanges(data, YOU, 'thorough')).toEqual([]);
  });
});

describe('editing one repository\'s entry in codeVerdict.repositories', () => {
  it('sets a profile in an existing entry, matched by key ignoring case, keeping everything else', () => {
    const raw = { 'GitLab.com/Group/App': { profile: 'quick', 'harness.maxModelTurnsPerAttempt': 9, extra: 1 }, 'other/x': { profile: 'thorough' } };
    const next = editRepositories(raw, 'gitlab.com/group/app', { profile: 'thorough' });
    expect(next).toEqual({ 'GitLab.com/Group/App': { profile: 'thorough', 'harness.maxModelTurnsPerAttempt': 9, extra: 1 }, 'other/x': { profile: 'thorough' } });
    expect(raw['GitLab.com/Group/App']!.profile).toBe('quick');
  });

  it('creates the entry under the lower-case key when there is none', () => {
    expect(editRepositories({}, 'gitlab.com/g/a', { profile: 'quick' })).toEqual({ 'gitlab.com/g/a': { profile: 'quick' } });
    expect(editRepositories(undefined, 'gitlab.com/g/a', { profile: 'quick' })).toEqual({ 'gitlab.com/g/a': { profile: 'quick' } });
  });

  it('"none" removes the profile and drops an entry left empty', () => {
    expect(editRepositories({ 'gitlab.com/g/a': { profile: 'quick' }, 'b/c': { profile: 'thorough' } }, 'gitlab.com/g/a', { profile: 'none' }))
      .toEqual({ 'b/c': { profile: 'thorough' } });
    expect(editRepositories({ 'gitlab.com/g/a': { profile: 'quick', 'harness.maxModelTurnsPerAttempt': 9 } }, 'gitlab.com/g/a', { profile: 'none' }))
      .toEqual({ 'gitlab.com/g/a': { 'harness.maxModelTurnsPerAttempt': 9 } });
  });

  it('removes single changes in one step with a profile change', () => {
    const raw = { 'gitlab.com/g/a': { profile: 'quick', 'harness.maxModelTurnsPerAttempt': 9, 'harness.maxToolRequestsPerAttempt': 5 } };
    expect(editRepositories(raw, 'gitlab.com/g/a', { profile: 'thorough', dropKeys: ['maxModelTurnsPerAttempt'] }))
      .toEqual({ 'gitlab.com/g/a': { profile: 'thorough', 'harness.maxToolRequestsPerAttempt': 5 } });
  });

  it('drops the entry when its last key goes, and gives undefined when the map is then empty', () => {
    const raw = { 'gitlab.com/g/a': { 'harness.maxModelTurnsPerAttempt': 9 }, 'b/c': { profile: 'quick' } };
    expect(editRepositories(raw, 'gitlab.com/g/a', { dropKeys: ['maxModelTurnsPerAttempt'] })).toEqual({ 'b/c': { profile: 'quick' } });
    expect(editRepositories({ 'gitlab.com/g/a': { 'harness.maxModelTurnsPerAttempt': 9 } }, 'gitlab.com/g/a', { dropKeys: ['maxModelTurnsPerAttempt'] })).toBeUndefined();
  });

  it('removing from an entry that is not there changes nothing and does not invent one', () => {
    expect(editRepositories({ 'b/c': { profile: 'quick' } }, 'gitlab.com/g/a', { dropKeys: ['maxModelTurnsPerAttempt'] })).toEqual({ 'b/c': { profile: 'quick' } });
  });

  it('sets single changes in the entry, keeping what else it holds, and makes the entry when there is none', () => {
    const raw = { 'Gitlab.com/g/a': { profile: 'quick', note: 'mine', 'harness.maxModelTurnsPerAttempt': 9 } };
    expect(editRepositories(raw, 'gitlab.com/g/a', { setValues: { maxToolRequestsPerAttempt: 40, scopeInvestigationToChangedFiles: true } })).toEqual({
      'Gitlab.com/g/a': { profile: 'quick', note: 'mine', 'harness.maxModelTurnsPerAttempt': 9, 'harness.maxToolRequestsPerAttempt': 40, 'harness.scopeInvestigationToChangedFiles': true },
    });
    expect(editRepositories(undefined, 'gitlab.com/g/a', { setValues: { requireInspectionMinRisk: 'high' } })).toEqual({
      'gitlab.com/g/a': { 'harness.requireInspectionMinRisk': 'high' },
    });
  });
});

describe('what is in force for one profiled key at the edited layer', () => {
  it('You: the built-in value, then the profile, then your change, then a folder change', () => {
    const key = 'maxModelTurnsPerAttempt';
    expect(profiledSettingInForce(input(), YOU, key)).toEqual({ value: 64, from: { kind: 'builtIn' }, resettable: false });
    expect(profiledSettingInForce(input({ youProfile: 'quick' }), YOU, key)).toEqual({ value: 32, from: { kind: 'profile', name: 'quick' }, resettable: false });
    expect(profiledSettingInForce(input({ youProfile: 'quick', set: { [key]: { global: 9 } } }), YOU, key)).toEqual({ value: 9, from: { kind: 'you' }, resettable: true });
    expect(profiledSettingInForce(input({ set: { [key]: { global: 9, workspace: 7 } } }), YOU, key)).toEqual({ value: 7, from: { kind: 'workspace' }, resettable: true });
  });

  it('a repository: its own change beats its profile, which beats yours; Reset applies only to its own change', () => {
    const key = 'maxModelTurnsPerAttempt';
    const withProfile = input({ youProfile: 'thorough', repositories: { 'g.test/a': { profile: 'quick' } } });
    expect(profiledSettingInForce(withProfile, repo('g.test/a'), key)).toEqual({ value: 32, from: { kind: 'profile', name: 'quick' }, resettable: false });
    const withChange = input({ youProfile: 'thorough', repositories: { 'g.test/a': { profile: 'quick', 'harness.maxModelTurnsPerAttempt': 11 } } });
    expect(profiledSettingInForce(withChange, repo('g.test/a'), key)).toEqual({ value: 11, from: { kind: 'repository' }, resettable: true });
    expect(profiledSettingInForce(withChange, repo('g.test/other'), key)).toEqual({ value: 128, from: { kind: 'profile', name: 'thorough' }, resettable: false });
  });
});
