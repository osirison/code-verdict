/**
 * Site links on the review screens (C70): the number in the header, the project
 * path, the done screen, the linked items of "What this change is for", and the
 * finding labels of a combined review. A missing address is plain text.
 */
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { GITLAB_VOCABULARY } from '../testing/specFixtures';
import type { FlowViewState, TriageItemView } from './reviewFlowHtml';
import { renderReviewFlowBody, renderReviewFlowErrorHtml, renderReviewFlowLoadingHtml } from './reviewFlowHtml';

const CR = 'https://gitlab.example/hve/platform/core/-/merge_requests/2841';
const PROJECT = 'https://gitlab.example/hve/platform/core';

const finding: TriageItemView = {
  item: {
    id: 'f1', file: 'src/a.ts', anchored: true, line: 3, severity: 'major', category: 'security', confidence: 90,
    title: 'Problem', body: 'Body', code: 'x',
  },
  thread: [],
  projectLabel: 'core',
  refLabel: '!7',
  refUrl: 'https://gitlab.example/hve/platform/core/-/merge_requests/7',
};

function base(over: Partial<FlowViewState> = {}): FlowViewState {
  return {
    vocabulary: GITLAB_VOCABULARY,
    screen: 'agent',
    header: { refLabel: '!2841', projectPath: 'hve/platform/core', branch: 'feat/x', fileCount: 2, added: 3, removed: 1, title: 'Refactor' },
    agents: [{ id: 'agent', label: 'Agent', description: 'd', source: 'workspace', instructions: 'i', origin: 'o' }],
    agentId: 'agent',
    agentOpen: false,
    models: [{ id: 'm', label: 'M', description: 'd', vendor: 'v', family: 'f', maxInputTokens: 1000 }],
    modelId: 'm',
    modelOpen: false,
    effort: 'none',
    effortOpen: false,
    effortComparisonDisclosure: false,
    selectionNotices: [],
    attachmentWarnings: [],
    skippedAgents: [],
    criteria: { severityFloor: 'minor', minConfidence: 70, categories: ['security'], extraInstructions: '' },
    attachments: [],
    autoContextItems: [],
    unresolvedContextReferences: [],
    mode: 'split',
    items: [finding],
    selectedId: 'f1',
    counts: { accepted: 1, rejected: 0, skipped: 0, undecided: 0 },
    candidates: [],
    filesRead: 2,
    summaryText: '',
    finalNote: '',
    postThread: true,
    requestChanges: true,
    supportsRequestChanges: true,
    username: 'you',
    doneSentence: 'Done.',
    crWebUrl: CR,
    projectUrl: PROJECT,
    ...over,
  } as FlowViewState;
}

function links(html: string, within?: string): Array<{ text: string; href: string }> {
  const doc = new JSDOM(`<body>${html}</body>`).window.document;
  const scope = within ? [...doc.querySelectorAll(within)] : [doc.body];
  return scope.flatMap((node) => [...node.querySelectorAll('a.web-link')].map((a) => ({ text: a.textContent ?? '', href: a.getAttribute('href') ?? '' })));
}

describe('review header links', () => {
  it('the run step subline links the number and the project path', () => {
    expect(links(renderReviewFlowBody(base(), 'Agent'), '.subline')).toEqual([
      { text: '!2841', href: CR },
      { text: 'hve/platform/core', href: PROJECT },
    ]);
  });

  it('the submit screen subline links them too', () => {
    expect(links(renderReviewFlowBody(base({ screen: 'summary' }), 'Agent'), '.subline')).toEqual([
      { text: '!2841', href: CR },
      { text: 'hve/platform/core', href: PROJECT },
    ]);
  });

  it('the triage meta line links them', () => {
    expect(links(renderReviewFlowBody(base({ screen: 'triage' }), 'Agent'), '.tri-meta')).toEqual([
      { text: '!2841', href: CR },
      { text: 'hve/platform/core', href: PROJECT },
    ]);
  });

  it('plain text when the addresses are missing (demo pod, off-site address)', () => {
    const html = renderReviewFlowBody(base({ crWebUrl: '', projectUrl: undefined }), 'Agent');
    expect(links(html, '.subline')).toEqual([]);
    expect(html).toContain('!2841 · hve/platform/core');
  });

  it('the loading and error pages stay plain text', () => {
    const header = { refLabel: '!2841', projectPath: 'hve/platform/core' };
    expect(renderReviewFlowLoadingHtml(header, 'n')).not.toContain('<a class="web-link"');
    expect(renderReviewFlowErrorHtml(header, 'boom', 'n')).not.toContain('<a class="web-link"');
  });
});

describe('review done screen', () => {
  it('links the number in "Review submitted to !42" and has no site button', () => {
    const html = renderReviewFlowBody(base({ screen: 'done' }), 'Agent');
    expect(links(html, 'h1')).toEqual([{ text: '!2841', href: CR }]);
    expect(html).not.toContain('id="open-mr"');
    expect(html).not.toContain('Open MR in');
  });

  it('plain heading without an address', () => {
    const html = renderReviewFlowBody(base({ screen: 'done', crWebUrl: '' }), 'Agent');
    expect(links(html, 'h1')).toEqual([]);
    expect(html).toContain('Review submitted to !2841');
  });

  it('a changeset done screen lists each member as a link, from the changeset members, and has no button', () => {
    const html = renderReviewFlowBody(base({
      screen: 'done',
      changeset: {
        id: 'c', name: 'Cs', memberCount: 2, projectCount: 2, refs: ['!7', '!8'],
        members: [
          { label: 'core · !7', url: 'https://gitlab.example/hve/platform/core/-/merge_requests/7' },
          { label: 'web · !8' },
        ],
      },
    }), 'Agent');
    expect(links(html, '.done-members')).toEqual([{ text: 'core · !7', href: 'https://gitlab.example/hve/platform/core/-/merge_requests/7' }]);
    expect(html).toContain('web · !8');
    expect(html).not.toContain('id="open-mr"');
  });
});

describe('what this change is for: linked items', () => {
  function withItems(itemUrls: Record<string, string>): FlowViewState {
    return base({
      screen: 'triage',
      context: {
        open: true,
        truncated: false,
        itemUrls,
        entries: [{
          context: {
            title: 'T',
            linkedItems: [
              { number: '12', resolved: true, title: 'Read item', state: 'open', webUrl: 'x' },
              { number: '13', resolved: false },
            ],
          },
        }],
      },
    });
  }

  it('a read item links its number to its address; an item known only by number stays plain', () => {
    const html = renderReviewFlowBody(withItems({ '0:12': 'https://gitlab.example/hve/platform/core/-/issues/12' }), 'Agent');
    expect(links(html, '.ctx-body')).toEqual([{ text: '#12', href: 'https://gitlab.example/hve/platform/core/-/issues/12' }]);
    expect(html).toContain('#13');
  });

  it('a read item with no address is plain text', () => {
    expect(links(renderReviewFlowBody(withItems({}), 'Agent'), '.ctx-body')).toEqual([]);
  });

  it('run-step context chips carry no link', () => {
    const html = renderReviewFlowBody(base({
      autoContextItems: [{ id: 'auto:item:12', kind: 'linkedItem', label: '#12', detail: 'Read item', enabled: true }],
    }), 'Agent');
    expect(links(html, '.ctx-chip, .ctx-toggle, .auto-ctx')).toEqual([]);
  });
});

describe('combined review finding labels', () => {
  const changeset = { id: 'c', name: 'Cs', memberCount: 1, projectCount: 1, refs: ['!7'], linkedIssue: '#120' };

  it('the detail meta and the owner line link the number only', () => {
    const html = renderReviewFlowBody(base({ screen: 'triage', changeset }), 'Agent');
    expect(links(html, '.detail-meta')).toEqual([{ text: '!7', href: finding.refUrl as string }]);
    expect(html).toContain('core · <a');
  });

  it('the diff file head links the number', () => {
    const html = renderReviewFlowBody(base({ screen: 'triage', mode: 'diff', changeset, diffLines: [] }), 'Agent');
    expect(links(html, '.diff-file-head')).toEqual([{ text: '!7', href: finding.refUrl as string }]);
  });

  it('plain text when the member has no address', () => {
    const plain = { ...finding, refUrl: undefined };
    const html = renderReviewFlowBody(base({ screen: 'triage', changeset, items: [plain] }), 'Agent');
    expect(links(html, '.detail-meta')).toEqual([]);
    expect(html).toContain('core · !7');
  });

  it('"cross-linked to #120" links only when the linked issue was matched to a work item', () => {
    const matched = renderReviewFlowBody(base({ screen: 'summary', changeset: { ...changeset, linkedIssueUrl: 'https://gitlab.example/hve/platform/core/-/issues/120' } }), 'Agent');
    expect(links(matched, '.cs-note')).toEqual([{ text: '#120', href: 'https://gitlab.example/hve/platform/core/-/issues/120' }]);
    const fallback = renderReviewFlowBody(base({ screen: 'summary', changeset }), 'Agent');
    expect(links(fallback, '.cs-note')).toEqual([]);
    expect(fallback).toContain('cross-linked to #120');
  });
});
