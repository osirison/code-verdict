import { describe, expect, it } from 'vitest';
import { GITLAB_HOST, GITLAB_VOCABULARY } from '../testing/specFixtures';
import { renderOnboardingHtml, type OnboardingViewState } from './onboardingHtml';

const base: OnboardingViewState = {
  vocabulary: GITLAB_VOCABULARY,
  host: GITLAB_HOST,
  step: 1,
  instanceUrl: 'http://127.0.0.1:8971',
  connectionStatus: 'Not tested yet',
  connected: false,
  podName: 'Platform squad',
  sources: [],
  selectedProjects: 0,
};

describe('onboarding fidelity (spec §1)', () => {
  it('renders the connect, pod, and project steps with exact core copy', () => {
    const connect = renderOnboardingHtml(base, 'nonce123');
    const pod = renderOnboardingHtml({ ...base, step: 2, connected: true }, 'nonce123');
    const projects = renderOnboardingHtml({ ...base, step: 3, connected: true }, 'nonce123');
    expect(connect).toContain('Welcome to Code Verdict');
    expect(connect).toContain('Test connection');
    expect(pod).toContain('Name your pod');
    expect(pod).toContain('Platform squad');
    expect(projects).toContain('Add projects to Platform squad');
    expect(projects).toContain('group 4821');
  });

  it('keeps secrets behind a strict CSP and typed messages', () => {
    const html = renderOnboardingHtml(base, 'nonce123');
    const projects = renderOnboardingHtml({ ...base, step: 3, connected: true }, 'nonce123');
    expect(html).toContain('type="password"');
    expect(html).toContain(`script-src 'nonce-nonce123'`);
    expect(html).toContain("type: 'testConnection'");
    expect(projects).toContain("type: 'createPod'");
  });
});
describe('the session path (spec: a provider that authenticates by host-supplied session)', () => {
  it('offers the account as the default and marks the token optional', () => {
    const html = renderOnboardingHtml({ ...base, sessionAvailable: true }, 'n');
    expect(html).toContain('Use my GitLab account');
    expect(html).toContain('optional');
    // The token field stays as the fallback — offered, not required.
    expect(html).toContain('id="token"');
    expect(html).toContain("post({ type: 'useSession'");
  });

  it('asks only for a token when the provider declares no session for the host', () => {
    const html = renderOnboardingHtml(base, 'n');
    // The listener line is always present and `?.`-guarded; the button is the
    // thing that must be absent.
    expect(html).not.toContain('Use my GitLab account');
    expect(html).not.toContain('id="use-session"');
    expect(html).not.toContain('optional');
    expect(html).toContain('id="token"');
  });
});

// ---- C135: typed text kept, Enter submits, blocked buttons explain, rows by keyboard (F6, F7, F8) ----

import { JSDOM, VirtualConsole } from 'jsdom';
import { renderShellDocument } from './appShell';
import { renderOnboardingBody } from './onboardingHtml';
import { extractRouteRegions } from './theme';

function loadOnboarding(state: OnboardingViewState): { dom: JSDOM; posted: Array<Record<string, unknown>> } {
  const posted: Array<Record<string, unknown>> = [];
  const dom = new JSDOM(renderOnboardingHtml(state, 'n'), {
    runScripts: 'dangerously',
    virtualConsole: new VirtualConsole(),
    beforeParse(window) {
      (window as unknown as { acquireVsCodeApi: () => unknown }).acquireVsCodeApi = () => ({
        postMessage: (m: Record<string, unknown>) => posted.push(m),
      });
      window.scrollTo = (() => undefined) as typeof window.scrollTo;
    },
  });
  return { dom, posted };
}
const patchBody = (dom: JSDOM, state: OnboardingViewState): void => {
  dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { type: 'verdict:regions', regions: { 'onb-body': renderOnboardingBody(state) } } }));
};
const typeInto = (dom: JSDOM, id: string, value: string): HTMLInputElement => {
  const el = dom.window.document.getElementById(id) as HTMLInputElement;
  el.value = value;
  el.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  return el;
};
const keyOn = (dom: JSDOM, el: Element, key: string): void => {
  el.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
};
const sent = (posted: Array<Record<string, unknown>>, type: string): Array<Record<string, unknown>> =>
  posted.filter((m) => m.type === type).map((m) => { const rest = { ...m }; delete rest.clickId; return rest; });

describe('onboarding keeps what was typed (F6)', () => {
  it('puts the token back after a redraw while the check has not succeeded, and empties it after success', () => {
    const { dom, posted } = loadOnboarding(base);
    typeInto(dom, 'token', 'glpat-secret');
    dom.window.document.getElementById('test')!.click();
    expect(sent(posted, 'testConnection')).toEqual([{ type: 'testConnection', instanceUrl: 'http://127.0.0.1:8971', token: 'glpat-secret' }]);
    patchBody(dom, { ...base, connectionStatus: 'Checking…' });
    expect((dom.window.document.getElementById('token') as HTMLInputElement).value).toBe('glpat-secret');
    patchBody(dom, { ...base, connectionStatus: 'Bad token' });
    expect((dom.window.document.getElementById('token') as HTMLInputElement).value).toBe('glpat-secret');
    patchBody(dom, { ...base, connected: true, connectionStatus: 'Connected' });
    expect((dom.window.document.getElementById('token') as HTMLInputElement).value).toBe('');
  });

  it('forgets a typed token when the person moves on to the next step or leaves setup', () => {
    const next = loadOnboarding(base);
    typeInto(next.dom, 'token', 'glpat-secret');
    patchBody(next.dom, { ...base, step: 2, connected: true });
    patchBody(next.dom, base);
    expect((next.dom.window.document.getElementById('token') as HTMLInputElement).value).toBe('');

    const setup = extractRouteRegions(renderOnboardingHtml(base, 'n'))!;
    const dom = new JSDOM(renderShellDocument({ title: 'Verdict', nonce: 'n', regions: setup, routeKey: 'onboarding' }), {
      runScripts: 'dangerously',
      virtualConsole: new VirtualConsole(),
      beforeParse(window) {
        (window as unknown as { acquireVsCodeApi: () => unknown }).acquireVsCodeApi = () => ({ postMessage: () => undefined });
        window.scrollTo = (() => undefined) as typeof window.scrollTo;
      },
    });
    const go = (route: string, routeKey: string): void => {
      dom.window.dispatchEvent(new dom.window.MessageEvent('message', { data: { type: 'verdict:regions', routeKey, regions: { 'app-route': route } } }));
    };
    typeInto(dom, 'token', 'glpat-secret');
    go('<div class="route-dashboard"></div>', 'dashboard');
    expect(dom.window.document.getElementById('token')).toBeNull();
    go(setup.route, 'onboarding');
    expect((dom.window.document.getElementById('token') as HTMLInputElement).value).toBe('');
  });

  it('never writes the token into the markup the host renders', () => {
    expect(renderOnboardingBody({ ...base, connectionStatus: 'Checking…' })).not.toContain('glpat-secret');
    expect(renderOnboardingBody(base)).not.toMatch(/id="token"[^>]*value=/);
  });

  it('keeps the add-project text until a source has been added', () => {
    const step3 = { ...base, step: 3 as const, connected: true };
    const { dom } = loadOnboarding(step3);
    typeInto(dom, 'source', 'group/none');
    dom.window.document.getElementById('add')!.click();
    patchBody(dom, { ...step3, sourceStatus: 'Nothing found for group/none' });
    expect((dom.window.document.getElementById('source') as HTMLInputElement).value).toBe('group/none');
    patchBody(dom, { ...step3, sources: [{ key: 'k', kind: 'repo', path: 'a/b', id: '1', projects: [] }] });
    expect((dom.window.document.getElementById('source') as HTMLInputElement).value).toBe('');
  });

  it('Enter in the address or token box tests the connection, in the source box adds, in the name box commits and continues', () => {
    const one = loadOnboarding(base);
    keyOn(one.dom, one.dom.window.document.getElementById('instance')!, 'Enter');
    keyOn(one.dom, one.dom.window.document.getElementById('token')!, 'Enter');
    expect(sent(one.posted, 'testConnection').length).toBeGreaterThanOrEqual(1);
    const three = loadOnboarding({ ...base, step: 3, connected: true });
    typeInto(three.dom, 'source', 'g/p');
    keyOn(three.dom, three.dom.window.document.getElementById('source')!, 'Enter');
    expect(sent(three.posted, 'addSource')).toEqual([{ type: 'addSource', input: 'g/p' }]);
    const two = loadOnboarding({ ...base, step: 2, connected: true });
    typeInto(two.dom, 'pod-name', 'Payments');
    keyOn(two.dom, two.dom.window.document.getElementById('pod-name')!, 'Enter');
    expect(sent(two.posted, 'setName')).toContainEqual({ type: 'setName', name: 'Payments' });
    expect(sent(two.posted, 'goStep')).toEqual([{ type: 'goStep', step: 3 }]);
  });
});

describe('a blocked Continue or Create pod says why (F7)', () => {
  it('Continue before the connection works shows one status sentence and posts nothing', () => {
    const { dom, posted } = loadOnboarding(base);
    dom.window.document.getElementById('next')!.click();
    const hint = dom.window.document.getElementById('next-hint')!;
    expect(hint.getAttribute('role')).toBe('status');
    expect(hint.textContent).toContain('Test the connection');
    expect(sent(posted, 'goStep')).toEqual([]);
  });

  it('an empty pod name blocks, and typing a name clears the sentence', () => {
    const { dom, posted } = loadOnboarding({ ...base, step: 2, connected: true, podName: '' });
    dom.window.document.getElementById('next')!.click();
    expect(dom.window.document.getElementById('next-hint')!.textContent).toContain('name');
    expect(sent(posted, 'goStep')).toEqual([]);
    typeInto(dom, 'pod-name', 'Payments');
    expect(dom.window.document.getElementById('next-hint')!.textContent).toBe('');
  });

  it('Create pod with nothing ticked says what is missing', () => {
    const { dom, posted } = loadOnboarding({ ...base, step: 3, connected: true });
    dom.window.document.getElementById('next')!.click();
    expect(dom.window.document.getElementById('next-hint')!.textContent).toContain('Tick at least one');
    expect(sent(posted, 'createPod')).toEqual([]);
  });
});

describe('onboarding controls for keyboard and screen readers (F8, F10)', () => {
  it('project rows are checkboxes that Space and Enter toggle, only on the row itself', () => {
    const source = { key: 'k', kind: 'repo' as const, path: 'a/b', id: '1', projects: [{ id: '7', path: 'a/b', selected: true }] };
    const { dom, posted } = loadOnboarding({ ...base, step: 3, connected: true, sources: [source], selectedProjects: 1 });
    const row = dom.window.document.querySelector('.repo')!;
    expect(row.getAttribute('role')).toBe('checkbox');
    expect(row.getAttribute('aria-checked')).toBe('true');
    expect(row.getAttribute('tabindex')).toBe('0');
    keyOn(dom, row, ' ');
    expect(sent(posted, 'toggleProject')).toHaveLength(1);
  });

  it('inputs and the remove button have names, and there is no nested main landmark', () => {
    const source = { key: 'k', kind: 'repo' as const, path: 'a/b', id: '1', projects: [] };
    const doc = new JSDOM(renderOnboardingHtml({ ...base, step: 3, connected: true, sources: [source] }, 'n')).window.document;
    expect(doc.getElementById('source')!.getAttribute('aria-label')).toBeTruthy();
    expect(doc.querySelector('[data-remove]')!.getAttribute('aria-label')).toContain('a/b');
    expect(doc.querySelectorAll('main')).toHaveLength(1);
    const one = new JSDOM(renderOnboardingHtml(base, 'n')).window.document;
    expect(one.querySelector('label[for="token"]')).not.toBeNull();
    expect(one.querySelector('label[for="instance"]')).not.toBeNull();
  });
});
