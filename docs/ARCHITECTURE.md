# Code Verdict — architecture

The product spec lives in [`spec/`](../spec/README.md). This document covers the one decision that
shapes the whole codebase: **the data layer is provider-agnostic.** GitLab and GitHub are both
implemented; Bitbucket/Atlassian and any other source-repo platform must be addable by writing a
single new provider module, with no changes above the data layer.

Adding GitHub was the test of that claim, and it held: `src/domain/**` and the review, triage,
changeset and notification logic were not touched. The contract itself changed in exactly one place
(`ConnectionConfig` gaining a credential union). Everything else was closing four leaks that had
gone unnoticed while GitLab was the only implementation — see "What leaked, and what now stops it".

## Layers

```
┌─────────────────────────────────────────────────────────┐
│ ui/          webviews, sidebar tree, status bar, toasts │
├─────────────────────────────────────────────────────────┤
│ app/         screen state machine, pod query scheduler, │
│              persistence (globalState / workspaceState /│
│              SecretStorage), agent runner (vscode.lm)   │
├─────────────────────────────────────────────────────────┤
│ domain/      product model: Pod, Criteria, ReviewItem,  │
│              Review, Verdict, Changeset, thread status  │
├─────────────────────────────────────────────────────────┤
│ platform/    the neutral SCM contract: types, provider  │
│              interface, capabilities, error taxonomy    │
├─────────────────────────────────────────────────────────┤
│ providers/   gitlab/ · github/ · fixture/ (demo, tests) │
│              later: bitbucket/, …                       │
└─────────────────────────────────────────────────────────┘
```

**Dependency rule:** arrows point down only. `providers/*` implement `platform` interfaces;
nothing outside `src/providers` may import a concrete provider except `src/registry.ts`, which
wires implementations into the provider registry at activation. This is enforced by an ESLint
`no-restricted-imports` rule, not convention.

## Neutral vocabulary

The spec is written in GitLab words. The code is not. The platform layer names concepts by what
they are, and each provider maps its own nouns onto them:

| Platform type    | GitLab            | GitHub           | Bitbucket        |
| ---------------- | ----------------- | ---------------- | ---------------- |
| `Repository`     | project           | repository       | repository       |
| `RepoGroup`      | group             | organization     | workspace/project|
| `ChangeRequest`  | merge request     | pull request     | pull request     |
| `WorkItem`       | issue             | issue            | issue            |
| `CiRun`          | pipeline          | check run / run  | pipeline         |
| `ReviewThread`   | discussion        | review thread    | comment thread   |

UI strings still say "merge request" and "!2841" when the pod points at GitLab, and "pull request"
and "#123" when it points at GitHub. Each provider exposes a `Vocabulary` — `platformName`, singular
and plural nouns for change requests, repositories, CI and work items, plus `formatCrRef` — and the
chrome renders from it. The *logic* never branches on provider identity.

Renderers are pure functions over a state object, so they take `vocabulary` **as part of that
state**; they never import the registry, which would couple pure rendering to module-global state
and break the renderer tests. The state builders (`ui/sidebarState.ts`, `ui/dashboardState.ts`, the
panel classes) look the vocabulary up once and pass it down. `NEUTRAL_VOCABULARY` covers the chrome
before any pod exists — the neutral contract's own words, "change request" and "repository", because
with no pod there is no platform to name.

Plurals are explicit fields, not `noun + "s"`. English happens to work for today's nouns; encoding
that assumption in shared code is what a fifth provider breaks.

### The rule is a test, not a paragraph

`src/ui/vocabulary.test.ts` parses `src/ui`, `src/app` and the `src` root with the TypeScript AST and
inspects **string and template literals only** — never comments, identifiers or type names, so
`mergeOrder.ts` and doc comments do not false-positive. A banned noun in a literal fails the build.
The escape is `// vocab-ok: <reason>` on the preceding line and it **requires a reason**; there are
three in the codebase (a provider id default, the registry's wiring imports, and "log pipeline" as
ordinary English in demo copy).

Precision is the point. A rule that needs a growing ignore list reads as enforcement while enforcing
nothing — which is exactly how these nouns leaked into ~40 sites in the first place.

Static strings that cannot vary per pod — the extension description, `viewsWelcome`, setting
descriptions, and the palette titles — must name no platform at all. `src/commands.test.ts` enforces
that half.

## Provider contract

`src/platform/provider.ts` defines two interfaces:

- **`ScmProvider`** — static identity: `id`, `displayName`, `capabilities`, `vocabulary`, `host`,
  `authModesFor(instanceUrl)`, and `connect(config)` returning a `Connection`. The config carries an
  optional `intent` — whether someone is waiting on this connection — which a metered platform may
  use to reserve budget and an unmetered one ignores.
- **`Connection`** — everything the product needs from a platform: `testConnection`,
  `resolveSource` (URL / repo id / group id — the onboarding rules in handoff §4),
  `listGroupRepositories`, `listOpenChangeRequests`, `listWorkItems`, `listCiRuns` (each batched
  per repository — never one request per change request, per commit or per run),
  `getChangeRequestDiff`, `submitReview`, `listThreads`, `resolveThread`, `replyToThread`,
  `approve`.

A `Connection` is cheap and short-lived — `connectionForPod` builds a fresh one for every poll, so
it must never be the owner of anything that has to outlive a poll. What does have to outlive one
belongs to the provider: `createGitHubProvider` owns the ETag cache for exactly that reason.

### Conditional requests are how the budget is kept

Batching cuts how many requests a poll issues. Conditional requests cut how many it is *charged
for*, which is the number that runs out. GitHub does not count a 304 against the primary rate limit
when the request carried an `Authorization` header, so every REST GET sends `If-None-Match` when the
client has a validator for that exact URL, query string included, and a 304 replays the remembered
body. Rate-limit headers are read on the 304 path too — they are as true there as on a 200. A 304
whose remembered body is gone re-asks unconditionally rather than answering with nothing; emptying
the dashboard is worse than spending one request. The exemption is authorization-gated, and GitLab
grants no equivalent (measured: a GitLab 304 still increments `ratelimit-observed`), so this is a
GitHub-provider concern and not a platform-wide one.

### The client stops before the wall

Batching and conditional requests both reduce spending. Neither of them decides when to stop, and
the third failure is the one the user actually hit: the client parsed `x-ratelimit-remaining` on
every response, read it back nowhere, and drove into the limit anyway.

`RateBudget` is what the readings now feed. It lives in the `createGitHubProvider` closure for the
same reason the ETag cache does — a `Connection` is rebuilt every poll, and a budget the client
forgets each minute cannot stop anything. It is keyed by account and split by bucket: two tokens on
one host hold independent budgets, and `core` and `graphql` are independent counters.

A bucket at or below its floor refuses the next request outright, as a `rateLimited` `ScmError`
carrying the reset — the same shape the 403 it replaces would have produced, so nothing above the
provider can tell them apart. The floor differs by **intent**: a background connection stops with
50 requests still standing, an interactive one at 5. That reserve is the point. One interactive flow
— open a change request, read its files, submit — costs at most a dozen requests, so 50 is two or
three whole flows kept back from the poll, at a cost of 1% of the hourly budget.

`ConnectionIntent` is a neutral field on `ConnectionConfig`, set only by the notifier and defaulting
to `interactive`; providers that meter nothing ignore it. Unstated intent is never the cheap one.

### The poll's cadence is derived, not fixed

One poll costs four requests per repository plus one per submitted review still open. A fixed 60s
interval is therefore two different settings wearing one number: right for a five-repository pod,
and 4,800 requests an hour for a twenty-repository one. `src/app/pollSchedule.ts` derives the
interval from that fan-out against a background allowance of 1,200 requests an hour — a quarter of
the authenticated budget in the worst case where nothing is cached, and near zero once validators
are held. `codeVerdict.notifications.pollIntervalSeconds` sets the *floor*, not the interval.

Two things are tied to that derived interval and must move with it. The **focus poll** is the one
path the schedule does not bound, so its gap is a quarter of the earned interval rather than a flat
15s — at a flat 15s an hour of Alt-Tab on a twenty-repository pod issues around 19,000 requests
against an allowance of 1,200. And `NotificationCenter` re-baselines silently across a gap it reads
as a pod waking up; its default 10 minutes is narrower than the interval a pod of more than fifty
repositories earns, so the notifier widens that window to fit. Left alone, such a pod would poll
forever, pay for every poll, and derive no event at all.

A `rateLimited` poll is the one failure with a known duration, so it is the one that changes the
cadence: the notifier stands down until the reported reset plus a small margin, and resumes on its
own. Every other failure keeps the ordinary interval — a network blip is not a reason to go quiet
for an hour. The user is told once per exhaustion (the flag clears only on a poll that succeeds, so
a refused resume attempt does not toast again) and the status bar carries the state for as long as
it lasts.

### Capabilities, not `if (gitlab)`

`ProviderCapabilities` declares what a platform can do — `suggestions`, `approvals`,
`requestChanges`, `threadResolution`, `groupHierarchy`, `batchedReview`. The UI degrades per flag
(e.g. a provider without suggestion blocks posts the fix as a fenced diff instead and hides
"Accept & apply"). Feature code checks flags; it never checks provider ids.

### Anchors are opaque

A `DiffAnchor` carries `{ filePath, line, endLine? }` plus an `anchorRefs` payload the platform
layer treats as opaque — GitLab's `diff_refs` triple, GitHub's `commit_id`+`side`, whatever the
provider needs to round-trip a positioned comment. `getChangeRequestDiff` produces it,
`submitReview` consumes it, and staleness is detected by comparing the recorded head against the
current one through the provider. No GitLab-shaped field appears in a neutral type.

### Errors are normalized

Providers map their HTTP reality onto one `ScmError` taxonomy which the five spec failure branches
key off: `auth` (reconnect), `insufficientScope` (onboarding step 1), `staleAnchor` (re-anchor
before posting — never retry blindly), `rateLimited` (carries retry-after), `notFound`, `network`,
`unknown`. GitLab's `400 "Note position is invalid"` and a future GitHub `422 outdated diff` land
in the same `staleAnchor` bucket.

### Submit is a batch with partial-failure reporting

`submitReview` takes the whole accepted set (line comments + summary + approve/request-changes
options) and reports **per-comment outcomes**. Nothing above the platform layer re-posts blindly:
on partial failure the app retries only the remainder. This is also what makes changeset submit
across N change requests (handoff §16) implementable without provider knowledge upstream.

### Review-investigation capabilities

Investigation is split in two, and the split follows one rule: **anything answerable from two
commits is answered by git, against a local copy of the repository; the provider is asked only for
what is not in the repository files.**

`InvestigationSource` (`platform/types.ts`) is the five revision-pinned operations —
`listChangedFiles`, `readDiff`, `readFile`, `searchRepository`, `searchDiff` — and
`InvestigationSourceCapabilities` declares what a source supports, per operation, with its page-size
bound. There is one production implementation: the local git source reading a bare object store this
extension owns (`src/localgit/`). No provider implements any of the five, and
`providers/investigationBoundary.test.ts` fails if one grows one back.

That is a reversal. Every provider used to implement them, and a review fell back to the forge when
a local store could not be built. Measured against a 207-file, all-TypeScript change, GitHub's
compare response declined to render 137 of the diffs and reported them in the byte-identical shape a
binary file produces, so two thirds of the change was written off as uninspectable and the run still
called itself complete. The fix is not a better reading of that answer; it is not asking.

`ProviderCapabilities.detailRetrieval` is what is left on a provider: `changeRequestDetails` and
`issueDetails`, with their page bound. `Connection` keeps one optional method per surviving
operation (`getChangeRequestDetails`, `getIssueDetails`, `getCurrentHead`) plus `getObjectSource`,
which says where the objects can be fetched from, how to authenticate, and which branch the change
targets. Every request carries an explicit repository and base/head or single revision, and every
result echoes it back, so a caller can prove the answer is for the exact commit asked for rather
than a moving branch tip.

`withSourceInvestigation` (`app/harnessRuntime.ts`) composes the two declarations into the one set a
member's tools are gated on. The harness reads that declaration, never `ScmProvider.id`, so a gap
degrades a review honestly instead of substituting different data.

**The commit a diff is against is computed, not reported.** Acquisition fetches the pinned head and
the target branch, runs `git merge-base`, pins the result under its own ref, and hands it back for
the snapshot. A review that cannot reach git does not fall back — it ends before bootstrap with
completeness `none` and a reason naming what could not be obtained.

The computed answer is proved before it is used. `git merge-base` answers over the history that was
fetched and cannot say which history that was, so in a partial clone it can return an older common
ancestor than the real one — with nothing on the face of the answer to distinguish the two. A
candidate is accepted only when the fetched history stops nowhere between either pinned commit and
that candidate, which is what makes it the commit a full clone would report; otherwise acquisition
fetches deeper and asks again, and at its bound it refuses and names what it could not establish. It
never substitutes a commit it cannot stand behind, because reviewing the wrong comparison says
nothing about having done so.

A result is exactly one of `complete`, `paginated` (more pages, with a cursor), `truncated` (a size
limit was hit but here is what fits), `unavailable`, `binary`, `tooLarge`, `notFound`, or `unknown` —
never an empty successful payload standing in for "nothing here."

`getChangeRequestDiff` — the whole diff in one call — still exists and is unchanged: the harness no
longer calls it, but `ui/reviewFlow.ts`, `ui/changesetReview.ts`, and `ui/changeset.ts` still do. It
is the forge's answer about the branch **as it stands now**, and the screens use it only for what
only the forge can answer:

- staleness (the head poll, the stale banner, and the "line moved" marks);
- Re-anchor's line moves, and comment drafts and submit-time anchoring (the anchor refs are
  provider-opaque, and a comment may only land on a line the forge's own diff makes commentable);
- the pre-run token estimate and the run's pinned head, before any reviewed revision exists;
- the changeset overview's stats (`ui/changeset.ts`), which describe the change before any review.

**What a review screen draws is not on that list.** The counts, the sidebar totals, the in-diff
lines and the hunk handed to "Ask agent" are the diff of the revision that was reviewed — the pair
`(base, review.headSha)` — read from local git (`src/app/reviewedDiff.ts`) through the same
`selectInvestigationSource` a run uses: the same object store and the same merge-base computation as
a run, under the screen's own lease. After a push the forge's diff is a different change; after a
force-push it is one the reviewed commits are not part of; and on GitHub it is incomplete (the files
list drops the patch of a large file, which the screen would draw as a file with nothing in it). The
base is recomputed (`git merge-base` of the head and the target branch's current tip), not stored,
so a retargeted change request can differ from the run's base; the head never does. After
Re-anchor, `review.headSha` is the new head and the screen follows it. A screen reads every file
once so a later eviction cannot blank what it already drew, and holds one store lease per target
(per member for a changeset) for as long as it is open. A screen has no checkpoints to renew the
lease with, as a run does, so the handle renews it on a timer (every sixth of the lease's stale
time, five minutes on the default of thirty) and the hold survives a screen left open for hours. It
is given back when the screen navigates away or reads another head, when the panel closes, and when
the extension shuts down; the timer is stopped with it, so a closed screen never keeps a repository,
and Clear Cache keeps only the repositories of screens that are open and of runs. The in-editor view
(`src/ui/reviewedRevisionDocument.ts`) shows the flagged file as it was at the reviewed head, read
from local git through the same held lease, in a read-only document; it stays silent, and never
opens the workspace copy, when that cannot be read. The combined-review (changeset) screen's
in-editor view still opens the workspace copy, unchanged by this work.

When the reviewed revision cannot be read — git is missing, the fetch failed, the commits are gone
from the store and the forge will not serve them — the screen shows the findings without diff lines,
shows no file or line counts, and says so once. **It never falls back to the forge's diff**; that
fallback is the defect this replaced. Reading costs one fetch per screen opened (one per member for
a changeset; acquisition always refreshes the target branch), so it needs the network and
credentials a run needs.

## The review harness

`ReviewRunManager` (`src/app/reviewRunManager.ts`) still owns target admission, FIFO concurrency,
cancellation, and retained-review writes — nothing about that changed. What changed is what it hands
each admitted run to: not a function that returns an already-finished review, but a `HarnessAttempt`
(`src/app/harnessAttempt.ts`) that the manager drives turn by turn to a finish.

```
active review / sidebar / dashboard / status bar / retained details
                              |
                        RunProjection (one reducer, every surface)
                              |
                      ReviewRunManager
              admission, queue, cancellation, retained writes
                              |
                       HarnessAttempt
         phases, plan, budgets, coverage, completion gate
                 /             |                \
        model turns    HostToolDispatcher   HarnessRunStore
                              |
              EvidenceLedger + provider Connection
```

Every review — first run, rerun, single change request, changeset member, built-in agent, discovered
agent, or the demo agent — goes through this one engine. There is no shipped code path that produces
a review any other way: the one-shot prompt-and-parse-the-whole-diff runners this replaced
(`runLmAgent`, `runDemoAgent`, and their changeset equivalents) were deleted, not merely stopped
calling. A "small" review is not a separate mode — it is what happens when the whole changed-file
list fits in one manifest page and its bytes fit inside the ordinary evidence budget without
touching a reserve (`isSmallReview`, `harnessAttempt.ts`); the same phases still run, just fewer times.

Budgets are per attempt and split into ordinary/high-risk/verification lanes before investigation
begins, so a large change can be arithmetically uncoverable at the defaults. Sizing the dials by
changed-file count is [`REVIEW-BUDGETS.md`](REVIEW-BUDGETS.md).

### Phases and lifecycle

One attempt moves through six phases: `bootstrap`, `planning`, `investigating`, `verifying`,
`completing`, `persisting`. Risk classification runs at the start of `investigating`; synthesis and
model contradiction-checking run inside `verifying`; host validation runs in `completing`.

Risk classification is a model proposal maximized against a deterministic host floor
(`harnessRiskFloors.ts`): sensitive paths (auth, authorization, security, secrets, key material, CI
and infra definitions, payments), binary/deleted/large-changed files, policy-governed paths, and
cross-member contracts each raise the floor independently, and the model's own proposal can raise a
file's risk further but never lower it below the floor. The proposal is a `riskProposal` protocol
message, legal in planning and investigating and limited to one per turn. The host applies the higher
of the proposal, its floor and the risk already recorded; refuses (and records) a path that is not in the
changed-file inventory, which a proposal can never add to; and leaves a file that was already read alone.
A raise made after the coverage-versus-budget forecast re-states that forecast and adds the inspection
obligation the new level carries. A dedicated floor keyed on file extension —
not path — holds any changed file whose extension names a general-purpose or scripting language at
`medium` regardless of what the model proposes, with generated/built output explicitly exempted; this
is what makes it safe for `DEFAULT_RISK_COVERAGE_RULES.requireInspection` (and the reviewer-facing
`codeVerdict.harness.requireInspectionMinRisk`, default `medium`) to require actual inspection only at
medium risk and above instead of every level — a model can decline to read a low-risk documentation or
specification file without that ever letting real source code go uninspected under a low label.

The lifecycle a reviewer sees has more states than that, because it also covers being queued and
being interrupted:

```
queued -> planning -> investigating -> verifying -> completing -> succeeded
             |             |              |             |
             +-------------+--------------+-------------+-> cancelling -> cancelled
                           |
                           +-> waiting -> resuming -> prior active phase
                           +-> paused  -> resuming -> prior active phase

planning / investigating / verifying / completing -> failed
any nonterminal attempt found at activation -> interrupted
```

Completeness (`none | partial | complete`) is tracked independently of lifecycle: a run can fail with
partial findings kept, succeed with a complete clean result, or be cancelled with nothing to show. A
lifecycle value never implies a completeness by itself (`src/domain/harnessLifecycle.ts`); the labels
themselves — Queued, Planning, Investigating, Verifying, Completing, Waiting, Paused, Resuming,
Cancelling, Cancelled, Succeeded, Failed, Interrupted — are one function, `runLifecycleLabel`
(`src/ui/vocab.ts`), read by the active review screen, the sidebar, and the status bar alike, so they
cannot drift into three different spellings of the same state.

Only `succeeded + complete` may replace a complete retained review. Zero findings is reported clean
through exactly one path: every completion clause passed and nothing survived. Stopping early with
zero findings is `failed`/`none`, never clean — an incomplete review that found nothing is not the
same fact as a complete review that found nothing, and the two are never allowed to look alike.

A finding the contradiction check could not conclude on is held to the same rule. After three
identical failures for one candidate the host stops asking the model to repair it (the no-progress
bound in `harnessAttempt.ts`), but the gate still counts that candidate as unchecked: the clause
fails as a condition nothing on this attempt can repair, the next completion request is denied as
unrepairable and ends the phase, and the run finalizes `failed`/`partial` with the finding delivered
under a limitation naming it. The retained review is left alone and the fresh-attempt offer stays.
A later pass on the same attempt that does verify the candidate withdraws the limitation, so a
complete outcome stays reachable. Before this, a retired check made the passes read complete and
the run replaced the retained review with a finding nobody had checked.

### Bounded investigation and the host tool dispatcher

The model does not receive a diff. It receives a fixed, versioned tool catalog
(`src/domain/harnessTools.ts`) and asks for what it needs, page by page, everything pinned to the
base/head revision the attempt snapshotted at admission:

| Tool | Purpose |
| ------ | --------- |
| `listChangedFiles` | One page of the complete changed-file inventory |
| `readDiff` | One bounded page of exact diff content, with anchors for inline comments |
| `readFile` | A bounded line range from a pinned base or head revision |
| `searchRepository` | A bounded, revision-pinned text search across the repository |
| `searchDiff` | A bounded text search restricted to changed content |
| `resolvePolicy` | The chain of `AGENTS.md` files from the repository root down to one changed file's own directory |
| `getChangeRequestDetails` | One section of the change request's normalized metadata, commits, discussion, or checks |
| `getIssueDetails` | One section of a linked issue's normalized detail |
| `submitCandidateFinding` | One candidate finding, checked and recorded before it can reach triage |
| `requestCompletion` | The model's own claim that it is done, evaluated independently by the host |

`HostToolDispatcher` (`src/app/harnessToolDispatcher.ts`) validates every request in one fixed order
before dispatch — unknown tool, disallowed in this phase, unknown member, invalid path, revision
mismatch, forged cursor, out of bounds, capability unavailable, budget refused, cancelled — and
returns a typed refusal rather than throwing for any of them. A cursor the dispatcher never issued,
or replayed against a different tool or member, is refused as forged; nothing in this module ever
parses a cursor's contents. `listChangedFiles` results are handed to inventory tracking directly and
are never registered as citable evidence — a file list is inventory, not a claim about content.

Budgets (`HarnessPolicy`, reviewer-configurable under `codeVerdict.harness.*`) are hierarchical:
elapsed time, model turns, tool requests, and evidence bytes per attempt, with a percentage of each
held back — by default 20% for files the model did not pick but the host judged high-risk, 15% for
final verification — so early low-risk exploration cannot spend the capacity later work needs. A
changeset gives every member a minimum turn/tool/evidence allotment before any shared pool opens.
Every model call draws on the model-turn pool, the contradiction checks of `verifying` included:
each check reserves one turn (verification lane first, then ordinary) before its first ask, with
its repair asks absorbed under that reservation and the attempt clock re-read before each one. A
refused reservation or the elapsed limit stops the pass where it is — the findings it did not reach
are kept, counted in one limitation, and never reported as checked — and the run ends partial.
Transient failures retry with the provider's own `Retry-After` guidance first, exponential backoff
otherwise; a long wait moves the attempt to `waiting`, checkpoints it, and releases its concurrency
slot, resuming through `resuming` in original queue order once the wait is over.

### The evidence ledger

`EvidenceLedger` (`src/app/harnessEvidenceLedger.ts`) is append-only for one attempt. Every exact
payload a tool handed to the model is recorded with an unguessable id, a SHA-256 digest of exactly
those bytes, and its trust category. Only five categories are citable — diff pages, file ranges,
repository search results, diff search results, and reviewer attachments; change-request/issue detail
pages, root/nested `AGENTS.md` policy, and auto-derived title/description/discussion text are recorded
but never citable. A finding cites a source id and digest, not a path and line re-fetched later, so
validation checks against what the model actually saw rather than what the host can see now — a
result whose repository, base, or head does not match the declared member is refused at registration,
so evidence from one head or one changeset member can never back a finding scoped to another.

An unchanged file the model reads to understand changed behavior can support a finding about that
changed code; it cannot become an unrelated finding on its own. An explicit attachment can.

### One shared run projection

`reduceActivity` (`src/app/harnessActivityProjection.ts`) folds one attempt's ordered, sanitized
activity events into a single `RunProjection`: lifecycle, completeness, current phase and action,
elapsed time, coverage, the active plan item, attention state, the latest checkpoint id, limitations,
and result. Every surface — the active review panel, the sidebar's active-run list, the dashboard
row, the status bar, and retained/completed run details — renders from this one reducer; none of them
derives a percentage, a label, or a "what's it doing right now" independently. Coverage progress is
only ever a real count once a manifest is fully enumerated; before that, or with no denominator at
all, progress is elapsed time, never a guessed percentage.

The activity events themselves carry only what task `review-run-activity` allows onto that channel:
plan creation and revision (with stable plan-item ids that survive a revision), plan-item state
changes, short public rationale, which tool ran and a sanitized summary of what it returned, coverage
changes, checkpoints, waiting/pausing/resuming, cancellation, and the terminal result. A recursive
allowlist sanitizer (`src/app/harnessActivitySanitizer.ts`) redacts anything shaped like a credential
and bounds every string before it is allowed onto the log; nothing in the `ActivityEvent` union has a
field shaped to carry a raw prompt or a full tool payload in the first place.

### Checkpoints and resume — always a new attempt

`HarnessRunStore` (`src/app/harnessRunStore.ts`) persists a lineage's snapshot, its checkpoint
history, and terminal-attempt records to workspace storage
(`codeVerdict.harness.lineage.<lineageId>`, `codeVerdict.harness.run.<runId>`), bounded by the
`codeVerdict.harness.*` retention settings. It never stores a client, a stream handle, a raw prompt,
or a full tool payload — only what a resumed attempt or a retained-details screen needs to read back.

Every ordinary trigger — a first run or a manual rerun — mints a brand-new `lineageId` and starts at
attempt 1. The only thing that reuses a `lineageId` and increments the attempt number is an explicit
resume of a checkpoint. Resuming is never a reconnection: nothing about the model's prior turns, an
open stream, or a live provider connection survives a restart, and no code path is allowed to say it
does — `harnessResume.ts`'s own decision functions are checked against a forbidden-wording test
("reconnect", "reattach", "resumed", "still connected", "picks ... back up"), so a resumed review is
described, honestly, as a fresh attempt seeded from the last checkpoint. `checkSnapshotCompatibility`
compares the checkpoint's repository identity, head revision, model, resolved agent instructions,
persona, effort, criteria, context selections, attachment digests, and provider capability signature
against what a new attempt would use right now; any mismatch is reported by reason and the caller
offers a plain restart instead. A demo-agent run is never eligible for checkpoint resume, only
restart — there is no model turn to make compatible. At activation, every attempt still marked
nonterminal from a previous session is closed as `interrupted` before anything renders.

### Metadata-only trace

`AgentTrace` (`src/app/agentTrace.ts`) writes to the "Code Verdict: Agent Trace" output channel — a
different channel from the "Verdict: API" one `codeVerdict.trace.api` gates. It never accepts a
string and writes it verbatim: a prompt or response becomes a byte count and a SHA-256 digest, and an
error message or parse-failure detail passes through the same redaction every other public field in
the harness does before it is appended. `vscode.lm` hands back text fragments only, never the model's
internal reasoning, so this is a request/response trace, not a chain-of-thought log.

## Commands: the specified 21, plus internal ids

`contributes.commands` carries **exactly** the 21 palette entries in
`spec/specs/Code Verdict - naming & commands.md` — `src/commands.test.ts` fails the build if that
set drifts. Anything else the UI needs (the `⇧A` / `U` / `1`–`4` / `?` triage keys, the Posted
reviews entry point, comment-thread actions) is an **internal id** in `INTERNAL_COMMANDS`
(`codeVerdict.internal.*`): registered at runtime, reachable from keybindings and menus, invisible
in the palette. Never repurpose a specified command for a screen it does not name — the palette is
part of the product surface, not a convenience registry.

The keyboard map lives at two layers, and each owns what only it can see.

The **editor layer** (`contributes.keybindings`) publishes chords only — `ctrl+shift+alt+<key>`,
`cmd+shift+alt+<key>` on macOS — because a keybinding cannot tell where the caret is: VS Code
re-dispatches a webview's keydown to the workbench, and `verdict.reviewFocus` says the review tab is
active, not that the reviewer has stopped typing. Never publish a bare or Shift-only key here. The
triage entries additionally carry `verdict.reviewTriageFocus`, so they are dead on the run-config,
running, summary and done screens; keyboard help deliberately is not, because that is where a lost
reviewer needs it.

The **webview layer** (the review flow's own keydown handler) owns the plain letters, and is the only
layer that can: it reads `ev.target` synchronously, so it stands down inside an `input`, `textarea`,
`select` or editable region, and it reads the screen from the `data-flow-screen` marker
`renderReviewFlowBody` emits. That marker goes inside the region, never on `#flow-body` — a region
patch replaces the container's contents, so an attribute on the container goes stale on the first
patch.

Neither layer is trusted alone for correctness: `verdict`, `undo`, `move` and `jumpSeverity` are
refused in both panels' message handlers unless the triage screen is showing
(`isTriageOnlyMessage`), because the palette reaches the same code with no screen condition and
`this.review` outlives the triage screen.

## The sidebar is a state machine

`renderSidebarHtml` picks exactly one shell, in this precedence: **setup → threads → triage →
pending → lists**. Feature panels publish their slice through a dep callback
(`onSetupState`, `onSidebarThreads`, `onSidebarState`, `onSidebarPending`) and clear it on
`route.onLeave`; the sidebar itself never reaches into a panel. Evaluate precedence once, in the
renderer — two screens each deciding "am I visible?" is how state flapping starts.

Spec §9 forbids triage counters and filter pills in the threads state; there is a test for it.

## Chrome glyphs are codicons; content glyphs are not

Nav rows, the toolbar and other chrome use codicons (issue #6). A webview gets no icon font for
free: `media/codicons/` is populated from `@vscode/codicons` by `scripts/copy-codicons.mjs` at
build time, `localResourceRoots` admits it, and `renderPage`'s `codicons` option widens `style-src`
and `font-src` to the webview's `cspSource`. Without that option the CSP stays font-free.

Glyphs the spec names in prose stay as written characters — the ✓/✕/⤼ verdict marks, the ▾ file
caret, ⚠, and the ○/✓ setup marks. They are content the spec dictates, not chrome.

## Every webview style goes in the nonce'd `<style>` block

`renderPage` emits `style-src 'nonce-…'`, and a nonce covers `<style>` elements only — never a
`style="…"` attribute. An inline style on any element is therefore dropped silently: no console
error, no visual hint, the rule simply never applies. It cost issue #45, where the loading
skeleton's bars rendered at zero size because their dimensions were attributes.

So every rule lives in the page's CSS block behind a class, including one-off layout tweaks. There
is no attribute-shaped escape hatch: `style="--item-sev:…"` is blocked exactly like any other
inline style, custom property or not. A value that genuinely varies per element needs either a
fixed set of classes, or a rule emitted into the same nonce'd `<style>` block and matched on a
data attribute.

## A stateful element needs a stable id to survive a patch

A region patch replaces a container's `innerHTML`, which rebuilds every element inside it in its
default state. `REGIONS_SCRIPT` (`src/ui/theme.ts`) puts back what the reviewer was standing in —
focus and caret, `<details>` open/closed state, and per-container `scrollTop`/`scrollLeft` — but
it can only match an element to its rebuilt self **by id**. A stateful element without a stable id
is silently not restored: no error, the section just closes or the pane jumps to the top on the
next patch. So when a renderer adds an element that holds DOM-side state, give it an id that is
stable across renders (not derived from list position). Expansion state the panel already holds
and re-renders (the codebase norm — `expandedThreadId`, `agentOpen`, …) needs nothing; the rule is
for state that lives only in the DOM, where disclosure must be a `<details id="…">`.

Two deliberate limits. `value` is restored only for a focused field the page itself watched the
reviewer type into, and only while it still carries that typed value: the host holds every
editable's in-progress text and re-renders it current (design D8, task 9.3), so any other restored
value could only be a stale one clobbering a regenerated summary. A value the host changes on
purpose (a reply that was sent) reaches the page as an explicit message, not as a patch. And view
state is per route: the page keeps a bounded, route-keyed snapshot (saved when a navigation patch
leaves a route, reapplied on return), so one screen's scroll and open sections never land on
another's.

## Every click answers: the click feedback protocol

A click on the main panel must show that it was pressed, say what it waits for, and always end.
Three pieces cooperate, and none of them knows what a click opens.

- **The table** (`CLICK_ACTIONS`, `src/ui/clickFeedback.ts`), one entry per `<screen>:<message type>`
  (the screen is the route id up to the first colon). `kind` says what the page does with the
  control (`none`, `local`, `work`, `navigate`, `external`), `stage` is the first stage line,
  `retryable` offers Retry on a failure. It is serialized into the shell's script, so page and host
  agree by construction. Typed text (draft saves, debounced commits) must be `none`. A row that is
  redrawn needs an id or a `data-busy-key`, or it loses its busy mark. A new message type needs an
  entry: `src/ui/clickActionCoverage.test.ts` reads each screen's page script and fails when one is
  missing.
- **Stage and done.** The page stamps `clickId` on a message posted during a click, keydown or
  change, and marks the control busy before it posts. `AppSurface.dispatch` answers with
  `verdict:stage` (the table's first stage, words from `stageText` in `src/ui/vocab.ts`), then
  `verdict:done` with `ok` (and a plain-words `error`) once every handler has settled. A handler
  that `void`s its work is answered at once, so handlers return or await the real work, and
  `AppRoute.stage` posts later stages. A handler that catches its own error and shows it in place
  answers `ok: true`; one that throws is shown on the stage line, with Retry when the table says so.
  A message without a `clickId` is never answered.
- **Placeholders and errors in place.** A screen paints a placeholder that names what it waits for
  before its first wait, and a load error is the screen's own error panel with Retry, never the
  bare fallback page or a pop-up that leaves the screen.
- **The timing log.** With `codeVerdict.trace.timing` on, the page sends its own durations (click
  to first response, click to done) as `verdict:clickTiming`, and the host times its own stages;
  both go to the "Verdict: Timing" output channel (`src/ui/clickTiming.ts`). The two clocks are
  never mixed, because under remote editing they run on different machines.

### The sidebar answers its own clicks

The sidebar is a separate `WebviewView`, so the shared click script and the stage line are not in
its page; it has a smaller script of its own (`src/ui/sidebarHtml.ts`) and one host class
(`src/ui/sidebar.ts`).

- **Pressed mark, held on the host.** Every control that posts a message carries a
  `data-busy-key`. The page marks the clicked control (`aria-busy`, `is-busy`, `aria-disabled`) in
  the same frame, ignores a second click on it, and posts the key as `busyKey`. The host keeps the
  busy keys in a set until the click's handler settles. It could not live only in the page: every
  pod-data landing assigns `webview.html` again, which wipes the page. So the host renders the keys
  into every document (`data-busy` on `.side`), tells an armed page when a click ends
  (`verdict:busy` with the keys still busy), and the page re-applies its marks after every region
  patch (`window.verdictClickPatched`). A page that has not armed yet is owed the update: nothing
  is assigned meanwhile, and when it posts `verdictReady` the host sends one regions patch plus the
  busy keys (C75). A data landing that would render what the page already shows is not painted.
- **Progress bar on the view.** Refresh, the pod switch and Open issue also run under
  `withProgress({ location: { viewId: 'codeVerdict.sidebar' } })`, the thin bar VS Code draws on
  the view. The other clicks are quick and show only the pressed mark.
- **The notice line** (`#sidebar-notice`, a polite live region and a patchable region): the stage
  while refresh works ("Checking for updates…"), "Up to date" for a moment when nothing changed, and
  a failure in plain words. The message handler has a catch around it, so a failure lands there
  and the control is never left busy. A failure stays until the next click.
- **Refresh always fetches.** It calls `AppStore.forceRefresh` for the active pod, so it ignores the
  freshness window and joins a fetch already running (two clicks cost one fetch). If the data is
  the same after the fetch, it says "Up to date" (`stageText('upToDate')`). A failed fetch reaches
  the click's error path and shows in the notice line.
- **Pod switch placeholder.** When the store holds nothing for the pod, `render()` paints the pod
  header with the lists replaced by "Loading <change requests>…" (noun from the `Vocabulary`)
  before it waits for the fetch.
- **Open issue** goes through `openPage` and stays pressed until `openExternal` answers; `false`
  shows "Could not open the page" in the notice line.

### Site links: `openWeb` and the site-host rule (C70)

An item word (number, project name, pipeline status word) that has a web address is an
`a.web-link` made by `renderWebLink` in `src/ui/theme.ts`; without an address it is the escaped
plain label, never a dead link. The shell's page script catches the click, posts
`{ type: 'openWeb', url }` and stops, so the row around the link does not also fire; Enter on a
link stops before the row's Enter handler. `openWeb` is an `external` click on every screen, and
each screen's host handler calls `openWebLink(pod, url)` and does not catch `PageNotOpenedError`,
so a refusal ends the click with "Could not open the page" on the stage line.

Review screens show text other people wrote, so a page-sent address may open only when it is
http(s) and its host (host and port) is the site host of the pod the screen belongs to
(`podSiteHost` / `isPodWebAddress` in `src/app/webLinks.ts`, derived from the provider's
`repoWebUrl`). The demo pod, the fixture provider and a missing pod have no site host. `webLinkFor`
applies the same check when state is built, so an off-host address renders as plain text. The
pipeline-failed pop-up's address is the extension's own data and goes through `openOwnLink`
(http and https only, no pod). A row that holds a link is a `div` with `role="button"` and
`tabindex="0"`, not a `button`, and answers click, Enter and Space itself.

### Clicks outside the panel

A palette command, key chord or status-bar segment has no page of its own to mark, so VS Code's
progress display answers (`src/ui/outsideFeedback.ts`), and a click that lands on an open screen
reaches that screen through the same dispatcher:

| Click | Display |
|---|---|
| Add project; sign-in setup and the debug pod | notification progress. Add project is cancellable ("Looking up…"; cancelling means the answer is not acted on, the request in flight is not aborted). Sign-in is not cancellable. |
| Palette Refresh | window progress ("Checking for updates…"); reports "Up to date" for a moment when no new data landed. It starts one forced fetch of the active pod (`AppStore.forceRefresh`), shared by every open screen, and clears the changeset screen's kept line counts. A failed fetch is an error message. |
| New changeset | the picker opens at once and is handed the pod data as a promise, so VS Code shows its own busy bar while it loads. |
| Symbol search in Add context | a quick pick with `busy = true` while the search runs. |
| Palette, key and status-bar commands on an open screen | the host makes a click id with the `h:` prefix (`AppRoute.command`), so the screen shows the stage line and ends it with done like a click in the page. |
| Links that open a web page (Open MR, Open issue) | pressed until `openExternal` answers (`openPage`); `false` becomes "Could not open the page". |

Refresh, in the sidebar, the palette and the dashboard, always fetches fresh data: a person who
presses it and sees old data concludes it is broken. Concurrent Refreshes share one fetch.

## The status bar shows only what is Verdict's

Spec §14 is drawn from a prototype that mocks the whole VS Code window, so its `⎇ branch` and
`✕ 1 ⚠ 0` segments belong to the editor's own git and problems indicators. Verdict contributes the
three the spec names as its own — review state, agent, and the keys hint — plus two that answer a
question only Verdict can answer: the 🔔 badge count, and whether background polling is paused and
until when. Both hide when there is nothing to say. Duplicating a native indicator is a bug, not
fidelity; a Verdict state the user can sit in for an hour with no way to check on it is also a bug.

## Anchoring: one matcher, three callers

`src/domain/anchor.ts` answers "the agent read this code at line N — is it still there?" for
re-anchoring after a push, for marking which findings went stale, and for placing in-diff editor
decorations. Matching is trim-insensitive (re-indentation is not a move) and, when the code repeats,
the occurrence nearest the original line wins. Findings whose code is gone come back as `lost`
rather than being silently re-pointed — a comment posted on a guessed line is worse than none.

Polling the head during triage never swaps the diff the agent read: comment positions must keep
carrying those refs until the reviewer explicitly re-anchors.

## Adding a provider — the checklist

1. Create `src/providers/<name>/` implementing `ScmProvider` + `Connection`.
2. Map errors onto the `ScmError` taxonomy; declare honest `capabilities`, a `Vocabulary`, a
   `HostDescriptor` and `authModesFor(instanceUrl)`.
3. Own your platform's **source-input grammar** inside the module. `resolveSource` takes the raw
   string, so no neutral code parses platform-specific URL shapes or id formats. GitLab's `/-/`
   separator, `groups/` prefix and numeric ids live in `providers/gitlab/sourceInput.ts`; GitHub's
   `owner/repo` and org forms live in `providers/github/sourceInput.ts`.
4. Write a `fake<Name>.ts` emulator over the same injected `FetchLike` seam, including a failing
   mode, so the tests need no network.
5. Make the shared **provider contract test suite** (`src/platform/contract`) pass against it,
   including `makeFailingConnection`. That suite passing *is* the definition of "provider added".
6. Register it in `src/registry.ts`.

Nothing else changes. If step 6 is not the only edit outside the new directory, the abstraction
has leaked — fix the leak, not the caller.

### When the platform's API and the contract disagree

They will. GitHub's batched review endpoint is all-or-nothing — one bad comment position rejects the
whole POST — while `SubmitResult` promises an outcome per comment. The provider absorbs the
mismatch; it does not push it upward and it does not lie about its capabilities:

1. Try the batch. This is the normal path and it produces the right artifact — one review on the
   pull request, not N loose comments.
2. On a **position-related** rejection, fall back to posting each comment individually for real
   per-comment outcomes, then post the summary and the approve/request-changes verdict as a
   comment-free review. A partial comment failure withholds the summary but never drops the verdict.
3. On a non-position rejection (auth, rate limit), nothing was attempted — throw the normalized
   error rather than returning a result of failures, which is what the contract specifies.

Declaring `batchedReview: false` would have been easier and would have been a lie. Always posting
individually would have been easier and would have produced the wrong artifact on the pull request.

The fallback only runs when something is already wrong, which makes it the path most likely to rot.
`makeFailingConnection` in the shared harness drives it on every test run for exactly that reason.

## What leaked, and what now stops it

Four things escaped the contract while GitLab was the only implementation. Each now has a mechanism,
not a convention:

| Leak | Mechanism |
| --- | --- |
| ~40 hardcoded nouns in user-visible strings | `src/ui/vocabulary.test.ts` (AST literal scan) |
| GitLab's URL grammar sitting in `platform/` | grammar owned by the provider; ESLint dependency rule |
| `{ instanceUrl, token }` assuming one auth shape | `Credential` union + `authModesFor` per host |
| Onboarding and the palette naming GitLab | `HostDescriptor` + `src/commands.test.ts` neutrality test |

### Credentials

`ConnectionConfig` carries a `Credential` union (`token` / `session` / `none`) rather than a bare
string, because recovery differs: a session token can be re-acquired silently after a 401, a personal
access token cannot — the user must reconnect. `authModesFor(instanceUrl)` is a method, not a static
list, because github.com and GitHub Enterprise Server are one provider with different auth available.

Secrets are keyed `codeVerdict.token.<providerId>.<host>` so two providers on one host cannot
overwrite each other. `readToken` falls back to the pre-provider key once and rewrites under the
scoped one, so existing pods are not silently signed out.

`app/connections.ts` stays free of `vscode`: the editor's account API is injected at activation via
`setSessionProvider`, and each provider declares its own `host.session.editorProviderId` and scopes.

## Testing strategy

- **Unit** (vitest): pure logic — thread-status derivation, summary composition, source-string
  parsing, criteria filtering.
- **Contract**: one reusable suite run against every provider. The fixture provider keeps it honest
  offline; the GitLab provider runs it against a fake `fetch` serving
  `spec/specs/Code Verdict - API fixtures.json`; the GitHub provider runs it against `fakeGitHub.ts`,
  whose payload shapes were captured from the live API rather than written from memory.
- **Enforcement**: `src/ui/vocabulary.test.ts` (no hardcoded platform nouns), `src/commands.test.ts`
  (the palette set, and no platform named in any static product-surface string), and the ESLint
  `no-restricted-imports` rule (only `src/registry.ts` imports a concrete provider).
- **Page behaviour** (jsdom): a test that asserts against a rendered HTML *string* cannot tell a
  wired control from a dead one — which is how the dashboard's ⟳ button came to be reported broken
  while every dashboard test passed. `src/ui/dashboardScript.test.ts` executes the real page script
  instead: construct `new JSDOM(renderX(...), { runScripts: 'dangerously', beforeParse })`, stub
  `acquireVsCodeApi` in `beforeParse`, dispatch the event, assert on what was posted. Two mechanics
  matter. Construct `JSDOM` by hand under the normal `node` environment — vitest's `jsdom`
  environment hands back a document whose scripts never ran, and switching the global `environment`
  in `vitest.config.ts` drags every other test file into a DOM it does not need. And pass a
  `VirtualConsole` that drops `jsdomError`: `REGIONS_SCRIPT` ends by restoring scroll, and jsdom
  does not implement `window.scrollTo`. A test that needs to *observe* scroll instead installs its
  own `window.scrollTo` double in `beforeParse` and redefines `scrollX`/`scrollY` over it
  (`dashboardScript.test.ts`), asserting on what was set and read back — never on layout, which
  jsdom does not do. Issue #43 tracks generalising this into a harness.
- **Click timing** (`npm run timing`, not part of `npm test`): how long after a click the reviewer
  sees any response, and how long until the work is done, with a simulated slow platform and a slow
  model. `src/testing/clickTiming.timing.ts` drives the real panels (`AppSurface`, the dashboard,
  review, posted-reviews, changeset, settings and tuning screens, the sidebar, `AppStore`,
  `ReviewRunManager` and the review harness) over the real GitLab provider, which talks to the
  emulator through `emulatorFetch(emulator, { latencyMs })`. The pieces in `src/testing/clickTiming.ts`:
  a fake webview that timestamps every `webview.html` assignment (a full render) and every
  `postMessage` (`verdict:regions` with a `routeKey` is a navigation patch, without one an in-place
  patch) and echoes `verdictReady` after each assignment as the real page does; `delayedModelTurn`,
  a scripted reviewer standing in for the model (no model call of any kind) that waits before its
  first output and before every later turn; and an investigation source that reads the emulator's
  diff with no delay, because production reads it from a local clone, not the platform. Everything
  runs on vitest fake timers, so a 45 second review takes milliseconds and the figures are exact for
  the simulated delays. Default delays are printed above the table: 300 ms per platform call (a
  second profile at 1000 ms) and a model that takes 3000 ms to first output and 2000 ms per later
  turn. Columns: *first visible* is the click to the first full render or patch that changes what the page shows (a repaint of
  exactly what is already there, nonce aside, is counted under *identical repaints* instead,
  because it is not a response);
  *first feedback* is the click to the first `verdict:stage` or `verdict:done` the extension posts to
  the page (C68; the harness stamps a click id on every click, as the page script would), target 0 ms;
  it is when the page is handed its first words, not when they paint, because no page script runs here;
  *done* is the click to the end of the work; *calls* are platform calls; *waves* are round trips on
  the critical path (a call that starts with none in flight), so `waves x platform ms` is the floor
  on *done* for platform-bound clicks; *max parallel* is the most calls in flight at once; *full
  renders*, *patches* and *nav patches* are whole-document assignments, in-place region patches and
  route swaps. A second table times the local rendering functions on the real clock. To add a click:
  add an `it` to the loop in `clickTiming.timing.ts` that opens the screen with `drive()` (a promise
  that waits on fake timers) and then calls `measure('<screen>:<message type>', profile, click)`.
  A later change that adds a pressed state or a placeholder can assert that *first visible* is below
  the platform delay for its row. Not covered: feedback the page draws itself at the click (the
  harness never runs page scripts; since C68 the shared click script in `theme.ts` marks every
  control that posts a click busy before it posts, and the dashboard's refresh button keeps its own
  spinner, so *first visible* overstates what the reviewer waits for; the page side is proven in
  `clickFeedbackScript.test.ts`), real webview load and layout, real model latency,
  `vscode.lm` model discovery, settings.json writes, and anything behind a QuickPick or input box
  (`switchPod`, `runReview`), which need a person.
- **Adversarial and limits** (the review harness): tests feed forged tool names, fabricated source
  ids, changed digests, another head's evidence, and oversized/unavailable provider content into a
  real attempt, and assert it cannot forge host instructions, complete without inspecting a file, or
  report a clean result on incomplete work. Persistence-inspection tests scan checkpoints, activity,
  and the trace channel for a raw prompt, a secret, or a full tool payload and fail if one is found.
  `harnessResume.test.ts` scans every resume-decision string for reconnection wording.
- **Extension host** (later): smoke tests via `@vscode/test-electron`.
