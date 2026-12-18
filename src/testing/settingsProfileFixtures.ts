/**
 * The two pieces of `SettingsViewState` the Review profile region and the settings.json preview add (C74):
 * a screen state with no profile chosen, no single change and no repository, for tests that build a
 * whole state by hand and are about something else.
 */
import {
  PROFILED_SETTING_KEYS,
  profileScreenView,
  type KeyLayerMap,
  type KeyLayerValues,
  type ProfiledSettingKey,
} from '../domain/settingsProfiles';
import type { AllSettingsState, PreviewState, ProfileRegionState } from '../ui/settingsHtml';

export function plainProfileState(): { profile: ProfileRegionState; preview: PreviewState; allSettings: AllSettingsState } {
  const keys = {} as Record<ProfiledSettingKey, KeyLayerValues>;
  for (const key of PROFILED_SETTING_KEYS) keys[key] = { builtIn: undefined, global: undefined, workspace: undefined };
  const view = profileScreenView({ youProfile: undefined, keys: keys as KeyLayerMap, repositories: new Map() }, { kind: 'you' });
  // No facts: every All settings row shows its declared default, from built-in.
  return { profile: { view, repositories: [] }, preview: { values: {}, of: 'you' }, allSettings: { rows: {} } };
}
