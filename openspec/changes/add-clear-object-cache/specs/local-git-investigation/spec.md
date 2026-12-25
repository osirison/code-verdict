## ADDED Requirements

### Requirement: The reviewer can clear the object store on demand

The Settings screen SHALL offer a "Clear cache" action that removes every cached repository not in use, and only after the reviewer confirms it in a modal whose button the reviewer presses. The action SHALL remove only repository folders the extension created in its object cache folder. It SHALL NOT change any VS Code setting, any pod or the active pod, or any stored sign-in. It SHALL NOT remove a repository an open or running review holds, and SHALL NOT act through a link: an entry, a `leases` folder or the cache folder itself that is a link SHALL be left as it is. It SHALL report the space freed, as an approximate figure, and anything it kept or left.

#### Scenario: The reviewer confirms

- **WHEN** a reviewer presses "Clear cache" in Settings and confirms in the modal
- **THEN** every cached repository that no open or running review is using is removed
- **AND** the page shows that the cache is being cleared, then how much space was freed and how many repositories were removed
- **AND** VS Code settings, pods, the active pod and stored sign-in are exactly as they were

#### Scenario: The reviewer dismisses the confirm

- **WHEN** the modal is dismissed, or answered with anything but its clear button
- **THEN** nothing is removed
- **AND** that holds even if the page's message claims the action was confirmed

#### Scenario: A review is open or running

- **WHEN** the cache is cleared while a review holds a lease on a cached repository (a running review, or an open review screen whose in-editor view reads from it), or another process is acquiring into it
- **THEN** that repository is kept and counted in the result, as "Kept 1 repository that a review is using." or "Kept N repositories that reviews are using."
- **AND** the open or running review can still read its commits from it
- **AND** an open review screen renews its hold while it is open and gives it back when it closes, so a clear after the screen closes removes the repository

#### Scenario: A link or an unrecognised folder

- **WHEN** an entry folder, the cache folder or a `leases` folder is a link, or a digest-named folder carries no record of this extension
- **THEN** it is left as it is, and nothing behind a link is read, locked or deleted
- **AND** a linked cache folder is refused with a message that nothing was removed

#### Scenario: A review after a clear

- **WHEN** a review is started on a repository whose cache entry was cleared
- **THEN** the pinned commits are fetched again through the normal path and the review proceeds

#### Scenario: A delete fails partway

- **WHEN** removing a cached repository's folder fails and the folder is still there
- **THEN** the result counts it as not removed
- **AND** the folder keeps a record of this extension, written back naming no commits if the failed delete had removed it, so a later clear or eviction can still find and remove it

#### Scenario: Nothing to clear, or a second request while one runs

- **WHEN** the cache folder does not exist or holds no entries
- **THEN** the result says the cache was already empty and no folder is created
- **AND** a second request made while a clear is running is ignored
