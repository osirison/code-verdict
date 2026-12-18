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
  formatConnectionStatus,
  renderSettingsHtml,
  renderSettingsRegions,
  SETTINGS_REGION_IDS,
  type AgentLocationView,
  type SettingsMessage,
  type SettingsRegionId,
  type SettingsViewState,
} from './settingsHtml';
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
      this.paint(['set-agents']);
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

  private buildState(pod: { providerId: string; instanceUrl: string }): SettingsViewState {
    const vocabulary = getProvider(pod.providerId).vocabulary;
    const contextBudgets = readContextBudgets();
    const contextSources = readContextSourceDefaults();
    // The notifier's own reader, not a second read of the same three keys:
    // this panel shows what is in force, and `normalizeNotificationPrefs`
    // is what decides that. Reading the keys here as well is how a panel
    // comes to render a mode or a cadence the notifier is not using.
    const prefs = readNotificationPrefs();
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
      harness: {
        ...harnessPolicyToSettingValues(readHarnessPolicy()),
        requireInspectionMinRisk: readRequireInspectionMinRisk(),
      },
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
  private paint(regionIds: readonly SettingsRegionId[]): void {
    if (this.disposed) return;
    const pod = this.deps.podStore.activePod;
    if (!pod) return;
    const state = this.buildState(pod);
    const all = renderSettingsRegions(state);
    const regions: Record<string, string> = {};
    for (const id of regionIds) regions[id] = all[id];
    if (!this.route.postRegions(regions)) {
      this.route.setHtml(renderSettingsHtml(state, crypto.randomBytes(16).toString('hex')));
    }
  }

  private async onMessage(message: SettingsMessage): Promise<void> {
    const config = vscode.workspace.getConfiguration('codeVerdict');
    switch (message.type) {
      case 'addAgentLocation': {
        const picked = await vscode.window.showOpenDialog({
          canSelectFiles: false,
          canSelectFolders: true,
          canSelectMany: false,
          openLabel: 'Search this folder for agents',
        });
        const folder = picked?.[0];
        if (!folder) return;
        const current = config.get<string[]>('agentLocations') ?? [];
        if (current.includes(folder.fsPath)) return;
        await config.update('agentLocations', [...current, folder.fsPath], vscode.ConfigurationTarget.Global);
        // This case is what the scan is *about* — re-run it and patch only
        // the agents region, never the connection (task 3.1/3.3).
        await this.rescanAgentLocations();
        return;
      }
      case 'removeAgentLocation': {
        const current = config.get<string[]>('agentLocations') ?? [];
        await config.update(
          'agentLocations',
          current.filter((entry) => entry.trim() !== message.label),
          vscode.ConfigurationTarget.Global,
        );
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
        await config.update(`notifications.events.${message.key}`, message.mode, vscode.ConfigurationTarget.Global);
        this.paint(['set-notifications', 'set-json']);
        return;
      case 'setQuietMode':
        await config.update('notifications.quietMode', message.value, vscode.ConfigurationTarget.Global);
        this.paint(['set-notifications', 'set-json']);
        return;
      case 'setDigestCadence':
        await config.update('notifications.digestCadence', message.value, vscode.ConfigurationTarget.Global);
        this.paint(['set-notifications', 'set-json']);
        return;
      case 'setContextBudget': {
        const key = CONTEXT_BUDGET_KEYS[message.key];
        if (!key || !Number.isInteger(message.value) || message.value <= 0) return;
        await config.update(key, message.value, vscode.ConfigurationTarget.Global);
        this.paint(['set-context', 'set-json']);
        return;
      }
      case 'setContextToggle': {
        const key = CONTEXT_TOGGLE_KEYS[message.key];
        if (!key || typeof message.value !== 'boolean') return;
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
        await config.update(`harness.${message.key}`, message.value, vscode.ConfigurationTarget.Global);
        this.paint(['set-harness', 'set-json']);
        return;
      }
      case 'setHarnessMinRisk': {
        if (!isRiskLevel(message.value)) return;
        await config.update('harness.requireInspectionMinRisk', message.value, vscode.ConfigurationTarget.Global);
        this.paint(['set-harness', 'set-json']);
        return;
      }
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
