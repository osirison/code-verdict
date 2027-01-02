import {
  DIGEST_CADENCES,
  NOTIFICATION_MODES,
  type DigestCadence,
  type NotificationMode,
} from '../domain/notifications';
import {
  PROFILE_LABELS,
  isProfiledSettingKey,
  type ChangeFrom,
  type ChangedRow,
  type HiddenValue,
  type ProfileName,
  type ProfileScreenView,
  type ProfiledSettingKey,
  type ResetSource,
  type ValueFrom,
} from '../domain/settingsProfiles';
import {
  SETTING_GROUPS,
  SETTING_ROWS,
  genericRows,
  reservePairWarning,
  rowsInGroup,
  type GenericSettingRow,
  type SettingGroupId,
} from './allSettings';
import { escapeHtml, renderPage, type RouteAssets } from './theme';
import { cap, stageText, type Vocabulary } from './vocab';

export type { DigestCadence, NotificationMode };

/** What one All settings row shows besides its control: the value in force, who set it, and whether the edited layer has its own value to Reset. */
export interface RowFacts {
  value: unknown;
  from: ValueFrom;
  resettable: boolean;
}

/** The All settings section: facts per setting key. A key with none shows its declared default, from built-in. */
export interface AllSettingsState {
  rows: Readonly<Record<string, RowFacts>>;
}

/** The Review profile region: what the edited layer shows, and the repositories that can be picked to edit. */
export interface ProfileRegionState {
  view: ProfileScreenView;
  /** The pod's repositories, each with the key its settings are stored under. Empty when the pod lists none. */
  repositories: ReadonlyArray<{ key: string; label: string }>;
}

/** The settings.json preview: only values the user set, for the layer being edited. */
export interface PreviewState {
  values: Record<string, unknown>;
  /** Whether `values` is the user's own settings or one repository's entry; the hint says which. */
  of: 'you' | 'repository';
}

export interface NotificationSettingView {
  key: string;
  label: string;
  hint: string;
  mode: NotificationMode;
}

export interface ContextSettingsView {
  sectionBudget: number;
  totalBudget: number;
  maxLinkedItems: number;
  includeTitle: boolean;
  includeDescription: boolean;
  includeLinkedItems: boolean;
  usageEnabled: boolean;
}

/**
 * The reviewer-relevant slice of `HarnessPolicy` (task 17.1/17.2), in the
 * unit the panel and `package.json` both use — seconds and megabytes, not
 * `HarnessPolicy`'s own milliseconds and bytes. `../ui/harnessPolicyOptions.ts`
 * (which this file never imports, staying `vscode`-free like every other
 * settings-region view) is the one place that converts between the two and
 * falls back per field; this view only ever holds already-normalized values.
 */
export interface HarnessSettingsView {
  maxElapsedSecondsPerAttempt: number;
  maxModelTurnsPerAttempt: number;
  maxToolRequestsPerAttempt: number;
  maxPromptKilobytesPerTurn: number;
  maxEvidenceMegabytesPerAttempt: number;
  highRiskReservePercent: number;
  verificationReservePercent: number;
  transientRetriesPerOperation: number;
  checkpointCadenceToolCalls: number;
  retainedCheckpointsPerLineage: number;
  maxActivityEventsPerAttempt: number;
  terminalAttemptHistoryCount: number;
  terminalAttemptHistoryMaxAgeDays: number;
  /** Drives `RiskCoverageRules.requireInspection` through `risksAtLeast` — see `harnessPolicyOptions.ts`. 'low' is the shipped fail-closed default: every changed file must be read. */
  requireInspectionMinRisk: 'low' | 'medium' | 'high';
}

export type HarnessNumberKey = Exclude<keyof HarnessSettingsView, 'requireInspectionMinRisk'>;

export interface SettingsViewState {
  /** Platform nouns for the active pod's provider — never hardcoded here. */
  vocabulary: Vocabulary;
  instanceUrl: string;
  connectionStatus: string;
  connected: boolean;
  hasToken: boolean;
  quietMode: boolean;
  digestCadence: DigestCadence;
  context: ContextSettingsView;
  harness: HarnessSettingsView;
  profile: ProfileRegionState;
  preview: PreviewState;
  allSettings: AllSettingsState;
  notifications: NotificationSettingView[];
  /** Where `*.agent.md` definitions are searched, and what each one yielded. */
  agentLocations: AgentLocationView[];
  /** True while the folder scan runs (C68): the Agents section says so instead of showing a stale list or an empty one. */
  agentsScanning?: boolean;
  /** Why the last folder scan failed; the Agents section says so instead of listing nothing. */
  agentsScanError?: string;
  /** The Local cache section: whether a clear is running, and the line to show under the button. */
  cache: { busy: boolean; line?: string };
}

export interface AgentLocationView {
  /** The path as configured, or the built-in `.github/agents` entry. */
  label: string;
  /** Built-in roots cannot be removed; only configured ones can. */
  configured: boolean;
  status: 'ok' | 'unreadable';
  /** Agents parsed from it. Zero with status 'ok' just means an empty directory. */
  agentCount: number;
}

/**
 * Spec §11's status line: "connected as @you · api scope · token expires in
 * 42 days" — the expiry segment only when the provider reports one.
 */
export function formatConnectionStatus(status: {
  username?: string;
  scopes?: string[];
  tokenExpiresInDays?: number;
}, fallbackUsername?: string): string {
  const scopes = status.scopes ?? ['unknown'];
  const days = status.tokenExpiresInDays;
  return [
    `connected as @${status.username ?? fallbackUsername ?? 'you'}`,
    `${scopes.join(', ')} scope${scopes.length === 1 ? '' : 's'}`,
    ...(days !== undefined ? [`token expires in ${days} day${days === 1 ? '' : 's'}`] : []),
  ].join(' · ');
}

export type SettingsMessage =
  | { type: 'rotateToken' }
  | { type: 'testConnection' }
  | { type: 'setNotification'; key: string; mode: NotificationMode }
  | { type: 'setQuietMode'; value: boolean }
  | { type: 'setDigestCadence'; value: DigestCadence }
  | {
    type: 'setContextBudget';
    key: 'sectionBudget' | 'totalBudget' | 'maxLinkedItems';
    value: number;
  }
  | {
    type: 'setContextToggle';
    key: 'includeTitle' | 'includeDescription' | 'includeLinkedItems' | 'usageEnabled';
    value: boolean;
  }
  | { type: 'setHarnessNumber'; key: HarnessNumberKey; value: number }
  | { type: 'setHarnessMinRisk'; value: HarnessSettingsView['requireInspectionMinRisk'] }
  /** Which layer the Review profile region edits: `'you'`, or a repository's key. Writes nothing. */
  | { type: 'setEditingLayer'; layer: string }
  /** The profile for the layer being edited; `'none'` (a repository only) removes the repository's own. */
  | { type: 'setProfile'; profile: ProfileName | 'none' }
  /** Removes the single change of one profiled key at the layer being edited; the host decides which scope from what is set. */
  | { type: 'resetProfiledSetting'; key: ProfiledSettingKey }
  /** A row of All settings that has no control of its own elsewhere; the host checks the key and the value against the table. */
  | { type: 'setSetting'; key: string; value: boolean | number | string }
  /** Removes the value at the layer being edited for one setting. */
  | { type: 'resetSetting'; key: string }
  | { type: 'addAgentLocation' }
  | { type: 'removeAgentLocation'; label: string }
  | { type: 'openSettingsJson' }
  /** Carries nothing: whether anything is cleared is decided by the host's own confirm. */
  | { type: 'clearCache' };

const CSS = `
.wrap { max-width: 820px; padding: 26px 30px; display: flex; flex-direction: column; gap: 26px; }
h1 { color: var(--fg-max); font-size: 19px; font-weight: 600; line-height: 1.25; }
.section { display: flex; flex-direction: column; gap: 11px; }
.label { color: var(--fg-dimmer); font-size: 10px; font-weight: 500; letter-spacing: .09em; text-transform: uppercase; }
.connection { display: flex; align-items: center; gap: 12px; border: 1px solid var(--line); border-radius: 6px; padding: 13px 15px; }
.connection-copy { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.instance { color: var(--fg-hi); font: 500 12.5px/1.3 var(--font-mono); }
.status { color: var(--fg-dimmer); font-size: 11.5px; }
.status.ok { color: var(--ok); }
.connection-actions { margin-left: auto; display: flex; align-items: center; gap: 8px; }
.masked { color: var(--fg-dimmer); font: 11px/1 var(--font-mono); }
.notification { display: flex; align-items: center; gap: 14px; padding: 9px 0; border-bottom: 1px solid var(--row); }
.notification-copy { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.notification-name { color: var(--fg-hi); font-size: 12.5px; font-weight: 500; line-height: 1.3; }
.hint { color: var(--fg-dimmer); font-size: 11px; line-height: 1.4; }
.segments { margin-left: auto; display: flex; gap: 3px; padding: 3px; border-radius: 5px; background: var(--bg3); flex: none; }
.segments button { border: none; border-radius: 4px; background: none; color: var(--fg-dim); cursor: pointer; padding: 5px 8px; font: 11px/1 var(--font-ui); }
.segments button.active { color: #fff; background: var(--accent); }
.segments button.active.off { background: var(--line3); }
.toggle { display: inline-flex; align-items: center; gap: 8px; border: none; background: none; color: var(--fg); cursor: pointer; padding: 0; font: 12px/1.3 var(--font-ui); text-align: left; }
.box { width: 15px; color: var(--accent); font-family: var(--font-mono); }
.note { max-width: 70ch; color: var(--fg-dim); font-size: 12.5px; line-height: 1.65; text-wrap: pretty; }
.subnote { color: var(--fg-dimmer); font-size: 11.5px; line-height: 1.55; text-wrap: pretty; }
.cadence { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.cadence-label { color: var(--fg-dim); font-size: 11.5px; }
.chip.compact { padding: 5px 10px; }
.settings-head { display: flex; align-items: center; gap: 12px; }
.location { display: flex; align-items: center; gap: 12px; padding: 9px 0; border-bottom: 1px solid var(--row); }
.location-path { color: var(--fg-hi); font: 12px/1.3 var(--font-mono); min-width: 0; overflow-wrap: anywhere; }
.location-status { color: var(--fg-dimmer); font-size: 11px; margin-left: auto; flex: none; }
.location-status.bad { color: var(--warn, var(--fg-dim)); }
.link { border: none; background: none; color: var(--link); cursor: pointer; padding: 0; font: 11px/1 var(--font-ui); }
.context-setting { display: flex; align-items: center; gap: 14px; padding: 9px 0; border-bottom: 1px solid var(--row); }
.context-setting .notification-copy { flex: 1; }
.number-input { width: 112px; flex: none; padding: 7px 9px; text-align: right; }
.context-toggles { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 10px 18px; padding-top: 4px; }
.context-toggle { align-items: flex-start; }
.context-toggle-copy { display: flex; flex-direction: column; gap: 3px; }
.profile-choices { display: flex; flex-direction: column; gap: 6px; }
.profile-choice { display: flex; flex-direction: column; gap: 3px; text-align: left; border: 1px solid var(--line); border-radius: 6px; background: none; color: var(--fg); cursor: pointer; padding: 9px 12px; font: 12px/1.3 var(--font-ui); }
.profile-choice.active { border-color: var(--accent); background: var(--bg3); }
.profile-from { color: var(--accent); font-size: 10.5px; font-weight: 500; margin-left: 6px; }
.profile-hidden { color: var(--fg-dim); }
.profile-change .link { flex: none; text-align: right; }
.you-only { border: 0; margin: 0; padding: 0; min-width: 0; display: flex; flex-direction: column; gap: 11px; }
.all-settings { display: flex; flex-direction: column; gap: 14px; }
.all-settings > summary { cursor: pointer; color: var(--fg-hi); font-size: 13px; font-weight: 600; }
.all-settings-body { display: flex; flex-direction: column; gap: 22px; padding-top: 14px; }
.settings-group { display: flex; flex-direction: column; gap: 10px; }
.group-title { color: var(--fg-hi); font-size: 13px; font-weight: 600; line-height: 1.3; }
.group-count { color: var(--fg-dimmer); font-weight: 400; margin-left: 6px; }
.text-input { width: 260px; flex: none; padding: 7px 9px; }
.setting-from { color: var(--fg-dimmer); }
.setting-warning { color: var(--warn, var(--fg-dim)); font-size: 11px; line-height: 1.4; }
.filtered-out { display: none !important; }
pre { margin: 0; border: 1px solid var(--line); border-radius: 6px; background: var(--code); padding: 13px 15px; color: var(--fg); font: 12px/1.75 var(--font-mono); overflow-x: auto; }
@media (max-width: 720px) {
  & { overflow-wrap: anywhere; }
  .wrap { padding: 18px 14px; }
  .connection, .connection-actions, .notification, .context-setting, .location { flex-wrap: wrap; }
  .connection-actions, .segments, .location-status { margin-left: 0; }
  .segments { flex: 0 1 auto; flex-wrap: wrap; }
  .notification-copy, .context-setting .notification-copy { flex: 1 1 140px; }
  .context-toggles { grid-template-columns: minmax(0,1fr); }
  .text-input { width: 260px; max-width: 100%; }
}
`;

/**
 * The connection region (issue #39 follow-up): status, masked token and the
 * two live-check actions. `testConnection` runs only on open and when
 * `#test-connection` is pressed here — never as a side effect of patching
 * this region for an unrelated reason (a token rotation, say), so this
 * markup always reflects whatever the panel last actually checked.
 */
function connectionRegion(state: SettingsViewState): string {
  const e = escapeHtml;
  return `<section class="section"><div class="label">Connection</div><div class="connection">
      <div class="connection-copy"><span class="instance">${e(state.instanceUrl)}</span><span class="status ${state.connected ? 'ok' : ''}">${e(state.connectionStatus)}</span></div>
      <div class="connection-actions"><span class="masked">${state.hasToken ? '••••••••' : 'no token'}</span><button class="btn" id="test-connection">Test connection</button><button class="btn" id="rotate-token">Rotate token</button></div>
    </div></section>`;
}

export function profiledKeyLabel(key: ProfiledSettingKey): string {
  if (key === 'requireInspectionMinRisk') return 'Inspection required from';
  if (key === 'scopeInvestigationToChangedFiles') return 'Investigate only the changed files';
  return HARNESS_NUMBER_FIELDS.find((field) => field.key === key)?.label ?? key;
}

export function formatProfiledValue(key: ProfiledSettingKey, value: unknown): string {
  if (key === 'scopeInvestigationToChangedFiles' && typeof value === 'boolean') return value ? 'on' : 'off';
  return typeof value === 'string' ? value : (JSON.stringify(value) ?? String(value));
}

/** "from: ..." for a value, in the provider's word for a repository. */
function fromText(from: ChangeFrom | 'builtIn', vocabulary: Vocabulary): string {
  switch (from) {
    case 'builtIn':
      return 'built-in';
    case 'you':
      return 'you';
    case 'workspace':
      return "this folder's settings";
    case 'repository':
      return `this ${vocabulary.repoNoun}`;
  }
}

function sourceName(source: ResetSource): string {
  return source === 'you' ? 'your own setting' : PROFILE_LABELS[source];
}

function changedRowHtml(row: ChangedRow, vocabulary: Vocabulary): string {
  const e = escapeHtml;
  const notes = [
    `from: ${fromText(row.from, vocabulary)}`,
    ...(row.sameAs !== undefined ? [`same as ${sourceName(row.sameAs)}`] : []),
    ...(row.usable ? [] : ['not usable, so it is ignored']),
  ];
  return `<div class="context-setting profile-change">
        <div class="notification-copy"><span class="notification-name">${e(profiledKeyLabel(row.key))}: ${e(formatProfiledValue(row.key, row.value))}</span><span class="hint">${e(notes.join(' · '))}</span></div>
        <button class="link" data-reset-key="${e(row.key)}">${e(`Reset to ${sourceName(row.resetTo.source)}: ${formatProfiledValue(row.key, row.resetTo.value)}`)}</button>
      </div>`;
}

function hiddenNote(hidden: HiddenValue): string {
  const where = hidden.repository !== undefined ? ` for ${hidden.repository}` : '';
  const because = hidden.by === 'workspace'
    ? `this folder's settings set ${formatProfiledValue(hidden.key, hidden.theirs)}`
    : hidden.by === 'profile' && hidden.byName
      ? `its ${PROFILE_LABELS[hidden.byName]} sets ${formatProfiledValue(hidden.key, hidden.theirs)}`
      : `its own setting is ${formatProfiledValue(hidden.key, hidden.theirs)}`;
  return `your ${formatProfiledValue(hidden.key, hidden.yours)} is not used in ${profiledKeyLabel(hidden.key)}${where}: ${because}`;
}

/**
 * The Review profile region (C74): which layer is being edited, the three profiles with the one in
 * force marked, and the single changes that layer has with a Reset for each. Every control posts a
 * message and the host patches this region (and the preview) in place; nothing here writes a setting
 * by itself, and choosing who to edit writes nothing at all.
 */
function profileRegion(state: SettingsViewState): string {
  const e = escapeHtml;
  const { view, repositories } = state.profile;
  const vocabulary = state.vocabulary;
  const editingKey = view.editing.kind === 'repository' ? view.editing.key : undefined;
  const listed = repositories.some((option) => option.key === editingKey);
  const layerChips = [
    `<button class="chip compact ${editingKey === undefined ? 'active' : ''}" data-edit-layer="you">You (all ${e(vocabulary.repoNounPlural)})</button>`,
    ...repositories.map((option) => `<button class="chip compact ${option.key === editingKey ? 'active' : ''}" data-edit-layer="${e(option.key)}">${e(option.label)}</button>`),
    // A repository that has an entry but is not in this pod's list is still the one being edited.
    ...(editingKey !== undefined && !listed ? [`<button class="chip compact active" data-edit-layer="${e(editingKey)}">${e(editingKey)}</button>`] : []),
    ...(repositories.length === 0 && editingKey === undefined
      ? [`<button class="chip compact" disabled>One ${e(vocabulary.repoNoun)}</button><span class="subnote">This pod has no ${e(vocabulary.repoNounPlural)} listed, so there is no ${e(vocabulary.repoNoun)} to pick.</span>`]
      : []),
  ].join('');
  const scopeNote = editingKey === undefined
    ? `Applies to every ${e(vocabulary.repoNoun)} you review, unless a ${e(vocabulary.repoNoun)} has its own settings.`
    : `Applies to ${e(editingKey)} only. It beats your own profile and your own changes there.`;
  const forceFrom = fromText(view.inForce.from, vocabulary);
  const choices = view.choices.map((choice) => `<button class="profile-choice ${choice.active ? 'active' : ''}" data-profile="${choice.name}" aria-pressed="${choice.active}">
        <span class="notification-name">${e(choice.label)}${choice.active ? ` <span class="profile-from">from: ${e(forceFrom)}</span>` : ''}</span><span class="hint">${e(choice.description)}</span></button>`).join('');
  const none = view.offerNone
    ? `<button class="profile-choice ${view.noneActive ? 'active' : ''}" data-profile="none" aria-pressed="${view.noneActive}">
        <span class="notification-name">None: use your own${view.noneActive ? ` <span class="profile-from">from: ${e(forceFrom)}</span>` : ''}</span><span class="hint">This ${e(vocabulary.repoNoun)} follows your profile (${e(PROFILE_LABELS[view.yours.name])}, from: ${e(fromText(view.yours.from, vocabulary))}) and your own changes.</span></button>`
    : '';
  const changes = view.changes.length > 0
    ? view.changes.map((row) => changedRowHtml(row, vocabulary)).join('')
    : `<span class="subnote">Nothing changed here: every value comes from ${e(PROFILE_LABELS[view.inForce.name])}.</span>`;
  const hidden = view.hidden.map((note) => `<span class="subnote profile-hidden">${e(hiddenNote(note))}</span>`).join('');
  const others = view.repositoriesWithSettings.length > 0
    ? `<div class="cadence"><span class="cadence-label">${e(cap(vocabulary.repoNounPlural))} with their own settings</span>${view.repositoriesWithSettings.map((key) => `<button class="link" data-edit-layer="${e(key)}">${e(key)}</button>`).join('')}</div>`
    : '';
  return `<section class="section"><div class="label">Review profile</div>
      <p class="subnote">How much a review reads before it reports. A profile sets seven review limits at once; a setting you change yourself still beats it.</p>
      <div class="cadence"><span class="cadence-label">Editing:</span>${layerChips}</div>
      <span class="subnote">${scopeNote}</span>
      <div class="profile-choices">${choices}${none}</div>
      <div class="label">Changed here</div>
      ${changes}
      ${hidden}
      ${others}
    </section>`;
}

/** Whether the Review profile region is editing one repository: every setting a repository cannot hold is then shown but cannot be changed. */
function editingRepository(state: SettingsViewState): boolean {
  return state.profile.view.editing.kind === 'repository';
}

/**
 * A region whose settings only You can hold (everything but the seven profiled keys): while a
 * repository is being edited its controls are disabled by one disabled fieldset, and a line says why.
 * The region keeps its own container and markup either way, so a patch replaces it like any other.
 */
function youOnly(state: SettingsViewState, sectionHtml: string): string {
  if (!editingRepository(state)) return sectionHtml;
  return `<fieldset class="you-only" disabled><span class="subnote">${YOU_ONLY_NOTE}</span>${sectionHtml}</fieldset>`;
}

export const YOU_ONLY_NOTE = 'Applies to you only: choose You next to Editing to change it.';

function notificationsRegion(state: SettingsViewState): string {
  const notifications = state.notifications.map((setting) => `<div class="notification" data-setting-row="notifications.events.${escapeHtml(setting.key)}">
    <div class="notification-copy"><span class="notification-name">${escapeHtml(setting.label)}</span><span class="hint">${escapeHtml(setting.hint)}</span></div>
    <div class="segments">${NOTIFICATION_MODES.map((mode) => `<button class="${setting.mode === mode ? `active ${mode === 'Off' ? 'off' : ''}` : ''}" data-notification="${escapeHtml(setting.key)}" data-mode="${mode}">${mode}</button>`).join('')}</div>
  </div>`).join('');
  return youOnly(state, `<section class="section"><div class="label">Notifications</div>${notifications}
      <button class="toggle" id="quiet" data-setting-row="notifications.quietMode" data-checked="${state.quietMode}"><span class="box">${state.quietMode ? '☑' : '☐'}</span><span>Quiet hours</span></button>
      <span class="subnote">${state.quietMode ? 'Only blockers and direct mentions interrupt you.' : 'All events use their selected delivery mode.'}</span>
      <div class="cadence" data-setting-row="notifications.digestCadence"><span class="cadence-label">Digest arrives</span>${DIGEST_CADENCES.map((cadence) => `<button class="chip compact ${state.digestCadence === cadence ? 'active' : ''}" data-cadence="${cadence}">${cadence}</button>`).join('')}</div>
    </section>`);
}

/**
 * The agents region (issue #39 follow-up): the searched locations and what
 * each yielded. `addAgentLocation`/`removeAgentLocation` are the two message
 * cases that re-run the filesystem scan (`settings.ts`'s `agentLocationViews`)
 * on their own — the scan is what those actions are *about*, so patching this
 * region without it would show a location that was just added or removed as
 * if nothing happened. That is distinct from the connection test, which never
 * runs off the back of an unrelated message.
 */
function agentsRegion(state: SettingsViewState): string {
  const e = escapeHtml;
  return youOnly(state, `<section class="section" data-setting-row="agentLocations" data-setting-label="Agent folders"><div class="settings-head"><span class="label">Agents</span><button class="link" id="add-location">Add a location…</button></div>
      <p class="subnote">Agents are <code>*.agent.md</code> files. The folders listed below are searched already; add more to search elsewhere.</p>
      ${state.agentsScanning ? `<span class="subnote" role="status">${e(stageText('scanningAgentFolders'))}</span>` : ''}
      ${state.agentsScanError !== undefined && !state.agentsScanning ? `<span class="location-status bad" role="status">Could not scan the agent folders: ${e(state.agentsScanError)}</span>` : ''}
      ${state.agentLocations
        .map((location) => `<div class="location">
          <span class="location-path">${e(location.label)}</span>
          <span class="location-status ${location.status === 'unreadable' ? 'bad' : ''}">${
            location.status === 'unreadable'
              ? 'could not be read'
              : `${location.agentCount} agent${location.agentCount === 1 ? '' : 's'}`
          }</span>
          ${location.configured ? `<button class="link" data-remove-location="${e(location.label)}">Remove</button>` : ''}
        </div>`)
        .join('')}
      ${state.agentLocations.length === 0 && !state.agentsScanning ? '<span class="subnote">No workspace folder is open, so there is nowhere to search.</span>' : ''}
    </section>`);
}

function contextRegion(state: SettingsViewState): string {
  return youOnly(state, `<section class="section"><div class="label">Context</div>
      <p class="subnote">Choose the starting sources for new reviews. Auto-derived context is intent; attachments and diffs are reviewable evidence. The three limits below do not change what a review sends today: the description goes whole unless the whole request is too large, and linked item text is not sent when the review starts (the agent can look an item up itself, unless you removed it on the Run screen).</p>
      <div class="context-setting" data-setting-row="context.sectionBudget">
        <label class="notification-copy" for="context-section-budget"><span class="notification-name">Per-section budget</span><span class="hint">Does nothing today: a review does not apply this limit.</span></label>
        <input class="input number-input" id="context-section-budget" data-context-budget="sectionBudget" type="number" min="1" step="1" value="${state.context.sectionBudget}">
      </div>
      <div class="context-setting" data-setting-row="context.totalBudget">
        <label class="notification-copy" for="context-total-budget"><span class="notification-name">Total budget</span><span class="hint">Does nothing today: a review does not apply this limit.</span></label>
        <input class="input number-input" id="context-total-budget" data-context-budget="totalBudget" type="number" min="1" step="1" value="${state.context.totalBudget}">
      </div>
      <div class="context-setting" data-setting-row="context.maxLinkedItems">
        <label class="notification-copy" for="context-max-linked-items"><span class="notification-name">Linked item limit</span><span class="hint">Does nothing today: there is no count of linked items for it to limit.</span></label>
        <input class="input number-input" id="context-max-linked-items" data-context-budget="maxLinkedItems" type="number" min="1" step="1" value="${state.context.maxLinkedItems}">
      </div>
      <div class="context-toggles">
        <button class="toggle context-toggle" data-setting-row="context.includeTitle" data-context-toggle="includeTitle" data-enabled="${state.context.includeTitle}"><span class="box">${state.context.includeTitle ? '☑' : '☐'}</span><span class="context-toggle-copy"><span class="notification-name">Include title</span><span class="hint">Start new reviews with the change request title.</span></span></button>
        <button class="toggle context-toggle" data-setting-row="context.includeDescription" data-context-toggle="includeDescription" data-enabled="${state.context.includeDescription}"><span class="box">${state.context.includeDescription ? '☑' : '☐'}</span><span class="context-toggle-copy"><span class="notification-name">Include description</span><span class="hint">Start new reviews with the change request description.</span></span></button>
        <button class="toggle context-toggle" data-setting-row="context.includeLinkedItems" data-context-toggle="includeLinkedItems" data-enabled="${state.context.includeLinkedItems}"><span class="box">${state.context.includeLinkedItems ? '☑' : '☐'}</span><span class="context-toggle-copy"><span class="notification-name">Include linked work items</span><span class="hint">Start new reviews with linked work items.</span></span></button>
        <button class="toggle context-toggle" data-setting-row="contextUsage.enabled" data-context-toggle="usageEnabled" data-enabled="${state.context.usageEnabled}"><span class="box">${state.context.usageEnabled ? '☑' : '☐'}</span><span class="context-toggle-copy"><span class="notification-name">Show context usage</span><span class="hint">Estimate how much of the selected model's input capacity the start of a review uses.</span></span></button>
      </div>
    </section>`);
}

/** One row per `HARNESS_POLICY_SETTINGS` entry (`harnessPolicyOptions.ts`) — key, label, hint, and input bounds, so `min`/`max` on the input always match what `normalizeHarnessPolicy` actually accepts (task 17.2: no hardcoded `> 0` that would make 0 impossible to enter for a field that allows it). */
/**
 * Exported only so `harnessPolicyOptions.test.ts` can assert this list and
 * `HARNESS_POLICY_SETTINGS` name exactly the same settings. Without that,
 * adding a setting to one and not the other ships a value with no control,
 * or a control writing a key nothing reads — neither of which fails loudly.
 */
export const HARNESS_NUMBER_FIELDS: ReadonlyArray<{
  key: HarnessNumberKey;
  label: string;
  hint: string;
  min: number;
  max?: number;
}> = [
  {
    key: 'maxElapsedSecondsPerAttempt',
    label: 'Time limit per attempt',
    hint: 'Maximum seconds one review attempt may run before it must stop and report what it has.',
    min: 1,
  },
  {
    key: 'maxModelTurnsPerAttempt',
    label: 'Model turns per attempt',
    hint: 'Maximum back-and-forth turns with the model in one attempt.',
    min: 1,
  },
  {
    key: 'maxToolRequestsPerAttempt',
    label: 'Tool requests per attempt',
    hint: 'Maximum reads, diffs, and searches one attempt may issue in total.',
    min: 1,
  },
  {
    key: 'maxPromptKilobytesPerTurn',
    label: 'Prompt size per turn',
    hint: 'Maximum kilobytes in one prompt to the model — framing plus the diffs and results it carries. Lower it for a local model that stalls on large prompts.',
    min: 1,
  },
  {
    key: 'maxEvidenceMegabytesPerAttempt',
    label: 'Evidence held per attempt',
    hint: 'Maximum cited evidence content, in megabytes, one attempt holds at once.',
    min: 1,
  },
  {
    key: 'highRiskReservePercent',
    label: 'High-risk investigation reserve',
    hint: 'Percent of the attempt held back for host-identified high-risk files the model did not pick to investigate.',
    min: 0,
    max: 100,
  },
  {
    key: 'verificationReservePercent',
    label: 'Final verification reserve',
    hint: 'Percent of the attempt held back for final verification before completion.',
    min: 0,
    max: 100,
  },
  {
    key: 'transientRetriesPerOperation',
    label: 'Retries after a transient error',
    hint: 'How many times a failed tool call or model turn is retried before giving up.',
    min: 0,
  },
  {
    key: 'checkpointCadenceToolCalls',
    label: 'Checkpoint cadence',
    hint: 'Tool calls between checkpoints, in addition to one taken at every phase boundary.',
    min: 1,
  },
  {
    key: 'retainedCheckpointsPerLineage',
    label: 'Retained checkpoints',
    // D13's reviewer-facing wording ban reaches this screen too (`settingsHtml.test.ts`'s own
    // scan): these checkpoints are what a new attempt is started from, which is the exact feature
    // the ban exists for — two screens away the button for it reads "Start new attempt from
    // checkpoint" rather than naming a stopped review as something with a history to pick up.
    hint: 'How many checkpoints are kept for one review, so a new attempt can be started from one an earlier attempt left.',
    min: 1,
  },
  {
    key: 'maxActivityEventsPerAttempt',
    label: 'Activity log length',
    hint: 'How many activity entries one attempt keeps before the oldest are dropped.',
    min: 1,
  },
  {
    key: 'terminalAttemptHistoryCount',
    label: 'Attempt history kept',
    hint: 'How many finished attempts are kept in history per review target.',
    min: 1,
  },
  {
    key: 'terminalAttemptHistoryMaxAgeDays',
    label: 'Attempt history age limit',
    hint: 'Days a finished attempt\'s history is kept before it is pruned regardless of count.',
    min: 1,
  },
];

const MIN_RISK_LEVELS: ReadonlyArray<{ value: HarnessSettingsView['requireInspectionMinRisk']; label: string }> = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
];

/** The group each harness number control belongs to, from the All settings table: one list says where a setting sits. */
function harnessFieldGroup(key: HarnessNumberKey): SettingGroupId | undefined {
  return SETTING_ROWS.find((row) => row.key === `harness.${key}`)?.group;
}

/**
 * The harness number controls of one All settings group (and, in Review depth, the inspection level).
 * Review depth holds the profiled keys, which can also be edited for one repository; the other groups
 * are for You only. The two reserve percents warn together when they add up to more than 100.
 */
function harnessRegion(state: SettingsViewState, group: SettingGroupId): string {
  const reserveWarning = group === 'budget'
    ? reservePairWarning(state.harness.highRiskReservePercent, state.harness.verificationReservePercent)
    : undefined;
  const rows = HARNESS_NUMBER_FIELDS.filter((field) => harnessFieldGroup(field.key) === group).map((field) => `<div class="context-setting" data-setting-row="harness.${field.key}">
        <label class="notification-copy" for="harness-${field.key}"><span class="notification-name">${escapeHtml(field.label)}</span><span class="hint">${escapeHtml(field.hint)}</span>${reserveWarning !== undefined ? `<span class="setting-warning" role="status">${escapeHtml(reserveWarning)}</span>` : ''}</label>
        <input class="input number-input" id="harness-${field.key}" data-harness-number="${field.key}" type="number" min="${field.min}"${field.max !== undefined ? ` max="${field.max}"` : ''} step="1" value="${state.harness[field.key]}">
      </div>`).join('');
  const minRisk = group !== 'review' ? '' : `<div class="context-setting" data-setting-row="harness.requireInspectionMinRisk">
        <label class="notification-copy"><span class="notification-name">Inspection required from</span><span class="hint">The lowest risk level that must actually be read, not just classified, before a review can be marked complete. Medium (the default) requires every file classified medium or high risk to be read; low-risk files — documentation, specifications, generated output — can be skipped, and real source code is never classified low. Low requires every changed file, regardless of risk, to be read.</span></label>
        <div class="segments">${MIN_RISK_LEVELS.map((level) => `<button class="${state.harness.requireInspectionMinRisk === level.value ? 'active' : ''}" data-min-risk="${level.value}">${level.label}</button>`).join('')}</div>
      </div>`;
  const note = group === 'review'
    ? '<p class="subnote">Limits for how much work one review attempt does. The Review profile above sets these seven at once; a value you change here beats it.</p>'
    : '';
  const section = `<section class="section">${note}${rows}${minRisk}</section>`;
  // Review depth is the one group a repository can hold; the rest apply to You only.
  return group === 'review' ? section : youOnly(state, section);
}

/** Wording for a value on a row: a switch reads on or off, an empty text reads as empty. */
function formatRowValue(value: unknown): string {
  if (typeof value === 'boolean') return value ? 'on' : 'off';
  if (value === '') return '(empty)';
  return typeof value === 'string' ? value : (JSON.stringify(value) ?? String(value));
}

/** "from: ..." for a value in force, in the provider's word for a repository. */
function valueFromText(from: ValueFrom, vocabulary: Vocabulary): string {
  return from.kind === 'profile' ? `${PROFILE_LABELS[from.name]} profile` : fromText(from.kind, vocabulary);
}

function settingControl(row: GenericSettingRow, value: unknown): string {
  const e = escapeHtml;
  const id = `setting-${row.key.replace(/\./g, '-')}`;
  switch (row.kind) {
    case 'boolean':
      return `<button class="toggle" id="${id}" data-setting-toggle="${e(row.key)}" data-enabled="${value === true}" aria-pressed="${value === true}"><span class="box">${value === true ? '☑' : '☐'}</span></button>`;
    case 'number':
      return `<input class="input number-input" id="${id}" data-setting-number="${e(row.key)}" type="number"${row.min !== undefined ? ` min="${row.min}"` : ''}${row.max !== undefined ? ` max="${row.max}"` : ''} step="1" value="${e(String(value))}">`;
    case 'enum':
      return `<div class="segments">${(row.options ?? []).map((option) => `<button class="${option === value ? 'active' : ''}" data-setting-option="${e(row.key)}" data-value="${e(option)}">${e(option)}</button>`).join('')}</div>`;
    case 'string':
      return `<input class="input text-input" id="${id}" data-setting-text="${e(row.key)}" type="text" value="${e(String(value))}">`;
  }
}

/**
 * The one renderer for every row the screen had no control for: label and hint, the value in force with
 * who set it, the control, and a Reset that removes the value at the layer being edited. Repository
 * layers hold only the seven profiled keys, so any other row is disabled there.
 */
function genericRowHtml(state: SettingsViewState, row: GenericSettingRow): string {
  const e = escapeHtml;
  const facts = state.allSettings.rows[row.key] ?? { value: row.default, from: { kind: 'builtIn' as const }, resettable: false };
  const editable = !editingRepository(state) || (row.key.startsWith('harness.') && isProfiledSettingKey(row.key.slice('harness.'.length)));
  const reset = facts.resettable && editable ? `<button class="link" data-setting-reset="${e(row.key)}">Reset</button>` : '';
  return `<div class="context-setting setting-row" data-setting-row="${e(row.key)}">
        <label class="notification-copy" for="setting-${row.key.replace(/\./g, '-')}"><span class="notification-name">${e(row.label)}</span><span class="hint">${e(row.hint)}</span><span class="hint setting-from">${e(`${formatRowValue(facts.value)} · from: ${valueFromText(facts.from, state.vocabulary)}`)}</span></label>
        ${settingControl(row, facts.value)}${reset}
      </div>`;
}

/** The rows of one group that are drawn from the table, as one region; the two profile pointers say where they are edited instead. */
function rowsRegion(state: SettingsViewState, group: SettingGroupId): string {
  const e = escapeHtml;
  if (group === 'profile') {
    const rows = rowsInGroup('profile').map((row) => row.control === 'pointer'
      ? `<div class="context-setting setting-row" data-setting-row="${e(row.key)}"><div class="notification-copy"><span class="notification-name">${e(row.label)}</span><span class="hint">${e(row.hint)}</span></div></div>`
      : '').join('');
    return `<section class="section">${rows}</section>`;
  }
  const rows = genericRows(group).map((row) => genericRowHtml(state, row)).join('');
  const section = `<section class="section">${rows}</section>`;
  // Only the scope toggle in Review depth is a profiled key; every other generic row is for You only.
  return group === 'review' ? section : youOnly(state, section);
}

/**
 * The disclosure paragraph alone. It carried a "Share accept/reject rates with your team" toggle
 * until `codeVerdict.shareAcceptRejectRates` was removed: nothing ever read that setting, so the
 * toggle wrote a value no code path acted on while its own subnote told the reviewer aggregate
 * rates were being shared. A control that does nothing is worse than no control, so the toggle went
 * with the setting rather than being left switched off — and this region still has the paragraph,
 * which is the part that was always true.
 */
function privacyRegion(state: SettingsViewState): string {
  const e = escapeHtml;
  return `<section class="section"><div class="label">Data &amp; privacy</div>
      <p class="note">The selected agent and model receive diff hunks, file paths, your review criteria, selected attachment contents and paths, and, when enabled, the ${e(state.vocabulary.changeRequestNoun)} title, description, and linked ${e(state.vocabulary.workItemNounPlural)}. Nothing reaches ${e(state.vocabulary.platformName)} until you press Submit — rejected findings and their rationale never leave this machine.</p>
    </section>`;
}

/**
 * What settings.json holds for the layer being edited, as the host read it: the values you set in your
 * own user settings, or one repository's entry. A value you never set is not listed, so the preview
 * cannot show a default as if you had typed it. Every control that writes a setting patches this
 * region alongside its own.
 */
function jsonPreviewRegion(state: SettingsViewState): string {
  const { values, of } = state.preview;
  const preview = JSON.stringify(values, null, 2);
  const hint = of === 'repository'
    ? `This ${state.vocabulary.repoNoun}'s entry in codeVerdict.repositories in your user settings.json. A key missing here is not set for it.`
    : 'The codeVerdict settings you have set in your user settings.json. A setting you have not changed is not listed. The access token is not a setting; it lives in the VS Code secret store.';
  return `<section class="section"><div class="settings-head"><span class="label">settings.json</span><button class="link" id="open-json">Open in editor</button></div>
      <pre>${escapeHtml(preview)}</pre><span class="hint">${escapeHtml(hint)}</span>
    </section>`;
}

/**
 * The Local cache region. Last on the page, after settings.json: the
 * preview there is about settings, and this button writes none. Only its own
 * host handler repaints it, so a settings change never touches the line shown
 * here.
 */
function storageRegion(state: SettingsViewState): string {
  const disabled = state.cache.busy ? 'disabled' : '';
  const line = state.cache.line ? `<span class="subnote" role="status">${escapeHtml(state.cache.line)}</span>` : '';
  return `<section class="section"><div class="label">Local cache</div>
      <p class="note">Copies of repository history downloaded for reviews. Clearing them frees disk space; the next review downloads what it needs again. Your settings and pods are kept.</p>
      <div class="settings-head"><button class="btn" id="clear-cache" ${disabled}>Clear cache</button>${line}</div>
    </section>`;
}

export const SETTINGS_REGION_IDS = [
  'set-connection',
  'set-profile',
  // Inside the All settings section, in group order. `set-harness` is Review depth; the others
  // are the regions of the group named in `GROUP_REGIONS`.
  'set-harness',
  'set-rows-review',
  'set-harness-timeouts',
  'set-rows-timeouts',
  'set-harness-budget',
  'set-harness-recovery',
  'set-context',
  'set-rows-triage',
  'set-notifications',
  'set-rows-notifications',
  'set-agents',
  'set-rows-changesets',
  'set-rows-connection',
  'set-rows-debugging',
  'set-rows-profile',
  'set-privacy',
  'set-json',
  'set-storage',
] as const;

export type SettingsRegionId = (typeof SETTINGS_REGION_IDS)[number];

/** The regions of each All settings group, in the order they sit under its heading. */
export const GROUP_REGIONS = {
  review: ['set-harness', 'set-rows-review'],
  timeouts: ['set-harness-timeouts', 'set-rows-timeouts'],
  budget: ['set-harness-budget'],
  recovery: ['set-harness-recovery'],
  context: ['set-context'],
  triage: ['set-rows-triage'],
  notifications: ['set-notifications', 'set-rows-notifications'],
  agents: ['set-agents'],
  changesets: ['set-rows-changesets'],
  connection: ['set-rows-connection'],
  debugging: ['set-rows-debugging'],
  profile: ['set-rows-profile'],
} as const satisfies Record<SettingGroupId, readonly SettingsRegionId[]>;

/**
 * The region that holds one setting's row, by what kind it is: `'set-harness'` for the number controls the
 * screen already had, `'set-rows'` for the rows drawn from the table. Falls back to the preview, which is
 * repainted with every write anyway.
 */
export function regionOfSetting(key: string, kind: 'set-harness' | 'set-rows'): SettingsRegionId {
  const group = SETTING_ROWS.find((row) => row.key === key)?.group;
  const regions: readonly SettingsRegionId[] = group === undefined ? [] : GROUP_REGIONS[group];
  return regions.find((id) => id.startsWith(kind)) ?? 'set-json';
}

/** Every region inside the All settings section: a change of who is edited repaints all of them, since each row's controls and values follow it. */
export const ALL_SETTINGS_REGION_IDS: readonly SettingsRegionId[] = SETTING_GROUPS.flatMap((group) => GROUP_REGIONS[group.id]);

/** Every patchable region, from the same helpers the full page uses — one source of markup (issue #39). */
export function renderSettingsRegions(state: SettingsViewState): Record<SettingsRegionId, string> {
  return {
    'set-connection': connectionRegion(state),
    'set-profile': profileRegion(state),
    'set-harness': harnessRegion(state, 'review'),
    'set-rows-review': rowsRegion(state, 'review'),
    'set-harness-timeouts': harnessRegion(state, 'timeouts'),
    'set-rows-timeouts': rowsRegion(state, 'timeouts'),
    'set-harness-budget': harnessRegion(state, 'budget'),
    'set-harness-recovery': harnessRegion(state, 'recovery'),
    'set-context': contextRegion(state),
    'set-rows-triage': rowsRegion(state, 'triage'),
    'set-notifications': notificationsRegion(state),
    'set-rows-notifications': rowsRegion(state, 'notifications'),
    'set-agents': agentsRegion(state),
    'set-rows-changesets': rowsRegion(state, 'changesets'),
    'set-rows-connection': rowsRegion(state, 'connection'),
    'set-rows-debugging': rowsRegion(state, 'debugging'),
    'set-rows-profile': rowsRegion(state, 'profile'),
    'set-privacy': privacyRegion(state),
    'set-json': jsonPreviewRegion(state),
    'set-storage': storageRegion(state),
  };
}

/**
 * Bound once on `document`, not per element (issue #39): a region patch
 * replaces one of the containers above wholesale, which would drop any
 * listener bound to an element inside it. Delegation means the patched
 * markup needs no re-binding at all — every control below matches on
 * `closest()` instead of binding to the element the initial render produced.
 *
 * The quiet-hours toggle reads its current state off the button's own
 * `data-checked` attribute rather than a module-level variable: the host
 * repaints this region after every change, so the attribute is always current
 * and there is nothing left for a client-side variable to cache (and no way
 * for it to desync from a patch it did not cause).
 */
const SCRIPT = `
  const vscode = window.verdictVscode;
  const post = (m) => vscode.postMessage(m);
  const on = (id, type, extra) => document.addEventListener('click', (ev) => {
    if (!ev.target.closest('#' + id)) return;
    post({ type, ...(extra ?? {}) });
  });
  on('test-connection', 'testConnection');
  on('rotate-token', 'rotateToken');
  document.addEventListener('click', (ev) => {
    const button = ev.target.closest('[data-notification]');
    if (button) post({ type: 'setNotification', key: button.dataset.notification, mode: button.dataset.mode });
  });
  document.addEventListener('click', (ev) => {
    const el = ev.target.closest('#quiet');
    if (el) post({ type: 'setQuietMode', value: el.dataset.checked !== 'true' });
  });
  document.addEventListener('click', (ev) => {
    const button = ev.target.closest('[data-cadence]');
    if (button) post({ type: 'setDigestCadence', value: button.dataset.cadence });
  });
  document.addEventListener('change', (ev) => {
    const input = ev.target.closest('[data-context-budget]');
    if (!input) return;
    const value = Number(input.value);
    if (Number.isInteger(value) && value > 0) post({ type: 'setContextBudget', key: input.dataset.contextBudget, value });
  });
  document.addEventListener('click', (ev) => {
    const button = ev.target.closest('[data-context-toggle]');
    if (button) post({ type: 'setContextToggle', key: button.dataset.contextToggle, value: button.dataset.enabled !== 'true' });
  });
  document.addEventListener('change', (ev) => {
    const input = ev.target.closest('[data-harness-number]');
    if (!input) return;
    const value = Number(input.value);
    // Bounds come from the input's own min/max (set per field in harnessRegion — task 17.2),
    // not a hardcoded '> 0': several harness fields (retries, both reserve percents) allow 0.
    const min = input.min === '' ? -Infinity : Number(input.min);
    const max = input.max === '' ? Infinity : Number(input.max);
    if (Number.isFinite(value) && value >= min && value <= max) {
      post({ type: 'setHarnessNumber', key: input.dataset.harnessNumber, value });
    }
  });
  document.addEventListener('click', (ev) => {
    const button = ev.target.closest('[data-min-risk]');
    if (button) post({ type: 'setHarnessMinRisk', value: button.dataset.minRisk });
  });
  document.addEventListener('click', (ev) => {
    const button = ev.target.closest('[data-edit-layer]');
    if (button) post({ type: 'setEditingLayer', layer: button.dataset.editLayer });
  });
  document.addEventListener('click', (ev) => {
    const button = ev.target.closest('[data-profile]');
    if (button) post({ type: 'setProfile', profile: button.dataset.profile });
  });
  document.addEventListener('click', (ev) => {
    const button = ev.target.closest('[data-reset-key]');
    if (button) post({ type: 'resetProfiledSetting', key: button.dataset.resetKey });
  });
  // The All settings rows drawn from the table: one delegated handler per control kind, each posting the
  // same typed message. The host checks the key and the value against the table before it writes.
  document.addEventListener('click', (ev) => {
    const toggle = ev.target.closest('[data-setting-toggle]');
    if (toggle) post({ type: 'setSetting', key: toggle.dataset.settingToggle, value: toggle.dataset.enabled !== 'true' });
  });
  document.addEventListener('click', (ev) => {
    const option = ev.target.closest('[data-setting-option]');
    if (option) post({ type: 'setSetting', key: option.dataset.settingOption, value: option.dataset.value });
  });
  document.addEventListener('click', (ev) => {
    const button = ev.target.closest('[data-setting-reset]');
    if (button) post({ type: 'resetSetting', key: button.dataset.settingReset });
  });
  document.addEventListener('change', (ev) => {
    const input = ev.target.closest('[data-setting-number]');
    if (!input) return;
    const value = Number(input.value);
    const min = input.min === '' ? -Infinity : Number(input.min);
    const max = input.max === '' ? Infinity : Number(input.max);
    if (input.value !== '' && Number.isFinite(value) && value >= min && value <= max) {
      post({ type: 'setSetting', key: input.dataset.settingNumber, value });
    }
  });
  document.addEventListener('change', (ev) => {
    const input = ev.target.closest('[data-setting-text]');
    if (input) post({ type: 'setSetting', key: input.dataset.settingText, value: input.value.trim() });
  });
  // The filter box above All settings: hides the rows whose name does not contain what is typed. It
  // lives outside every patched region, and a region patch brings back unfiltered rows, so the
  // observer applies it again after every patch. It only toggles a class (an attribute change, which
  // the observer does not watch), so it cannot loop.
  const applySettingsFilter = () => {
    const box = document.getElementById('settings-search');
    if (!box) return;
    const query = box.value.trim().toLowerCase();
    for (const row of document.querySelectorAll('#all-settings [data-setting-row]')) {
      const named = row.querySelector('.notification-name, .cadence-label');
      const label = (row.dataset.settingLabel || (named ? named.textContent : row.textContent) || '').toLowerCase();
      row.classList.toggle('filtered-out', query !== '' && !label.includes(query));
    }
    for (const group of document.querySelectorAll('#all-settings .settings-group')) {
      const shown = Array.from(group.querySelectorAll('[data-setting-row]')).some((row) => !row.classList.contains('filtered-out'));
      group.classList.toggle('filtered-out', query !== '' && !shown);
    }
  };
  // This script is in the shell for every screen, so the observer is not started with it: it starts
  // when something is first typed in the filter box, and watches only the All settings section (a
  // route change replaces that element, and the next typing watches the new one).
  let filterObserver = null;
  let filterWatched = null;
  const watchSettingsFilter = () => {
    const section = document.getElementById('all-settings');
    if (!section || section === filterWatched) return;
    if (filterObserver) filterObserver.disconnect();
    filterWatched = section;
    filterObserver = filterObserver || new MutationObserver(() => {
      const box = document.getElementById('settings-search');
      if (box && box.value.trim() !== '') applySettingsFilter();
    });
    filterObserver.observe(section, { childList: true, subtree: true });
  };
  document.addEventListener('input', (ev) => {
    if (!ev.target.closest('#settings-search')) return;
    watchSettingsFilter();
    applySettingsFilter();
  });
  on('open-json', 'openSettingsJson');
  on('add-location', 'addAgentLocation');
  on('clear-cache', 'clearCache');
  document.addEventListener('click', (ev) => {
    const button = ev.target.closest('[data-remove-location]');
    if (button) post({ type: 'removeAgentLocation', label: button.dataset.removeLocation });
  });
`;

/** This screen's contribution to the resident shell (design D7, task 8.3). */
export const SETTINGS_ROUTE: RouteAssets = { className: 'route-settings', css: CSS, script: SCRIPT };

export function renderSettingsHtml(state: SettingsViewState, nonce: string): string {
  const regions = renderSettingsRegions(state);
  const regionDiv = (id: SettingsRegionId): string => `<div id="${id}">${regions[id]}</div>`;
  // The details element and the filter box are page shell, not regions: a patch replaces only the
  // region containers inside, so whether the section is open and what was typed in the filter survive it.
  const groups = SETTING_GROUPS.map((group) => `<div class="settings-group" data-group="${group.id}">
      <h2 class="group-title">${escapeHtml(group.title)}<span class="group-count">${rowsInGroup(group.id).length}</span></h2>${group.note ? `<span class="subnote">${escapeHtml(group.note)}</span>` : ''}
      ${GROUP_REGIONS[group.id].map(regionDiv).join('\n      ')}
    </div>`).join('\n    ');
  const beforeAll = SETTINGS_REGION_IDS.slice(0, SETTINGS_REGION_IDS.indexOf('set-profile') + 1);
  const afterAll = SETTINGS_REGION_IDS.slice(SETTINGS_REGION_IDS.indexOf('set-privacy'));
  const body = `<main class="wrap">
    <h1>Settings</h1>
    ${beforeAll.map(regionDiv).join('\n    ')}
    <details id="all-settings" class="all-settings">
      <summary>All settings (${SETTING_ROWS.length})</summary>
      <div class="all-settings-body">
        <input class="input" id="settings-search" type="search" placeholder="Filter settings by name" aria-label="Filter settings by name" autocomplete="off">
        ${groups}
      </div>
    </details>
    ${afterAll.map(regionDiv).join('\n    ')}
  </main>`;
  return renderPage({ title: 'Verdict: Settings', nonce, css: CSS, body, script: SCRIPT, breadcrumb: { current: 'Settings' }, routeClass: SETTINGS_ROUTE.className });
}
