## 1. Shared mechanism

- [x] 1.1 `openWebLink` in `src/ui/openPage.ts`: opens only `http` and `https` strings through `openPage`; anything else throws `PageNotOpenedError` without calling the editor.
- [x] 1.2 `renderWebLink` and the shared `.web-link` style in `src/ui/theme.ts`; plain escaped label when the address is missing or not a web address.
- [x] 1.3 Page script in the shell, installed after the click-feedback script: a click on a link posts `openWeb` and stops; Enter on a link does not reach the row's Enter handler.
- [x] 1.4 `openWeb` entries in the click table for dashboard, changeset, posted, review and changeset review.
- [x] 1.5 Demo pod helper (`src/app/webLinks.ts`): no address in the demo pod, and none for an empty address.
- [x] 1.6 `repoWebUrl` on the GitLab, GitHub and fixture providers; `repoPageUrl` builds a project address from the pod's host and path.

## 2. Dashboard

- [x] 2.1 Change request rows: number, project name, pipeline status word are links; the row still opens the screen.
- [x] 2.2 Issues: title and project name; pipelines "last 3": run id; activity: change request number and run id (structured activity text).
- [x] 2.3 `openWeb` handled with `openWebLink`; a failure ends on the stage line.

## 3. Sidebar

- [x] 3.1 Change request rows become clickable boxes holding the number and project name as links; click, Enter and Space open the review as before.
- [x] 3.2 Review header number (pending and triage) is a link; the threads header renders a link when it is given an address.
- [x] 3.3 Sidebar page script and host handle `openWeb` like an issue row (view progress, failure in the notice).
- [x] 3.4 Posted-review threads header: pass the number and its address for open reviews.

## 4. Pipeline-failed pop-up

- [x] 4.1 "Open pipeline" goes through `openWebLink` and warns "Could not open the page" on failure.

## 5. Review screens

- [x] 5.1 Review header number (run step, triage, submit), done screen heading link, separate site button (`openMr`) removed.
- [x] 5.2 Triage "What this change is for": read linked items link by number; unread ones stay plain.
- [x] 5.3 Review project path in the header links to the project page.
- [x] 5.4 `openWeb` handled on the review screen.

## 6. Changeset screens

- [x] 6.1 Member rows: number, pipeline status word and project name are links; the row opens the member's review. The linked issue chip links only when matched in a member's project.
- [x] 6.2 Changeset done screen lists each member's number as a link; the single button is removed.
- [x] 6.3 Combined review finding labels: the number is a link; project names on cross-repo cards stay plain. The submit note's linked issue links only when matched.
- [x] 6.4 `openWeb` handled on the changeset and changeset review screens.

## 7. Posted reviews

- [x] 7.1 Review rows and the right-hand header: the number is a link for open reviews; merged and closed ones stay plain.
- [x] 7.2 Project path in the header links to the project page.
- [x] 7.3 `openWeb` handled on the posted-reviews screen.

## 8. Docs

- [x] 8.1 Document the link rule and the `openWeb` message in `docs/ARCHITECTURE.md`.

## 9. Site-host check

- [x] 9.1 `podSiteHost` and `isPodWebAddress` in `src/app/webLinks.ts`; `webLinkFor` drops an off-host address so it renders plain.
- [x] 9.2 `openWebLink(pod, url)` refuses anything off the pod's site host; every screen passes its pod (dashboard, sidebar `openWeb` and `openIssue`, review, changeset review, changeset, posted).
- [x] 9.3 The pipeline-failed pop-up uses `openOwnLink` (http and https only, no pod): its address is the extension's own data.
