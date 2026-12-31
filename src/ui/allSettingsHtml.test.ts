/**
 * The All settings section of the Settings screen (C74 part 2), rendered: one folded details element
 * with the groups, every setting once, the generic rows with their value in force and Reset, the layer
 * awareness, the reserve warning, and the filter box executed in jsdom against the real page script.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM, VirtualConsole } from 'jsdom';
import { describe, expect, it } from 'vitest';
import {
  PROFILED_SETTING_KEYS,
  profileScreenView,
  type KeyLayerMap,
  type KeyLayerValues,
  type ProfiledSettingKey,
} from '../domain/settingsProfiles';
import { plainProfileState } from '../testing/settingsProfileFixtures';
import { stripClickId } from '../testing/stripClickId';
import { GITLAB_VOCABULARY } from '../testing/specFixtures';
import { RESERVE_PAIR_WARNING, SETTING_GROUPS, SETTING_ROWS } from './allSettings';
import {
  ALL_SETTINGS_REGION_IDS,
  GROUP_REGIONS,
  YOU_ONLY_NOTE,
  renderSettingsHtml,
  renderSettingsRegions,
  type RowFacts,
  type SettingsViewState,
} from './settingsHtml';

function baseState(): SettingsViewState {
  return {
    vocabulary: GITLAB_VOCABULARY,
    instanceUrl: 'http://127.0.0.1:8971',
    connectionStatus: 'connected as @you',
    connected: true,
    hasToken: true,
    quietMode: false,
    digestCadence: 'End of day',
    context: { sectionBudget: 4_000, totalBudget: 12_000, maxLinkedItems: 5, includeTitle: true, includeDescription: true, includeLinkedItems: true, usageEnabled: true },
    harness: {
      maxElapsedSecondsPerAttempt: 1_800,
      maxModelTurnsPerAttempt: 64,
      maxToolRequestsPerAttempt: 256,
      maxPromptKilobytesPerTurn: 192,
      maxEvidenceMegabytesPerAttempt: 8,
      highRiskReservePercent: 20,
      verificationReservePercent: 15,
      transientRetriesPerOperation: 3,
      checkpointCadenceToolCalls: 10,
      retainedCheckpointsPerLineage: 3,
      maxActivityEventsPerAttempt: 1_000,
      terminalAttemptHistoryCount: 5,
      terminalAttemptHistoryMaxAgeDays: 30,
      requireInspectionMinRisk: 'medium',
    },
    agentLocations: [{ label: '.github/agents', configured: false, status: 'ok', agentCount: 2 }],
    cache: { busy: false },
    ...plainProfileState(),
    notifications: [
      { key: 'agentFinished', label: 'Agent finished a review', hint: 'Results are ready.', mode: 'Interrupt' },
      { key: 'replyPosted', label: 'Reply on a comment you posted', hint: 'An author replied.', mode: 'Interrupt' },
      { key: 'authorPushed', label: 'Author pushed a fix', hint: 'The change moved.', mode: 'Badge' },
      { key: 'pipelineFailed', label: 'Pipeline failed', hint: 'Needs attention.', mode: 'Digest' },
      { key: 'reviewRequested', label: 'Review requested from you', hint: 'Waiting on you.', mode: 'Interrupt' },
      { key: 'mentioned', label: 'You were mentioned', hint: 'A discussion named you.', mode: 'Badge' },
      { key: 'threadStale', label: 'A posted thread went stale', hint: 'New commits moved a line.', mode: 'Digest' },
    ],
  };
}

function editingRepository(state: SettingsViewState): SettingsViewState {
  const keys = {} as Record<ProfiledSettingKey, KeyLayerValues>;
  for (const key of PROFILED_SETTING_KEYS) keys[key] = { builtIn: undefined, global: undefined, workspace: undefined };
  const view = profileScreenView(
    { youProfile: undefined, keys: keys as KeyLayerMap, repositories: new Map() },
    { kind: 'repository', key: 'gitlab.example/group/app' },
  );
  return { ...state, profile: { view, repositories: [{ key: 'gitlab.example/group/app', label: 'group/app' }] } };
}

const manifest = JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8')) as {
  contributes: { configuration: { properties: Record<string, unknown> } };
};
const PACKAGE_KEYS = Object.keys(manifest.contributes.configuration.properties).map((name) => name.replace(/^codeVerdict\./, ''));

function count(html: string, needle: string): number {
  return html.split(needle).length - 1;
}

describe('All settings: the section', () => {
  it('is one folded details element titled with the count, after Review profile and before Data & privacy', () => {
    const html = renderSettingsHtml(baseState(), 'n');
    expect(html).toContain('<details id="all-settings" class="all-settings">');
    expect(html).toContain('<summary>All settings (48)</summary>');
    expect(html).not.toMatch(/<details id="all-settings"[^>]*\sopen/);
    const at = (needle: string) => html.indexOf(needle);
    expect(at('id="set-profile"')).toBeLessThan(at('id="all-settings"'));
    expect(at('id="all-settings"')).toBeLessThan(at('id="set-privacy"'));
    expect(at('id="set-privacy"')).toBeLessThan(at('id="set-json"'));
  });

  it('keeps its region containers inside the details element, and the details element itself outside every region', () => {
    const html = renderSettingsHtml(baseState(), 'n');
    const open = html.indexOf('<details id="all-settings"');
    const close = html.indexOf('</details>', open);
    const inside = html.slice(open, close);
    for (const id of ALL_SETTINGS_REGION_IDS) expect(inside, id).toContain(`<div id="${id}">`);
    for (const id of ['set-connection', 'set-profile', 'set-privacy', 'set-json', 'set-storage']) expect(inside, id).not.toContain(`<div id="${id}">`);
    // The page shell's own elements are not inside a region, so a patch cannot replace them.
    const regions = renderSettingsRegions(baseState());
    for (const markup of Object.values(regions)) {
      expect(markup).not.toContain('id="all-settings"');
      expect(markup).not.toContain('id="settings-search"');
    }
  });

  it('has the twelve groups in order, each titled with its count', () => {
    const html = renderSettingsHtml(baseState(), 'n');
    const titles = [...html.matchAll(/<h2 class="group-title">([^<]*)<span class="group-count">(\d+)<\/span>/g)].map((m) => [m[1], Number(m[2])]);
    expect(titles).toEqual([
      ['Review depth (set by the profile)', 7],
      ['Model timeouts and concurrency', 5],
      ['Budget split', 2],
      ['Recovery and history', 5],
      ['Context', 7],
      ['Triage and summary', 2],
      ['Notifications', 10],
      ['Agents', 1],
      ['Changesets', 2],
      ['Connection setup', 1],
      ['Debugging', 4],
      ['Profile settings', 2],
    ]);
  });

  it('shows every setting package.json declares exactly once', () => {
    const html = renderSettingsHtml(baseState(), 'n');
    expect(PACKAGE_KEYS).toHaveLength(48);
    for (const key of PACKAGE_KEYS) expect(count(html, `data-setting-row="${key}"`), key).toBe(1);
    expect(count(html, 'data-setting-row="')).toBe(48);
  });

  it('every group has a region list that covers its rows and no row is in two groups', () => {
    expect(SETTING_GROUPS.map((group) => group.id).sort()).toEqual(Object.keys(GROUP_REGIONS).sort());
    expect(new Set(SETTING_ROWS.map((row) => row.key)).size).toBe(SETTING_ROWS.length);
  });

  it('warns that Debugging is for diagnosing problems and that raw payloads can hold code and secrets', () => {
    const html = renderSettingsHtml(baseState(), 'n');
    expect(html).toContain('For diagnosing problems only; raw payloads can hold code and secrets.');
  });

  it('the Profile settings group says where they are edited and has no control of its own', () => {
    const markup = renderSettingsRegions(baseState())['set-rows-profile'];
    expect(markup).toContain('Edited in the Review profile section above');
    expect(markup).not.toMatch(/<(input|button)/);
  });
});

describe('All settings: the generic rows', () => {
  it('gives the scope setting, which had no control, a toggle; the others get the control of their kind', () => {
    const regions = renderSettingsRegions(baseState());
    expect(regions['set-rows-review']).toContain('data-setting-toggle="harness.scopeInvestigationToChangedFiles" data-enabled="false"');
    expect(regions['set-rows-timeouts']).toContain('data-setting-number="agentRun.firstOutputSeconds" type="number" min="0" step="1" value="300"');
    expect(regions['set-rows-notifications']).toContain('data-setting-number="notifications.pollIntervalSeconds" type="number" min="30" max="900" step="1" value="60"');
    expect(regions['set-rows-triage']).toContain('data-setting-option="agentVoice" data-value="blunt"');
    expect(regions['set-rows-changesets']).toContain('data-setting-text="changesets.trailer" type="text" value="Part-of:"');
    expect(regions['set-rows-connection']).toContain('data-setting-text="instanceUrl"');
    expect(regions['set-rows-debugging']).toContain('data-setting-toggle="trace.rawPayloads"');
  });

  it('shows the value in force and where it comes from, and offers Reset only where a value is set at the edited layer', () => {
    const facts: Record<string, RowFacts> = {
      autoAdvance: { value: false, from: { kind: 'you' }, resettable: true },
      'agentRun.maxConcurrent': { value: 5, from: { kind: 'workspace' }, resettable: true },
      'harness.scopeInvestigationToChangedFiles': { value: true, from: { kind: 'profile', name: 'quick' }, resettable: false },
    };
    const regions = renderSettingsRegions({ ...baseState(), allSettings: { rows: facts } });
    expect(regions['set-rows-triage']).toContain('off · from: you');
    expect(regions['set-rows-triage']).toContain('data-setting-reset="autoAdvance"');
    expect(regions['set-rows-triage']).not.toContain('data-setting-reset="agentVoice"');
    expect(regions['set-rows-timeouts']).toContain('5 · from: this folder&#39;s settings'.replace('&#39;', "'"));
    expect(regions['set-rows-review']).toContain('on · from: Quick profile');
    expect(regions['set-rows-review']).not.toContain('data-setting-reset');
    // Nothing set: the declared default, from built-in.
    expect(regions['set-rows-timeouts']).toContain('300 · from: built-in');
  });

  it('names a repository in the provider\'s word', () => {
    const regions = renderSettingsRegions({
      ...baseState(),
      allSettings: { rows: { 'harness.scopeInvestigationToChangedFiles': { value: true, from: { kind: 'repository' }, resettable: true } } },
    });
    expect(regions['set-rows-review']).toContain('on · from: this project');
  });
});

describe('All settings: layer awareness', () => {
  it('editing You leaves every row editable and shows no "applies to you only" line', () => {
    const regions = renderSettingsRegions(baseState());
    for (const markup of Object.values(regions)) {
      expect(markup).not.toContain('<fieldset');
      expect(markup).not.toContain(YOU_ONLY_NOTE);
    }
  });

  it('editing a repository disables every row but the seven profiled ones, and says why', () => {
    const regions = renderSettingsRegions(editingRepository(baseState()));
    for (const id of ['set-harness-timeouts', 'set-harness-budget', 'set-harness-recovery', 'set-context', 'set-rows-triage', 'set-notifications', 'set-rows-notifications', 'set-agents', 'set-rows-changesets', 'set-rows-connection', 'set-rows-debugging'] as const) {
      expect(regions[id], id).toContain('<fieldset class="you-only" disabled>');
      expect(regions[id], id).toContain(YOU_ONLY_NOTE);
    }
    // Review depth holds the profiled keys: its controls stay live, scope included.
    expect(regions['set-harness']).not.toContain('<fieldset');
    expect(regions['set-rows-review']).not.toContain('<fieldset');
    expect(regions['set-rows-review']).toContain('data-setting-toggle="harness.scopeInvestigationToChangedFiles"');
  });

  it('Reset on a non-profiled row is not offered while a repository is edited', () => {
    const state = editingRepository({ ...baseState(), allSettings: { rows: { autoAdvance: { value: false, from: { kind: 'you' }, resettable: true } } } });
    expect(renderSettingsRegions(state)['set-rows-triage']).not.toContain('data-setting-reset');
  });
});

describe('All settings: the reserve pair warning', () => {
  function budget(high: number, verification: number): string {
    const state = baseState();
    return renderSettingsRegions({ ...state, harness: { ...state.harness, highRiskReservePercent: high, verificationReservePercent: verification } })['set-harness-budget'];
  }

  it('both rows warn when the two add up to more than 100', () => {
    expect(count(budget(60, 50), RESERVE_PAIR_WARNING)).toBe(2);
  });

  it('neither warns at exactly 100', () => {
    expect(budget(60, 40)).not.toContain('add up to more than 100');
  });

  it('neither warns under 100', () => {
    expect(budget(20, 15)).not.toContain('add up to more than 100');
  });

  it('no other region carries the warning', () => {
    const state = baseState();
    const regions = renderSettingsRegions({ ...state, harness: { ...state.harness, highRiskReservePercent: 90, verificationReservePercent: 90 } });
    for (const [id, markup] of Object.entries(regions)) {
      if (id !== 'set-harness-budget') expect(markup, id).not.toContain('add up to more than 100');
    }
  });
});

describe('All settings: the filter box, run in jsdom against the real page script', () => {
  const posted: Array<Record<string, unknown>> = [];

  function page(): JSDOM {
    posted.length = 0;
    const html = renderSettingsHtml(baseState(), 'nonce');
    return new JSDOM(html, {
      runScripts: 'dangerously',
      virtualConsole: new VirtualConsole(),
      beforeParse(window) {
        (window as unknown as { acquireVsCodeApi: () => unknown }).acquireVsCodeApi = () => ({
          postMessage: (message: Record<string, unknown>) => posted.push(stripClickId(message) as Record<string, unknown>),
        });
        window.scrollTo = (() => undefined) as typeof window.scrollTo;
      },
    });
  }

  function type(dom: JSDOM, text: string): void {
    const box = dom.window.document.getElementById('settings-search') as HTMLInputElement;
    box.value = text;
    box.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  }

  function hidden(dom: JSDOM, key: string): boolean {
    return dom.window.document.querySelector(`[data-setting-row="${key}"]`)!.classList.contains('filtered-out');
  }

  it('hides the rows whose name does not contain what is typed, and shows them all again when cleared', () => {
    const dom = page();
    type(dom, 'poll');
    expect(hidden(dom, 'notifications.pollIntervalSeconds')).toBe(true);
    type(dom, 'check for updates');
    expect(hidden(dom, 'notifications.pollIntervalSeconds')).toBe(false);
    expect(hidden(dom, 'autoAdvance')).toBe(true);
    type(dom, '');
    expect(dom.window.document.querySelectorAll('.filtered-out')).toHaveLength(0);
  });

  it('hides a group with no row left, and keeps the one that has a match', () => {
    const dom = page();
    type(dom, 'quiet hours');
    const groups = [...dom.window.document.querySelectorAll('.settings-group')].filter((group) => !group.classList.contains('filtered-out'));
    expect(groups.map((group) => (group as HTMLElement).dataset.group)).toEqual(['notifications']);
  });

  it('still applies after a region is patched in', async () => {
    const dom = page();
    type(dom, 'voice');
    expect(hidden(dom, 'autoAdvance')).toBe(true);
    // What the shell's patch does: replace a region's markup wholesale, here with fresh unfiltered rows.
    const patched = renderSettingsRegions(baseState())['set-rows-triage'];
    dom.window.document.getElementById('set-rows-triage')!.innerHTML = patched;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(hidden(dom, 'autoAdvance')).toBe(true);
    expect(hidden(dom, 'agentVoice')).toBe(false);
  });

  it('starts no observer with the page, and then watches only the All settings section', () => {
    const watched: Element[] = [];
    posted.length = 0;
    const dom = new JSDOM(renderSettingsHtml(baseState(), 'nonce'), {
      runScripts: 'dangerously',
      virtualConsole: new VirtualConsole(),
      beforeParse(window) {
        (window as unknown as { acquireVsCodeApi: () => unknown }).acquireVsCodeApi = () => ({ postMessage: () => undefined });
        window.scrollTo = (() => undefined) as typeof window.scrollTo;
        window.MutationObserver = class {
          constructor(readonly callback: () => void) {}
          observe(target: Element): void { watched.push(target); }
          disconnect(): void { watched.length = 0; }
        } as unknown as typeof window.MutationObserver;
      },
    });
    expect(watched).toEqual([]);
    type(dom, 'voice');
    expect(watched).toEqual([dom.window.document.getElementById('all-settings')]);
  });

  it('keeps the details open state and the typed text across a patch, since neither is inside a region', () => {
    const dom = page();
    const details = dom.window.document.getElementById('all-settings') as HTMLDetailsElement;
    details.open = true;
    type(dom, 'voice');
    for (const id of ALL_SETTINGS_REGION_IDS) dom.window.document.getElementById(id)!.innerHTML = renderSettingsRegions(baseState())[id];
    expect(details.open).toBe(true);
    expect((dom.window.document.getElementById('settings-search') as HTMLInputElement).value).toBe('voice');
  });

  it('each kind of generic control posts one typed message through the delegated handlers, bounds applied first', () => {
    const dom = page();
    const doc = dom.window.document;
    posted.length = 0;
    (doc.querySelector('[data-setting-toggle="autoAdvance"]') as HTMLElement).click();
    (doc.querySelector('[data-setting-option="agentVoice"][data-value="blunt"]') as HTMLElement).click();
    const poll = doc.querySelector('[data-setting-number="notifications.pollIntervalSeconds"]') as HTMLInputElement;
    poll.value = '5';
    poll.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    poll.value = '120';
    poll.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    const trailer = doc.querySelector('[data-setting-text="changesets.trailer"]') as HTMLInputElement;
    trailer.value = '  Refs:  ';
    trailer.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    expect(posted).toEqual([
      { type: 'setSetting', key: 'autoAdvance', value: false },
      { type: 'setSetting', key: 'agentVoice', value: 'blunt' },
      { type: 'setSetting', key: 'notifications.pollIntervalSeconds', value: 120 },
      { type: 'setSetting', key: 'changesets.trailer', value: 'Refs:' },
    ]);
  });

  it('Reset posts the key', () => {
    const state = baseState();
    const html = renderSettingsHtml({ ...state, allSettings: { rows: { autoAdvance: { value: false, from: { kind: 'you' }, resettable: true } } } }, 'nonce');
    posted.length = 0;
    const dom = new JSDOM(html, {
      runScripts: 'dangerously',
      virtualConsole: new VirtualConsole(),
      beforeParse(window) {
        (window as unknown as { acquireVsCodeApi: () => unknown }).acquireVsCodeApi = () => ({ postMessage: (message: Record<string, unknown>) => posted.push(stripClickId(message) as Record<string, unknown>) });
        window.scrollTo = (() => undefined) as typeof window.scrollTo;
      },
    });
    (dom.window.document.querySelector('[data-setting-reset="autoAdvance"]') as HTMLElement).click();
    expect(posted.filter((m) => m.type === 'resetSetting')).toEqual([{ type: 'resetSetting', key: 'autoAdvance' }]);
  });
});
