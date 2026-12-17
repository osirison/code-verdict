/**
 * Dashboard site links (C70): which item words are links, where each address
 * comes from, plain text when there is none or in the demo pod, and what a
 * click or Enter on a link does inside a row that opens the screen.
 */
import { JSDOM, VirtualConsole } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { DEMO_POD_ID } from '../app/demoPod';
import type { PodData } from '../app/podQuery';
import type { Pod } from '../domain/types';
import type { ChangeRequest, CiRun, WorkItem } from '../platform/types';
import { registerBuiltInProviders } from '../registry';
import { renderDashboardBody, renderDashboardHtml } from './dashboardHtml';
import { toViewState } from './dashboardState';

// At load, not in a hook: the describe blocks below build their pages while collecting.
registerBuiltInProviders();

const NOW = Date.parse('2026-08-25T12:00:00.000Z');

function pod(over: Partial<Pod> = {}): Pod {
  return {
    id: 'pod',
    name: 'Platform squad',
    providerId: 'gitlab',
    instanceUrl: 'https://gitlab.example',
    username: 'you',
    sources: [{ kind: 'repository', repoId: '9101' }],
    criteria: { severityFloor: 'minor', minConfidence: 70, categories: [], extraInstructions: '' },
    agentId: '',
    repos: [{ id: '9101', name: 'core', path: 'hve/platform/core' }],
    ...over,
  };
}

function cr(number: string, over: Partial<ChangeRequest> = {}): ChangeRequest {
  return {
    ref: { repoId: '9101', number },
    title: `Change ${number}`,
    state: 'open',
    sourceBranch: `feat/${number}`,
    targetBranch: 'main',
    author: { username: 'kai' },
    reviewers: [],
    webUrl: `https://gitlab.example/hve/platform/core/-/merge_requests/${number}`,
    updatedAt: '2026-08-25T09:00:00.000Z',
    headSha: 'h',
    ci: { runId: '55', status: 'failed', webUrl: 'https://gitlab.example/hve/platform/core/-/pipelines/55' },
    ...over,
  };
}

const workItem = (over: Partial<WorkItem> = {}): WorkItem => ({
  id: 'w1', repoId: '9101', number: '12', title: 'Key rotation', state: 'open',
  updatedAt: '2026-08-25T09:00:00.000Z', webUrl: 'https://gitlab.example/hve/platform/core/-/issues/12', ...over,
});

const ciRun = (id: string, over: Partial<CiRun> = {}): CiRun => ({
  id, repoId: '9101', status: 'failed', createdAt: '2026-08-25T10:00:00.000Z', failedJobName: 'e2e',
  webUrl: `https://gitlab.example/hve/platform/core/-/pipelines/${id}`, ...over,
});

function build(over: Partial<PodData> = {}, p: Pod = pod()): ReturnType<typeof toViewState> {
  return toViewState({
    pod: p,
    changeRequests: [cr('7')],
    workItems: [workItem()],
    ciRuns: [ciRun('123'), ciRun('124', { status: 'success', webUrl: undefined, createdAt: '2026-08-25T11:00:00.000Z' })],
    fetchedAt: NOW,
    ...over,
  }, NOW, new Set());
}

interface Link { text: string; href: string }

function linksIn(html: string, root = ''): Link[] {
  const document = new JSDOM(`<body>${html}</body>`).window.document;
  return Array.from(document.querySelectorAll(`${root} a.web-link`.trim())).map((a) => ({
    text: a.textContent ?? '',
    href: a.getAttribute('href') ?? '',
  }));
}

const CR_URL = 'https://gitlab.example/hve/platform/core/-/merge_requests/7';
const PROJECT_URL = 'https://gitlab.example/hve/platform/core';

describe('dashboard links: change request rows', () => {
  const html = renderDashboardBody(build());

  it('the ref label links to the change request', () => {
    expect(linksIn(html, '.mr-row .row-meta')).toEqual([{ text: '!7', href: CR_URL }]);
  });

  it('the project name links to the project page', () => {
    expect(linksIn(html, '.mr-row .cell-repo')).toEqual([{ text: 'core', href: PROJECT_URL }]);
  });

  it('the pipeline status word links to the pipeline when it has an address', () => {
    expect(linksIn(html, '.mr-row .cell-ci')).toEqual([
      { text: 'failed', href: 'https://gitlab.example/hve/platform/core/-/pipelines/55' },
    ]);
  });

  it('the pipeline status word is plain text without an address', () => {
    const plain = renderDashboardBody(build({ changeRequests: [cr('7', { ci: { runId: '55', status: 'failed' } })] }));
    expect(linksIn(plain, '.mr-row .cell-ci')).toEqual([]);
    expect(plain).toContain('failed');
  });

  it('the title and the rest of the row are not links', () => {
    expect(linksIn(html, '.mr-row .row-title')).toEqual([]);
    expect(linksIn(html, '.mr-row .cell-age')).toEqual([]);
  });

  it('a missing change request address leaves the label as plain text', () => {
    const plain = renderDashboardBody(build({ changeRequests: [cr('7', { webUrl: '' })] }));
    expect(linksIn(plain, '.mr-row .row-meta')).toEqual([]);
    expect(plain).toContain('!7');
  });
});

describe('dashboard links: issues, pipelines and activity', () => {
  const html = renderDashboardBody(build());

  it('the issue title links to the work item, and its project name to the project', () => {
    expect(linksIn(html, '.issue-row .row-title')).toEqual([
      { text: 'Key rotation', href: 'https://gitlab.example/hve/platform/core/-/issues/12' },
    ]);
    expect(linksIn(html, '.issue-row .cell-repo')).toEqual([{ text: 'core', href: PROJECT_URL }]);
  });

  it('an issue without an address keeps a plain title', () => {
    const plain = renderDashboardBody(build({ workItems: [workItem({ webUrl: '' })] }));
    expect(linksIn(plain, '.issue-row .row-title')).toEqual([]);
    expect(plain).toContain('Key rotation');
  });

  it('the pipeline id in "last 3" links to the run, and is plain without an address', () => {
    expect(linksIn(html, '.pipe-row')).toEqual([
      { text: '#123', href: 'https://gitlab.example/hve/platform/core/-/pipelines/123' },
    ]);
    expect(html).toContain('#124');
  });

  it('activity: the !7 in "updated" and the #123 in "failed" are links', () => {
    expect(linksIn(html, '.activity-text')).toEqual([
      { text: '#123', href: 'https://gitlab.example/hve/platform/core/-/pipelines/123' },
      { text: '!7', href: CR_URL },
    ]);
  });

  it('activity: a passed run without an address is plain text, whole sentence intact', () => {
    const state = build();
    expect(state.activity.map((a) => a.text)).toContain('Pipeline #124 passed');
    expect(state.activity.map((a) => a.text)).toContain('@kai updated !7 — Change 7');
  });

  it('activity text around the link is escaped', () => {
    const state = build({ changeRequests: [cr('7', { title: '<img src=x>' })] });
    const rendered = renderDashboardBody(state);
    expect(rendered).not.toContain('<img src=x>');
    expect(rendered).toContain('&lt;img src=x&gt;');
  });
});

describe('dashboard links: the demo pod', () => {
  it('has no link anywhere', () => {
    const html = renderDashboardBody(build({}, pod({ id: DEMO_POD_ID })));
    expect(linksIn(html)).toEqual([]);
    expect(html).toContain('!7');
    expect(html).toContain('Key rotation');
    expect(html).toContain('#123');
  });
});

describe('dashboard links: other pods and providers', () => {
  it('a GitHub pod links the project to github.com and the number as #', () => {
    const html = renderDashboardBody(build({ changeRequests: [cr('7', { webUrl: 'https://github.com/acme/core/pull/7' })] }, pod({ providerId: 'github', instanceUrl: 'https://github.com', repos: [{ id: '9101', name: 'core', path: 'acme/core' }] })));
    expect(linksIn(html, '.mr-row .cell-repo')).toEqual([{ text: 'core', href: 'https://github.com/acme/core' }]);
    expect(linksIn(html, '.mr-row .row-meta')[0]?.text).toBe('#7');
  });

  it('a pod that stores no project paths leaves the project name plain', () => {
    const html = renderDashboardBody(build({}, pod({ repos: undefined })));
    expect(linksIn(html, '.mr-row .cell-repo')).toEqual([]);
  });
});

/** The real page with a recorder that keeps the clickId. */
function loadPage(): { dom: JSDOM; posted: Array<Record<string, unknown>> } {
  const posted: Array<Record<string, unknown>> = [];
  const html = renderDashboardHtml(build(), 'testnonce');
  const dom = new JSDOM(html, {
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

describe('dashboard page: a link inside a row that opens the screen', () => {
  it('a click on the ref label posts exactly one openWeb with a clickId, and no openCr', () => {
    const { dom, posted } = loadPage();
    const link = dom.window.document.querySelector('.mr-row .row-meta a.web-link')!;
    link.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));

    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ type: 'openWeb', url: CR_URL });
    expect(typeof posted[0]?.clickId).toBe('string');
  });

  it('Enter on a focused link posts no openCr', () => {
    const { dom, posted } = loadPage();
    const link = dom.window.document.querySelector('.mr-row .row-meta a.web-link')!;
    link.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(posted.filter((m) => m.type === 'openCr')).toEqual([]);
  });

  it('a click on the project link posts openWeb, not openCr', () => {
    const { dom, posted } = loadPage();
    dom.window.document.querySelector('.mr-row .cell-repo a.web-link')!
      .dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(posted.map((m) => m.type)).toEqual(['openWeb']);
    expect(posted[0]).toMatchObject({ url: PROJECT_URL });
  });

  it('a click on the title still opens the screen, and Enter on the row too', () => {
    const { dom, posted } = loadPage();
    const row = dom.window.document.querySelector('.mr-row')!;
    row.querySelector('.row-title')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    row.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(posted.map((m) => m.type)).toEqual(['openCr', 'openCr']);
  });
});
