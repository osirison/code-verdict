## Why

The extension shows pull or merge requests, issues, pipelines and projects in many places, but almost none of them can be opened on the site. Only the sidebar issue rows, the done screen's separate button and the pipeline-failed pop-up's button go to a web page. Everywhere else the reviewer sees "!42" or "#70" and has to find the page by hand. Several of those places (dashboard rows, sidebar rows, changeset member rows, posted-review rows) already open a screen inside the extension when clicked, so the whole row cannot also be the link.

Two addresses are missing from the data the screens receive: the dashboard's issues, pipelines and activity never got their web addresses, and a project has no stored address at all (the pod keeps id, path and name).

## What Changes

- **One site link.** An item word (the number, the pipeline status word, the issue title, the project name) is a link that opens its page on the site. One shared look: link colour, underlined on hover and keyboard focus, a visible focus ring. The page catches the click and asks the extension to open it; the extension opens only `http` and `https` addresses on the pod's own site host (an off-host address renders as plain text and is refused), through the same opener that gives the pressed state and "Could not open the page".
- **Rows that open a screen keep doing so.** In those rows only the number, the pipeline status word and the project name are links; a click anywhere else on the row, and Enter on the row, still open the screen. A click or Enter on a link never also opens the screen. Sidebar change request rows become clickable boxes (they are buttons today, and a link cannot sit inside a button) with the same click, Enter and Space behaviour.
- **Project addresses are built, not stored.** Each provider says how to turn the connection's host and a project path into the project page, so pods saved earlier link too.
- **No address, no link.** An item without a web address is plain text, never a dead link.
- **Demo pod stays plain.** Its addresses point at a host that does not exist, so nothing in the demo pod is a link.
- **Done screens.** The separate site button on the review done screen is removed and the heading's number is the link. The changeset done screen lists each member's number as a link instead of one button that opened an arbitrary member.
- **Pipeline-failed pop-up.** It keeps its "Open pipeline" button and gains a warning when the page does not open.
- **Left as they are.** Filter chips, the setup project list, quick picks, the status bar, review and thread pop-ups, run-step context chips (toggles), project names on cross-repo finding cards, merged or closed posted reviews (no address) and linked items that were only found by number and not read.

## Impact

- New `item-web-links` capability spec.
- Webview protocol: a page posts `openWeb` with the address from the link; the dispatcher treats it as an external click on every screen. The extension checks the scheme and refuses anything but `http` and `https`.
- Provider contract: an optional `repoWebUrl(instanceUrl, path)` on each provider (GitLab, GitHub, fixture).
- Dashboard view state: rows, issues, pipelines and activity carry their addresses; activity entries gain a structured form so one word in the sentence can be a link.
- Sidebar: change request rows change element; the review header's number is a link when it has an address.
