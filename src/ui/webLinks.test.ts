/**
 * The shared site link (C70): how it renders, what the page script does with a
 * click or Enter on it, and the click-table entries that make the click answer.
 */
import { JSDOM, VirtualConsole } from 'jsdom';
import { beforeAll, describe, expect, it } from 'vitest';
import { DEMO_POD_ID } from '../app/demoPod';
import { podSiteHost, repoPageUrl, webLinkFor } from '../app/webLinks';
import type { Pod } from '../domain/types';
import { registerBuiltInProviders } from '../registry';
import { CLICK_ACTIONS } from './clickFeedback';
import { renderPage, renderWebLink, VERDICT_BASE_CSS } from './theme';

beforeAll(() => registerBuiltInProviders());

describe('renderWebLink', () => {
  it('renders an anchor with the shared class, a busy key and a title', () => {
    const html = renderWebLink('!42', 'https://gitlab.example/a/b/-/merge_requests/42', 'GitLab');
    expect(html).toBe(
      '<a class="web-link" href="https://gitlab.example/a/b/-/merge_requests/42" data-busy-key="web:https://gitlab.example/a/b/-/merge_requests/42" title="Open on GitLab">!42</a>',
    );
  });

  it('uses neutral words when no platform name is at hand', () => {
    expect(renderWebLink('#7', 'https://example.test/7')).toContain('title="Open in your browser"');
  });

  it('escapes the label, the address and the platform name', () => {
    const html = renderWebLink('<b>x</b>', 'https://example.test/?a="1"&b=<2>', 'Git<Lab>');
    expect(html).not.toContain('<b>');
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt;');
    expect(html).toContain('&quot;1&quot;');
    expect(html).toContain('Git&lt;Lab&gt;');
  });

  it.each([undefined, '', 'javascript:alert(1)', 'command:x', 'fixture://demo', 'file:///x'])(
    'is the escaped plain label when the address is %j',
    (url) => {
      expect(renderWebLink('a<b', url as string | undefined)).toBe('a&lt;b');
    },
  );

  it('ships one shared style with a hover underline and a visible focus ring', () => {
    expect(VERDICT_BASE_CSS).toMatch(/\.web-link\s*\{/);
    expect(VERDICT_BASE_CSS).toMatch(/\.web-link:hover/);
    expect(VERDICT_BASE_CSS).toMatch(/\.web-link:focus-visible/);
  });
});

describe('click table', () => {
  it.each(['dashboard', 'changeset', 'posted', 'review', 'changesetReview'])('%s:openWeb is an external click', (screen) => {
    expect(CLICK_ACTIONS[`${screen}:openWeb`]).toEqual({ kind: 'external' });
  });
});

function pod(over: Partial<Pod> = {}): Pod {
  return {
    id: 'p1',
    name: 'Squad',
    providerId: 'gitlab',
    instanceUrl: 'https://gitlab.example/',
    sources: [],
    criteria: { severityFloor: 'minor', minConfidence: 70, categories: [], extraInstructions: '' },
    agentId: '',
    repos: [{ id: '9101', path: 'hve/platform/core', name: 'core' }],
    ...over,
  };
}

describe('web link helpers', () => {
  it('passes an address through for a real pod', () => {
    expect(webLinkFor(pod(), 'https://gitlab.example/x')).toBe('https://gitlab.example/x');
  });

  it('drops an address on another host, a look-alike host or another port (C70)', () => {
    for (const url of ['https://ci.other.example/run/1', 'https://gitlab.example.evil.example/x', 'https://evil.example/gitlab.example/x', 'https://gitlab.example@evil.example/x', 'https://gitlab.example:8443/x', 'javascript:alert(1)']) {
      expect(webLinkFor(pod(), url)).toBeUndefined();
    }
  });

  it('names the site host: GitHub www/api settings name github.com, a port stays, demo and fixture have none', () => {
    expect(podSiteHost(pod({ providerId: 'github', instanceUrl: 'https://www.github.com' }))).toBe('github.com');
    expect(podSiteHost(pod({ providerId: 'github', instanceUrl: 'https://api.github.com' }))).toBe('github.com');
    expect(podSiteHost(pod({ instanceUrl: 'https://git.internal:8443/' }))).toBe('git.internal:8443');
    expect(podSiteHost(pod({ id: DEMO_POD_ID }))).toBeUndefined();
    expect(podSiteHost(pod({ providerId: 'fixture' }))).toBeUndefined();
    expect(podSiteHost(pod({ instanceUrl: 'not a url' }))).toBeUndefined();
  });

  it('drops an empty or missing address', () => {
    expect(webLinkFor(pod(), undefined)).toBeUndefined();
    expect(webLinkFor(pod(), '')).toBeUndefined();
  });

  it('drops every address in the demo pod', () => {
    expect(webLinkFor(pod({ id: DEMO_POD_ID }), 'https://gitlab.example/x')).toBeUndefined();
    expect(repoPageUrl(pod({ id: DEMO_POD_ID }), '9101')).toBeUndefined();
  });

  it('builds a project address from the host and the path', () => {
    expect(repoPageUrl(pod(), '9101')).toBe('https://gitlab.example/hve/platform/core');
  });

  it('has no project address for a repository the pod does not hold, or a pod without paths', () => {
    expect(repoPageUrl(pod(), 'nope')).toBeUndefined();
    expect(repoPageUrl(pod({ repos: undefined }), '9101')).toBeUndefined();
  });

  it('has no project address for a provider that is not registered', () => {
    expect(repoPageUrl(pod({ providerId: 'nope' }), '9101')).toBeUndefined();
  });
});

/** A page with a clickable row holding a link; the row's own handler posts `rowClick`. */
function load(): { dom: JSDOM; posted: Array<Record<string, unknown>> } {
  const posted: Array<Record<string, unknown>> = [];
  const body = `<div id="row" tabindex="0"><span id="text">title</span> <a id="link" class="web-link" href="https://example.test/7" data-busy-key="web:https://example.test/7">!7</a></div>`;
  const script = `
    document.addEventListener('click', (ev) => { if (ev.target.closest('#row')) window.verdictVscode.postMessage({ type: 'rowClick' }); });
    document.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && ev.target.closest('#row')) window.verdictVscode.postMessage({ type: 'rowKey' }); });
  `;
  const html = renderPage({ title: 't', nonce: 'n', css: '', body, script });
  const dom = new JSDOM(html, {
    runScripts: 'dangerously',
    virtualConsole: new VirtualConsole(),
    beforeParse(window) {
      (window as unknown as { acquireVsCodeApi: () => unknown }).acquireVsCodeApi = () => ({
        // The handshake is not a click: leave it out of what the tests compare.
        postMessage: (message: Record<string, unknown>) => { if (message.type !== 'verdictReady') posted.push(message); },
      });
    },
  });
  return { dom, posted };
}

describe('the page script', () => {
  it('a click on a link posts one openWeb with the address and a clickId, and not the row click', () => {
    const { dom, posted } = load();
    const link = dom.window.document.getElementById('link')!;
    const event = new dom.window.MouseEvent('click', { bubbles: true, cancelable: true });
    link.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ type: 'openWeb', url: 'https://example.test/7' });
    expect(typeof posted[0]?.clickId).toBe('string');
    expect(link.getAttribute('aria-busy')).toBe('true');
  });

  it('a click elsewhere on the row still reaches the row', () => {
    const { dom, posted } = load();
    dom.window.document.getElementById('text')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    expect(posted.map((m) => m.type)).toEqual(['rowClick']);
  });

  it('Enter on a focused link does not reach the row key handler', () => {
    const { dom, posted } = load();
    const link = dom.window.document.getElementById('link')!;
    link.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(posted).toEqual([]);
  });

  it('Enter on the row itself still reaches the row key handler', () => {
    const { dom, posted } = load();
    dom.window.document.getElementById('row')!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(posted.map((m) => m.type)).toEqual(['rowKey']);
  });

  it('a busy link swallows a second click', () => {
    const { dom, posted } = load();
    const link = dom.window.document.getElementById('link')!;
    link.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
    link.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(posted.filter((m) => m.type === 'openWeb')).toHaveLength(1);
  });

  it('the host done clears the pressed link', () => {
    const { dom, posted } = load();
    const link = dom.window.document.getElementById('link')!;
    link.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
    const clickId = posted[0]?.clickId;
    dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { type: 'verdict:done', clickId, ok: true } }));
    expect(link.getAttribute('aria-busy')).toBeNull();
  });
});
