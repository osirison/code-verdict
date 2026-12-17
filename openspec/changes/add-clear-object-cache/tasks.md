## 1. Object cache

- [x] 1.1 Harden the shared entry scan: skip an entry folder that is a link or whose real path is not the cache folder's real path joined with its name, skip an entry whose `leases` exists and is not a real folder, count skipped digest-named folders as left alone.
- [x] 1.2 `evictEntry` returns `removed`, `locked`, `leased` or `failed`; `evictObjectCache` treats anything but `removed` as kept.
- [x] 1.3 `clearObjectCache(root, policy)`: refuse a linked cache folder (`rootIsLink`) or one that is not a readable folder (`unreadable`), treat a missing one as empty without creating it, then clear entries one after another through the same lock, lease re-check and delete as eviction. Report removed, in use, failed, left alone and bytes freed.
- [x] 1.4 Tests: everything of ours removed with the freed bytes; a leased entry kept; a locked entry kept; folders that are not ours left; missing cache folder; a file beside the cache folder survives; a linked entry, linked cache folder and linked `leases` folder not followed by a clear or by eviction; a failed delete counted as failed.
- [x] 1.5 Tests with real git: a clear then an acquisition fetches again; a clear during a running review keeps that review's commits readable.
- [x] 1.6 A folder delete that throws while the folder is still there and its record is gone writes a record back under the lock (same identity and last use, no commits, size re-measured), so a later clear or eviction still finds it. An entry that vanished between the scan and the lock is `gone`: the clear counts it as nothing, eviction as kept, as before. Tests for both.
- [x] 1.7 One clear at a time per window, across Settings screens: a second call while the first one's confirm or work is running is ignored. Test.

## 2. Settings

- [x] 2.1 `src/ui/cacheClear.ts`: modal confirm with the exact button, stage text, result text, `formatSize`.
- [x] 2.2 `{ type: 'clearCache' }` message, `cache` view, the `set-storage` region last, the `#clear-cache` button; the host ignores every other field on the message.
- [x] 2.3 Handler: ignore a second clear while one runs, repaint only the storage region, catch errors and re-enable the button, show the result in a message box when the panel closed.
- [x] 2.4 Pass the lazy cache getter from `extension.ts`; the cache is still built on first use.
- [x] 2.5 Tests: dismissed modal and a page-claimed confirmation remove nothing; settings, pods and sign-in unchanged after a confirmed clear; working state then result; second clear ignored; error path; panel closed mid-clear; region order and wording.

## 3. Docs

- [x] 3.1 `docs/SETTINGS.md`: "Clearing the local cache".
