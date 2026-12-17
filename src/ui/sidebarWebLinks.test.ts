/**
 * Sidebar site links (C70): the change request row is a clickable box that
 * holds two links, the review header's number is a link when it has an
 * address, and a click or Enter on a link never also opens the review.
 */
import { JSDOM, VirtualConsole } from 'jsdom';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_POD_ID } from '../app/demoPod';
import type { PodData } from '../app/podQuery';
import type { Pod } from '../domain/types';
import { clearProviders } from '../platform/registry';
import { registerBuiltInProviders } from '../registry';
import { GITLAB_VOCABULARY } from '../testing/specFixtures';
import { renderSidebarHtml, renderSidebarRegions, type SidebarViewState } from './sidebarHtml';
import { toSidebarViewState } from './sidebarState';

const CR_URL = 'https://gitlab.example/hve/platform/core/-/merge_requests/2841';
const PROJECT_URL = 'https://gitlab.example/hve/platform/core';

const base: SidebarViewState = {
  vocabulary: GITLAB_VOCABULARY,
  podName: 'Platform squad',
  podMeta: '6 projects',
  pods: [{ id: 'platform', name: 'Platform squad', meta: '6 projects', active: true }],
  mergeRequests: [
    { repoId: '9101', number: '2841', label: '!2841', title: 'Refactor token refresh', project: 'core', waiting: true, webUrl: CR_URL, projectUrl: PROJECT_URL },
  ],
  issues: [{ repoId: '9105', number: '1180', webUrl: 'https://gitlab.example/i/1180', label: '#1180', title: 'Key rotation', project: 'api-gateway' }],
  waitingOnYou: 1,
  activeRoute: 'dashboard',
};

function loadPage(state: SidebarViewState): { dom: JSDOM; posted: Array<Record<string, unknown>> } {
  const posted: Array<Record<string, unknown>> = [];
  const dom = new JSDOM(renderSidebarHtml(state, 'testnonce'), {
    runScripts: 'dangerously',
    virtualConsole: new VirtualConsole(),
    beforeParse(window) {
      (window as unknown as { acquireVsCodeApi: () => unknown }).acquireVsCodeApi = () => ({
        // The handshake is not a click: leave it out of what the tests compare.
        postMessage: (message: Record<string, unknown>) => { if (message.type !== 'verdictReady') posted.push(message); },
      });
      window.scrollTo = (() => undefined) as typeof window.scrollTo;
    },
  });
  return { dom, posted };
}

const linksOf = (root: ParentNode): Array<{ text: string; href: string }> =>
  Array.from(root.querySelectorAll('a.web-link')).map((a) => ({ text: a.textContent ?? '', href: a.getAttribute('href') ?? '' }));

describe('sidebar change request rows', () => {
  it('is a clickable box, not a button, so it can hold links', () => {
    const doc = loadPage(base).dom.window.document;
    const row = doc.querySelector('[data-cr-repo]')!;
    expect(row.tagName).toBe('DIV');
    expect(row.getAttribute('role')).toBe('button');
    expect(row.getAttribute('tabindex')).toBe('0');
    expect(row.getAttribute('data-busy-key')).toBe('cr:9101#2841');
    expect(doc.querySelector('button[data-cr-repo]')).toBeNull();
  });

  it('holds the number and the project name as site links', () => {
    const row = loadPage(base).dom.window.document.querySelector('[data-cr-repo]')!;
    expect(linksOf(row)).toEqual([{ text: '!2841', href: CR_URL }, { text: 'core', href: PROJECT_URL }]);
    expect(row.textContent).toContain('Refactor token refresh');
  });

  it('shows plain text where an address is missing', () => {
    const state = { ...base, mergeRequests: [{ ...base.mergeRequests[0]!, webUrl: undefined, projectUrl: undefined }] };
    const row = loadPage(state).dom.window.document.querySelector('[data-cr-repo]')!;
    expect(linksOf(row)).toEqual([]);
    expect(row.textContent).toContain('!2841');
    expect(row.textContent).toContain('core');
  });

  it('a click on the row opens the review; Enter and Space on the row do too', () => {
    const { dom, posted } = loadPage(base);
    const doc = dom.window.document;
    const row = doc.querySelector('[data-cr-repo]')!;
    row.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    expect(posted.filter((m) => m.type === 'openCr')).toHaveLength(1);
    expect(posted[0]).toMatchObject({ type: 'openCr', repoId: '9101', number: '2841', busyKey: 'cr:9101#2841' });

    for (const key of ['Enter', ' ']) {
      const { dom: d2, posted: p2 } = loadPage(base);
      const r2 = d2.window.document.querySelector('[data-cr-repo]')!;
      const ev = new d2.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      r2.dispatchEvent(ev);
      expect(p2.filter((m) => m.type === 'openCr'), key).toHaveLength(1);
      // Space must not scroll the sidebar as well.
      expect(ev.defaultPrevented, key).toBe(true);
    }
  });

  it('a click on the number posts one openWeb and no openCr, marking only the link', () => {
    const { dom, posted } = loadPage(base);
    const doc = dom.window.document;
    const link = doc.querySelector('[data-cr-repo] a.web-link')!;
    link.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));

    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ type: 'openWeb', url: CR_URL, busyKey: `web:${CR_URL}` });
    expect(link.getAttribute('aria-busy')).toBe('true');
    expect(doc.querySelector('[data-cr-repo]')!.getAttribute('aria-busy')).toBeNull();
  });

  it('Enter and Space on a focused link do not open the review', () => {
    const { dom, posted } = loadPage(base);
    const link = dom.window.document.querySelector('[data-cr-repo] a.web-link')!;
    for (const key of ['Enter', ' ']) {
      link.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    }
    expect(posted).toEqual([]);
  });

  it('a middle-click on a link posts nothing and its default is prevented', () => {
    const { dom, posted } = loadPage(base);
    const link = dom.window.document.querySelector('[data-cr-repo] a.web-link')!;
    const ev = new dom.window.MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 });
    link.dispatchEvent(ev);
    expect(posted).toEqual([]);
    expect(ev.defaultPrevented).toBe(true);
  });

  it('issue rows are unchanged: still buttons that open the site', () => {
    const { dom, posted } = loadPage(base);
    const issue = dom.window.document.querySelector('[data-issue-url]')!;
    expect(issue.tagName).toBe('BUTTON');
    issue.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    expect(posted[0]).toMatchObject({ type: 'openIssue', webUrl: 'https://gitlab.example/i/1180' });
  });
});

describe('sidebar review header', () => {
  const review = {
    headline: '!2841 · Refactor token refresh',
    refLabel: '!2841',
    webUrl: CR_URL,
    context: 'feat/auth',
    agent: 'Copilot',
    added: 3,
    removed: 1,
  };

  it('links the number in the pending header and keeps the title as text', () => {
    const doc = new JSDOM(renderSidebarHtml({ ...base, pendingReview: review }, 'n')).window.document;
    const title = doc.querySelector('.review-context-title')!;
    expect(linksOf(title)).toEqual([{ text: '!2841', href: CR_URL }]);
    expect(title.textContent).toBe('!2841 · Refactor token refresh');
  });

  it('links the number in the triage header', () => {
    const active = { ...review, counts: { accepted: 0, rejected: 0, skipped: 0, undecided: 0 }, items: [] };
    const doc = new JSDOM(renderSidebarHtml({ ...base, activeReview: active }, 'n')).window.document;
    expect(linksOf(doc.querySelector('.review-context-title')!)).toEqual([{ text: '!2841', href: CR_URL }]);
  });

  it('links the number in the threads header', () => {
    const threads = { headline: '!2841 · Refactor token refresh', refLabel: '!2841', webUrl: CR_URL, context: 'core', summary: [], threads: [] };
    const doc = new JSDOM(renderSidebarHtml({ ...base, threads }, 'n')).window.document;
    expect(linksOf(doc.querySelector('.review-context-title')!)).toEqual([{ text: '!2841', href: CR_URL }]);
  });

  it('is plain text without an address, and for a headline that shows no number', () => {
    const noUrl = new JSDOM(renderSidebarHtml({ ...base, pendingReview: { ...review, webUrl: undefined } }, 'n')).window.document;
    expect(linksOf(noUrl.querySelector('.review-context-title')!)).toEqual([]);
    const changeset = new JSDOM(renderSidebarHtml({ ...base, pendingReview: { ...review, headline: '⧉ Auth rollout', refLabel: undefined } }, 'n')).window.document;
    expect(linksOf(changeset.querySelector('.review-context-title')!)).toEqual([]);
    expect(changeset.querySelector('.review-context-title')!.textContent).toBe('⧉ Auth rollout');
  });

  it('region patches carry the link too', () => {
    const regions = renderSidebarRegions({ ...base, pendingReview: review });
    expect(Object.values(regions).join('')).toContain('class="web-link"');
  });
});

describe('sidebar state: addresses', () => {
  beforeAll(() => registerBuiltInProviders());
  afterEach(() => clearProviders());

  function pod(over: Partial<Pod> = {}): Pod {
    return {
      id: 'platform',
      name: 'Platform squad',
      providerId: 'gitlab',
      instanceUrl: 'https://gitlab.example/',
      sources: [{ kind: 'repository', repoId: '9101' }],
      criteria: { severityFloor: 'minor', minConfidence: 70, categories: [], extraInstructions: '' },
      agentId: '',
      repos: [{ id: '9101', path: 'hve/platform/core', name: 'core' }],
      ...over,
    };
  }

  function data(p: Pod): PodData {
    return {
      pod: p,
      changeRequests: [{
        ref: { repoId: '9101', number: '2841' }, title: 'T', state: 'open', sourceBranch: 'b', targetBranch: 'main',
        author: { username: 'kai' }, reviewers: [], webUrl: CR_URL, updatedAt: '2026-08-01T00:00:00Z', headSha: 'h',
      }],
      workItems: [],
      ciRuns: [],
      fetchedAt: 0,
    };
  }

  it('carries the change request address and the project address', () => {
    registerBuiltInProviders();
    const p = pod();
    const row = toSidebarViewState(data(p), [p]).mergeRequests[0]!;
    expect(row.webUrl).toBe(CR_URL);
    expect(row.projectUrl).toBe(PROJECT_URL);
  });

  it('carries neither in the demo pod', () => {
    registerBuiltInProviders();
    const p = pod({ id: DEMO_POD_ID });
    const row = toSidebarViewState(data(p), [p]).mergeRequests[0]!;
    expect(row.webUrl).toBeUndefined();
    expect(row.projectUrl).toBeUndefined();
  });
});
