/**
 * Changeset screen site links (C70): a member row is a clickable box holding
 * the number, the project and the pipeline status word as links; the header's
 * linked issue links only when it was matched to a work item.
 */
import { JSDOM, VirtualConsole } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { GITLAB_VOCABULARY } from '../testing/specFixtures';
import { renderChangesetHtml, type ChangesetViewState } from './changesetHtml';

const CR = 'https://gitlab.example/hve/platform/core/-/merge_requests/2841';
const PROJECT = 'https://gitlab.example/hve/platform/core';
const PIPELINE = 'https://gitlab.example/hve/platform/core/-/pipelines/55';
const ISSUE = 'https://gitlab.example/hve/platform/core/-/issues/1180';

const state: ChangesetViewState = {
  vocabulary: GITLAB_VOCABULARY,
  id: 'trailer:1180',
  name: 'Key rotation',
  linkedIssue: '#1180',
  linkedIssueUrl: ISSUE,
  detectionDetail: 'Part-of: #1180 in every description',
  added: 1,
  removed: 1,
  reviewed: 0,
  pipelinesPassing: 1,
  members: [
    { repoId: '9101', number: '2841', project: 'hve/platform/core', refLabel: '!2841', title: 'Refactor token refresh', ciStatus: 'success', reviewed: false, webUrl: CR, projectUrl: PROJECT, ciUrl: PIPELINE },
  ],
};

function load(s: ChangesetViewState): { dom: JSDOM; posted: Array<Record<string, unknown>> } {
  const posted: Array<Record<string, unknown>> = [];
  const dom = new JSDOM(renderChangesetHtml(s, 'testnonce'), {
    runScripts: 'dangerously',
    virtualConsole: new VirtualConsole(),
    beforeParse(window) {
      (window as unknown as { acquireVsCodeApi: () => unknown }).acquireVsCodeApi = () => ({
        postMessage: (message: Record<string, unknown>) => { if (message.type !== 'verdictReady') posted.push(message); },
      });
      window.scrollTo = (() => undefined) as typeof window.scrollTo;
    },
  });
  return { dom, posted };
}

const linksOf = (root: ParentNode): Array<{ text: string; href: string }> =>
  Array.from(root.querySelectorAll('a.web-link')).map((a) => ({ text: a.textContent ?? '', href: a.getAttribute('href') ?? '' }));

describe('changeset member rows', () => {
  it('is a clickable box, not a button, so it can hold links', () => {
    const doc = load(state).dom.window.document;
    const row = doc.querySelector('.member[data-repo]')!;
    expect(row.tagName).toBe('DIV');
    expect(row.getAttribute('role')).toBe('button');
    expect(row.getAttribute('tabindex')).toBe('0');
    expect(doc.querySelector('button.member')).toBeNull();
  });

  it('holds the number, the project and the pipeline status word as links', () => {
    const row = load(state).dom.window.document.querySelector('.member[data-repo]')!;
    expect(linksOf(row)).toEqual([
      { text: '!2841', href: CR },
      { text: 'hve/platform/core', href: PROJECT },
      { text: 'success', href: PIPELINE },
    ]);
    expect(row.textContent).toContain('Refactor token refresh');
  });

  it('shows plain text where an address is missing', () => {
    const plain = { ...state, members: [{ ...state.members[0]!, webUrl: undefined, projectUrl: undefined, ciUrl: undefined }] };
    const row = load(plain).dom.window.document.querySelector('.member[data-repo]')!;
    expect(linksOf(row)).toEqual([]);
    expect(row.textContent).toContain('!2841');
    expect(row.textContent).toContain('success');
  });

  it('a click on the row opens that member; Enter and Space on the row do too', () => {
    const { dom, posted } = load(state);
    const row = dom.window.document.querySelector('.member[data-repo]')!;
    row.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    expect(posted).toEqual([expect.objectContaining({ type: 'openMember', repoId: '9101', number: '2841' })]);

    for (const key of ['Enter', ' ']) {
      const again = load(state);
      const r = again.dom.window.document.querySelector('.member[data-repo]')!;
      const ev = new again.dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      r.dispatchEvent(ev);
      expect(again.posted.filter((m) => m.type === 'openMember'), key).toHaveLength(1);
      expect(ev.defaultPrevented, key).toBe(true);
    }
  });

  it('a click on a link posts one openWeb and not openMember', () => {
    const { dom, posted } = load(state);
    for (const link of dom.window.document.querySelectorAll('.member a.web-link')) {
      link.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
    }
    expect(posted.map((m) => m.type)).toEqual(['openWeb', 'openWeb', 'openWeb']);
    expect(posted.map((m) => m.url)).toEqual([CR, PROJECT, PIPELINE]);
  });

  it('a middle-click on a link posts nothing and its default is prevented', () => {
    const { dom, posted } = load(state);
    const link = dom.window.document.querySelector('.member a.web-link')!;
    const ev = new dom.window.MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 });
    link.dispatchEvent(ev);
    expect(posted).toEqual([]);
    expect(ev.defaultPrevented).toBe(true);
  });

  it('Enter and Space on a focused link post no row message', () => {
    const { dom, posted } = load(state);
    const link = dom.window.document.querySelector('.member a.web-link')!;
    for (const key of ['Enter', ' ']) {
      link.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    }
    expect(posted).toEqual([]);
  });
});

describe('changeset header linked issue', () => {
  it('links the chip when it was matched to a work item', () => {
    const doc = load(state).dom.window.document;
    expect(linksOf(doc.querySelector('.title-row')!)).toEqual([{ text: '#1180', href: ISSUE }]);
  });

  it('stays plain for the number-only fallback', () => {
    const doc = load({ ...state, linkedIssueUrl: undefined }).dom.window.document;
    expect(linksOf(doc.querySelector('.title-row')!)).toEqual([]);
    expect(doc.querySelector('.issue')?.textContent).toBe('#1180');
  });

  it('finding cards stay plain', () => {
    const withFinding = { ...state, findings: [{ id: 'f', severity: 'major' as const, title: 'T', sides: [{ project: 'core', location: 'a.ts:1', role: 'r' }] }] };
    const doc = load(withFinding).dom.window.document;
    expect(linksOf(doc.querySelector('.findings')!)).toEqual([]);
  });
});
