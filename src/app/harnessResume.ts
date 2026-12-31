/**
 * Resume compatibility, evidence reuse, interruption, and restart — the
 * decision layer for tasks 11.5-11.7 of `add-agentic-review-harness`,
 * design.md D2/D3/D8/D13, spec `background-review-runs` ("A run that could
 * not survive a restart is reported as interrupted").
 *
 * This module makes no I/O of its own, holds no live collaborator, and
 * imports nothing from `src/providers/` or `vscode`: every function here is
 * a pure decision (or a pure transform of already-persisted data) over
 * values a caller already has — a stored `ReviewRunSnapshot`, a stored
 * `PersistedCheckpoint`, a freshly-built candidate `ReviewRunSnapshot` for
 * what a new attempt would use right now, and (for evidence reuse) an
 * `EvidenceLedger` the caller already constructed for the new attempt. That
 * is deliberate: wiring a live resumed `HarnessAttempt` — minting the new
 * attempt's identifiers, constructing its ledger/dispatcher/`Connection`s,
 * executing any refetches this module says are required, and actually
 * starting `createHarnessAttempt` — is runtime integration (task 12.1), not
 * this pass. What this module hands that integration is exactly the pure
 * decision plus data it needs to do so honestly.
 *
 * **REUSE, DO NOT REINVENT.** Every dimension check below compares fields
 * `ReviewRunSnapshot` (task 2.2) and `PersistedCheckpoint` (task 11.2)
 * already carry; nothing here re-derives a value those types do not already
 * store. Evidence reuse calls the evidence ledger's own
 * `importRetainedSource` (task 7.4) and reads its refusal outcome directly —
 * no second digest or content check. Closing a lost attempt as interrupted
 * calls `harnessCheckpoint.ts`'s `closeCheckpointAsTerminal`, which reuses
 * `appendActivityEvent`'s existing sanitizer/validation and
 * `compactActivity`'s existing bound accounting — this module supplies only
 * the terminal fact's content (lifecycle, completeness, and one bounded
 * `Limitation`), never a second activity-mutation path.
 *
 * **D13's rule that matters most, restated as a type-level fact:** nothing
 * in this module ever produces a value that lets a caller treat a resume as
 * anything but a brand new attempt number in the same lineage. There is no
 * function here that "reattaches" or "reconnects" a prior attempt — the only
 * two shapes a caller can act on are `{ kind: 'compatible', payload,
 * startAction }` (start attempt N+1 fresh, seeded from N's checkpoint) and
 * `{ kind: 'incompatible', reasons }` (offer a fresh restart: a new
 * `ReviewRunSnapshot` under a new `lineageId`, attempt 1, built the ordinary
 * way through `buildReviewRunSnapshot` — nothing here is required for that
 * path beyond what already exists, and nothing here can accidentally carry
 * old evidence, findings, or coverage into it, because a fresh restart never
 * calls any function in this module at all). Every user-facing string this
 * module produces is asserted against a forbidden-wording test in
 * `harnessResume.test.ts` ("reconnect", "reattach", "resum(e/ed/ing)",
 * "continu(e/ed/ing/ation)", "still connected", "same session/stream/attempt",
 * "picks ... back up" — none may ever appear).
 *
 * **Two resume shapes, not one.** "Preserve... budget consumed so far" (task
 * 11.6, restated on `ResumePayload` below) is the contract for a checkpoint
 * the activation sweep closed as `interrupted` — a crash. A checkpoint from a
 * live `failed` terminal attempt (this codebase's other source of a
 * resumable checkpoint, most commonly a completion-gate blocker such as
 * budget exhaustion) is a distinct case this module names explicitly as
 * `ResumeBudgetMode: 'fresh'` (`resumeBudgetModeFor`, `ResumePayload.
 * budgetMode`) — every other field of `ResumePayload` (plan, coverage,
 * candidates, evidence) still carries forward identically either way; only
 * budget consumption does not, so a reviewer who stopped only because the
 * pool ran dry actually gets one to spend on the new attempt.
 */
import { canonicalStringify } from './contentDigest';
import { closeCheckpointAsTerminal, computeSnapshotDigest, requiredSourceIds, type PersistedCheckpoint, type RetryState } from './harnessCheckpoint';
import { sanitizePublicText } from './harnessActivitySanitizer';
import type { ActivityFact } from './harnessActivityLog';
import type { TrackedCandidate } from './harnessCandidateValidation';
import type { BudgetConsumption, CompletionBlocker, MemberCoverage } from '../domain/harnessCoverage';
import type { EvidenceLedger, RegistrationRefusal, RetainedEvidenceRecord } from './harnessEvidenceLedger';
import type { Limitation, Plan, RunPhase } from '../domain/harnessActivity';
import type { AttemptNumber } from '../domain/harnessLifecycle';
import {
  baseRevisionKindOf,
  investigationSourceKindOf,
  type BaseRevisionKind,
  type InvestigationSourceKind,
  type ReviewRunAttachmentSnapshot,
  type ReviewRunMemberSnapshot,
  type ReviewRunSnapshot,
} from '../domain/reviewRunSnapshot';

// ---- Dimension codes (task 11.5) -----------------------------------------------------

/**
 * Every dimension task 11.5 names, as it maps onto `ReviewRunSnapshot`'s own
 * fields (see that type's doc comment for the field list this mirrors).
 * `checkpointIntegrity` is the one dimension that is not a snapshot-field
 * comparison — it is "is the stored checkpoint itself well-formed and still
 * hashes to what it claims" (task 11.5's "digests" and "checkpoint version").
 * "Required exact evidence" (also named in 11.5) deliberately has no code
 * here: per the correctness rule, a retained source that fails to reimport
 * is never a resume blocker by itself — see `importRetainedEvidence` below,
 * which reports it as a per-source refetch decision instead.
 */
export const RESUME_INCOMPATIBILITY_CODES = [
  'checkpointIntegrity',
  'lineageIdentity',
  'schemaVersion',
  'toolContractVersion',
  'harnessPolicyVersion',
  'repositoryIdentity',
  'headRevision',
  'model',
  'agentInstructions',
  'persona',
  'effort',
  'criteria',
  'extraInstructions',
  'contextSelections',
  'attachmentDigests',
  'providerCapabilitySignature',
  // `add-local-git-investigation` task 9.5. Two dimensions, not one, because
  // they fail for different reasons and a reviewer can act on only one of them:
  // the source that produced the evidence, and what the recorded base commit
  // was taken to mean.
  'investigationSource',
  'baseRevisionMeaning',
] as const;

export type ResumeIncompatibilityCode = (typeof RESUME_INCOMPATIBILITY_CODES)[number];

/** Bounds and validates a reason's message the same way `appendActivityEvent` would (`harnessActivityLog.ts`'s own `sanitizeLimitations`) — defense in depth: every message here is already a short, safe, our-own-template string, never raw snapshot content. */
function reason(code: ResumeIncompatibilityCode, message: string): Limitation {
  return { code, message: sanitizePublicText(message) ?? 'A checkpoint compatibility check failed.' };
}

// ---- Checkpoint integrity (task 11.5 "versions, digests") ---------------------------

/**
 * Structural/digest integrity of the checkpoint a resume would build on —
 * separate from whether it still matches the *current* world (that is
 * `checkSnapshotCompatibility` below). A checkpoint already marked
 * incompatible by 11.4's retention bound folds its own reasons in verbatim
 * rather than being re-derived.
 */
export function checkCheckpointIntegrity(storedSnapshot: ReviewRunSnapshot, checkpoint: PersistedCheckpoint): readonly Limitation[] {
  const reasons: Limitation[] = [];
  if (checkpoint.lineageId !== storedSnapshot.lineageId || checkpoint.attempt !== storedSnapshot.attempt) {
    reasons.push(
      reason(
        'checkpointIntegrity',
        `The stored checkpoint belongs to lineage ${checkpoint.lineageId} attempt ${checkpoint.attempt}, not the snapshot's own lineage ${storedSnapshot.lineageId} attempt ${storedSnapshot.attempt}.`,
      ),
    );
  }
  if (computeSnapshotDigest(storedSnapshot) !== checkpoint.snapshotDigest) {
    reasons.push(reason('checkpointIntegrity', 'The stored snapshot no longer hashes to the digest its checkpoint recorded; a new attempt cannot trust this checkpoint.'));
  }
  if (!checkpoint.compatible) {
    for (const retentionReason of checkpoint.incompatibilityReasons) {
      reasons.push(reason('checkpointIntegrity', retentionReason));
    }
    if (checkpoint.incompatibilityReasons.length === 0) {
      reasons.push(reason('checkpointIntegrity', 'The stored checkpoint is marked incompatible.'));
    }
  }
  return reasons;
}

// ---- Snapshot-vs-snapshot compatibility (task 11.5's remaining dimensions) ----------

/**
 * Plain words for the two fields task 9.5 compares, written once so a reason
 * cannot name the same thing two ways. Neither carries an identifier a reviewer
 * would have to look up: what matters to them is that the answer came from
 * somewhere else, not what the host calls it.
 */
const SOURCE_LABELS: Record<InvestigationSourceKind, string> = {
  localGit: 'a local copy of the repository',
  sample: 'built-in sample data',
  // Nothing writes this any more — no source asks a platform for a diff. It is
  // here because checkpoints written before that change carry it, and the whole
  // point of comparing the kind is to tell a reviewer, in words, that a resumed
  // attempt would be reading from somewhere else than the stored one did.
  provider: 'the platform this change request lives on',
};

const BASE_REVISION_LABELS: Record<BaseRevisionKind, string> = {
  mergeBase: 'the commit this change branched from',
  targetBranchTip: 'the tip of the target branch',
};

function sortedIds(ids: readonly string[]): readonly string[] {
  return [...ids].sort();
}

function attachmentKey(attachment: ReviewRunAttachmentSnapshot): string {
  return `${attachment.attachmentId}:${attachment.contentDigest}`;
}

function checkMemberDimensions(stored: ReviewRunMemberSnapshot, candidate: ReviewRunMemberSnapshot, reasons: Limitation[]): void {
  if (stored.providerId !== candidate.providerId || stored.instanceUrl !== candidate.instanceUrl || stored.ref.repoId !== candidate.ref.repoId || stored.ref.number !== candidate.ref.number) {
    reasons.push(reason('repositoryIdentity', `Member ${stored.memberId}'s provider or repository identity changed.`));
  }
  // `add-local-git-investigation` task 9.5, and the order is the point: what
  // the recorded commit *means* is compared before the commit itself, because
  // comparing two 40-hex strings first answers the wrong question when the
  // meaning behind them changed. Nothing in a sha says whether it is a merge
  // base or the tip of a target branch.
  if (investigationSourceKindOf(stored) !== investigationSourceKindOf(candidate)) {
    reasons.push(
      reason(
        'investigationSource',
        `Member ${stored.memberId}'s investigation was served by ${SOURCE_LABELS[investigationSourceKindOf(stored)]} and would now be served by ${SOURCE_LABELS[investigationSourceKindOf(candidate)]}. The two do not produce interchangeable evidence: the same file's diff has different bytes and the same change has a different list of files, so a new attempt starts over rather than mixing them.`,
      ),
    );
  }
  const storedBaseKind = baseRevisionKindOf(stored);
  const candidateBaseKind = baseRevisionKindOf(candidate);
  if (storedBaseKind !== candidateBaseKind) {
    // Design D4's two branches, and only one of them is a reason. When the
    // commit is byte-identical, the pair of commits the stored evidence was
    // computed over is the pair this attempt would compute over — so the
    // meaning alone settles nothing and the new attempt simply records the
    // current one (`buildReviewRunSnapshot` writes `mergeBase` for every
    // snapshot it builds).
    if (stored.baseSha !== candidate.baseSha) {
      reasons.push(
        reason(
          'baseRevisionMeaning',
          `Member ${stored.memberId}'s base revision was recorded as ${BASE_REVISION_LABELS[storedBaseKind]} and this attempt's is ${BASE_REVISION_LABELS[candidateBaseKind]}, so the stored commit was written under the earlier meaning and the two describe different commits.`,
        ),
      );
    }
  } else if (stored.baseSha !== candidate.baseSha) {
    // The same meaning, a different commit — the ordinary "the base moved"
    // fact, and the only case this wording is true for. Reporting it for a
    // changed *meaning* would tell a reviewer their target branch moved when
    // nothing of the sort happened.
    reasons.push(reason('headRevision', `Member ${stored.memberId}'s base revision changed from ${stored.baseSha} to ${candidate.baseSha}.`));
  }
  if (stored.headSha !== candidate.headSha) {
    reasons.push(reason('headRevision', `Member ${stored.memberId}'s head revision changed from ${stored.headSha} to ${candidate.headSha}.`));
  }
  if (stored.providerCapabilitySignature !== candidate.providerCapabilitySignature) {
    reasons.push(reason('providerCapabilitySignature', `Member ${stored.memberId}'s provider capability signature changed.`));
  }
  const storedContext = { autoContextEnabled: stored.context.autoContextEnabled, titleIncluded: stored.context.titleIncluded, descriptionIncluded: stored.context.descriptionIncluded, linkedItemIdsIncluded: sortedIds(stored.context.linkedItemIdsIncluded), linkedItemIdsRemoved: sortedIds(stored.context.linkedItemIdsRemoved ?? []) };
  const candidateContext = { autoContextEnabled: candidate.context.autoContextEnabled, titleIncluded: candidate.context.titleIncluded, descriptionIncluded: candidate.context.descriptionIncluded, linkedItemIdsIncluded: sortedIds(candidate.context.linkedItemIdsIncluded), linkedItemIdsRemoved: sortedIds(candidate.context.linkedItemIdsRemoved ?? []) };
  if (canonicalStringify(storedContext) !== canonicalStringify(candidateContext)) {
    reasons.push(reason('contextSelections', `Member ${stored.memberId}'s context selection changed.`));
  }
  const storedAttachments = sortedIds(stored.context.attachments.map(attachmentKey));
  const candidateAttachments = sortedIds(candidate.context.attachments.map(attachmentKey));
  if (canonicalStringify(storedAttachments) !== canonicalStringify(candidateAttachments)) {
    reasons.push(reason('attachmentDigests', `Member ${stored.memberId}'s attachment set changed.`));
  }
}

/**
 * Every dimension task 11.5 names that is a direct comparison between what a
 * resumed attempt would use right now (`candidate`, built by the caller
 * exactly the way an ordinary new run's snapshot is built — through
 * `buildReviewRunSnapshot`, with the current head, current agent/model/
 * capabilities) and what the lost attempt actually used (`stored`).
 */
export function checkSnapshotCompatibility(stored: ReviewRunSnapshot, candidate: ReviewRunSnapshot): readonly Limitation[] {
  const reasons: Limitation[] = [];

  // D2's "the rule that matters most": a resumed attempt is a new attempt number in the *same*
  // lineage, never a different run or lineage. Nothing else below can catch a caller that built
  // `candidate` from the wrong run — this is the one structural guard for it.
  if (stored.runId !== candidate.runId || stored.lineageId !== candidate.lineageId) {
    reasons.push(reason('lineageIdentity', 'A new attempt from this checkpoint must stay in the same run and lineage the checkpoint belongs to.'));
  }

  if (stored.schemaVersion !== candidate.schemaVersion) reasons.push(reason('schemaVersion', `Snapshot schema version changed from ${stored.schemaVersion} to ${candidate.schemaVersion}.`));
  if (stored.toolContractVersion !== candidate.toolContractVersion) {
    reasons.push(reason('toolContractVersion', `Host tool contract version changed from ${stored.toolContractVersion} to ${candidate.toolContractVersion}.`));
  }
  if (stored.harnessPolicyVersion !== candidate.harnessPolicyVersion) {
    reasons.push(reason('harnessPolicyVersion', `Harness policy version changed from ${stored.harnessPolicyVersion} to ${candidate.harnessPolicyVersion}.`));
  }
  if (stored.targetKind !== candidate.targetKind || stored.changesetId !== candidate.changesetId) {
    reasons.push(reason('repositoryIdentity', 'The run target changed between an individual review and a changeset, or the changeset identity changed.'));
  }
  const storedMemberIds = sortedIds(stored.members.map((member) => member.memberId));
  const candidateMemberIds = sortedIds(candidate.members.map((member) => member.memberId));
  if (canonicalStringify(storedMemberIds) !== canonicalStringify(candidateMemberIds)) {
    reasons.push(reason('repositoryIdentity', 'The set of members in this run changed.'));
  } else {
    const candidateByMemberId = new Map(candidate.members.map((member) => [member.memberId, member] as const));
    for (const storedMember of stored.members) {
      const candidateMember = candidateByMemberId.get(storedMember.memberId);
      if (candidateMember) checkMemberDimensions(storedMember, candidateMember, reasons);
    }
  }

  if (stored.agentId !== candidate.agentId || stored.agentInstructionsDigest !== candidate.agentInstructionsDigest) {
    reasons.push(reason('agentInstructions', 'The selected agent or its resolved instructions changed.'));
  }
  if (stored.personaLabel !== candidate.personaLabel) reasons.push(reason('persona', `Persona changed from "${stored.personaLabel}" to "${candidate.personaLabel}".`));
  if (stored.modelId !== candidate.modelId || canonicalStringify(stored.modelCapability) !== canonicalStringify(candidate.modelCapability)) {
    reasons.push(reason('model', 'The selected model or its capability metadata changed.'));
  }
  if (stored.effort !== candidate.effort || stored.effortInstructionDigest !== candidate.effortInstructionDigest) {
    reasons.push(reason('effort', `Thinking effort changed from ${stored.effort} to ${candidate.effort}.`));
  }
  const storedCriteriaCore = { severityFloor: stored.criteria.severityFloor, categories: sortedIds(stored.criteria.categories), minConfidence: stored.criteria.minConfidence };
  const candidateCriteriaCore = { severityFloor: candidate.criteria.severityFloor, categories: sortedIds(candidate.criteria.categories), minConfidence: candidate.criteria.minConfidence };
  if (canonicalStringify(storedCriteriaCore) !== canonicalStringify(candidateCriteriaCore)) {
    reasons.push(reason('criteria', 'Review criteria (severity floor, categories, or minimum confidence) changed.'));
  }
  if (stored.extraInstructionsDigest !== candidate.extraInstructionsDigest) {
    reasons.push(reason('extraInstructions', 'Extra review instructions changed.'));
  }

  return reasons;
}

// ---- The top-level compatibility check (task 11.5) -----------------------------------

export interface ResumeCompatibilityInput {
  readonly storedSnapshot: ReviewRunSnapshot;
  readonly checkpoint: PersistedCheckpoint;
  /** What a new attempt would use right now, built the ordinary way by the caller (`buildReviewRunSnapshot`) — never re-resolved by this module. */
  readonly candidateSnapshot: ReviewRunSnapshot;
}

export interface ResumeCompatibilityResult {
  readonly compatible: boolean;
  /** Every failing dimension, not the first (task 11.7) — possibly more than one reason per dimension (e.g. two members each with a changed head). */
  readonly reasons: readonly Limitation[];
}

export function evaluateResumeCompatibility(input: ResumeCompatibilityInput): ResumeCompatibilityResult {
  const reasons = [...checkCheckpointIntegrity(input.storedSnapshot, input.checkpoint), ...checkSnapshotCompatibility(input.storedSnapshot, input.candidateSnapshot)];
  return { compatible: reasons.length === 0, reasons };
}

// ---- Evidence reuse (task 11.6: refetch rather than claim stale evidence is visible) --

export interface EvidenceReuseOutcome {
  readonly priorSourceId: string;
  /** Whether a currently-accepted finding actually cites this source (`requiredSourceIds`) — a refusal here must be refetched before citation revalidation; an unrequired refusal can be left for the model to ask for again. */
  readonly requiredByCitation: boolean;
  readonly outcome:
    | { readonly kind: 'reused' }
    | { readonly kind: 'refetchRequired'; readonly code: RegistrationRefusal; readonly reason: Limitation; readonly priorMetadata: RetainedEvidenceRecord };
}

/**
 * D8/11.6: "A resume may import a persisted source only when its exact
 * content is retained and its digest and snapshot still match. Otherwise the
 * new attempt refetches it and records a new source linked to the prior
 * metadata." This function is the whole decision: it calls the evidence
 * ledger's own `importRetainedSource` for every retained record and reports
 * its refusal outcome directly — never a second digest or content check.
 * `ledger` must already be the *new* attempt's ledger (constructed by the
 * caller, task 12.1); a successful import lands in it as a side effect,
 * exactly as it would for a fresh registration.
 */
export function importRetainedEvidence(
  ledger: EvidenceLedger,
  retained: readonly RetainedEvidenceRecord[],
  candidates: readonly TrackedCandidate[],
): readonly EvidenceReuseOutcome[] {
  const required = requiredSourceIds(candidates);
  return retained.map((record): EvidenceReuseOutcome => {
    const requiredByCitation = required.has(record.sourceId);
    const outcome = ledger.importRetainedSource(record);
    if (outcome.ok) return { priorSourceId: record.sourceId, requiredByCitation, outcome: { kind: 'reused' } };
    return {
      priorSourceId: record.sourceId,
      requiredByCitation,
      outcome: {
        kind: 'refetchRequired',
        code: outcome.code,
        reason: { code: outcome.code, message: sanitizePublicText(outcome.message) ?? 'This retained source must be fetched again.' },
        priorMetadata: record,
      },
    };
  });
}

// ---- Interrupting the lost attempt (task 11.6) ---------------------------------------

/**
 * Whatever validated findings survive on the lost attempt's last checkpoint
 * determine whether it closes with completeness `partial` or `none` — the
 * same "cancellation preserves only already-validated findings, as partial"
 * reasoning `harnessAttempt.ts`'s own persistence step uses for cancellation,
 * applied here because a checkpoint has no live inventory/coverage to run a
 * real completion evaluation against.
 */
export function computeInterruptedCompleteness(candidates: readonly TrackedCandidate[]): 'partial' | 'none' {
  return candidates.some((candidate) => candidate.state === 'accepted' && candidate.finding !== undefined) ? 'partial' : 'none';
}

/** No "reconnect"/"resume"/"continue" wording anywhere here (see the file header) — only that this attempt is now closed. */
export function interruptedLimitation(attempt: AttemptNumber, phase: RunPhase): Limitation {
  return {
    code: 'interruptedByRestart',
    message:
      sanitizePublicText(`Attempt ${attempt} did not survive an extension restart. It stopped during the ${phase} phase and is now closed as interrupted.`) ??
      `Attempt ${attempt} is interrupted.`,
  };
}

/**
 * Closes the lost attempt's *own* last checkpoint as `interrupted` (D13:
 * "Activation closes every persisted nonterminal attempt as `interrupted`
 * before rendering") — the same attempt number, never a new one; the new
 * attempt this lineage may later get is a separate act
 * (`describeResumeStart`/`decideResume` below). `undefined` exactly when
 * `closeCheckpointAsTerminal` returns `undefined`: already terminal (a
 * completed run leaves no interrupted marker), or the fact/context failed
 * validation.
 */
export function closeAttemptAsInterrupted(
  latest: PersistedCheckpoint,
  context: { checkpointId: string; occurredAt: string },
  policy: Parameters<typeof closeCheckpointAsTerminal>[2],
): PersistedCheckpoint | undefined {
  const completeness = computeInterruptedCompleteness(latest.candidates);
  const terminalFact: Extract<ActivityFact, { kind: 'terminalResult' }> = {
    kind: 'terminalResult',
    lifecycle: 'interrupted',
    completeness,
    limitations: [interruptedLimitation(latest.attempt, latest.phase)],
  };
  return closeCheckpointAsTerminal(latest, { checkpointId: context.checkpointId, occurredAt: context.occurredAt, reason: 'attemptInterrupted', terminalFact }, policy);
}

// ---- Starting the new attempt (task 11.6: "a new attempt number in the same lineage") --

export function nextAttemptNumber(prior: AttemptNumber): AttemptNumber {
  return prior + 1;
}

/**
 * Which cause, if any, the prior attempt's own terminal record supports being
 * named out loud. Deliberately not `ResumeBudgetMode`: the two answer different
 * questions, and conflating them is what made the `'fresh'` sentence false.
 * `resumeBudgetModeFor` answers "does the new attempt's pool start empty",
 * which `runPersisting`'s `'failed'`/`'phaseBoundary'` pair settles on its own;
 * this answers "why did the prior attempt stop", which that same pair does not
 * settle at all — `runPersisting` stamps it for ANY completion-ineligible
 * attempt, so it covers every one of `COMPLETION_BLOCKERS`, of which exactly
 * the two below are budget-shaped, and `finalizeBootstrapFailure` (an orderly
 * "this attempt cannot even start", no blocker at all) stamps it too.
 *
 * `'unstated'` is not "nothing went wrong" — it is "this record names no cause
 * a sentence may repeat", the honest answer for the other thirteen blockers,
 * for a bootstrap failure, for `finalizeEscapedError`'s crash record, and for
 * any checkpoint written before a terminal fact existed to read.
 */
export type PriorAttemptEnding = 'interrupted' | 'budgetExhausted' | 'timedOut' | 'unstated';

/**
 * The only two `COMPLETION_BLOCKERS` whose own meaning is a cause a reviewer
 * can be told in one clause, in the order they are read: a spent pool is the
 * more specific fact when an attempt both ran out of budget and ran long, and
 * `evaluateCompletion` can genuinely report both at once. Typed as
 * `CompletionBlocker` so renaming a blocker code breaks the build here rather
 * than silently demoting a named cause to `'unstated'`.
 */
const BUDGET_SHAPED_ENDINGS: readonly (readonly [CompletionBlocker, PriorAttemptEnding])[] = [
  ['budgetExhausted', 'budgetExhausted'],
  ['timeout', 'timedOut'],
];

/**
 * What the checkpoint actually records about its own attempt's ending — the
 * one input `describeResumeStart`'s cause clause is allowed to have, so the
 * sentence cannot assert a cause the data does not carry (`fresh-resume-
 * narrates-budget-exhaustion-for-non-budget-failure`).
 *
 * Two fields, read for the same reasons their existing readers give:
 *
 * - Lifecycle comes from `intendedTerminal` before `projection.lifecycle`, the
 *   same order `resumeBudgetModeFor` and `isCheckpointTerminal` already use
 *   (`IntendedTerminal`'s own doc comment: a late/out-of-order activity event
 *   can misclassify a genuinely terminal checkpoint's re-derived projection).
 *   Only `closeAttemptAsInterrupted` ever writes `'interrupted'`, so that
 *   lifecycle alone is the whole evidence for the interrupted clause.
 * - The cause comes from `projection.result`, NOT `projection.limitations`.
 *   Both are re-derived from the same activity, but `result` is the last
 *   `terminalResult`'s own limitation set while `limitations` is the last
 *   `partialResult` OR `terminalResult`'s — so one trailing `partialResult`
 *   would hand this function a mid-run limitation set to name a terminal
 *   cause from. The blocker codes here are written by `blockerLimitation`
 *   into exactly that terminal fact.
 */
export function priorAttemptEndingFor(checkpoint: PersistedCheckpoint): PriorAttemptEnding {
  const lifecycle = checkpoint.intendedTerminal?.lifecycle ?? checkpoint.projection.lifecycle;
  if (lifecycle === 'interrupted') return 'interrupted';
  const codes = new Set((checkpoint.projection.result?.limitations ?? []).map((limitation) => limitation.code));
  for (const [blocker, ending] of BUDGET_SHAPED_ENDINGS) {
    if (codes.has(blocker)) return ending;
  }
  return 'unstated';
}

/** One clause, and never more than the `ending` it was handed actually establishes. */
function priorEndingClause(priorAttempt: AttemptNumber, ending: PriorAttemptEnding): string {
  switch (ending) {
    case 'interrupted':
      return `Attempt ${priorAttempt} is interrupted`;
    case 'budgetExhausted':
      return `Attempt ${priorAttempt} ended when its budget ran out`;
    case 'timedOut':
      return `Attempt ${priorAttempt} ended when it reached its time limit`;
    case 'unstated':
      return `Attempt ${priorAttempt} ended without completing`;
  }
}

/**
 * The public narrative for the new attempt's activity (task 11.8's
 * "no-reconnect wording", spec: "activity and evidence identify the attempt
 * boundary"). The string itself is final: it is asserted, post-sanitizer, in
 * `harnessResume.test.ts`.
 *
 * Two independent facts, from two separate derivations over the same
 * checkpoint, because one cannot be read off the other:
 *
 * - `budgetMode` (`resumeBudgetModeFor`) decides only the closing "and a fresh
 *   budget" clause, which is true of every `'fresh'` resume whatever ended the
 *   prior attempt.
 * - `ending` (`priorAttemptEndingFor`) decides the cause clause, and defaults
 *   to `'unstated'` precisely so a caller that derives nothing says nothing:
 *   the neutral sentence is true of every terminal checkpoint, so the worst a
 *   future caller can do by omission is under-report. It was the previous
 *   hardcoded pairing — `'fresh'` asserting an exhausted budget — that told
 *   reviewers a cause their run's record did not carry, since `runPersisting`
 *   stamps that same `'failed'`/`'phaseBoundary'` pair for every
 *   completion-ineligible attempt.
 *
 * Each sentence names only what actually happened to its own prior attempt: a
 * checkpoint the sweep closed as `interrupted` is the one shape called
 * interrupted, an exhausted pool is named only when the terminal record lists
 * that blocker, and anything else ended "without completing". No branch says
 * "resume" or "continue" (D13's own rule, this file's own FORBIDDEN-wording
 * test).
 */
export function describeResumeStart(
  priorAttempt: AttemptNumber,
  newAttempt: AttemptNumber,
  priorPhase: RunPhase,
  budgetMode: ResumeBudgetMode = 'carryForward',
  ending: PriorAttemptEnding = 'unstated',
): string {
  const freshBudget = budgetMode === 'fresh' ? ' and a fresh budget' : '';
  return `Starting attempt ${newAttempt} in this lineage from the checkpoint attempt ${priorAttempt} left during the ${priorPhase} phase. ${priorEndingClause(priorAttempt, ending)}; this is a new attempt with its own model and tool session${freshBudget}.`;
}

// ---- What section 12 carries forward into the new attempt (task 11.6) ---------------

/**
 * Which of the two resume shapes a checkpoint calls for — never a caller-supplied flag, so a resume
 * of a lineage the caller mislabels cannot silently pick the wrong one.
 *
 * The signal is `checkpoint.reason` (`CHECKPOINT_REASONS`, `harnessAttempt.ts`), not
 * `checkpoint.projection.lifecycle` alone — a `'failed'` lifecycle is not by itself evidence of an
 * orderly, budget-exhaustion-shaped ending: `harnessAttempt.ts`'s own `finalizeEscapedError` (a
 * genuine unhandled-error catch-all, e.g. a real crash) *also* writes a `'failed'` terminal
 * checkpoint, tagged `reason: 'attemptFailed'` specifically so a reader downstream (this function)
 * can tell "the completion gate orderly refused" apart from "something crashed and this is a
 * best-effort record of it" without re-deriving the distinction from the limitations text. Verified
 * directly: `harnessRuntime.test.ts`'s own crash-resume fixture (a thrown error mid-attempt, caught
 * by `finalizeEscapedError` before the activation sweep ever runs) leaves a checkpoint with
 * `projection.lifecycle === 'failed'` and `reason === 'attemptFailed'` — exactly the shape this
 * function must still classify as `'carryForward'`, not the new `'fresh'` case.
 *
 * `'carryForward'` is task 11.6's original contract, "budget consumed so far": it applies to every
 * shape of crash-resume — a checkpoint the activation sweep closed as `interrupted` (`reason:
 * 'attemptInterrupted'`, `closeCheckpointAsTerminal` via `closeAttemptAsInterrupted`, D13's
 * "Activation closes every persisted nonterminal attempt as interrupted") *and* a checkpoint a
 * crash's own best-effort write already closed as `'failed'` before the sweep ever got to it
 * (`reason: 'attemptFailed'`, from `finalizeEscapedError` only) — both are the same "the model
 * session was cut short by something other than a deliberate decision" case task 11.6 always meant,
 * whichever of the two ways it happened to get persisted.
 *
 * `'fresh'` is the new case this feature adds: a checkpoint `runPersisting` itself closed as
 * `'failed'` in the *ordinary* course of the turn loop (`reason: 'phaseBoundary'`, the same reason
 * every clean success uses) — the completion gate orderly decided the attempt could not reach
 * `complete`, most commonly a budget-exhaustion blocker. `finalizeBootstrapFailure` (a preflight or
 * bootstrap failure — not a crash, an orderly "this attempt cannot even start") also tags its
 * checkpoint `reason: 'phaseBoundary'`, so it falls in this bucket too; that is correct rather than
 * an oversight, since a bootstrap failure has consumed effectively no budget for a fresh pool to
 * discard. "Start another attempt with a fresh budget" is the whole point here, so consumption
 * starting over is not a gap, it is the feature. What this bucket's width does mean is that
 * `'fresh'` is evidence about the new attempt's pool and never about why the prior one stopped —
 * the narrative reads `priorAttemptEndingFor` for that, off the terminal record itself. See
 * `BudgetTrackerOptions.carryForward`'s own doc comment (`harnessBudgets.ts`) for what a `'fresh'`
 * mode omits (every pool's consumption *and* both reserve counters, not elapsed time alone) and why.
 */
export type ResumeBudgetMode = 'carryForward' | 'fresh';

export function resumeBudgetModeFor(checkpoint: PersistedCheckpoint): ResumeBudgetMode {
  // resume-budget-mode-trusts-projection-not-intendedTerminal fix: trust a writer's own declared
  // `intendedTerminal.lifecycle` over `projection.lifecycle` here too — the same rule commit 256423c
  // already applied to `isCheckpointTerminal`, the marker gate, and `closeLeftoverInFlightEntry`, for
  // the identical reason (`harnessCheckpoint.ts`'s own `IntendedTerminal` doc comment: a late/
  // out-of-order activity event can misclassify a genuinely terminal checkpoint's re-derived
  // projection). The `runPersisting` writer this function exists to classify goes through that same
  // `compactActivity`/`reduceActivity` pipeline, so its `projection.lifecycle` is exactly the field
  // that fix's own reasoning says can drift from the truth — reading it unconditionally would defeat
  // "resume with a fresh budget" for a genuinely budget-exhausted attempt whose projection drifted.
  const lifecycle = checkpoint.intendedTerminal?.lifecycle ?? checkpoint.projection.lifecycle;
  return lifecycle === 'failed' && checkpoint.reason === 'phaseBoundary' ? 'fresh' : 'carryForward';
}

/**
 * "Preserve the plan and its revision history, coverage, validated findings
 * and their validation state, and budget consumed so far" (task 11.6) — read
 * straight off the compatible checkpoint, untouched, for the `'carryForward'`
 * case `budgetMode` names. A `'fresh'` checkpoint (a live `failed` terminal
 * attempt, not a crash) still carries `budget` verbatim here — the same
 * honest read of what the prior attempt actually spent — but
 * `harnessAttempt.ts`'s own budget-tracker construction reads `budgetMode`
 * before deciding whether to seed a new tracker's pools from it; a `'fresh'`
 * payload's `budget` field is otherwise unused. `retainedEvidence` is handed
 * separately to `importRetainedEvidence` once the caller has the new
 * attempt's ledger; this payload only carries the metadata through.
 */
export interface ResumePayload {
  readonly priorAttempt: AttemptNumber;
  readonly newAttempt: AttemptNumber;
  readonly plan?: Plan;
  readonly coverage: readonly MemberCoverage[];
  readonly candidates: readonly TrackedCandidate[];
  readonly budget: BudgetConsumption;
  readonly budgetMode: ResumeBudgetMode;
  readonly retry: RetryState;
  readonly retainedEvidence: readonly RetainedEvidenceRecord[];
}

export function buildResumePayload(checkpoint: PersistedCheckpoint): ResumePayload {
  return {
    priorAttempt: checkpoint.attempt,
    newAttempt: nextAttemptNumber(checkpoint.attempt),
    plan: checkpoint.plan,
    coverage: checkpoint.coverage,
    candidates: checkpoint.candidates,
    budget: checkpoint.budget,
    budgetMode: resumeBudgetModeFor(checkpoint),
    retry: checkpoint.retry,
    retainedEvidence: checkpoint.evidence,
  };
}

// ---- The one decision (tasks 11.6/11.7) ----------------------------------------------

export type ResumeDecision =
  | { readonly kind: 'compatible'; readonly payload: ResumePayload; readonly startAction: string }
  | { readonly kind: 'incompatible'; readonly reasons: readonly Limitation[] };

/**
 * Ties 11.5's check to 11.6/11.7's outcome. `kind: 'incompatible'` is 11.7's
 * "reject with all reasons and offer a fresh restart" — the fresh restart
 * itself needs nothing from this module: it is an ordinary new
 * `ReviewRunSnapshot` under a new `lineageId`, attempt 1, built through
 * `buildReviewRunSnapshot` exactly as any new run is. Because a fresh
 * restart never calls this module at all, it structurally cannot mix in a
 * prior lineage's revisions, attempts, or evidence — there is no code path
 * here that could hand any of that across.
 */
export function decideResume(input: ResumeCompatibilityInput): ResumeDecision {
  const result = evaluateResumeCompatibility(input);
  if (!result.compatible) return { kind: 'incompatible', reasons: result.reasons };
  const newAttempt = nextAttemptNumber(input.checkpoint.attempt);
  return {
    kind: 'compatible',
    payload: buildResumePayload(input.checkpoint),
    startAction: describeResumeStart(input.checkpoint.attempt, newAttempt, input.checkpoint.phase, resumeBudgetModeFor(input.checkpoint), priorAttemptEndingFor(input.checkpoint)),
  };
}

/**
 * Task 14.6: what `harnessRuntime.ts`'s `resume()` throws when `decideResume` returns
 * `'incompatible'` — thrown before `writeSnapshot`, so an attempt that will not start never
 * litters the store with a snapshot for it. `ReviewRunManager.executeAttempt`'s catch block
 * matches this type specifically (rather than the generic `RunFailure` string every other
 * rejection becomes) so every reason reaches the settled `RunRecord.limitations` — "incompatible
 * resume reasons visible", not merely a first-reason-wins message. The lineage's own
 * `ReviewRun.resumable`/`lineageId` are untouched by this rejection: the *offer* those fields make
 * is the stored checkpoint's own integrity, which a caller-side change (a different model, a moved
 * head) never invalidates — the reviewer can undo that change and try resuming again.
 */
export class ResumeIncompatibleError extends Error {
  constructor(readonly reasons: readonly Limitation[]) {
    // D13's no-reconnect wording applies here too, even though every real
    // throw site passes at least one reason and this fallback is otherwise
    // unreachable today: it is exactly the string a future caller with zero
    // reasons would see, and `harnessResume.test.ts`'s wording check scans it.
    super(reasons.map((reason) => reason.message).join(' ') || 'No new attempt could be started from this checkpoint.');
    this.name = 'ResumeIncompatibleError';
  }
}
