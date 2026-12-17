/**
 * Posted reviews site links (C70): the number of an open review and the project
 * name link to the site, an archived row holds no address and stays plain, and a
 * click on a link posts one openWeb and never also selects the row.
 */
import { JSDOM, VirtualConsole } from 'jsdom';
import { describe, expect, it } from 'vitest';
import type { PostedReviewView } from '../app/postedReviews';
import type { ChangeRequest } from '../platform/types';
import { GITLAB_VOCABULARY } from '../testing/specFixtures';
import { renderPostedReviewsHtml, type PostedRow, type PostedViewState } from './postedReviewsHtml';
import { buildPostedRows } from './postedReviewsState';

const CR = 'https://gitlab.example/hve/platform/core/-/merge_requests/2841';
const PROJECT = 'https://gitlab.example/hve/platform/core';

const view: PostedReviewView = {
  repoId: '9101', crNumber: '2841', agentLabel: 'Agent', submittedAt: '2026-08-20T10:00:00.000Z',
  threads: [], counts: { you: 0, author: 0, closed: 0 },
};

function row(over: Partial<PostedRow> = {}): PostedRow {
  return { view, refLabel: '!2841', title: 'Add rate limiting', project: 'core', age: '2d', archived: false, webUrl: CR, projectUrl: PROJECT, ...over };
}

function state(rows: PostedRow[]): PostedViewState {
  return {
    vocabulary: GITLAB_VOCABULARY, podName: 'Squad', now: Date.parse('2026-08-22T10:00:00.000Z'),
    waitingOnYouTotal: 0, rows, showArchived: true, archivedCount: 0, opinions: {}, replyDrafts: {},
  };
}

function load(rows: PostedRow[]): { dom: JSDOM; posted: Array<Record<string, unknown>> } {
  const posted: Array<Record<string, unknown>> = [];
  const dom = new JSDOM(renderPostedReviewsHtml(state(rows), 'testnonce'), {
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

describe('posted review list rows', () => {
  it('an open row links the number and the project', () => {
    const doc = load([row()]).dom.window.document;
    expect(linksOf(doc.querySelector('.rev-row')!)).toEqual([{ text: '!2841', href: CR }, { text: 'core', href: PROJECT }]);
  });

  it('an archived row has no address: the number is plain, the project still links', () => {
    const doc = load([row({ archived: true, webUrl: undefined })]).dom.window.document;
    expect(linksOf(doc.querySelector('.rev-row')!)).toEqual([{ text: 'core', href: PROJECT }]);
    expect(doc.querySelector('.rev-title')!.textContent).toContain('!2841');
  });

  it('plain text with no addresses at all (demo pod)', () => {
    const doc = load([row({ webUrl: undefined, projectUrl: undefined })]).dom.window.document;
    expect(linksOf(doc.querySelector('.rev-row')!)).toEqual([]);
  });

  it('a click elsewhere on the row selects it; a click on a link posts one openWeb and no select', () => {
    const { dom, posted } = load([row()]);
    const doc = dom.window.document;
    doc.querySelector('.rev-row .breakdown')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    expect(posted.map((m) => m.type)).toEqual(['selectReview']);

    posted.length = 0;
    const link = doc.querySelector('.rev-row a.web-link')!;
    link.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ type: 'openWeb', url: CR });
  });

  it('Enter on a focused link posts no row message', () => {
    const { dom, posted } = load([row()]);
    const link = dom.window.document.querySelector('.rev-row a.web-link')!;
    link.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(posted).toEqual([]);
  });
});

describe('posted review header', () => {
  it('links the number (open only) and the project in the sub line', () => {
    const doc = load([row()]).dom.window.document;
    expect(linksOf(doc.querySelector('.sel-bar')!)).toEqual([{ text: '!2841', href: CR }, { text: 'core', href: PROJECT }]);
  });

  it('an archived review links the project only', () => {
    const doc = load([row({ archived: true, webUrl: undefined })]).dom.window.document;
    expect(linksOf(doc.querySelector('.sel-bar')!)).toEqual([{ text: 'core', href: PROJECT }]);
  });
});

describe('buildPostedRows addresses', () => {
  const open = { ref: { repoId: '9101', number: '2841' }, title: 'T', webUrl: CR } as ChangeRequest;
  const source = { view, refLabel: '!2841', project: 'core', age: '2d', projectUrl: PROJECT };

  it('an open row gets its address, filtered through the given check', () => {
    expect(buildPostedRows([source], [open], (url) => url)[0]).toMatchObject({ webUrl: CR, projectUrl: PROJECT, archived: false });
    expect(buildPostedRows([source], [open], () => undefined)[0]?.webUrl).toBeUndefined();
  });

  it('an archived row holds no address', () => {
    const [archived] = buildPostedRows([source], [], (url) => url);
    expect(archived?.archived).toBe(true);
    expect(archived?.webUrl).toBeUndefined();
  });
});
