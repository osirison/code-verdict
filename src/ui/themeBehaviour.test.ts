/**
 * C135 page behaviour that every screen shares (theme.ts): focus kept across a
 * redraw for controls without an id (F3), the keys overlay giving focus back and
 * scrolling (F9), the platform-aware key hint after a patch (F14) and reduced
 * motion (F15). Real page scripts in jsdom, like dashboardScript.test.ts.
 */
import { JSDOM, VirtualConsole } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { renderShellDocument } from './appShell';
import { VERDICT_BASE_CSS } from './theme';

function load(route: string, userAgent = 'Mozilla/5.0 (X11; Linux x86_64)'): { dom: JSDOM; posted: unknown[] } {
  const posted: unknown[] = [];
  const html = renderShellDocument({ title: 'Verdict', nonce: 'n'.repeat(32), regions: { crumb: '', route }, routeKey: 'dashboard' });
  const dom = new JSDOM(html, {
    runScripts: 'dangerously',
    virtualConsole: new VirtualConsole(),
    beforeParse(window) {
      Object.defineProperty(window.navigator, 'userAgent', { value: userAgent });
      (window as unknown as { acquireVsCodeApi: () => unknown }).acquireVsCodeApi = () => ({ postMessage: (m: unknown) => posted.push(m) });
      window.scrollTo = (() => undefined) as typeof window.scrollTo;
    },
  });
  return { dom, posted };
}

function patch(dom: JSDOM, regions: Record<string, string>): void {
  dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { type: 'verdict:regions', regions } }));
}

const TABS = '<div class="route-flow"><div id="flow-body"><div id="mode"><button data-mode="split">Split</button><button data-mode="queue">Queue</button><button data-mode="diff">In diff</button></div></div></div>';

describe('focus after a redraw, for controls without an id (F3)', () => {
  it('puts focus back on the same control', () => {
    const { dom } = load(TABS);
    const doc = dom.window.document;
    (doc.querySelectorAll('#mode button')[1] as HTMLElement).focus();
    patch(dom, { 'flow-body': '<div id="mode"><button data-mode="split">Split</button><button data-mode="queue" class="active">Queue</button><button data-mode="diff">In diff</button></div>' });
    expect(doc.activeElement?.getAttribute('data-mode')).toBe('queue');
  });

  it('keeps the position among controls with the same attributes', () => {
    const { dom } = load('<div class="route-flow"><div id="flow-body"><button class="chip" data-x="1">a</button><button class="chip" data-x="1">b</button></div></div>');
    const doc = dom.window.document;
    (doc.querySelectorAll('.chip')[1] as HTMLElement).focus();
    patch(dom, { 'flow-body': '<button class="chip" data-x="1">a2</button><button class="chip" data-x="1">b2</button>' });
    expect(doc.activeElement?.textContent).toBe('b2');
  });

  it('finds a finding row again after its verdict changed', () => {
    const rows = (verdict: string): string => `<button data-finding="f1" data-verdict="undecided">one</button><button data-finding="f2" data-verdict="${verdict}">two</button>`;
    const { dom } = load(`<div class="route-flow"><div id="flow-body">${rows('undecided')}</div></div>`);
    const doc = dom.window.document;
    (doc.querySelector('[data-finding="f2"]') as HTMLElement).focus();
    patch(dom, { 'flow-body': rows('accepted') });
    expect(doc.activeElement?.getAttribute('data-finding')).toBe('f2');
  });

  it('does nothing when the control is gone', () => {
    const { dom } = load(TABS);
    const doc = dom.window.document;
    (doc.querySelectorAll('#mode button')[0] as HTMLElement).focus();
    patch(dom, { 'flow-body': '<p>other</p>' });
    expect(doc.activeElement).toBe(doc.body);
  });
});

describe('the keys overlay (F9)', () => {
  it('gives focus back to where it was on Escape', () => {
    const { dom } = load('<div class="route-flow"><button id="b">x</button></div>');
    const doc = dom.window.document;
    const b = doc.getElementById('b')!;
    b.focus();
    doc.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: '?', bubbles: true }));
    expect(doc.getElementById('verdict-keys')!.hidden).toBe(false);
    dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(doc.getElementById('verdict-keys')!.hidden).toBe(true);
    expect(doc.activeElement).toBe(b);
  });

  it('still gives focus back when it is asked to show while already open', () => {
    const { dom } = load('<div class="route-flow"><button id="b">x</button></div>');
    const doc = dom.window.document;
    doc.getElementById('b')!.focus();
    const show = (): boolean => dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { type: 'verdict:showKeys' } }));
    show();
    show();
    dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(doc.activeElement?.id).toBe('b');
  });

  it('scrolls with the arrow, End and Home keys and blocks other keys from the screen behind', () => {
    const { dom, posted } = load('<div class="route-flow"><span hidden data-flow-screen="triage"></span><div data-item="i1"></div></div>');
    const doc = dom.window.document;
    doc.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: '?', bubbles: true }));
    const panel = doc.getElementById('verdict-keys-panel')!;
    Object.defineProperty(panel, 'scrollHeight', { value: 900 });
    dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    expect(panel.scrollTop).toBe(40);
    dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
    expect(panel.scrollTop).toBe(900);
    dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
    expect(panel.scrollTop).toBe(0);
    doc.body.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    expect(posted.filter((m) => (m as { type: string }).type === 'verdict')).toHaveLength(0);
  });
});

describe('a platform-aware key hint (F14)', () => {
  const hint = (mac: boolean): string => `<span class="kbd" data-hint data-mac="${mac}" data-alt="${mac ? 'Ctrl+↩' : '⌘↩'}">${mac ? '⌘↩' : 'Ctrl+↩'}</span>`;

  it('shows the client platform key, also after a patch', () => {
    const { dom } = load(`<div class="route-flow"><div id="flow-body">${hint(true)}</div></div>`);
    const doc = dom.window.document;
    expect(doc.querySelector('[data-hint]')?.textContent).toBe('Ctrl+↩');
    patch(dom, { 'flow-body': hint(true) });
    expect(doc.querySelector('[data-hint]')?.textContent).toBe('Ctrl+↩');
  });

  it('leaves it alone when the client is a Mac', () => {
    const { dom } = load(`<div class="route-flow">${hint(true)}</div>`, 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)');
    expect(dom.window.document.querySelector('[data-hint]')?.textContent).toBe('⌘↩');
  });
});

describe('reduced motion (F15)', () => {
  it('stops every animation and transition in one rule', () => {
    const rule = VERDICT_BASE_CSS.slice(VERDICT_BASE_CSS.indexOf('prefers-reduced-motion'));
    expect(rule).toContain('*, *::before, *::after { animation: none !important; transition: none !important; }');
  });
});
