import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderAttemptConfiguration } from '../app/harnessPolicyTrace';
import { DEFAULT_RISK_COVERAGE_RULES, risksAtLeast } from '../app/harnessRiskFloors';
import { DEFAULT_HARNESS_POLICY } from '../domain/harnessPolicy';
import type { ReviewRunSnapshot } from '../domain/reviewRunSnapshot';

/**
 * Three real layers, unlike `harnessPolicyOptions.test.ts`'s mock: `get` is derived from them the way
 * VS Code derives it (workspace, else global, else the default in effect), and `inspect` reports each
 * layer separately. `updates` records every write, so a test can assert nothing was written.
 */
const cfg = vi.hoisted(() => ({
  def: {} as Record<string, unknown>,
  global: {} as Record<string, unknown>,
  workspace: {} as Record<string, unknown>,
  updates: [] as unknown[],
  reads: 0,
}));

vi.mock('vscode', () => ({
  workspace: {
    getConfiguration: () => {
      cfg.reads += 1;
      return {
        get: (key: string) => cfg.workspace[key] ?? cfg.global[key] ?? cfg.def[key],
        inspect: (key: string) => ({
          defaultValue: cfg.def[key],
          globalValue: cfg.global[key],
          workspaceValue: cfg.workspace[key],
          workspaceFolderValue: undefined,
        }),
        update: (...args: unknown[]) => {
          cfg.updates.push(args);
          return Promise.resolve();
        },
      };
    },
  },
}));

import {
  normalizeHarnessCoverageRules,
  normalizeHarnessPolicySettings,
  readHarnessPolicy,
  readRequireInspectionMinRisk,
  resolveAttemptSettings,
  resolveHarnessPolicySettings,
  suppliedValue,
  HARNESS_SETTING_KEYS,
} from './harnessPolicyOptions';

const properties = (
  JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8')) as {
    contributes: { configuration: { properties: Record<string, { default?: unknown }> } };
  }
).contributes.configuration.properties;

const TURNS = 'harness.maxModelTurnsPerAttempt';

function resetConfiguration(): void {
  cfg.def = {};
  for (const key of HARNESS_SETTING_KEYS) cfg.def[`harness.${key}`] = properties[`codeVerdict.harness.${key}`]?.default;
  cfg.def.profile = 'standard';
  cfg.def.repositories = {};
  cfg.global = {};
  cfg.workspace = {};
  cfg.updates = [];
  cfg.reads = 0;
}

const pods: Record<string, { instanceUrl: string; repos?: Array<{ id: string; path: string; name: string }> }> = {
  p1: {
    instanceUrl: 'https://GitLab.com/',
    repos: [
      { id: 'r-app', path: 'Group/App', name: 'App' },
      { id: 'r-lib', path: 'group/lib', name: 'Lib' },
    ],
  },
  noRepos: { instanceUrl: 'https://gitlab.com' },
  badUrl: { instanceUrl: 'not a url', repos: [{ id: 'r-app', path: 'group/app', name: 'App' }] },
};
const lookup = (podId: string) => pods[podId];

const resolve = (repoIds: string[], podId = 'p1') => resolveAttemptSettings({ podId, repoIds }, lookup);
const settingOf = (resolved: ReturnType<typeof resolve>, key: string) => resolved.settings.find((entry) => entry.settingKey === key)!;

beforeEach(resetConfiguration);

describe('with no profile and no repository entry, the result is exactly what get() plus normalization gave', () => {
  const rows: Array<{ name: string; def?: unknown; global?: unknown; workspace?: unknown }> = [
    { name: 'declared defaults only' },
    { name: 'a default contributed by another extension, different from ours', def: 50 },
    { name: 'global value', global: 40 },
    { name: 'workspace over global', global: 40, workspace: 30 },
    { name: 'an unusable global value over a contributed default', def: 50, global: 'x' },
    { name: 'an unusable workspace value with a good global value', global: 40, workspace: 0 },
  ];
  for (const row of rows) {
    it(row.name, () => {
      if (row.def !== undefined) cfg.def[TURNS] = row.def;
      if (row.global !== undefined) cfg.global[TURNS] = row.global;
      if (row.workspace !== undefined) cfg.workspace[TURNS] = row.workspace;
      const config = { get: (key: string) => cfg.workspace[key] ?? cfg.global[key] ?? cfg.def[key] };
      const effective: Record<string, unknown> = {};
      const supplied: Record<string, unknown> = {};
      for (const key of HARNESS_SETTING_KEYS) {
        effective[key] = config.get(`harness.${key}`);
        supplied[key] = cfg.workspace[`harness.${key}`] ?? cfg.global[`harness.${key}`];
      }
      const today = resolveHarnessPolicySettings(effective, supplied);
      const resolved = resolve(['r-app']);
      expect(resolved.policy).toEqual(today.policy);
      expect(resolved.settings).toEqual(today.settings);
      expect(resolved.riskCoverageRules).toEqual(normalizeHarnessCoverageRules(effective.requireInspectionMinRisk));
      expect(resolved.notes).toBeUndefined();
      expect(readHarnessPolicy()).toEqual(normalizeHarnessPolicySettings(effective));
    });
  }

  it('a configuration with no profile renders the same trace block as the provenance reader always did', () => {
    cfg.global[TURNS] = 40;
    const resolved = resolve(['r-app']);
    const snapshot = {
      runId: 'run', attempt: 1, lineageId: 'l', targetKind: 'cr', agentId: 'a', effort: 'standard',
      modelId: undefined, harnessPolicyVersion: 1, toolContractVersion: 1, schemaVersion: 1, members: [],
    } as unknown as ReviewRunSnapshot;
    const lines = renderAttemptConfiguration({ snapshot, settings: resolved.settings, notes: resolved.notes });
    expect(lines.filter((line) => line.includes(' policy '))).toContain('[run#1] policy 15 setting(s): 1 from settings.json, 14 shipped default');
    expect(lines).toContain('[run#1] policy maxModelTurnsPerAttempt=40 (settings.json)');
    expect(lines.join('\n')).not.toContain('profile');
  });
});

describe('your profile', () => {
  it('sets the seven profiled keys and leaves every other key alone', () => {
    cfg.global.profile = 'quick';
    const resolved = resolve(['r-app']);
    expect(resolved.policy.maxModelTurnsPerAttempt).toBe(32);
    expect(resolved.policy.maxElapsedMsPerAttempt).toBe(900 * 1000);
    expect(resolved.policy.scopeInvestigationToChangedFiles).toBe(true);
    expect(resolved.riskCoverageRules.requireInspection).toEqual(risksAtLeast('high'));
    expect(resolved.policy.maxPromptBytesPerTurn).toBe(DEFAULT_HARNESS_POLICY.maxPromptBytesPerTurn);
    expect(settingOf(resolved, 'maxModelTurnsPerAttempt')).toMatchObject({ value: 32, origin: 'setting', layer: 'your profile quick' });
    expect(settingOf(resolved, 'maxPromptKilobytesPerTurn').origin).toBe('default');
  });

  it('Standard chosen explicitly changes nothing about the policy', () => {
    cfg.global.profile = 'standard';
    expect(resolve(['r-app']).policy).toEqual(DEFAULT_HARNESS_POLICY);
    expect(resolve(['r-app']).riskCoverageRules).toEqual(DEFAULT_RISK_COVERAGE_RULES);
  });

  it('shows through the Settings screen readers, whose signatures are unchanged', () => {
    cfg.global.profile = 'thorough';
    expect(readHarnessPolicy().maxModelTurnsPerAttempt).toBe(128);
    expect(readRequireInspectionMinRisk()).toBe('low');
  });

  it('is read from the user layer only: a workspace value of profile is ignored', () => {
    cfg.workspace.profile = 'quick';
    expect(resolve(['r-app']).policy.maxModelTurnsPerAttempt).toBe(64);
  });

  it('an unknown profile name is ignored and says so, with the value that was typed', () => {
    cfg.global.profile = 'extreme';
    const resolved = resolve(['r-app']);
    expect(resolved.policy).toEqual(DEFAULT_HARNESS_POLICY);
    expect(resolved.notes).toContain('codeVerdict.profile "extreme" is not one of quick, standard, thorough; ignored');
  });

  it('a long unknown profile value is cut to 80 characters in the note', () => {
    cfg.global.profile = 'x'.repeat(500);
    const note = resolve(['r-app']).notes?.[0] ?? '';
    expect(note).toBe(`codeVerdict.profile ${`"${'x'.repeat(500)}"`.slice(0, 80)} is not one of quick, standard, thorough; ignored`);
  });

  it('an explicit null in workspace settings is a set but unusable value: it is not the user value, and it is reported', () => {
    cfg.global.profile = 'quick';
    cfg.global[TURNS] = 40;
    cfg.workspace[TURNS] = null;
    const resolved = resolve(['r-app']);
    expect(resolved.policy.maxModelTurnsPerAttempt).not.toBe(40);
    expect(resolved.policy.maxModelTurnsPerAttempt).toBe(32);
    expect(settingOf(resolved, 'maxModelTurnsPerAttempt').rejections).toEqual([{ layer: 'you', supplied: null }]);
  });

  it('your own change beats it', () => {
    cfg.global.profile = 'quick';
    cfg.global[TURNS] = 40;
    expect(resolve(['r-app']).policy.maxModelTurnsPerAttempt).toBe(40);
    expect(readHarnessPolicy().maxModelTurnsPerAttempt).toBe(40);
  });
});

describe('repositories', () => {
  beforeEach(() => {
    cfg.global.profile = 'quick';
    cfg.global[TURNS] = 40;
    cfg.global.repositories = {
      'GitLab.com/Group/App': { profile: 'thorough' },
      'gitlab.com/group/lib': { profile: 'quick', 'harness.maxModelTurnsPerAttempt': 77 },
    };
  });

  it("the repository profile beats your change there (40 vs Thorough 128), and your 40 holds in another repository", () => {
    const resolved = resolve(['r-app']);
    expect(resolved.policy.maxModelTurnsPerAttempt).toBe(128);
    expect(settingOf(resolved, 'maxModelTurnsPerAttempt').layer).toBe('repository gitlab.com/group/app profile thorough');
    cfg.global.repositories = { 'gitlab.com/other/repo': { profile: 'thorough' } };
    expect(resolve(['r-app']).policy.maxModelTurnsPerAttempt).toBe(40);
  });

  it('a single-key change in the repository beats the repository profile', () => {
    const resolved = resolve(['r-lib']);
    expect(resolved.policy.maxModelTurnsPerAttempt).toBe(77);
    expect(settingOf(resolved, 'maxModelTurnsPerAttempt').layer).toBe('repository gitlab.com/group/lib');
  });

  it('never merges repositories across scopes: a workspace value of repositories is ignored', () => {
    cfg.global.repositories = {};
    cfg.workspace.repositories = { 'gitlab.com/group/app': { profile: 'thorough' } };
    expect(resolve(['r-app']).policy.maxModelTurnsPerAttempt).toBe(40);
  });

  it('an unusable repository value falls through to your change and is reported with its layer', () => {
    cfg.global.repositories = { 'gitlab.com/group/app': { 'harness.maxModelTurnsPerAttempt': 'lots' } };
    const resolved = resolve(['r-app']);
    const entry = settingOf(resolved, 'maxModelTurnsPerAttempt');
    expect(entry.value).toBe(40);
    expect(entry.rejections).toEqual([{ layer: 'repository gitlab.com/group/app', supplied: 'lots' }]);
    const snapshot = {
      runId: 'run', attempt: 1, lineageId: 'l', targetKind: 'cr', agentId: 'a', effort: 'standard',
      modelId: undefined, harnessPolicyVersion: 1, toolContractVersion: 1, schemaVersion: 1, members: [],
    } as unknown as ReviewRunSnapshot;
    expect(renderAttemptConfiguration({ snapshot, settings: resolved.settings, notes: resolved.notes }).join('\n')).toContain(
      'REJECTED: repository gitlab.com/group/app supplied "lots", not used',
    );
  });

  it('an unknown path gives no repository layer, and the trace says it was not looked up', () => {
    for (const [podId, repoId] of [['noRepos', 'r-app'], ['p1', 'r-missing'], ['gone', 'r-app'], ['badUrl', 'r-app']] as const) {
      const resolved = resolve([repoId], podId);
      expect(resolved.policy.maxModelTurnsPerAttempt, podId).toBe(40);
      expect(resolved.notes?.join('\n'), podId).toContain('repository settings not looked up: path unknown');
    }
  });

  it('says nothing about a missing path when no repository is configured at all', () => {
    cfg.global.repositories = {};
    cfg.global.profile = undefined as never;
    expect(resolve(['r-app'], 'noRepos').notes).toBeUndefined();
  });

  it('names the key it looked up, so a renamed repository is visible', () => {
    cfg.global.repositories = { 'gitlab.com/group/old-name': { profile: 'thorough' } };
    const resolved = resolve(['r-app']);
    expect(resolved.policy.maxModelTurnsPerAttempt).toBe(40);
    expect(resolved.notes?.join('\n')).toContain('gitlab.com/group/app: no entry');
  });

  it('a changeset takes the most thorough settings of its repositories, whatever the member order', () => {
    cfg.global.repositories = {
      'gitlab.com/group/app': { profile: 'quick' },
      'gitlab.com/group/lib': { profile: 'thorough' },
    };
    const forward = resolve(['r-app', 'r-lib']);
    const backward = resolve(['r-lib', 'r-app']);
    expect(forward.policy.maxModelTurnsPerAttempt).toBe(128);
    expect(forward.riskCoverageRules.requireInspection).toEqual(risksAtLeast('low'));
    expect(forward.policy.scopeInvestigationToChangedFiles).toBe(false);
    expect(settingOf(forward, 'maxModelTurnsPerAttempt').layer).toBe('repository gitlab.com/group/lib profile thorough');
    expect(backward).toEqual(forward);
  });

  it('accepts extra layers above the repository, for ticket settings later', () => {
    const resolved = resolveAttemptSettings({ podId: 'p1', repoIds: ['r-app'] }, lookup, [
      { kind: 'repository', label: 'ticket', values: { maxModelTurnsPerAttempt: 99 } },
    ]);
    expect(resolved.policy.maxModelTurnsPerAttempt).toBe(99);
  });
});

describe('one read, no writes', () => {
  it('returns the policy, the risk rules and the provenance from one configuration read', () => {
    cfg.global.profile = 'thorough';
    cfg.global.repositories = { 'gitlab.com/group/app': { profile: 'quick' } };
    cfg.reads = 0;
    const resolved = resolve(['r-app', 'r-lib']);
    expect(cfg.reads).toBe(1);
    expect(resolved.riskCoverageRules.requireInspection).toEqual(risksAtLeast('low'));
  });

  it('writes nothing to any settings file, with or without a profile', () => {
    resolve(['r-app']);
    cfg.global.profile = 'quick';
    cfg.global.repositories = { 'gitlab.com/group/app': { profile: 'thorough' } };
    resolve(['r-app']);
    readHarnessPolicy();
    readRequireInspectionMinRisk();
    expect(cfg.updates).toEqual([]);
  });

  it('suppliedValue still reads the most specific user layer', () => {
    cfg.global[TURNS] = 40;
    expect(suppliedValue({ inspect: (key: string) => ({ globalValue: cfg.global[key] }) } as never, TURNS)).toBe(40);
  });
});
