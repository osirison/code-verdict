/**
 * `ReviewRunSnapshot` and per-member snapshot types (task 2.2 of
 * `add-agentic-review-harness`, design.md D3).
 *
 * This is a new, additive domain type — it does not replace, alias, or
 * narrow `RunInput` in `src/app/reviewRunManager.ts`. D3's "`RunInput`
 * becomes a versioned `ReviewRunSnapshot`" describes where this migration is
 * headed across the whole change, not an edit made in this task: task 15.8
 * still names `RunInput` and only removes whole-diff capture from it, and
 * task 6.1 (a later section) is what actually replaces the mutable
 * run-input payload with a snapshot builder. Until then `RunInput` keeps
 * carrying what a runner call needs (UI labels, timeouts, the in-flight
 * step log), while `ReviewRunSnapshot` carries what evidence, resume and
 * completion validation need: immutable identity, revisions and digests.
 * Every field below is a primitive, digest, or a locally defined shape —
 * never an app-layer type (`AgentDescriptor`, `Attachment`, `ReviewContext`)
 * — so `src/domain/` does not gain a dependency on `src/app/`.
 */
import type { ChangeRequestRef } from '../platform/types';
import type { Criteria } from './types';
import type { EffortLevel } from './effort';
import type { AttemptNumber, LineageId, RunId } from './harnessLifecycle';

export type ReviewRunTargetKind = 'cr' | 'changeset';

/**
 * Which repository-policy file a resolved level's content came from. A level checks both, in this
 * order — `AGENTS.md` first, then `CLAUDE.md` — so `CLAUDE.md` serves as a fallback and companion,
 * never a silent alternative name for the same file: either can exist alone, or both can exist and
 * differ, and the reviewer is told which case held (owner-mandated: repo conventions are picked up
 * from whichever of the two files the repository actually uses).
 */
export type PolicyFileKind = 'agentsMd' | 'claudeMd';

/**
 * The file name behind each kind. Here rather than in whichever module renders first, because two
 * surfaces now name these files from host data — the bootstrap prompt's `## Repository policy` line
 * (`harnessModelSeam.ts`) and the run's own limitations (`harnessRuntime.ts`) — and two copies of
 * this mapping is how one of them ends up saying `CLAUDE.md` where the other says `claudeMd`.
 */
export const POLICY_FILE_NAMES: Readonly<Record<PolicyFileKind, string>> = Object.freeze({ agentsMd: 'AGENTS.md', claudeMd: 'CLAUDE.md' });

/**
 * An `AGENTS.md`/`CLAUDE.md` chain always starts at a member's own base-revision root.
 *
 * `present: true` now carries the composed root-policy `text` (not just its identity) — the change
 * that lets it reach the first model prompt at all — plus which file(s) it came from and, when both
 * exist, whether they agreed. `text`/`files`/`identical` are optional for one reason: a snapshot
 * written before this field existed recorded identity alone, and it is read that way (absent `text`
 * renders the identity-only line). Whether that text actually survives into a given turn's envelope
 * is a later, fit-time decision `BootstrapPolicySource` (`harnessBootstrap.ts`) makes and records —
 * this snapshot field always carries the full text the host resolved, never a fitted one.
 *
 * `present: false` used to fold two different situations — a directory the host actually checked and
 * found empty, and a directory the host could not check at all — into one indistinguishable line.
 * `unavailableReason` undoes that fold for the honest case: present when the host could not
 * determine presence either way (no source, capability withheld, or a read failure), and absent
 * entirely when the host checked both files and genuinely found neither.
 *
 * `companionUnavailable` is the same distinction one level down, on the `present` arm. A root where
 * `AGENTS.md` was read and `CLAUDE.md` failed to read used to be byte-identical to one where
 * `CLAUDE.md` was confirmed not to exist — same `files: ['agentsMd']`, same everything — so the
 * rules in the file nobody could read were dropped with nothing said. Set only for that mixed case,
 * naming the companion file kind (host data, never parsed from the reason text) and the reason,
 * and absent whenever both files were actually checked.
 *
 * `textOmittedReason` is a second, independent honesty escape hatch, set only by
 * `harnessRunStore.ts`'s `writeSnapshot` at persistence time — never by the resolver, and never seen
 * by a live prompt. A snapshot this large is used twice for very different purposes: fed once, in
 * memory, straight into the bootstrap envelope (`harnessAttempt.ts`'s `rootPoliciesFor`, uncapped —
 * that path is unaffected), and written once to the run store's on-disk record, which persists every
 * retained attempt's own full copy with no size discipline of its own. `text` beyond the store's
 * per-field byte cap is replaced with this reason at write time so a large `AGENTS.md`/`CLAUDE.md`
 * cannot inflate the stored record without limit; identity (`sourceId`/`digest`/`files`/`identical`)
 * is always kept either way, so a capped record is still distinguishable from a merely-absent one.
 */
export type ReviewRunAgentsPolicySource =
  | {
      readonly present: true;
      readonly sourceId: string;
      readonly digest: string;
      readonly text?: string;
      readonly files?: readonly PolicyFileKind[];
      readonly identical?: boolean;
      readonly textOmittedReason?: string;
      readonly companionUnavailable?: { readonly file: PolicyFileKind; readonly reason: string };
    }
  | { readonly present: false; readonly unavailableReason?: string };

/**
 * What a recorded `baseSha` means (`add-local-git-investigation` design.md
 * D4). The two are different commits whenever anything has landed on the
 * target branch since the change request was cut, and nothing in a 40-hex
 * string says which one it is.
 */
export type BaseRevisionKind = 'mergeBase' | 'targetBranchTip';

/**
 * Which source answered this member's five pinned investigation operations
 * (`add-local-git-investigation` design.md D5). Two of them exist: a local
 * object store this extension owns, and the provider connection itself.
 */
/**
 * What served a member's investigation.
 *
 * - `localGit` — a bare object store this extension owns, read by git. The only
 *   kind a connected pod can ever produce.
 * - `sample` — the demo pod's built-in sample change, which exists in no
 *   repository and on no remote, so there is nothing for git to read. Supplied
 *   by the host for that one pod; never selected in competition with anything.
 * - `provider` — a forge, answering the five pinned operations over its REST
 *   API. **Nothing writes this any more.** It stays in the union because stored
 *   snapshots carry it, and resume has to read one and refuse it with the
 *   source-changed reason rather than fail to parse a record it wrote itself.
 */
export type InvestigationSourceKind = 'localGit' | 'sample' | 'provider';

/**
 * The selected source, recorded on the member snapshot (task 9.4).
 *
 * It sits beside `providerCapabilitySignature` rather than replacing it: the
 * provider still serves change-request details, the head check and posting, so
 * both statements are true at once and each describes a different answerer.
 *
 * - `contractVersion` is the version of the neutral investigation contract the
 *   source answered under (`INVESTIGATION_CONTRACT_VERSION`), so a record says
 *   which shape of request and result it was written against.
 * - `capabilitySignature` signs the investigation capability set this attempt
 *   actually had for this member — the selected source's own declaration after
 *   the host's policy narrowed it — so a later attempt cannot silently gain a
 *   tool the recorded one did not have.
 */
export interface ReviewRunInvestigationSource {
  readonly kind: InvestigationSourceKind;
  readonly contractVersion: string;
  readonly capabilitySignature: string;
}

/** One explicit citable attachment, bound to the member that owns it. */
export interface ReviewRunAttachmentSnapshot {
  attachmentId: string;
  label: string;
  contentDigest: string;
}

/** What auto-derived context and explicit attachments this member's run carried. */
export interface ReviewRunContextSelections {
  autoContextEnabled: boolean;
  titleIncluded: boolean;
  descriptionIncluded: boolean;
  /** Individually removable per `review-context-controls`; the ids actually included, not just a count. */
  linkedItemIdsIncluded: readonly string[];
  /**
   * The linked-item numbers the reviewer switched off on the Run screen, so the
   * harness can refuse the model's own lookup of one of them. Written only when
   * there is at least one; **absent reads as empty** — every record that predates
   * the field had none to record, and nothing rewrites a stored run to add it.
   */
  linkedItemIdsRemoved?: readonly string[];
  attachments: readonly ReviewRunAttachmentSnapshot[];
}

/**
 * One repository within the run: an individual review has exactly one, a
 * changeset has one per member. Provider/host/repository/target identity
 * (D3) is `providerId` + `instanceUrl` + `ref`; changeset-member identity is
 * `memberId`.
 */
export interface ReviewRunMemberSnapshot {
  memberId: string;
  providerId: string;
  instanceUrl: string;
  ref: ChangeRequestRef;
  baseSha: string;
  /**
   * Which commit `baseSha` above is. Optional for exactly one reason: records
   * already on disk predate the field, and they were all written when
   * `baseSha` was the target-branch tip. Read it through
   * `baseRevisionKindOf()` — never `?? something` at a call site, or the
   * default stops being one decision.
   */
  baseRevisionKind?: BaseRevisionKind;
  headSha: string;
  /**
   * Which source served this member's investigation, selected once before any
   * model work (task 9.1). Optional for the same single reason
   * `baseRevisionKind` is: records already on disk predate the field, and every
   * one of them was served by the provider, because nothing else existed. Read
   * it through `investigationSourceKindOf()`.
   */
  investigationSource?: ReviewRunInvestigationSource;
  providerCapabilitySignature: string;
  rootAgentsPolicy: ReviewRunAgentsPolicySource;
  context: ReviewRunContextSelections;
}

/**
 * The meaning a member snapshot's `baseSha` carries.
 *
 * Absence is a fact, not an unknown: every snapshot written before
 * `add-local-git-investigation` used the target-branch tip by construction
 * (GitHub reported `pull.base.sha`), so a stored record with no
 * `baseRevisionKind` is a record of a target-branch tip and is read as one.
 * Resume compares the meaning before it compares the commit (task 9.5), and
 * this is the single place that decision lives.
 */
export function baseRevisionKindOf(member: Pick<ReviewRunMemberSnapshot, 'baseRevisionKind'>): BaseRevisionKind {
  return member.baseRevisionKind ?? 'targetBranchTip';
}

/**
 * Which source a member snapshot's evidence came from.
 *
 * Absence is a fact here too: every snapshot written before
 * `add-local-git-investigation` was served by the provider connection, because
 * it was the only thing that could answer an investigation operation. So a
 * stored record with no `investigationSource` is a record of a provider-served
 * attempt and is read as one — and a resumed attempt that would now use the
 * local source compares as a source change (task 9.5), which is exactly what it
 * is.
 *
 * Only the kind has a defined meaning for an absent field: the contract version
 * and capability signature of a record that predates them were never written
 * down, and inventing values for them would put two claims in a record that
 * only ever made one. Resume compares the kind and nothing else here (task 9.5).
 */
export function investigationSourceKindOf(member: Pick<ReviewRunMemberSnapshot, 'investigationSource'>): InvestigationSourceKind {
  return member.investigationSource?.kind ?? 'provider';
}

/** Absent entirely for the demo agent, which calls no model. */
export interface ReviewRunModelCapabilitySnapshot {
  vendor: string;
  family: string;
  maxInputTokens?: number;
}

/**
 * Captured once, before admission dispatch, and never re-read: a pod switch,
 * a criteria edit or an agent-file change after this point cannot reach an
 * attempt already using this snapshot (D3).
 */
export interface ReviewRunSnapshot {
  schemaVersion: string;
  runId: RunId;
  lineageId: LineageId;
  attempt: AttemptNumber;
  createdAt: string;
  targetKind: ReviewRunTargetKind;
  /** Present only when `targetKind` is `'changeset'`. */
  changesetId?: string;
  members: readonly ReviewRunMemberSnapshot[];
  agentId: string;
  /** The resolved instruction text itself, so a resumed attempt never re-reads a possibly-changed agent file. */
  agentInstructions: string;
  agentInstructionsDigest: string;
  personaLabel: string;
  /** Absent only for the demo agent. */
  modelId?: string;
  modelCapability?: ReviewRunModelCapabilitySnapshot;
  effort: EffortLevel;
  effortInstructionDigest: string;
  criteria: Criteria;
  extraInstructionsDigest: string;
  toolContractVersion: string;
  harnessPolicyVersion: string;
}
