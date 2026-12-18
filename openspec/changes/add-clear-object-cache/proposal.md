## Why

The local git object cache grows with every repository reviewed, and the only thing that
shrinks it is the automatic size and idle-age limit. A reviewer who wants the disk space back
now, or wants the next review to start from a clean download, has no control for it. The
reviewer asked for one: "Add Clear Cache option to the Settings - this removes the git cache
objects but keeps the project settings and pods setup".

Looking at what a clear built on the existing eviction code would do turned up a second
problem. The scan eviction uses never checks that an entry folder, the cache folder, or an
entry's `leases` folder is a real folder. A link planted in the cache is followed: eviction
reads the metadata at the link target, creates a lock file there, deletes files in a linked
`leases` folder, and deletes the target's `entry.json`. That is already true of the automatic
eviction that runs at every start and after every fetch.

## What Changes

- Settings gets a "Local cache" section, last on the page, with a "Clear cache" button. Pressing
  it opens a modal confirm. Only the modal's exact button clears anything; the page posts a bare
  message and the host ignores any other field on it.
- The clear removes only cache entries: whole repository folders under the object cache folder
  that carry a record of ours. VS Code settings, pods, the active pod and stored sign-in are
  never touched; none of them lives in that folder.
- An entry an open or running review holds a lease on, or another process is acquiring into, is kept and
  counted, through the cache's existing per-entry lock-then-lease-check-then-delete. The result
  line says how much space was freed (apparent size, so "about") and what was kept or left.
- The shared entry scan now skips anything that is not a real folder inside the cache: a link, a
  folder whose real path is elsewhere, an entry whose `leases` is not a real folder. Skipped
  digest-named folders are counted as left alone. This deliberately changes automatic eviction
  too. The clear also refuses a cache folder that is itself a link, and treats a missing one as
  empty without creating it.
- A folder delete that fails partway (a permission error, a file another program holds open)
  writes the entry's record back while the lock is still held, naming no commits, if the record
  is gone, so a later clear or eviction can still find and free it. Before, the record went first and the folder was
  left with none, invisible to every later pass. This changes automatic eviction too.
- An entry that vanishes between the scan and the lock (another window, or the eviction after a
  fetch) is not counted as a failed delete.
- A second clear in the same window is ignored while one runs, its confirm included; an error
  shows a plain message and re-enables the button; if the panel closes mid-clear the result is
  shown in a message box.
- No palette command is added.

## Impact

- `src/localgit/objectCache.ts` — `listEntries` hardened, `evictEntry` returns a reason and
  writes the record back after a failed folder delete, new `clearObjectCache` and
  `ObjectCacheClearOutcome`. `evictObjectCache` keeps its behaviour apart from no longer acting
  on links and finding a failed delete again on a later pass.
- `src/ui/cacheClear.ts` (new) — confirm, wording, `formatSize`.
- `src/ui/settingsHtml.ts`, `src/ui/settings.ts`, `src/extension.ts` — message, region, handler,
  lazy cache getter.
- `docs/SETTINGS.md` — "Clearing the local cache".
- This change adds a requirement to the `local-git-investigation` capability, which exists only in
  `add-local-git-investigation` today. Archive it after that change is archived.
- No persisted shape changes.
