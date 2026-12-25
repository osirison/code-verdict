/**
 * The refresh hop, executed rather than asserted about as text (bug 5: "the
 * refresh button does not work"). Every other dashboard test greps the
 * rendered HTML, which cannot tell a wired button from a dead one. This runs
 * the real page script in jsdom: click ⟳, prove the message leaves, then post
 * the region patch back and prove it lands. The view-state suites below
 * (design D8, tasks 9.1/9.4/9.6) drive the same REGIONS_SCRIPT the same way:
 * patch, then assert what a reviewer would keep — scroll, expanded sections,
 * focus and caret.
 *
 * `new JSDOM(..., { runScripts: 'dangerously' })` under the normal node
 * environment, deliberately: vitest's jsdom environment hands you a document
 * whose scripts never ran, and flipping the global `environment` would drag
 * every other test file into a DOM they do not need. Scope is one path, not a
 * general webview harness — that is issue #43.
 */
import { JSDOM, VirtualConsole } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { GITLAB_VOCABULARY } from '../testing/specFixtures';
import { stripClickId } from '../testing/stripClickId';
import type { DashboardViewState } from './dashboardHtml';
import { renderDashboardHtml } from './dashboardHtml';
import { renderShellDocument } from './appShell';
import { extractRouteRegions } from './theme';

const state: DashboardViewState = {
  vocabulary: GITLAB_VOCABULARY,
  podName: 'Platform squad',
  meta: '6 repositories · 9 open changes',
  scopeCounts: { you: 3, them: 6 },
  stats: { waitingOnYou: 3, aiCoverage: { reviewed: 1, total: 2 }, pipelinesFailing: 0, projectsInPod: 6 },
  fetchedLabel: '14:32',
  projects: [{ id: '9101', label: 'core', count: 1 }],
  rows: [{
    repoId: '9101', number: '2841', refLabel: '!2841', title: 'Refactor token refresh',
    author: 'kai', branch: 'feat/auth-refresh', project: 'core', scope: 'you',
    ai: { label: 'no findings', cls: 'pill-ok' }, submitted: false, ciStatus: 'success', age: '2d',
  }],
  issues: [],
  activity: [],
  pipelines: [],
};

/**
 * The window-scroll double jsdom does not provide: jsdom has no layout, so
 * its own `window.scrollTo` is unimplemented (it only reports a jsdomError).
 * The stub records what the page asked for, exposes it through scrollX/Y the
 * way a browser would, and clamps against a settable `max` — the clamp is
 * how a test stands in for a document too short to take a saved offset (the
 * loading-skeleton case REGIONS_SCRIPT's pending re-apply exists for).
 */
interface ScrollDouble { x: number; y: number; max: number }

/** The page under test, with the host API stubbed before any script parses. */
function loadPage(html: string = renderDashboardHtml(state, 'testnonce')): {
  dom: JSDOM; posted: unknown[]; scroll: ScrollDouble;
} {
  const posted: unknown[] = [];
  const scroll: ScrollDouble = { x: 0, y: 0, max: Number.MAX_SAFE_INTEGER };
  // Still constructed with a bare VirtualConsole so stray jsdom noise never
  // prints as though the page were at fault.
  const virtualConsole = new VirtualConsole();
  const dom = new JSDOM(html, {
    runScripts: 'dangerously',
    virtualConsole,
    beforeParse(window) {
      (window as unknown as { acquireVsCodeApi: () => unknown }).acquireVsCodeApi = () => ({
        postMessage: (message: unknown) => posted.push(stripClickId(message)),
      });
      window.scrollTo = ((x: number, y: number) => {
        scroll.x = Math.min(x, scroll.max);
        scroll.y = Math.min(y, scroll.max);
      }) as typeof window.scrollTo;
      Object.defineProperty(window, 'scrollX', { get: () => scroll.x });
      Object.defineProperty(window, 'scrollY', { get: () => scroll.y });
    },
  });
  return { dom, posted, scroll };
}

function click(dom: JSDOM, el: Element): void {
  el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
}

/** A host-side region patch arriving in the page, as AppSurface posts it. */
function patch(dom: JSDOM, regions: Record<string, string>, routeKey?: string): void {
  dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
    data: routeKey === undefined
      ? { type: 'verdict:regions', regions }
      : { type: 'verdict:regions', routeKey, regions },
  }));
}

describe('dashboard page script', () => {
  it('posts a refresh when ⟳ is clicked, and marks the button busy on the way out', () => {
    const { dom, posted } = loadPage();
    const button = dom.window.document.getElementById('refresh');
    expect(button).not.toBeNull();

    click(dom, button!);

    expect(posted).toContainEqual({ type: 'refresh' });
    // The acknowledgement is what makes the button distinguishable from a
    // dead one while the fetch is in flight.
    expect(button!.classList.contains('busy')).toBe(true);
  });

  it('reaches the delegated handler from the glyph inside the button, not only the button itself', () => {
    const { dom, posted } = loadPage();
    const glyph = dom.window.document.querySelector('#refresh .refresh-glyph');
    expect(glyph).not.toBeNull();

    click(dom, glyph!);

    expect(posted).toContainEqual({ type: 'refresh' });
  });

  it('replaces the body when the refresh reply patches db-body, clearing the busy button with it', () => {
    const { dom } = loadPage();
    const document = dom.window.document;
    click(dom, document.getElementById('refresh')!);
    expect(document.querySelector('.mr-row')?.getAttribute('data-number')).toBe('2841');

    dom.window.dispatchEvent(new dom.window.MessageEvent('message', {
      data: {
        type: 'verdict:regions',
        regions: { 'db-body': '<header><button class="tool" id="refresh">⟳ 14:35</button></header><div class="mr-row" data-number="7">patched</div>' },
      },
    }));

    expect(document.getElementById('db-body')?.innerHTML).toContain('patched');
    expect(document.querySelector('.mr-row')?.getAttribute('data-number')).toBe('7');
    // Nothing clears the class explicitly — the patched markup simply has no
    // such class, which is why the busy state needs no timeout or reply hook.
    expect(document.getElementById('refresh')?.classList.contains('busy')).toBe(false);
  });

  it('arms the region listener by telling the host it is ready, or every patch would fall back to a full render', () => {
    const { posted } = loadPage();
    expect(posted).toContainEqual({ type: 'verdictReady' });
  });
});

// ---- view state around a patch (design D8, tasks 9.1, 9.2, 9.6) ------------
//
// The region contents below are synthetic, like the db-body patch above: the
// mechanism keys on stable ids, not on any screen's markup, and the dashboard
// page carries the same REGIONS_SCRIPT every full page does. What each block
// stands in for is named where it is used.

/** A region holding the three kinds of state a patch would otherwise discard. */
function statefulRegion(fieldValue: string): string {
  return '<details id="sec-checks"><summary>Failing checks</summary>details body</details>'
    + '<div id="log-pane">tall scrollable log</div>'
    + `<input id="note-field" value="${fieldValue}">`;
}

describe('a patch preserves the state a reviewer is standing in (task 9.1)', () => {
  it('keeps window scroll, an open section, a container scroll and the focused field\'s caret', () => {
    const { dom, scroll } = loadPage();
    const document = dom.window.document;
    patch(dom, { 'db-body': statefulRegion('auth') });

    // The reviewer's working position: section opened, log scrolled, caret
    // placed mid-word, page scrolled down.
    (document.getElementById('sec-checks') as HTMLDetailsElement).open = true;
    document.getElementById('log-pane')!.scrollTop = 140;
    document.getElementById('log-pane')!.scrollLeft = 6;
    const field = document.getElementById('note-field') as HTMLInputElement;
    field.focus();
    field.setSelectionRange(2, 4);
    dom.window.scrollTo(0, 380);

    patch(dom, { 'db-body': statefulRegion('auth') });

    // Everything the patch's innerHTML replacement reset comes back.
    expect((document.getElementById('sec-checks') as HTMLDetailsElement).open).toBe(true);
    expect(document.getElementById('log-pane')!.scrollTop).toBe(140);
    expect(document.getElementById('log-pane')!.scrollLeft).toBe(6);
    expect(document.activeElement?.id).toBe('note-field');
    expect((document.activeElement as HTMLInputElement).selectionStart).toBe(2);
    expect((document.activeElement as HTMLInputElement).selectionEnd).toBe(4);
    expect(scroll.y).toBe(380);
  });

  it('a deliberately closed section stays closed — the restore is the reviewer\'s state, not the default', () => {
    const { dom } = loadPage();
    const document = dom.window.document;
    patch(dom, { 'db-body': '<details id="sec-checks" open><summary>s</summary>b</details>' });
    (document.getElementById('sec-checks') as HTMLDetailsElement).open = false;

    patch(dom, { 'db-body': '<details id="sec-checks" open><summary>s</summary>b</details>' });

    expect((document.getElementById('sec-checks') as HTMLDetailsElement).open).toBe(false);
  });
});

describe('a patch never restores a stale value (tasks 9.2, 9.7)', () => {
  it('the regenerated text wins over what was typed, while focus and caret still come back', () => {
    const { dom } = loadPage();
    const document = dom.window.document;
    patch(dom, { 'db-body': statefulRegion('draft summary') });
    const field = document.getElementById('note-field') as HTMLInputElement;
    // Typed but never committed — exactly the value that must NOT survive a
    // patch that carries a regenerated one.
    field.value = 'my own words';
    field.focus();
    field.setSelectionRange(3, 3);

    patch(dom, { 'db-body': statefulRegion('regenerated summary') });

    const after = document.getElementById('note-field') as HTMLInputElement;
    expect(after.value).toBe('regenerated summary');
    expect(document.activeElement?.id).toBe('note-field');
    expect(after.selectionStart).toBe(3);
  });

  /**
   * The exception the value rule now carries, pinned here rather than only on
   * the review flow because the markup is synthetic and this page has no
   * commit script of its own: whatever holds the live value lives in
   * REGIONS_SCRIPT, not in any screen's wiring, so every patched region on
   * every panel gets it. A patch whose value is behind the field it came from
   * is what a debounced commit produces (`setInstructions` re-renders while
   * the reviewer is still typing), and painting it back loses the keystrokes
   * that came after it, not just the caret.
   */
  it('a value the page watched the reviewer type is held against a patch carrying an older one', () => {
    const { dom } = loadPage();
    const document = dom.window.document;
    patch(dom, { 'db-body': statefulRegion('auth') });
    const field = document.getElementById('note-field') as HTMLInputElement;
    field.focus();
    // Typed the way a keystroke types — the `input` event is the only thing
    // that distinguishes the reviewer's in-progress text from a value the host
    // authored, and it is what the test above deliberately omits.
    field.value = 'auth token rotation';
    field.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    field.setSelectionRange(19, 19);

    // The host re-renders from the text it was handed several keystrokes ago.
    patch(dom, { 'db-body': statefulRegion('auth tok') });

    const after = document.getElementById('note-field') as HTMLInputElement;
    expect(after.value).toBe('auth token rotation');
    // The caret is the giveaway without the value held: setSelectionRange
    // clamps to 8, the length of the stale text.
    expect(after.selectionStart).toBe(19);
  });

  it('releases that hold on a click, the same signal the screens flush their pending commits on', () => {
    const { dom } = loadPage();
    const document = dom.window.document;
    patch(dom, { 'db-body': statefulRegion('auth') });
    const field = document.getElementById('note-field') as HTMLInputElement;
    field.focus();
    field.value = 'auth token rotation';
    field.dispatchEvent(new dom.window.Event('input', { bubbles: true }));

    // A click means the reviewer acted on something — the screens commit their
    // in-progress text on exactly this signal, so the host is current and the
    // next patch carries its answer, not an echo.
    document.body.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    patch(dom, { 'db-body': statefulRegion('host authored') });

    const after = document.getElementById('note-field') as HTMLInputElement;
    expect(after.value).toBe('host authored');
    // Still focused — the release gives up the value, never the focus.
    expect(document.activeElement?.id).toBe('note-field');
  });

  it('a blurred field is inert before any release listener even runs — the focus guard alone accounts for it, not a release', () => {
    // Named for what this actually pins, not what it looks like it pins:
    // `field.blur()` moves `document.activeElement` to <body> as part of the
    // native blur steps, BEFORE any 'blur' listener (capture or not) runs —
    // proven below by deleting both blur releases and this staying green.
    // The pre-existing `if (active && active.id)` guard is what this tests;
    // the two tests after it are what actually pin the blur releases, using a
    // field that stays `document.activeElement` while the release still runs.
    const { dom } = loadPage();
    const document = dom.window.document;
    patch(dom, { 'db-body': statefulRegion('auth') });
    const field = document.getElementById('note-field') as HTMLInputElement;
    field.focus();
    field.value = 'auth token rotation';
    field.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    field.blur();

    patch(dom, { 'db-body': statefulRegion('host authored') });

    expect((document.getElementById('note-field') as HTMLInputElement).value).toBe('host authored');
  });

  it('releases that hold on a document-level blur even when focus returns to the same field with no new typing', () => {
    // Unlike the test above, focus comes BACK to the field before the patch —
    // `document.activeElement` has an id again, so the guard above cannot
    // save this one. Only forgetting the typed value on blur does: without
    // it, the map still has this id mapped to a value equal to the
    // untouched field, so the hold re-applies as though the reviewer had
    // never stopped typing.
    const { dom } = loadPage();
    const document = dom.window.document;
    patch(dom, { 'db-body': statefulRegion('auth') });
    const field = document.getElementById('note-field') as HTMLInputElement;
    field.focus();
    field.value = 'auth token rotation';
    field.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    field.blur();
    field.focus();

    patch(dom, { 'db-body': statefulRegion('host authored') });

    const after = document.getElementById('note-field') as HTMLInputElement;
    expect(after.value).toBe('host authored');
    expect(document.activeElement?.id).toBe('note-field');
  });

  it('releases that hold on a window blur even though the focused field itself never blurs', () => {
    // The command-palette path (reviewFlowHtml.ts: "The palette reaches
    // submit directly"): the webview loses OS focus, but no element inside it
    // ever does — `document.activeElement` never changes, so this is the one
    // release the document-level blur listener structurally cannot cover.
    const { dom } = loadPage();
    const document = dom.window.document;
    patch(dom, { 'db-body': statefulRegion('auth') });
    const field = document.getElementById('note-field') as HTMLInputElement;
    field.focus();
    field.value = 'auth token rotation';
    field.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    dom.window.dispatchEvent(new dom.window.Event('blur'));

    patch(dom, { 'db-body': statefulRegion('host authored') });

    const after = document.getElementById('note-field') as HTMLInputElement;
    expect(after.value).toBe('host authored');
    expect(document.activeElement?.id).toBe('note-field');
  });
});

// ---- per-route view state (design D8, tasks 9.4, 9.6) -----------------------

/** The resident shell showing the real dashboard, stamped with its route key. */
function loadShell(): ReturnType<typeof loadPage> {
  const regions = extractRouteRegions(renderDashboardHtml(state, 'testnonce'));
  expect(regions).toBeDefined();
  return loadPage(renderShellDocument({
    title: 'Verdict', nonce: 'testnonce', regions: regions!, routeKey: 'dashboard',
  }));
}

describe('leaving and returning to a route restores its view state (task 9.4)', () => {
  it('returning restores the route\'s scroll and expanded sections; a route never visited starts at top', () => {
    const loaded = loadShell();
    const { dom, scroll } = loaded;
    const document = dom.window.document;

    // Working state on the dashboard: an open section, a scrolled container,
    // the page scrolled down.
    patch(dom, { 'db-body': statefulRegion('auth') });
    (document.getElementById('sec-checks') as HTMLDetailsElement).open = true;
    document.getElementById('log-pane')!.scrollTop = 140;
    dom.window.scrollTo(0, 420);

    // Navigate to a route with no saved state: it starts at the top, exactly
    // as a freshly assigned document used to.
    patch(dom, { 'app-breadcrumb': '', 'app-route': '<div class="route-posted">posted rows</div>' }, 'posted');
    expect(scroll.y).toBe(0);
    dom.window.scrollTo(0, 50);

    // Return to the dashboard: the navigation patch renders defaults (closed
    // section, unscrolled container) and the saved snapshot reopens them.
    patch(dom, {
      'app-breadcrumb': '',
      'app-route': `<div class="route-dashboard"><div id="db-body">${statefulRegion('auth')}</div></div>`,
    }, 'dashboard');
    expect(scroll.y).toBe(420);
    expect((document.getElementById('sec-checks') as HTMLDetailsElement).open).toBe(true);
    expect(document.getElementById('log-pane')!.scrollTop).toBe(140);

    // And the posted route kept its own 50 — one route's state never lands
    // on another.
    patch(dom, { 'app-breadcrumb': '', 'app-route': '<div class="route-posted">posted rows</div>' }, 'posted');
    expect(scroll.y).toBe(50);
  });

  it('a route entered through a loading skeleton takes its saved state when the content patch lands, and never again after', () => {
    const loaded = loadShell();
    const { dom, scroll } = loaded;
    const document = dom.window.document;

    // Build state on the review route, then leave (saving it).
    patch(dom, {
      'app-breadcrumb': '',
      'app-route': `<div class="route-flow"><div id="flow-body">${statefulRegion('q')}</div></div>`,
    }, 'review');
    (document.getElementById('sec-checks') as HTMLDetailsElement).open = true;
    document.getElementById('log-pane')!.scrollTop = 90;
    dom.window.scrollTo(0, 500);
    patch(dom, { 'app-breadcrumb': '', 'app-route': '<div class="route-dashboard">dash</div>' }, 'dashboard');

    // Re-enter through a skeleton: the stateful ids are absent and the
    // document is too short for the saved offset (the clamp stands in for a
    // real browser clamping scrollTo against a short page), so the restore
    // cannot land yet.
    scroll.max = 10;
    patch(dom, {
      'app-breadcrumb': '',
      'app-route': '<div class="route-flow"><div id="flow-body">loading…</div></div>',
    }, 'review');
    expect(scroll.y).toBe(10);

    // The content patch for the same route: the held snapshot is reapplied
    // in full, once.
    scroll.max = Number.MAX_SAFE_INTEGER;
    patch(dom, { 'flow-body': statefulRegion('q') });
    expect(scroll.y).toBe(500);
    expect((document.getElementById('sec-checks') as HTMLDetailsElement).open).toBe(true);
    expect(document.getElementById('log-pane')!.scrollTop).toBe(90);

    // The reviewer scrolls on; a later patch must NOT yank the viewport back
    // to the entry-time position — the pending snapshot was dropped when it
    // was applied.
    dom.window.scrollTo(0, 620);
    patch(dom, { 'flow-body': statefulRegion('q') });
    expect(scroll.y).toBe(620);
  });

  it('a route entered with full content never re-applies its snapshot on a later patch', () => {
    const loaded = loadShell();
    const { dom, scroll } = loaded;

    patch(dom, { 'db-body': statefulRegion('auth') });
    dom.window.scrollTo(0, 420);
    patch(dom, { 'app-breadcrumb': '', 'app-route': '<div class="route-posted">rows</div>' }, 'posted');
    // Return with the full content in the navigation patch itself: the
    // restore lands immediately, so nothing stays pending.
    patch(dom, {
      'app-breadcrumb': '',
      'app-route': `<div class="route-dashboard"><div id="db-body">${statefulRegion('auth')}</div></div>`,
    }, 'dashboard');
    expect(scroll.y).toBe(420);

    // Scroll away, then take an ordinary same-route patch minutes later: the
    // viewport stays where the reviewer put it.
    dom.window.scrollTo(0, 800);
    patch(dom, { 'db-body': statefulRegion('auth') });
    expect(scroll.y).toBe(800);
  });

  it('the snapshot map is bounded: the oldest route\'s state is evicted, not kept forever', () => {
    const loaded = loadShell();
    const { dom, scroll } = loaded;

    // Scroll on the first changeset-like route, then churn through more
    // distinct route keys than the cap holds (the changeset routes are keyed
    // per changeset id, so an unbounded map would grow for the life of the
    // panel).
    patch(dom, { 'app-breadcrumb': '', 'app-route': '<div class="route-changeset">one</div>' }, 'changeset:1');
    dom.window.scrollTo(0, 100);
    for (let n = 2; n <= 10; n += 1) {
      patch(dom, { 'app-breadcrumb': '', 'app-route': `<div class="route-changeset">${n}</div>` }, `changeset:${n}`);
    }

    // Returning to the first: its snapshot was evicted, so it starts at the
    // top like a route never seen.
    patch(dom, { 'app-breadcrumb': '', 'app-route': '<div class="route-changeset">one</div>' }, 'changeset:1');
    expect(scroll.y).toBe(0);
  });
});

// ---- C135: keyboard on rows (F2, F8), pod menu Escape (F9), filters kept (Q5) ----

import { renderDashboardBody } from './dashboardHtml';

const row = (n: string, repoId: string, project: string, scope: 'you' | 'them'): DashboardViewState['rows'][number] => ({
  repoId, number: n, refLabel: `!${n}`, title: `Title ${n}`, author: 'kai', branch: 'b', project, scope,
  ai: { label: 'no findings', cls: 'pill-ok' }, submitted: false, ciStatus: 'success', age: '1d',
});
const two: DashboardViewState = {
  ...state,
  projects: [{ id: '1', label: 'core', count: 2 }, { id: '2', label: 'web', count: 1 }],
  rows: [row('10', '1', 'core', 'you'), row('11', '1', 'core', 'them'), row('12', '2', 'web', 'you')],
};
const page = (s: DashboardViewState): ReturnType<typeof loadPage> => loadPage(renderDashboardHtml(s, 'n'));
const visible = (dom: JSDOM): string[] =>
  [...dom.window.document.querySelectorAll('.mr-row')].filter((r) => !(r as HTMLElement).hidden).map((r) => r.getAttribute('data-number')!);
const pressed = (dom: JSDOM): string[] =>
  [...dom.window.document.querySelectorAll('[aria-pressed="true"]')].map((b) => b.textContent!.split(' ·')[0]!.trim());

describe('dashboard rows and menus by keyboard', () => {
  const press = (dom: JSDOM, el: Element, key: string, repeat = false): void => {
    el.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, repeat }));
  };

  it('Enter and Space open a row; a held key opens it once; a link inside does not (F2, F8)', () => {
    const { dom, posted } = page(two);
    const r = dom.window.document.querySelector('.mr-row')!;
    expect(r.getAttribute('role')).toBe('button');
    press(dom, r, 'Enter');
    press(dom, r, ' ');
    press(dom, r, 'Enter', true);
    press(dom, r, ' ', true);
    expect(posted.filter((m) => (m as { type: string }).type === 'openCr')).toHaveLength(2);
    press(dom, r.querySelector('.row-title')!, 'Enter');
    expect(posted.filter((m) => (m as { type: string }).type === 'openCr')).toHaveLength(2);
  });

  it('Escape closes the pod menu and puts focus on its toggle (F9)', () => {
    const { dom } = page({ ...two, podOptions: [{ id: 'a', name: 'A', meta: 'm', active: true }] });
    const doc = dom.window.document;
    const toggle = doc.getElementById('pod-switch')!;
    click(dom, toggle);
    expect(doc.querySelector('[data-pod-menu]')!.hasAttribute('hidden')).toBe(false);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    press(dom, doc.querySelector('.pod-option')!, 'Escape');
    expect(doc.querySelector('[data-pod-menu]')!.hasAttribute('hidden')).toBe(true);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(doc.activeElement).toBe(toggle);
  });

  it('keeps the chosen scope and project across a refresh, buttons, aria-pressed and rows agreeing (Q5)', () => {
    const { dom } = page(two);
    const doc = dom.window.document;
    click(dom, doc.querySelector('[data-scope="you"]')!);
    click(dom, [...doc.querySelectorAll('.chip')].find((c) => (c as HTMLElement).dataset.repo === '2')!);
    expect(visible(dom)).toEqual(['12']);
    patch(dom, { 'db-body': renderDashboardBody(two) });
    expect(visible(dom)).toEqual(['12']);
    expect(pressed(dom)).toEqual(['Waiting on you', 'web']);
    expect(doc.querySelector('[data-scope="you"]')!.classList.contains('active')).toBe(true);
  });

  it('falls back to All when the chosen project has no rows any more (Q5)', () => {
    const { dom } = page(two);
    const doc = dom.window.document;
    click(dom, [...doc.querySelectorAll('.chip')].find((c) => (c as HTMLElement).dataset.repo === '2')!);
    const without = { ...two, projects: [two.projects[0]!], rows: two.rows.slice(0, 2) };
    patch(dom, { 'db-body': renderDashboardBody(without) });
    expect(visible(dom)).toEqual(['10', '11']);
    expect(pressed(dom)).toEqual(['All', expect.stringContaining('All')]);
  });

  it('keeps the choice through the loading skeleton and a visit to another screen (Q5)', () => {
    const { dom } = page(two);
    const doc = dom.window.document;
    click(dom, [...doc.querySelectorAll('.chip')].find((c) => (c as HTMLElement).dataset.repo === '2')!);
    patch(dom, { 'db-body': '<div class="mr-row mr-skel"></div>' });
    patch(dom, { 'db-body': renderDashboardBody(two) });
    expect(visible(dom)).toEqual(['12']);
  });
});
