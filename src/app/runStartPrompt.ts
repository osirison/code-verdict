/**
 * What the model is sent when a review starts, built before the run exists, for the Run screen's
 * size meter.
 *
 * It is the harness's own first prompt, not a copy of it: the same envelope builder
 * (`buildBootstrapEnvelope`), the same details section (`buildBootstrapSection`), the same
 * switched-off-field filter the dispatcher applies (`withoutSwitchedOffFields`), the same
 * attachment renderer and the same prompt renderer (`renderModelPrompt`) the run itself calls.
 * No diff is in it: the run sends none up front, and the model reads them by tool.
 *
 * **What it cannot see**, because the run only fetches it once it starts: the commits, discussion,
 * labels and check summaries of each change request; the root `AGENTS.md`/`CLAUDE.md` text; the
 * changed-file list the model is shown; the tool catalog trimmed to what the provider offers
 * (this uses the full catalog); and the reviewer's own harness settings (this uses the shipped
 * defaults). It also applies no shrinking: if the real envelope would not fit the model, the run
 * caps or summarizes the details first, and this reports the size before that.
 *
 * Linked-item text is never sent, so it is never in here. The three context budgets are not read:
 * the run does not apply them.
 */
import { canonicalStringify, sha256Hex } from './contentDigest';
import { contextDeclarationFor } from './harnessContextDeclaration';
import { renderModelPrompt } from './harnessModelSeam';
import { withoutSwitchedOffFields } from './harnessToolDispatcher';
import { renderAttachmentsForModel, type Attachment, type ReviewContext } from './reviewContext';
import type { AgentDescriptor } from './agents';
import type { Criteria } from '../domain/criteria';
import { effortPrompt, type EffortLevel } from '../domain/effort';
import {
  buildBootstrapEnvelope,
  buildBootstrapSection,
  type BootstrapAttachmentSection,
  type BootstrapMemberIdentity,
  type BootstrapMemberRootPolicy,
  type BootstrapMemberSections,
} from '../domain/harnessBootstrap';
import { DEFAULT_HARNESS_POLICY, HARNESS_POLICY_VERSION, type HarnessPolicy } from '../domain/harnessPolicy';
import { HARNESS_TOOL_CONTRACT_VERSION } from '../domain/harnessTools';
import type { ReviewRunContextSelections } from '../domain/reviewRunSnapshot';
import type { ChangeRequestRef, NormalizedDetail } from '../platform/types';

/** One change request under review, shaped like the run's own member input (`CrRunTarget`, `ChangesetRunMember`). */
export interface RunStartPromptMember {
  readonly ref: ChangeRequestRef;
  readonly baseSha: string;
  readonly headSha: string;
  /** What the Run screen would send: absent when every source is switched off. Its `includeTitle`/`includeDescription` are the switches. */
  readonly context?: ReviewContext;
  readonly attachments?: readonly Attachment[];
}

export interface RunStartPromptInput {
  readonly agent: Pick<AgentDescriptor, 'label' | 'instructions'>;
  readonly criteria: Criteria;
  readonly effort: EffortLevel;
  readonly members: readonly RunStartPromptMember[];
  /** Defaults to the shipped harness policy. */
  readonly policy?: HarnessPolicy;
}

/** Same spelling as `harnessRuntime.ts`'s member id; the changeset screen also uses it to match the run's record to its members. */
export function memberIdFor(ref: ChangeRequestRef): string {
  return `${ref.repoId}!${ref.number}`;
}

/** The run's own reading of the switches (`buildContextSelections`, `reviewRunSnapshotBuilder.ts`). */
function selectionsFor(member: RunStartPromptMember): ReviewRunContextSelections {
  const context = member.context;
  return {
    autoContextEnabled: context !== undefined,
    titleIncluded: context !== undefined && context.includeTitle !== false,
    descriptionIncluded: context !== undefined && context.includeDescription !== false,
    linkedItemIdsIncluded: context ? context.linkedItems.map((item) => item.number) : [],
    attachments: (member.attachments ?? []).map((attachment) => ({ attachmentId: attachment.id, label: attachment.label, contentDigest: sha256Hex(attachment.content) })),
  };
}

export function runStartPrompt(input: RunStartPromptInput): string {
  const policy = input.policy ?? DEFAULT_HARNESS_POLICY;
  const identities: BootstrapMemberIdentity[] = [];
  const rootPolicies: BootstrapMemberRootPolicy[] = [];
  const sections: BootstrapMemberSections[] = [];
  const declared: Array<{ memberId: string; context: ReviewRunContextSelections }> = [];

  for (const member of input.members) {
    const memberId = memberIdFor(member.ref);
    const selections = selectionsFor(member);
    declared.push({ memberId, context: selections });
    identities.push({ memberId, repoId: member.ref.repoId, baseSha: member.baseSha, headSha: member.headSha });
    rootPolicies.push({ memberId, source: { present: false } });

    // What the provider would return for the fields the Run screen knows about, then through the
    // dispatcher's own filter for what the reviewer switched off.
    const fetched: NormalizedDetail = {
      title: member.context?.title ?? '',
      ...(member.context?.description !== undefined ? { body: member.context.description } : {}),
      labels: [],
      commits: [],
      discussion: [],
      checkSummaries: [],
      relationships: [],
      unavailableSections: [],
    };
    const detail = JSON.parse(canonicalStringify(withoutSwitchedOffFields(fetched, selections))) as NormalizedDetail;

    const attachmentSections: BootstrapAttachmentSection[] = renderAttachmentsForModel(member.attachments ?? []).attachments.map((budgeted) => ({
      id: budgeted.id,
      label: budgeted.label,
      path: budgeted.path,
      content: budgeted.content,
      truncated: budgeted.truncated,
      // The run registers each attachment as citable evidence and tells the model the ids; same shapes, same lengths.
      sourceId: `ev_${'0'.repeat(32)}`,
      digest: sha256Hex(budgeted.content),
    }));

    sections.push({
      memberId,
      changeRequestDetails: buildBootstrapSection({
        kind: 'changeRequestDetails',
        sectionId: `crd:${memberId}`,
        detail,
        digest: sha256Hex(canonicalStringify(detail)),
        providerState: 'complete',
        maxInlineChars: policy.maxToolResultBytes,
      }),
      issueDetails: [],
      attachments: attachmentSections,
    });
  }

  const envelope = buildBootstrapEnvelope({
    members: identities,
    personaLabel: input.agent.label,
    agentInstructions: input.agent.instructions,
    criteria: input.criteria,
    effort: input.effort,
    effortInstruction: effortPrompt(input.effort),
    contextDeclaration: contextDeclarationFor(declared),
    rootPolicies,
    toolContractVersion: HARNESS_TOOL_CONTRACT_VERSION,
    harnessPolicyVersion: HARNESS_POLICY_VERSION,
    memberSections: sections,
  });

  return renderModelPrompt({ phase: 'planning', repairInstruction: undefined, toolResults: [], envelope, policy, investigation: [], submissions: [] });
}
