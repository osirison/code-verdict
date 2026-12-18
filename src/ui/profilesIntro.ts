/**
 * The first-run notice for review profiles (C74).
 *
 * Profiles arrive on top of seven review limits some people already changed. Those changes keep
 * working exactly as before, as single changes layered over Standard, and this says so once. It is
 * shown only to someone who has any of the seven set (in user or workspace settings), because for
 * everyone else there is nothing to report.
 *
 * ## A stored marker, unlike the dead-settings sweep
 *
 * `settingsMigration.ts` inspects on every activation and needs no flag because it writes only where
 * something is present. This notice speaks, and a message that came back every start would be noise,
 * so it keeps `codeVerdict.profilesIntroduced` in `globalState`. The marker is set when the message is
 * shown (not when it is answered: a toast that is ignored never resolves) and also when there is
 * nothing to report, so a limit changed next month does not trigger a notice about a change that
 * happened after profiles. It writes no setting.
 */
import * as vscode from 'vscode';
import type { KeyValueStore } from '../app/storage';
import { PROFILED_SETTING_KEYS } from '../domain/settingsProfiles';

export const PROFILES_INTRODUCED_KEY = 'codeVerdict.profilesIntroduced';

const OPEN_SETTINGS = 'Open Settings';

const MESSAGE =
  'Review profiles are new: Quick, Standard and Thorough. The review limits you changed are kept as your own changes on top of Standard, so your reviews run as before.';

export interface ProfilesIntroSinks {
  /** Shows an information message with buttons and resolves to the one pressed, or `undefined`. */
  notify(message: string, ...actions: string[]): Thenable<string | undefined>;
  openSettings(): void;
}

/** Whether the user has any of the seven profiled keys set in their own or the open folder's settings. */
function hasProfiledChanges(): boolean {
  const config = vscode.workspace.getConfiguration('codeVerdict');
  return PROFILED_SETTING_KEYS.some((key) => {
    const inspected = config.inspect<unknown>(`harness.${key}`);
    return inspected?.globalValue !== undefined || inspected?.workspaceValue !== undefined;
  });
}

/**
 * Shows the notice if it is due. Never rejects: a settings read that fails leaves the marker unset so
 * the next activation tries again, and nothing here may be what stops the extension starting.
 */
export async function announceProfilesOnce(state: KeyValueStore, sinks: ProfilesIntroSinks): Promise<void> {
  try {
    if (state.get<boolean>(PROFILES_INTRODUCED_KEY) === true) return;
    const due = hasProfiledChanges();
    await state.update(PROFILES_INTRODUCED_KEY, true);
    if (!due) return;
    const choice = await sinks.notify(MESSAGE, OPEN_SETTINGS);
    if (choice === OPEN_SETTINGS) sinks.openSettings();
  } catch {
    // Housekeeping: a failure here costs the person one notice, not the extension its start.
  }
}
