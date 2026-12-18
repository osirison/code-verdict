import * as crypto from 'node:crypto';
import * as vscode from 'vscode';
import { connectionForPod } from '../app/connections';
import type { PodStore } from '../app/pods';
import { readToken, type SecretStore } from '../app/storage';
import { COMMANDS } from '../commands';
import { NOTIFICATION_EVENTS } from '../domain/notifications';
import { discoverAgents } from '../app/agentDefinitions';
import { agentSearchRoots } from './agentLocations';
import {
  ALL_SETTINGS_REGION_IDS,
  formatConnectionStatus,
  formatProfiledValue,
  profiledKeyLabel,
  regionOfSetting,
  renderSettingsHtml,
  renderSettingsRegions,
  SETTINGS_REGION_IDS,
  type AgentLocationView,
  type RowFacts,
  type SettingsMessage,
  type SettingsRegionId,
  type SettingsViewState,
} from './settingsHtml';
import { genericRow, genericRows, isAcceptableRowValue } from './allSettings';
import { AppSurface, type AppRoute } from './appSurface';
import { getProvider } from '../platform/registry';
import { cap } from './vocab';
import {
  readContextBudgets,
  readContextSourceDefaults,
  readContextUsageEnabled,
} from './contextOptions';
import { isRiskLevel } from '../domain/harnessCoverage';
import {
  harnessPolicyToSettingValues,
  HARNESS_POLICY_SETTINGS,
  readHarnessPolicy,
  readRequireInspectionMinRisk,
} from './harnessPolicyOptions';
import { readNotificationPrefs } from './notifier';
import {
  PROFILED_SETTING_KEYS,
  PROFILE_LABELS,
  conflictingChanges,
  editRepositories,
  isProfileName,
  isProfiledSettingKey,
  isUsableProfiledValue,
  profileScreenView,
  profiledSettingInForce,
  profileValues,
  rawRepositoryName,
  type EditedLayer,
  type ProfileName,
  type ProfileScreenInput,
  type ProfiledSettingKey,
} from '../domain/settingsProfiles';
import type { Pod } from '../domain/types';
import {
  readOwnAgentLocations,
  readPreview,
  readProfileInput,
  readRawRepositories,
  repositoryOptions,
  resolveEditedLayer,
} from './profileSettings';
import type { ObjectCache } from '../localgit/objectAcquisition';
import { stageText } from './vocab';
import { CLEAR_FAILED_TEXT, CLEARING_TEXT, clearCacheAfterConfirm } from './cacheClear';

const CONTEXT_BUDGET_KEYS = {
  sectionBudget: 'context.sectionBudget',
  totalBudget: 'context.totalBudget',
  maxLinkedItems: 'context.maxLinkedItems',
} as const;

const CONTEXT_TOGGLE_KEYS = {
  includeTitle: 'context.includeTitle',
  includeDescription: 'context.includeDescription',
  includeLinkedItems: 'context.includeLinkedItems',
  usageEnabled: 'contextUsage.enabled',
} as const;

/** Every harness numeric setting's key — `settings.ts`'s own membership check before writing a `setHarnessNumber` message, so a malformed message cannot write to an arbitrary config path. */
const HARNESS_NUMBER_SETTING_KEYS = new Set(HARNESS_POLICY_SETTINGS.map((mapping) => mapping.settingKey));

/**
 * A change to a profiled key, a profile or a repository's entry changes what the Review profile region, the
 * Review depth region (which shows the value in force) and the preview each show. The scope switch has
 * its own row, so it, and a profile switch (which may change it), repaint that row too.
 */
function profileRepaint(key?: ProfiledSettingKey): SettingsRegionId[] {
  const rows: SettingsRegionId[] = key === undefined || key === 'scopeInvestigationToChangedFiles' ? ['set-rows-review'] : [];
  return ['set-profile', 'set-harness', ...rows, 'set-json'];
}

/** The profiled keys that are numbers, which the Review depth controls and the harness view share. */
const PROFILED_NUMBER_KEYS = PROFILED_SETTING_KEYS.filter(
  (key): key is Exclude<ProfiledSettingKey, 'requireInspectionMinRisk' | 'scopeInvestigationToChangedFiles'> =>
    key !== 'requireInspectionMinRisk' && key !== 'scopeInvestigationToChangedFiles',
);

/** The value the edited layer has set for a key, as typed: the workspace one in force for You, else the user's, or the repository's. */
function ownValue(input: ProfileScreenInput, layer: EditedLayer, key: ProfiledSettingKey): unknown {
  if (layer.kind === 'repository') return input.repositories.get(layer.key)?.values[key];
  const { workspace, global } = input.keys[key];
  return workspace !== undefined ? workspace : global;
}

function profileValueOf(profile: ProfileName, key: ProfiledSettingKey): unknown {
  return profileValues(profile)[key];
}

export interface SettingsPanelDeps {
  podStore: PodStore;
  secrets: SecretStore;
  /** Lazy, like the shared cache itself: it is built on first use, and Settings must not be the thing that builds it. */
  objectCache: () => ObjectCache;
}

export class SettingsPanel {
  private static current: SettingsPanel | undefined;

  static async show(deps: SettingsPanelDeps): Promise<void> {
    if (SettingsPanel.current) {
      AppSurface.reveal();
      await SettingsPanel.current.testLiveState();
      return;
    }
    const route = AppSurface.show('settings', 'Verdict: Settings', () => void vscode.commands.executeCommand(COMMANDS.openDashboard));
    SettingsPanel.current = new SettingsPanel(route, deps);
    await SettingsPanel.current.testLiveState();
  }

  private disposed = false;

  // Held state for the two live checks (connection test, agent-location
  // filesystem scan) — refreshed only on open and on an explicit re-test
  // (task 3.1), never as a side effect of an unrelated message. Every other
  // message case patches its own region from config plus these held fields,
  // so a settings toggle never re-tests the connection or re-scans the
  // filesystem.
  private connectionStatus = 'not connected';
  private connected = false;
  private hasToken = false;
  private agentLocations: AgentLocationView[] = [];
  /** True while a folder scan runs; the Agents section names it (C68). */
  private agentsScanning = false;
  /** Why the last folder scan failed, shown in the Agents region in place of a stale list. */
  private agentsScanError: string | undefined;
  /** Who the Review profile region edits: `'you'`, or a repository's key. Held here, never stored. */
  private editing = 'you';
  /**
   * Every read-modify-write of `codeVerdict.repositories` runs through this chain, one after another:
   * each reads the map inside its own turn, so two quick edits cannot both start from the same map and
   * the second overwrite the first. A task that fails never breaks the chain for the next one.
   */
  private repositoriesWrites: Promise<unknown> = Promise.resolve();

  // The Local cache region's own state. `clearRunning` is the guard (it is set
  // from the click, so a second click while the confirm is open is ignored too);
  // `cacheBusy` is only what the page shows, and turns on once the work starts.
  private clearRunning = false;
  private cacheBusy = false;
  private cacheLine: string | undefined;

  private constructor(
    private readonly route: AppRoute,
    private readonly deps: SettingsPanelDeps,
  ) {
    route.onLeave(() => {
      this.disposed = true;
      if (SettingsPanel.current === this) SettingsPanel.current = undefined;
    });
    // The document reloaded underneath this route (issue #39 follow-up) —
    // repaint from the fields already held rather than re-testing the
    // connection or re-scanning agent locations a second time.
    route.onReload(() => this.paint(SETTINGS_REGION_IDS));
    route.onMessage((message) => this.onMessage(message as SettingsMessage));
  }

  /**
   * Runs the two live checks — `testConnection()` and the agent-location
   * scan — and repaints. This is the *only* path that performs either: it is
   * called from `show()` (on open) and from the `testConnection` message
   * (the explicit re-test control). No other message case reaches it.
   */
  private async testLiveState(): Promise<void> {
    const pod = this.deps.podStore.activePod;
    if (!pod || this.disposed) return;
    // Paint before the first await (C68): the secret read, the connection test
    // and the folder scan used to leave the previous screen up, or this one
    // blank, for the whole wait. The status line names what it waits for.
    this.connected = false;
    this.connectionStatus = stageText('checkingConnection');
    this.agentsScanning = true;
    this.agentsScanError = undefined;
    this.paint(SETTINGS_REGION_IDS);
    // Side by side (C75 item 7): the two checks do not depend on each other, so neither waits for
    // the other, and each paints its own region the moment it is done. Each has its own catch, so one
    // failing or hanging never takes the other's result away. The click ends when both have.
    let connectionRunning = true;
    let scanRunning = true;
    const checkConnection = async (): Promise<void> => {
      try {
        // Read once, and handed on: the connection would otherwise read it a second time.
        const token = await readToken(this.deps.secrets, pod.providerId, pod.instanceUrl);
        if (this.disposed) return;
        this.hasToken = token !== undefined;
        const status = await (await connectionForPod(pod, this.deps.secrets, { token })).testConnection();
        this.connected = status.ok;
        this.connectionStatus = status.ok
          ? formatConnectionStatus(status, pod.username)
          : status.error?.message ?? 'connection failed';
      } catch (error) {
        // Shown where the person is looking, not thrown into the void.
        this.connected = false;
        this.connectionStatus = error instanceof Error ? error.message : String(error);
      } finally {
        connectionRunning = false;
      }
      if (this.disposed) return;
      // The connection line is done; if the scan is what is left, the status line says so.
      if (scanRunning) this.route.stage(stageText('scanningAgentFolders'));
      this.paint(['set-connection']);
    };
    const scanFolders = async (): Promise<void> => {
      try {
        this.agentLocations = await this.agentLocationViews();
      } catch (error) {
        this.agentsScanError = error instanceof Error ? error.message : String(error);
      } finally {
        scanRunning = false;
        this.agentsScanning = false;
      }
      if (this.disposed) return;
      if (connectionRunning) this.route.stage(stageText('checkingConnection'));
      // A patch only: before the page is ready a paint assigns a whole document, which loses the open
      // sections and the filter text, and the paint at the end of this method carries the scan anyway.
      this.paint(['set-agents'], { patchOnly: true });
    };
    await Promise.all([checkConnection(), scanFolders()]);
    if (this.disposed) return;
    // Every region, not just connection/agents: `show()` reaches this method
    // on an already-open panel too (e.g. the reviewer edited settings.json
    // via "Open in editor" and reran the command), and that path is the only
    // one left that still needs to pick up a config change made outside this
    // page — every message case below patches its own region as it happens.
    this.paint(SETTINGS_REGION_IDS);
  }

  /**
   * One row per searched directory, built by running the real discovery — a
   * count derived any other way would report on a search that never happened.
   * `discoverAgents` reports a skip for a configured root it cannot read and
   * stays silent about a missing `.github/agents`, which is the same
   * distinction these rows draw.
   */
  private async agentLocationViews(): Promise<AgentLocationView[]> {
    const roots = agentSearchRoots();
    return Promise.all(roots.map(async (root) => {
      const { agents, skipped } = await discoverAgents([root]);
      const unreadable = skipped.some((skip) => skip.reason === 'the location could not be read');
      return {
        label: root.label,
        configured: root.source === 'location',
        status: unreadable ? ('unreadable' as const) : ('ok' as const),
        agentCount: agents.length,
      };
    }));
  }

  /** The scan after a folder was added or removed: the Agents section says it is scanning until the result is in. */
  private async rescanAgentLocations(): Promise<void> {
    this.agentsScanning = true;
    this.agentsScanError = undefined;
    this.paint(['set-agents']);
    try {
      this.agentLocations = await this.agentLocationViews();
    } catch (error) {
      this.agentsScanError = error instanceof Error ? error.message : String(error);
    } finally {
      this.agentsScanning = false;
    }
    this.paint(['set-agents']);
  }

  /** The layer the Review profile region edits, validated against what the pod and the settings offer right now. */
  private layerContext(): { pod: Pod; input: ProfileScreenInput; layer: EditedLayer } | undefined {
    const pod = this.deps.podStore.activePod;
    if (!pod) return undefined;
    const input = readProfileInput();
    return { pod, input, layer: resolveEditedLayer(this.editing, pod, input) };
  }

  /**
   * What each generic All settings row shows: the value in force and who set it. A profiled key follows the
   * chain at the layer being edited; any other is the folder's value, else yours, else the declared default
   * (it is not a repository setting, so the layer never changes it). A value that is not one the control
   * accepts is shown as the default and is still Reset-able, so a hand-typed bad value can be cleared.
   */
  private allSettingRows(input: ProfileScreenInput, layer: EditedLayer): Record<string, RowFacts> {
    const config = vscode.workspace.getConfiguration('codeVerdict');
    const rows: Record<string, RowFacts> = {};
    for (const row of genericRows()) {
      const profiledKey = row.key.startsWith('harness.') ? row.key.slice('harness.'.length) : undefined;
      if (profiledKey !== undefined && isProfiledSettingKey(profiledKey)) {
        rows[row.key] = profiledSettingInForce(input, layer, profiledKey);
        continue;
      }
      const inspected = config.inspect<unknown>(row.key);
      const own = inspected?.workspaceValue !== undefined ? inspected.workspaceValue : inspected?.globalValue;
      const from = inspected?.workspaceValue !== undefined ? ('workspace' as const) : ('you' as const);
      rows[row.key] = isAcceptableRowValue(row, own)
        ? { value: own, from: { kind: from }, resettable: true }
        : {
          value: isAcceptableRowValue(row, inspected?.defaultValue) ? inspected?.defaultValue : row.default,
          from: { kind: 'builtIn' },
          resettable: own !== undefined,
        };
    }
    return rows;
  }

  private buildState(pod: Pod): SettingsViewState {
    const vocabulary = getProvider(pod.providerId).vocabulary;
    const profileInput = readProfileInput();
    const layer = resolveEditedLayer(this.editing, pod, profileInput);
    const contextBudgets = readContextBudgets();
    const contextSources = readContextSourceDefaults();
    // The notifier's own reader, not a second read of the same three keys:
    // this panel shows what is in force, and `normalizeNotificationPrefs`
    // is what decides that. Reading the keys here as well is how a panel
    // comes to render a mode or a cadence the notifier is not using.
    const prefs = readNotificationPrefs();
    const harness: SettingsViewState['harness'] = {
      ...harnessPolicyToSettingValues(readHarnessPolicy()),
      requireInspectionMinRisk: readRequireInspectionMinRisk(),
    };
    // Editing one repository: the Review depth controls show what that repository gets, not what You get.
    if (layer.kind === 'repository') {
      for (const key of PROFILED_NUMBER_KEYS) {
        const value = profiledSettingInForce(profileInput, layer, key).value;
        if (typeof value === 'number') harness[key] = value;
      }
      const risk = profiledSettingInForce(profileInput, layer, 'requireInspectionMinRisk').value;
      if (isRiskLevel(risk)) harness.requireInspectionMinRisk = risk;
    }
    return {
      vocabulary,
      instanceUrl: pod.instanceUrl,
      connectionStatus: this.connectionStatus,
      connected: this.connected,
      hasToken: this.hasToken,
      quietMode: prefs.quietMode,
      digestCadence: prefs.digestCadence,
      context: {
        ...contextBudgets,
        ...contextSources,
        usageEnabled: readContextUsageEnabled(),
      },
      harness,
      profile: { view: profileScreenView(profileInput, layer), repositories: repositoryOptions(pod) },
      allSettings: { rows: this.allSettingRows(profileInput, layer) },
      preview: { values: readPreview(layer), of: layer.kind === 'you' ? 'you' : 'repository' },
      agentLocations: this.agentLocations,
      agentsScanning: this.agentsScanning,
      ...(this.agentsScanError !== undefined ? { agentsScanError: this.agentsScanError } : {}),
      cache: this.cacheLine === undefined ? { busy: this.cacheBusy } : { busy: this.cacheBusy, line: this.cacheLine },
      notifications: NOTIFICATION_EVENTS.map((event) => ({
        key: event.key,
        // The static table stays neutral ("CI run"); the settings list can name
        // the active pod's platform, so it does.
        // Capitalized: it opens the label, and every other row is sentence-cased.
        label: event.label.replace(/\bCI run\b/, cap(vocabulary.ciNoun)),
        hint: event.hint.replace(/\bCI run\b/, vocabulary.ciNoun),
        mode: prefs.modes[event.key] ?? event.defaultMode,
      })),
    };
  }

  /**
   * Patches the named regions from held/config state, falling back to a full
   * `setHtml` only when the page has not yet signalled ready (first paint,
   * or just after a reload) — exactly the `dashboard.ts`/`postedReviews.ts`
   * shape. Never re-runs either live check; callers that need a fresh check
   * go through `testLiveState()` first.
   */
  private paint(regionIds: readonly SettingsRegionId[], options: { patchOnly?: boolean } = {}): void {
    if (this.disposed) return;
    const pod = this.deps.podStore.activePod;
    if (!pod) return;
    const state = this.buildState(pod);
    const all = renderSettingsRegions(state);
    const regions: Record<string, string> = {};
    for (const id of regionIds) regions[id] = all[id];
    if (!this.route.postRegions(regions) && options.patchOnly !== true) {
      this.route.setHtml(renderSettingsHtml(state, crypto.randomBytes(16).toString('hex')));
    }
  }

  private async onMessage(message: SettingsMessage): Promise<void> {
    const config = vscode.workspace.getConfiguration('codeVerdict');
    switch (message.type) {
      case 'addAgentLocation': {
        if (this.editedRepository() !== undefined) return;
        const picked = await vscode.window.showOpenDialog({
          canSelectFiles: false,
          canSelectFolders: true,
          canSelectMany: false,
          openLabel: 'Search this folder for agents',
        });
        const folder = picked?.[0];
        if (!folder) return;
        // The user's own list, never the merged one: `get()` would fold a workspace's entries in, and
        // writing that back to user settings would copy them there for good.
        const current = readOwnAgentLocations();
        if (current.includes(folder.fsPath)) return;
        await config.update('agentLocations', [...current, folder.fsPath], vscode.ConfigurationTarget.Global);
        // This case is what the scan is *about* — re-run it and patch only
        // the agents region, never the connection (task 3.1/3.3).
        await this.rescanAgentLocations();
        return;
      }
      case 'removeAgentLocation': {
        if (this.editedRepository() !== undefined) return;
        const current = readOwnAgentLocations();
        const remaining = current.filter((entry) => entry.trim() !== message.label);
        // Nothing to take out of the user's own list (the entry may come from a workspace): no write.
        if (remaining.length !== current.length) {
          await config.update('agentLocations', remaining, vscode.ConfigurationTarget.Global);
        }
        await this.rescanAgentLocations();
        return;
      }
      case 'rotateToken': {
        await vscode.commands.executeCommand(COMMANDS.signIn);
        // signIn usually navigates away (onboarding, or straight to the
        // dashboard on the debug bypass), which leaves this route and sets
        // `disposed` — the checks below are for the case it does not (the
        // platform picker was cancelled and control returned here).
        if (this.disposed) return;
        const pod = this.deps.podStore.activePod;
        if (pod) {
          // A cheap local read, not `testConnection()` — 3.1 reserves the
          // live connection check for open and the explicit re-test control.
          this.hasToken = (await readToken(this.deps.secrets, pod.providerId, pod.instanceUrl)) !== undefined;
        }
        this.paint(['set-connection']);
        return;
      }
      case 'testConnection':
        await this.testLiveState();
        return;
      case 'setNotification':
        // These and the context handlers are You's: nothing is written while a repository is edited.
        if (this.editedRepository() !== undefined) return;
        await config.update(`notifications.events.${message.key}`, message.mode, vscode.ConfigurationTarget.Global);
        this.paint(['set-notifications', 'set-json']);
        return;
      case 'setQuietMode':
        if (this.editedRepository() !== undefined) return;
        await config.update('notifications.quietMode', message.value, vscode.ConfigurationTarget.Global);
        this.paint(['set-notifications', 'set-json']);
        return;
      case 'setDigestCadence':
        if (this.editedRepository() !== undefined) return;
        await config.update('notifications.digestCadence', message.value, vscode.ConfigurationTarget.Global);
        this.paint(['set-notifications', 'set-json']);
        return;
      case 'setContextBudget': {
        const key = CONTEXT_BUDGET_KEYS[message.key];
        if (!key || !Number.isInteger(message.value) || message.value <= 0) return;
        if (this.editedRepository() !== undefined) return;
        await config.update(key, message.value, vscode.ConfigurationTarget.Global);
        this.paint(['set-context', 'set-json']);
        return;
      }
      case 'setContextToggle': {
        const key = CONTEXT_TOGGLE_KEYS[message.key];
        if (!key || typeof message.value !== 'boolean') return;
        if (this.editedRepository() !== undefined) return;
        await config.update(key, message.value, vscode.ConfigurationTarget.Global);
        this.paint(['set-context', 'set-json']);
        return;
      }
      case 'setHarnessNumber': {
        // The client's own `min`/`max` (set per field in `harnessRegion`, task 17.2) already
        // gate what gets posted; this is only the same courtesy `setContextBudget` above pays —
        // a malformed message cannot write to a config path outside the known harness settings.
        // `normalizeHarnessPolicy` (`../domain/harnessPolicy.ts`) is the actual safety net,
        // applied wherever `readHarnessPolicy` is read, regardless of what lands in settings.json.
        if (!HARNESS_NUMBER_SETTING_KEYS.has(message.key) || !Number.isFinite(message.value)) return;
        const profiled = isProfiledSettingKey(message.key);
        if (this.editedRepository() !== undefined) {
          // A repository holds only the seven profiled keys; any other number is You's.
          if (!profiled || !(await this.writeRepositoryValue(message.key, message.value))) return;
        } else {
          await config.update(`harness.${message.key}`, message.value, vscode.ConfigurationTarget.Global);
        }
        // A profiled number also changes the Review profile region; any other repaints its own group
        // (the reserve pair's warning, for one, follows an edit of either percent).
        this.paint(profiled ? profileRepaint(message.key as ProfiledSettingKey) : [regionOfSetting(`harness.${message.key}`, 'set-harness'), 'set-json']);
        return;
      }
      case 'setHarnessMinRisk': {
        if (!isRiskLevel(message.value)) return;
        if (this.editedRepository() !== undefined) {
          if (!(await this.writeRepositoryValue('requireInspectionMinRisk', message.value))) return;
        } else {
          await config.update('harness.requireInspectionMinRisk', message.value, vscode.ConfigurationTarget.Global);
        }
        this.paint(profileRepaint('requireInspectionMinRisk'));
        return;
      }
      case 'setSetting':
        await this.setSetting(config, message.key, message.value);
        return;
      case 'resetSetting':
        await this.resetSetting(config, message.key);
        return;
      case 'setEditingLayer': {
        // Choosing who to edit writes nothing. A layer that is not You or one this pod or the
        // settings know of falls back to You, so a forged message cannot point the writes elsewhere.
        const context = this.layerContext();
        if (!context || typeof message.layer !== 'string') return;
        const layer = resolveEditedLayer(message.layer, context.pod, context.input);
        this.editing = layer.kind === 'you' ? 'you' : layer.key;
        // Every row of All settings follows the layer: which controls are live, and the value in force.
        this.paint(['set-profile', 'set-json', ...ALL_SETTINGS_REGION_IDS]);
        return;
      }
      case 'setProfile':
        await this.setProfile(config, message.profile);
        return;
      case 'resetProfiledSetting':
        await this.resetProfiledSetting(config, message.key);
        return;
      case 'openSettingsJson':
        await vscode.commands.executeCommand('workbench.action.openSettingsJson');
        return;
      case 'clearCache':
        // Nothing on the message is read: the confirm below decides.
        await this.clearCache();
        return;
    }
  }

  /**
   * Sets the profile of the layer being edited. A switch that would give a different value to a
   * setting the layer has a single change for asks first, in a host modal: "Keep my changes" sets the
   * profile only, "Use <Profile>'s values" also removes those single changes at that layer, and
   * dismissing the modal changes nothing at all. `profile` comes off a webview message, so it is
   * checked here: a profile name, or `'none'` for a repository.
   */
  private async setProfile(config: vscode.WorkspaceConfiguration, profile: unknown): Promise<void> {
    const context = this.layerContext();
    if (!context) return;
    const { layer, input } = context;
    if (profile === 'none') {
      if (layer.kind !== 'repository') return;
    } else if (!isProfileName(profile)) {
      return;
    }
    let dropKeys: ProfiledSettingKey[] = [];
    if (profile !== 'none') {
      const conflicts = conflictingChanges(input, layer, profile as ProfileName);
      if (conflicts.length > 0) {
        const label = PROFILE_LABELS[profile as ProfileName];
        const keep = 'Keep my changes';
        const use = `Use ${label}'s values`;
        const lines = conflicts.map((key) => `${profiledKeyLabel(key)}: yours ${formatProfiledValue(key, ownValue(input, layer, key))}, ${label} ${formatProfiledValue(key, profileValueOf(profile as ProfileName, key))}`);
        // "Use" also clears these keys from the open folder's own settings file, which the list above does not show.
        const inFolder = layer.kind === 'you'
          ? conflicts.filter((key) => config.inspect<unknown>(`harness.${key}`)?.workspaceValue !== undefined).length
          : 0;
        if (inFolder > 0) lines.push('', `This also removes ${inFolder} value${inFolder === 1 ? '' : 's'} set in this folder's settings file.`);
        const detail = lines.join('\n');
        const choice = await vscode.window.showWarningMessage(
          `${label} sets ${conflicts.length} setting${conflicts.length === 1 ? '' : 's'} you changed`,
          { modal: true, detail },
          keep,
          use,
        );
        // Dismissed: nothing was written and nothing is repainted.
        if (choice === undefined) return;
        if (choice === use) dropKeys = conflicts;
      }
    }
    if (layer.kind === 'you') {
      await config.update('profile', profile, vscode.ConfigurationTarget.Global);
      // Read again after the modal: only what is set now is removed, from the scope that holds it.
      for (const key of dropKeys) await this.removeOwnValue(config, key);
    } else {
      const repository = layer.key;
      await this.writeRepositories((raw) => editRepositories(raw, repository, { profile: profile as ProfileName | 'none', dropKeys }));
    }
    this.paint(profileRepaint());
  }

  /** The repository the Review profile region is editing, or `undefined` when it is editing You (or has no pod). */
  private editedRepository(): string | undefined {
    const layer = this.layerContext()?.layer;
    return layer?.kind === 'repository' ? layer.key : undefined;
  }

  /**
   * Sets one profiled key in the edited repository's entry, through the same helper Reset and the profile
   * switch use. Returns whether anything was written: a key that is not profiled, or a value the profile
   * chain would not accept, is refused.
   */
  private async writeRepositoryValue(key: string, value: unknown): Promise<boolean> {
    const repository = this.editedRepository();
    if (repository === undefined || !isProfiledSettingKey(key)) return false;
    if (!isUsableProfiledValue(key, value)) {
      // The field keeps what was typed: put the value in force back, and end the click with the reason.
      this.paint([...profileRepaint(key), regionOfSetting(`harness.${key}`, 'set-rows')]);
      throw new Error('That value is not accepted here, so the setting keeps its current value.');
    }
    await this.writeRepositories((raw) => editRepositories(raw, repository, { setValues: { [key]: value } }));
    return true;
  }

  /**
   * One read-modify-write of `codeVerdict.repositories`, queued behind every earlier one. `change` gets the
   * raw map as it is when this turn starts, never one read before waiting, and returns what to write
   * (`undefined` writes nothing). Resolves to whether a write was made; a failure reaches the caller but
   * leaves the chain usable.
   */
  private writeRepositories(change: (raw: unknown) => unknown, skip?: (raw: unknown) => boolean): Promise<boolean> {
    const turn = async (): Promise<boolean> => {
      const raw = readRawRepositories();
      if (skip?.(raw)) return false;
      await vscode.workspace.getConfiguration('codeVerdict').update('repositories', change(raw), vscode.ConfigurationTarget.Global);
      return true;
    };
    const result = this.repositoriesWrites.then(turn);
    this.repositoriesWrites = result.catch(() => undefined);
    return result;
  }

  /**
   * A row of All settings that has no control elsewhere. `key` and `value` come off a webview message, so both
   * are checked against the table first: a key the table does not edit, or a value outside its kind and
   * bounds, writes nothing. While a repository is edited only the profiled key (the scope switch) is written,
   * into that repository's entry; every other row is You's and is refused.
   */
  private async setSetting(config: vscode.WorkspaceConfiguration, key: unknown, value: unknown): Promise<void> {
    if (typeof key !== 'string') return;
    const row = genericRow(key);
    if (!row || !isAcceptableRowValue(row, value)) return;
    const profiledKey = key.startsWith('harness.') ? key.slice('harness.'.length) : undefined;
    const profiled = profiledKey !== undefined && isProfiledSettingKey(profiledKey);
    if (this.editedRepository() !== undefined) {
      if (!profiled || !(await this.writeRepositoryValue(profiledKey, value))) return;
    } else {
      await config.update(key, value, vscode.ConfigurationTarget.Global);
    }
    this.paint(profiled ? ['set-profile', regionOfSetting(key, 'set-rows'), 'set-json'] : [regionOfSetting(key, 'set-rows'), 'set-json']);
  }

  /** Reset for an All settings row: a profiled key goes through the Changed list's own Reset, any other is You's. */
  private async resetSetting(config: vscode.WorkspaceConfiguration, key: unknown): Promise<void> {
    if (typeof key !== 'string' || !genericRow(key)) return;
    if (key.startsWith('harness.') && isProfiledSettingKey(key.slice('harness.'.length))) {
      await this.resetProfiledSetting(config, key.slice('harness.'.length));
      return;
    }
    if (this.editedRepository() !== undefined) return;
    if (await this.removeAtYou(config, key)) this.paint([regionOfSetting(key, 'set-rows'), 'set-json']);
  }

  /** Removes the value You has for a setting: the folder's if one is set (it is the one in force), otherwise the user's. */
  private async removeAtYou(config: vscode.WorkspaceConfiguration, fullKey: string): Promise<boolean> {
    const inspected = config.inspect<unknown>(fullKey);
    if (inspected?.workspaceValue !== undefined) {
      await config.update(fullKey, undefined, vscode.ConfigurationTarget.Workspace);
    } else if (inspected?.globalValue !== undefined) {
      await config.update(fullKey, undefined, vscode.ConfigurationTarget.Global);
    } else {
      return false;
    }
    return true;
  }

  /** Removes the user's own value of one profiled key from every scope that holds one: Global, and the open folder's settings. */
  private async removeOwnValue(config: vscode.WorkspaceConfiguration, key: ProfiledSettingKey): Promise<void> {
    const inspected = config.inspect<unknown>(`harness.${key}`);
    if (inspected?.globalValue !== undefined) await config.update(`harness.${key}`, undefined, vscode.ConfigurationTarget.Global);
    if (inspected?.workspaceValue !== undefined) await config.update(`harness.${key}`, undefined, vscode.ConfigurationTarget.Workspace);
  }

  /**
   * Removes one single change at the layer being edited, and only there: for You, the workspace value
   * if one is set (it is the one in force, and the user's own value shows again after it), otherwise the
   * Global one; for a repository, the key inside its entry, dropping the entry when it becomes empty. The
   * scope is worked out from what is set now, never taken from the message.
   */
  private async resetProfiledSetting(config: vscode.WorkspaceConfiguration, key: unknown): Promise<void> {
    if (typeof key !== 'string' || !isProfiledSettingKey(key)) return;
    const context = this.layerContext();
    if (!context) return;
    if (context.layer.kind === 'you') {
      if (!(await this.removeAtYou(config, `harness.${key}`))) return;
    } else {
      const repository = context.layer.key;
      const wrote = await this.writeRepositories(
        (raw) => editRepositories(raw, repository, { dropKeys: [key] }),
        (raw) => {
          const name = rawRepositoryName(raw, repository);
          const entry = name === undefined ? undefined : (raw as Record<string, unknown>)[name];
          return typeof entry !== 'object' || entry === null || !(`harness.${key}` in entry);
        },
      );
      if (!wrote) return;
    }
    this.paint(profileRepaint(key));
  }

  /**
   * The message handler is fire-and-forget (`route.onMessage`), so an error
   * here would be unhandled and leave the button disabled: everything that can
   * throw is inside the try, and the flags are reset in `finally`. Only the
   * Local cache region is painted, at working and at done.
   */
  private async clearCache(): Promise<void> {
    if (this.clearRunning) return;
    this.clearRunning = true;
    let line: string | undefined;
    try {
      const result = await clearCacheAfterConfirm(
        () => this.deps.objectCache(),
        () => {
          this.cacheBusy = true;
          this.cacheLine = CLEARING_TEXT;
          this.paint(['set-storage']);
        },
      );
      if (result.confirmed) line = result.line;
    } catch {
      line = CLEAR_FAILED_TEXT;
    } finally {
      this.clearRunning = false;
      this.cacheBusy = false;
    }
    // Dismissed: nothing was painted and nothing changed.
    if (line === undefined) return;
    this.cacheLine = line;
    if (this.disposed) {
      // The page is gone; the result still has to reach the person.
      void vscode.window.showInformationMessage(line);
      return;
    }
    this.paint(['set-storage']);
  }
}
