/**
 * The one sentence-per-member declaration of which auto-context sources and attachments a run
 * carries (`BootstrapAuthoritative.contextDeclaration`). Shared by the attempt, which builds it
 * from the run snapshot, and by the Run screen's size meter, which builds it from the same
 * selections before the run exists, so the two cannot describe different prompts.
 */
import type { ReviewRunContextSelections } from '../domain/reviewRunSnapshot';

export interface ContextDeclarationEntry {
  readonly memberId: string;
  readonly context: ReviewRunContextSelections;
}

export function contextDeclarationFor(entries: readonly ContextDeclarationEntry[]): string {
  return entries
    .map(({ memberId, context }) => {
      const bits = context.autoContextEnabled
        ? [
            `title ${context.titleIncluded ? 'included' : 'excluded'}`,
            `description ${context.descriptionIncluded ? 'included' : 'excluded'}`,
            `${context.linkedItemIdsIncluded.length} linked item(s)`,
          ]
        : ['no auto-context'];
      bits.push(`${context.attachments.length} attachment(s)`);
      return `${memberId}: ${bits.join(', ')}`;
    })
    .join(' | ');
}
