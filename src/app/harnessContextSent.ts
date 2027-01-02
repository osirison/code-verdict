/**
 * What the run did to each member's change-request details on the way to the model, kept apart
 * from everything the model reads and from everything that decides how complete a review is.
 *
 * The Run screen's "agent saw a shortened copy" hint used to guess from the three context
 * budgets, which the run never applies. The truth is in the fitted bootstrap envelope: a section
 * whose `state` is `'truncated'` was capped or summarized, a `'complete'` one went whole. This
 * reads that, per member, once the envelope is final.
 *
 * It is a plain record on the attempt's result and on the retained review. It is not a
 * `Limitation` (those are read by completeness, the activity log and the resume check) and it is
 * never rendered into a prompt.
 */
import type { BootstrapEnvelope, BootstrapSectionState } from '../domain/harnessBootstrap';

export interface ContextSentMember {
  readonly memberId: string;
  /** The change-request details section as the model got it: `'complete'` whole, `'truncated'` capped or summarized. */
  readonly detailsState: BootstrapSectionState;
  /** True only when the member had a description to send and the model did not get all of it. */
  readonly descriptionCut: boolean;
}

/**
 * The findings screen's hint: did the run cut any member's description? `undefined` (a run saved before the record, or one that never fitted a bootstrap) is "no hint", never a guess.
 *
 * `hasDescription`, when given, says whether the screen holds a description for a member. A member whose details
 * could not be fetched at all is recorded as cut, because the run never saw the text; a change request with no
 * description had nothing to cut, so it must not raise the hint.
 */
export function runCutTheDescription(
  sent: readonly ContextSentMember[] | undefined,
  hasDescription?: (memberId: string) => boolean,
): boolean {
  // The record is read back from storage unvalidated: anything but an array is "no hint".
  return Array.isArray(sent) && sent.some((member) => member?.descriptionCut === true && (hasDescription?.(member.memberId) ?? true));
}

/**
 * @param descriptions each member's description as it left the dispatcher (a switched-off
 *   description is already gone from it), by member id.
 * @param unfetched members whose details could not be fetched at all and who had their description
 *   switched on: the run has no text to compare, but the model certainly did not get it.
 */
export function contextSentFrom(
  envelope: BootstrapEnvelope,
  descriptions: ReadonlyMap<string, string | undefined>,
  unfetched: ReadonlySet<string> = new Set(),
): readonly ContextSentMember[] {
  return envelope.untrusted.map((sections) => {
    const section = sections.changeRequestDetails;
    const description = descriptions.get(sections.memberId);
    const hadDescription = description !== undefined && description !== '';
    const reachedWhole = typeof section.content !== 'string' && section.content.body === description;
    return {
      memberId: sections.memberId,
      detailsState: section.state,
      descriptionCut: unfetched.has(sections.memberId) || (hadDescription && !reachedWhole),
    };
  });
}
