## 1. Profiles and layers

- [x] 1.1 `src/domain/settingsProfiles.ts`: `PROFILE_TABLE` (Quick, Standard, Thorough for the seven keys), layer kinds, `resolveProfiledSetting` (nearest usable layer wins, unusable values passed over and reported), `mergeMostThorough` for a changeset, `repositoryKey` (`<host>/<path>`, lower case), `parseRepositories`. Standard equals the declared defaults; a test asserts it.
- [x] 1.2 `package.json`: `codeVerdict.profile` and `codeVerdict.repositories` (application scope, schema for entries); descriptions of the seven keys say a profile may set another value.
- [x] 1.3 Tests: the table and its ordering, the chain and nearest-wins, unusable values, most-thorough merge independent of member order, key matching ignoring case, malformed `repositories` entries.

## 2. Reading settings once per attempt

- [x] 2.1 `resolveAttemptSettings(scope, lookupPod, extraLayers)` returns policy, risk coverage rules and provenance from one configuration read; with no profile and no repository entry it takes the path that was there before.
- [x] 2.2 Trace: the layer for a profile or repository value, rejected values passed over, a "policy note" line naming the repository key looked up or that none could be. Unchanged without profiles.
- [x] 2.3 `harnessRuntime`: one settings call per attempt, on a fresh attempt and a resumed one; `extension.ts` wires it.
- [x] 2.4 Nothing is written to settings on upgrade or on read; test.
- [x] 2.5 Delete `readResolvedHarnessPolicy` and `readHarnessCoverageRules` (nothing outside tests called them); their tests read through `resolveAttemptSettings`.

## 3. Repository hold follows the time limit

- [x] 3.1 The lease record stores its own stale time, the larger of the cache policy's `leaseStaleMs` and the attempt's `maxElapsedMsPerAttempt`; `liveLeaseCount` honours it; a record without it uses the policy.
- [x] 3.2 The attempt's limit is threaded from the runtime through source selection to the acquisition request.
- [x] 3.3 Tests: a 60-minute attempt's lease is live at 45 minutes on the default policy and stale after 60; a refresh keeps the longer value; a default attempt's lease is stale after 30; an old record behaves as before.

## 4. Thorough at checkpoint size

- [x] 4.1 Tests at Thorough's limits: 16 MB of evidence held (many sources, some cited), 512 tool calls, 128 turns, 2000 activity events write a checkpoint under the 8 MB cap, compatible, within both activity bounds. Neither test failed, so Thorough's values are unchanged and the fixed caps are not raised.

## 5. Docs and script

- [x] 5.1 `scripts/settings-table.mjs` and `npm run settings:table`: regenerate the profile table and the bucket list between markers in `docs/SETTINGS.md`; `--check` exits non-zero on a difference.
- [x] 5.2 A test runs the check, and a second proves it fails on a hand-edited table.
- [x] 5.3 `docs/SETTINGS.md`: "Review profiles", the setting count, the maintainers' note on regenerating.

## 6. The Settings screen (C74 part 2)

- [x] 6.1 The Review profile region: the Editing switch (You or one repository), the three profiles with the one in force marked, the switch prompt, the Changed list with Reset at the layer being edited, and the true settings.json preview.
- [x] 6.2 Agent folders read and write only the user's own list; a workspace's folders are never copied into user settings.
- [x] 6.3 The first-run notice, shown once, remembered outside settings, writing no setting.
- [x] 6.4 Opening Settings runs the connection check and the folder scan side by side, with the token read once.
- [x] 6.5 All settings: one folded section with the twelve groups, every setting once, one row renderer for the settings with no control of their own, the filter box, and layer-aware rows (the seven profiled settings write a repository's entry; the rest apply to you only). A test ties the table and the existing controls to `package.json`.
- [x] 6.6 The reserve pair warning, over, at and under 100.
- [x] 6.7 `docs/SETTINGS.md` describes the screen; the OpenSpec requirements for all of the above are in `specs/settings-profiles/spec.md`.

## 7. Later changes (not in this one)

- [x] 7.1 Wire the three context budget settings (`context.sectionBudget`, `context.totalBudget`, `context.maxLinkedItems`) into the review, then into profiles. **Closed as decided (C74): the owner chose to keep them out of the run.** They stay as settings that do nothing, and the screens and docs say so; the size meter and the "shortened copy" hint now show what the run really sends and did. See `specs/review-context-controls/spec.md`.
- [ ] 7.2 Per-ticket settings, as extra layers above the repository layers (`resolveAttemptSettings` already accepts them).
- [ ] 7.3 Run `openspec validate add-settings-profiles` (not run when this change was written).
