/**
 * The sidebar page's click feedback (C68), executed in jsdom rather than read as
 * text: the page marks the clicked control in the same frame, ignores a second
 * click while it is busy, takes its busy keys from the host (in the document it
 * was given and in `verdict:busy` messages), and keeps the mark through a region
 * patch. The sidebar is a separate webview from the main panel, so the shared
 * click script is not installed here; this is its own, smaller script.
 */
import { JSDOM, VirtualConsole } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { GITLAB_VOCABULARY } from '../testing/specFixtures';
import { renderSidebarHtml, renderSidebarRegions, type SidebarViewState } from './sidebarHtml';

const state: SidebarViewState = {
  vocabulary: GITLAB_VOCABULARY,
  podName: 'Platform squad',
  podMeta: '6 projects',
  pods: [
    { id: 'platform', name: 'Platform squad', meta: '6 projects', active: true },
    { id: 'payments', name: 'Payments', meta: '3 projects', active: false },
  ],
  mergeRequests: [
    { repoId: '9101', number: '2841', label: '!2841', title: 'Refactor token refresh', project: 'core', waiting: true },
  ],
  issues: [{
    repoId: '9105', number: '1180', webUrl: 'https://gitlab.example/hve/platform/notifications/-/issues/1180',
    label: '#1180', title: 'Key rotation, end to end', project: 'api-gateway',
  }],
  waitingOnYou: 1,
  activeRoute: 'dashboard',
};

function loadPage(html: string): { dom: JSDOM; posted: Array<Record<string, unknown>> } {
  const posted: Array<Record<string, unknown>> = [];
  const dom = new JSDOM(html, {
    runScripts: 'dangerously',
    virtualConsole: new VirtualConsole(),
    beforeParse(window) {
      (window as unknown as { acquireVsCodeApi: () => unknown }).acquireVsCodeApi = () => ({
        postMessage: (message: Record<string, unknown>) => posted.push(message),
      });
      window.scrollTo = (() => undefined) as typeof window.scrollTo;
    },
  });
  return { dom, posted };
}

function click(dom: JSDOM, el: Element): void {
  el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
}

function hostMessage(dom: JSDOM, data: unknown): void {
  dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data }));
}

function isPressed(el: Element | null | undefined): boolean {
  return el?.getAttribute('aria-busy') === 'true' && el.classList.contains('is-busy') && el.getAttribute('aria-disabled') === 'true';
}

describe('sidebar page: a click answers in the same frame (C68)', () => {
  it('marks the clicked control pressed before the host has answered, and tells the host which control', () => {
    const { dom, posted } = loadPage(renderSidebarHtml(state, 'testnonce'));
    const row = dom.window.document.querySelector('[data-pod="payments"]');
    if (!row) throw new Error('pod row missing');

    click(dom, row);

    expect(isPressed(row)).toBe(true);
    const sent = posted.filter((message) => message.type === 'selectPod');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: 'selectPod', podId: 'payments' });
    expect(typeof sent[0]?.busyKey).toBe('string');
    expect(sent[0]?.busyKey).not.toBe('');
  });

  it('every control that posts a message carries a busy key', () => {
    const { dom } = loadPage(renderSidebarHtml(state, 'testnonce'));
    const doc = dom.window.document;
    for (const selector of ['#refresh', '#dashboard', '#changesets', '#posted-reviews', '#tuning', '#settings', '[data-pod]', '[data-pod-delete]', '[data-cr-repo]', '[data-issue-url]']) {
      const el = doc.querySelector(selector);
      expect(el?.getAttribute('data-busy-key'), selector).toBeTruthy();
    }
  });

  it('ignores a second click on a control that is still busy', () => {
    const { dom, posted } = loadPage(renderSidebarHtml(state, 'testnonce'));
    const refresh = dom.window.document.getElementById('refresh');
    if (!refresh) throw new Error('refresh button missing');

    click(dom, refresh);
    click(dom, refresh);

    expect(posted.filter((message) => message.type === 'refresh')).toHaveLength(1);
  });

  it('clears the mark when the host says the click is done, and posts again on the next click', () => {
    const { dom, posted } = loadPage(renderSidebarHtml(state, 'testnonce'));
    const refresh = dom.window.document.getElementById('refresh');
    if (!refresh) throw new Error('refresh button missing');
    click(dom, refresh);
    expect(isPressed(refresh)).toBe(true);

    hostMessage(dom, { type: 'verdict:busy', keys: [] });
    expect(isPressed(refresh)).toBe(false);

    click(dom, refresh);
    expect(posted.filter((message) => message.type === 'refresh')).toHaveLength(2);
  });

  it('keeps the mark on the rebuilt control after a region patch', () => {
    const { dom } = loadPage(renderSidebarHtml(state, 'testnonce'));
    const doc = dom.window.document;
    const settings = doc.getElementById('settings');
    if (!settings) throw new Error('settings row missing');
    click(dom, settings);

    hostMessage(dom, { type: 'verdict:regions', regions: renderSidebarRegions({ ...state, activeRoute: 'settings' }) });

    const rebuilt = doc.getElementById('settings');
    expect(rebuilt).not.toBe(settings);
    expect(isPressed(rebuilt)).toBe(true);
  });

  it('starts with the keys the host held when it assigned the document', () => {
    const busy = { ...state, busyKeys: ['refresh'] } as SidebarViewState;
    const { dom, posted } = loadPage(renderSidebarHtml(busy, 'testnonce'));
    const refresh = dom.window.document.getElementById('refresh');

    expect(isPressed(refresh)).toBe(true);
    if (refresh) click(dom, refresh);
    expect(posted.filter((message) => message.type === 'refresh')).toHaveLength(0);
  });

  it('does not mark or tag a local control: the review filter pills stay page-only', () => {
    const withReview = {
      ...state,
      activeReview: {
        headline: '!2841', context: 'feat/x', agent: 'Copilot', added: 1, removed: 0,
        counts: { accepted: 0, rejected: 0, skipped: 0, undecided: 1 },
        items: [{ id: 'f1', title: 'A finding', file: 'a.ts', severity: 'major', selected: false }],
      },
    } as SidebarViewState;
    const { dom, posted } = loadPage(renderSidebarHtml(withReview, 'testnonce'));
    const pill = dom.window.document.querySelector('[data-review-filter]');
    if (!pill) throw new Error('filter pill missing');

    click(dom, pill);

    expect(pill.getAttribute('aria-busy')).toBeNull();
    expect(posted.filter((message) => message.type !== 'verdictReady')).toEqual([]);
  });
});

describe('sidebar page: the notice line and the list placeholder (C68)', () => {
  it('renders a notice region the host can patch, empty by default', () => {
    const regions = renderSidebarRegions(state);
    expect(regions['sidebar-notice']).toBe('');
  });

  it('shows the notice text, and marks a failure as an error', () => {
    const notice = renderSidebarRegions({ ...state, notice: { text: 'Up to date', error: false } } as SidebarViewState)['sidebar-notice'];
    expect(notice).toContain('Up to date');
    const failed = renderSidebarRegions({ ...state, notice: { text: 'Could not open the page', error: true } } as SidebarViewState)['sidebar-notice'];
    expect(failed).toContain('Could not open the page');
    expect(failed).toContain('notice-error');
  });

  it('puts a placeholder that names the wait where the lists were', () => {
    const loading = renderSidebarRegions({ ...state, listLoading: 'Loading merge requests…' } as SidebarViewState)['sidebar-active-review'];
    expect(loading).toContain('Loading merge requests…');
    expect(loading).not.toContain('Refactor token refresh');
    expect(loading).not.toContain('Key rotation, end to end');
  });
});

describe('sidebar finding filter survives a redraw (C135 F5)', () => {
  const review = (items: Array<{ id: string; verdict?: 'accepted' | 'rejected' | 'skipped'; category?: 'security' }>): SidebarViewState => ({
    ...state,
    activeReview: {
      headline: '!2841', context: 'feat/x', agent: 'Copilot', added: 1, removed: 0,
      counts: { accepted: 0, rejected: 0, skipped: 0, undecided: items.length },
      items: items.map((item) => ({ ...item, title: `T ${item.id}`, file: 'a.ts', severity: 'major' as const, selected: false })),
    },
  } as SidebarViewState);
  const visible = (dom: JSDOM): string[] =>
    [...dom.window.document.querySelectorAll('[data-finding]')].filter((r) => !(r as HTMLElement).hidden).map((r) => (r as HTMLElement).dataset.finding!);
  const pill = (dom: JSDOM, key: string): HTMLElement =>
    [...dom.window.document.querySelectorAll('[data-review-filter]')].find((p) => (p as HTMLElement).dataset.reviewFilter === key) as HTMLElement;

  it('keeps the chosen filter after a region patch, with the pill marked pressed', () => {
    const items = [{ id: 'a' }, { id: 'b', verdict: 'accepted' as const }, { id: 'c' }];
    const { dom } = loadPage(renderSidebarHtml(review(items), 'n'));
    click(dom, pill(dom, 'undecided'));
    expect(visible(dom)).toEqual(['a', 'c']);
    hostMessage(dom, { type: 'verdict:regions', regions: renderSidebarRegions(review(items)) });
    expect(visible(dom)).toEqual(['a', 'c']);
    expect(pill(dom, 'undecided').classList.contains('active')).toBe(true);
    expect(pill(dom, 'undecided').getAttribute('aria-pressed')).toBe('true');
    expect(pill(dom, 'all').getAttribute('aria-pressed')).toBe('false');
  });

  it('falls back to All when the chosen filter no longer exists', () => {
    const { dom } = loadPage(renderSidebarHtml(review([{ id: 'a' }, { id: 'b', category: 'security' }]), 'n'));
    click(dom, pill(dom, 'category:security'));
    expect(visible(dom)).toEqual(['b']);
    hostMessage(dom, { type: 'verdict:regions', regions: renderSidebarRegions(review([{ id: 'a' }, { id: 'c' }])) });
    expect(pill(dom, 'category:security')).toBeUndefined();
    expect(visible(dom)).toEqual(['a', 'c']);
    expect(pill(dom, 'all').classList.contains('active')).toBe(true);
  });

  it('the refresh and cancel icons have names and the dead ellipsis icon is gone (F10, F14)', () => {
    const { dom } = loadPage(renderSidebarHtml(state, 'n'));
    expect(dom.window.document.getElementById('refresh')!.getAttribute('aria-label')).toBe('Refresh');
    expect(dom.window.document.querySelector('.head-tools .icon-btn:not(#refresh)')).toBeNull();
  });
});
