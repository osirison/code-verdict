/**
 * The Verdict webview design system — the POC's design tokens
 * (`spec/prototypes/GitLab AI Review - Prototype.dc.html` :root block)
 * so every screen resolves like the prototype, with ONE exception (C135):
 * a few dark values were moved so text reaches 4.5:1 and diff line numbers
 * 3:1 (themeContrast.test.ts computes the ratios from these tokens). Same
 * hues, a step lighter or darker:
 *   --fg-dim #9d9d9d -> #a0a0a0 (text on the selected-row blue)
 *   --fg-dim2 #8b8b8b -> #8e8e8e, --fg-dimmer #6e7681 -> #868e98
 *   --gutter #5a5a5a -> #808080 (diff line numbers, 3:1)
 *   --brand #fc6d26 -> #c2410c, --brand-h #ff8144 -> #cc460f (white label on it);
 *     --brand-fg keeps #fc6d26 for orange used as text
 *   --accent-h #1a86e0 -> #006cbd, --ok-strong-h #2ea043 -> #1e7a31 (hover
 *     states now darken, because white must stay readable on them)
 *   --agent #a371f7 -> #b085f8, --sev-blocker #f85149 -> #ff6a63,
 *     --sev-minor #4a9eff -> #66adff (on their tints)
 * .pill and .sev-nit use --fg-dim: the nit tint is too light for the dimmer greys.
 *
 * Product decision (overriding the README's theme-variable rule): the POC
 * palette is canonical. Host theme classes do not replace product colors;
 * alternate Verdict themes require an explicit product-level selection.
 *
 * Type: UI text uses the system stack; code, ids, paths, counts and
 * metadata use JetBrains Mono like the POC, falling back to the user's
 * editor font when it is not installed (no font is bundled).
 */
import { clickFlagsJson } from './clickFeedback';
import { isWebAddress } from './webAddress';

export const VERDICT_TOKENS_CSS = `
:root {
  /* Surfaces — POC dark set, verbatim */
  --bg: #1f1f1f;
  --bg2: #181818;
  --bg3: #252525;
  --card: #242424;
  --code: #141414;
  --row: #232323;
  /* Lines */
  --line: #2b2b2b;
  --line2: #3c3c3c;
  --line3: #4a4a4a;
  --hover: #383838;
  /* Text */
  --fg-max: #f0f0f0;
  --fg-hi: #e8e8e8;
  --fg: #cccccc;
  --fg2: #bdbdbd;
  --fg-dim: #a0a0a0;
  --fg-dim2: #8e8e8e;
  --fg-dimmer: #868e98;
  --gutter: #808080;
  --link: #4daafc;
  /* Accents */
  --accent: #0078d4;
  --accent-h: #006cbd;
  --accent-fg: #ffffff;
  --sel: #04395e;
  --sel-soft: #04395e33;
  --brand: #c2410c;
  --brand-fg: #fc6d26;
  --brand-h: #cc460f;
  --agent: #b085f8;
  --agent-t: #a371f722;
  --agent-b: #a371f755;
  --agent-f: #a371f70f;
  /* Semantic */
  --sev-blocker: #ff6a63;
  --sev-blocker-t: #f8514922;
  --sev-blocker-b: #f8514966;
  --sev-major: #d29922;
  --sev-major-t: #d2992222;
  --sev-minor: #66adff;
  --sev-minor-t: #4a9eff22;
  --nit-t: #8b8b8b22;
  --ok: #3fb950;
  --ok-t: #3fb95022;
  --ok-strong: #238636;
  --ok-strong-h: #1e7a31;
  --ok-strong-t: #23863622;
  --add-bg: #1b3a24;
  --add-fg: #8ddaa0;
  --del-bg: #3a1e1e;
  --del-fg: #f0a5a2;
  /* Type */
  --font-ui: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  --font-mono: "JetBrains Mono", var(--vscode-editor-font-family, ui-monospace), monospace;
}
/* POC light theme, verbatim ([data-theme="light"] in the prototype). */
[data-verdict-theme="light"] {
  --bg: #ffffff;
  --bg2: #f3f3f3;
  --bg3: #e8e8e8;
  --card: #fafafa;
  --code: #f8f8f8;
  --row: #ececec;
  --line: #e0e0e0;
  --line2: #cecece;
  --line3: #b8b8b8;
  --hover: #dcdcdc;
  --fg-max: #111111;
  --fg-hi: #1f1f1f;
  --fg: #3b3b3b;
  --fg2: #4a4a4a;
  --fg-dim: #616161;
  --fg-dim2: #595959;
  --fg-dimmer: #595959;
  --gutter: #a8a8a8;
  --link: #0066bf;
  --sel: #cce4f7;
  --sel-soft: #cce4f755;
  --brand: #b8341d;
  --brand-fg: #b8341d;
  --brand-h: #d14526;
  --agent: #6b3fc7;
  --agent-t: #6b3fc71f;
  --agent-b: #6b3fc766;
  --agent-f: #6b3fc70d;
  --sev-blocker: #b3252b;
  --sev-blocker-t: #b3252b1f;
  --sev-blocker-b: #b3252b66;
  --sev-major: #8a6100;
  --sev-major-t: #8a61001f;
  --sev-minor: #0b62c4;
  --sev-minor-t: #0b62c41f;
  --nit-t: #59595922;
  --ok: #116329;
  --ok-t: #1163291f;
  --ok-strong: #116329;
  --ok-strong-h: #1a7f37;
  --ok-strong-t: #1163291f;
  --add-bg: #e6ffec;
  --add-fg: #116329;
  --del-bg: #ffebe9;
  --del-fg: #a40e26;
}
`;

export const VERDICT_BASE_CSS = `
* { box-sizing: border-box; margin: 0; }
body {
  background: #0a0a0a;
  color: var(--fg);
  font-family: var(--font-ui);
  font-size: 13px;
  -webkit-font-smoothing: antialiased;
  padding: 0;
}
.verdict-app { min-height: 100vh; background: var(--bg); color: var(--fg); }
.app-breadcrumb {
  height: 38px; display: flex; align-items: center; gap: 7px; padding: 0 18px;
  border-bottom: 1px solid var(--line); background: var(--bg2);
  color: var(--fg-dim); font-size: 11.5px;
}
.app-back {
  display: inline-flex; align-items: center; gap: 6px; border: 0; padding: 4px 2px;
  background: none; color: var(--link); font: 500 11.5px/1 var(--font-ui); cursor: pointer;
}
.app-back:hover { color: var(--fg-hi); }
.app-crumb-separator { color: var(--fg-dimmer); }
.app-crumb-current { color: var(--fg2); }
.app-content { min-height: calc(100vh - 38px); }
a { color: var(--link); text-decoration: none; }
/* A word that opens its page on the site (C70): the one link look for every item. */
.web-link { color: var(--link); cursor: pointer; }
.web-link:hover, .web-link:focus-visible { text-decoration: underline; }
.web-link:focus-visible { outline: 1px solid var(--accent); outline-offset: 2px; border-radius: 2px; }
::-webkit-scrollbar { width: 10px; height: 10px; }
::-webkit-scrollbar-thumb { background: var(--line2); border-radius: 5px; }
::-webkit-scrollbar-track { background: transparent; }
/* Three animations, each deliberate (spec: tool, not showcase): tin/spin for
   motion, skel-pulse for the loading placeholders below (issue #39). */
@keyframes tin { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
@keyframes spin { to { transform: rotate(360deg); } }
@keyframes skel-pulse { 0%, 100% { opacity: .55; } 50% { opacity: 1; } }

/*
 * Loading-skeleton placeholder (issue #39): a screen's first paint, before
 * the fetch that would otherwise leave the previous screen frozen on
 * navigation. Only the shared look lives here — callers size it with a CSS
 * class in their own nonce'd CSS const, never a style attribute: this
 * page's CSP authorises nonce'd style elements only, and a nonce never
 * covers a style attribute, so an inline size here silently collapses to
 * zero (issue #45).
 */
.skel { display: inline-block; background: var(--bg3); border: 1px solid var(--line2); border-radius: 4px; color: transparent; animation: skel-pulse 1.4s ease-in-out infinite; }

/* Click feedback (C68). One pressed style for every control, one busy style, and
   the stage line. Class-based only: a style attribute is dropped by the CSP. */
button:active, a:active, [role=button]:active { filter: brightness(.9); }
.is-busy { cursor: progress; opacity: .75; }
.app-stage { position: sticky; top: 0; z-index: 60; display: flex; align-items: center; gap: 10px; height: 0; overflow: hidden; padding: 0 18px; background: var(--bg2); color: var(--fg2); font-size: 11.5px; }
.app-stage.is-active { height: auto; min-height: 28px; border-bottom: 1px solid var(--line); }
.app-stage-bar { position: absolute; left: 0; right: 0; bottom: 0; height: 2px; overflow: hidden; }
.app-stage.is-active .app-stage-bar::after { content: ''; display: block; width: 30%; height: 100%; background: var(--sev-minor); animation: stage-slide 1.2s ease-in-out infinite; }
.app-stage.is-error .app-stage-bar::after { animation: none; width: 100%; background: var(--sev-blocker); }
.app-stage-text { flex: 1; }
.app-stage-btn { border: 1px solid var(--line2); background: none; color: var(--link); border-radius: 4px; padding: 2px 8px; font: 500 11px/1.4 var(--font-ui); cursor: pointer; }
@keyframes stage-slide { from { transform: translateX(-100%); } to { transform: translateX(340%); } }
@media (prefers-reduced-motion: reduce) {
  .app-stage.is-active .app-stage-bar::after { width: 100%; opacity: .6; }
  *, *::before, *::after { animation: none !important; transition: none !important; }
}
/* A keyboard focus line on every control, boxes included (several boxes set outline: none). */
:focus-visible { outline: 1px solid var(--accent) !important; outline-offset: 1px; }

.mono { font-family: var(--font-mono); }
.dim { color: var(--fg-dim); }
.dimmer { color: var(--fg-dimmer); }
.ok { color: var(--ok); }
.bad { color: var(--sev-blocker); }
.warn { color: var(--sev-major); }
.info { color: var(--sev-minor); }
.run { color: var(--sev-minor); }
.agent-fg { color: var(--agent); }

/* 10px/500 uppercase tracked section label */
.section-label {
  font-size: 10px; font-weight: 500; text-transform: uppercase;
  letter-spacing: .09em; color: var(--fg-dimmer);
}

/* Buttons: 4-5px radius, hover lightens one step */
.btn {
  font-family: var(--font-ui); font-size: 12px; cursor: pointer;
  border-radius: 5px; padding: 6px 14px; border: 1px solid transparent;
  background: var(--line); color: var(--fg-hi); border-color: var(--line2);
}
.btn:hover { background: var(--hover); }
.btn-accent { background: var(--accent); color: var(--accent-fg); border-color: transparent; }
.btn-accent:hover { background: var(--accent-h); }
.btn-brand { background: var(--brand); color: #fff; border-color: transparent; }
.btn-brand:hover { background: var(--brand-h); }
.btn-ok { background: var(--ok-strong); color: #fff; border-color: transparent; }
.btn-ok:hover { background: var(--ok-strong-h); }
.btn-danger { background: var(--line); color: var(--sev-blocker); border-color: var(--sev-blocker); }
.btn-danger:hover { background: var(--sev-blocker-t); }
.btn[disabled], .btn-inert { background: var(--line); color: var(--fg-dimmer); border-color: transparent; cursor: default; }

/* Capsule chips (presets, filters): 6px/11px padding, 14px radius */
.chip {
  display: inline-block; font-size: 11px; color: var(--fg-dim);
  padding: 6px 11px; border-radius: 14px; border: 1px solid var(--line2);
  background: none; cursor: pointer; font-family: var(--font-ui);
}
.chip:hover { border-color: var(--accent); }
.chip.active { background: var(--accent); color: var(--accent-fg); border-color: transparent; }

/* Small state pills: 5px/8px padding, 3px radius */
.pill {
  display: inline-block; font-family: var(--font-mono); font-size: 11px;
  padding: 5px 8px; border-radius: 3px; color: var(--fg-dim);
  background: var(--nit-t);
}
.pill-warn { color: var(--sev-major); background: var(--sev-major-t); }
.pill-bad { color: var(--sev-blocker); background: var(--sev-blocker-t); }
.pill-ok { color: var(--ok); background: var(--ok-t); }
.pill-agent { color: var(--agent); background: var(--agent-t); }
.pill-info { color: var(--sev-minor); background: var(--sev-minor-t); }

/* Severity chips: 9.5px/600 uppercase, .07em tracking, 5px/7px padding */
.sev {
  display: inline-block; font-family: var(--font-mono); font-size: 9.5px;
  font-weight: 600; text-transform: uppercase; letter-spacing: .07em;
  padding: 5px 7px; border-radius: 3px;
}
.sev-blocker { color: var(--sev-blocker); background: var(--sev-blocker-t); }
.sev-major { color: var(--sev-major); background: var(--sev-major-t); }
.sev-minor { color: var(--sev-minor); background: var(--sev-minor-t); }
.sev-nit { color: var(--fg-dim); background: var(--nit-t); }

/* Cards: 1px line border, 6px radius */
.card { border: 1px solid var(--line); border-radius: 6px; background: var(--card); }

/* Inputs: 1px line2, 5px radius, bg2, 9px/11px padding */
.input {
  font-family: var(--font-mono); font-size: 12.5px; color: var(--fg-hi);
  background: var(--bg2); border: 1px solid var(--line2); border-radius: 5px;
  padding: 9px 11px; outline: none; width: 100%;
}
.input:focus { border-color: var(--accent); }

/* Segmented control container */
.seg { display: inline-flex; background: var(--bg3); border-radius: 5px; padding: 2px; gap: 2px; }
.seg button {
  border: none; background: none; color: var(--fg-dim); font-size: 11px;
  font-family: var(--font-mono); padding: 4px 10px; border-radius: 4px; cursor: pointer;
}
.seg button.active { background: var(--accent); color: var(--accent-fg); }

/* Key caps for the keyboard overlay / hints */
.kbd {
  display: inline-block; min-width: 20px; text-align: center;
  font-family: var(--font-mono); font-size: 11px; font-weight: 500;
  background: var(--bg2); border: 1px solid var(--line2); border-radius: 4px;
  padding: 2px 6px; color: var(--fg2);
}
`;

/**
 * The `?` keyboard overlay (spec §12): scrim over the whole window, a 720px
 * panel, four groups in a 2-column grid. Shared by every full-page screen via
 * renderPage — `?` opens it anywhere, Esc or a scrim click dismisses it, and
 * the status bar's "? keys" segment reaches it with a `verdict:showKeys`
 * message. Key caps stay the spec's glyphs (⌘, ⇧, ↩) verbatim — the
 * prototype is canonical.
 */
const KEYS_CSS = `
.keys-overlay { position: fixed; inset: 0; z-index: 40; display: flex; align-items: flex-start; justify-content: center; padding: 36px; background: rgba(0,0,0,.58); }
.keys-overlay[hidden] { display: none; }
#verdict-keys-panel:focus-visible { outline: none !important; }
.keys-panel { width: 720px; max-width: 100%; max-height: 100%; overflow-y: auto; background: var(--bg3); border: 1px solid var(--line2); border-radius: 8px; box-shadow: 0 20px 60px rgba(0,0,0,.6); animation: tin .18s ease-out; }
.keys-head { display: flex; align-items: baseline; gap: 10px; padding: 14px 18px; border-bottom: 1px solid var(--line2); }
.keys-title { color: var(--fg-max); font-size: 13px; font-weight: 600; }
.keys-note { flex: 1; color: var(--fg-dim); font-size: 11.5px; }
.keys-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 20px 28px; padding: 16px 18px 20px; }
.keys-group { display: flex; flex-direction: column; gap: 7px; }
.keys-row { display: flex; align-items: center; gap: 10px; }
.keys-cap { flex: none; min-width: 74px; text-align: center; font: 500 11px/1 var(--font-mono); background: var(--bg2); border: 1px solid var(--line2); border-radius: 4px; padding: 5px 8px; color: var(--fg2); }
.keys-label { font-size: 12px; color: var(--fg); }
.keys-hint { font-size: 10.5px; color: var(--fg-dimmer); }
`;

/**
 * The overlay is the only place a reviewer learns the map, so it must list
 * shortcuts that exist and nothing else. Every row here is bound: the triage
 * chords in `contributes.keybindings`, the plain letters in the review flow's
 * own keydown handler, `?` and `Esc` in KEYS_SCRIPT below, and the palette by
 * VS Code itself.
 *
 * Platform-dependent because the chords differ. The host's `process.platform`
 * is the starting guess, but it is not authoritative: under Remote — SSH,
 * Containers, WSL, Codespaces — the extension host runs on the remote machine
 * while VS Code resolves the `mac` keybinding variant against the client. A
 * macOS reviewer on a Linux host really does press `cmd`, so the overlay is
 * rendered with both notations and KEYS_SCRIPT picks on the client side.
 */
function keysGroups(isMac: boolean): ReadonlyArray<{
  group: string;
  rows: ReadonlyArray<{ cap: string; label: string; hint?: string }>;
}> {
  const mod = isMac ? '\u2318\u21e7\u2325' : '\u2303\u21e7\u2325';
  const enter = isMac ? '\u2318\u21a9' : '\u2303\u21a9';
  const palette = isMac ? '\u2318\u21e7P' : '\u2303\u21e7P';
  return [
    {
      group: 'Triage',
      rows: [
        { cap: `${mod}A`, label: 'Accept', hint: 'applies the suggested fix when there is one' },
        { cap: `${mod}M`, label: 'Accept comment-only' },
        { cap: `${mod}R`, label: 'Reject' },
        { cap: `${mod}S`, label: 'Skip' },
        { cap: `${mod}J / K`, label: 'Next / previous' },
        { cap: `${mod}1\u20134`, label: 'Jump to severity' },
        { cap: `${mod}U`, label: 'Undo' },
      ],
    },
    {
      group: 'Agent',
      // One chord, two results, because it is bound at both layers (design D6):
      // the webview's own `#ask` handler sends the typed question, and the
      // editor-level `codeVerdict.askAgent` asks the `explain` preset about the
      // selected finding. Listing only the first left the second undocumented.
      rows: [
        { cap: enter, label: 'Ask', hint: 'sends what you typed, from the ask box' },
        { cap: enter, label: 'Explain', hint: 'the selected finding, from elsewhere on triage' },
      ],
    },
    {
      group: 'Everywhere',
      rows: [
        { cap: '?', label: 'Help', hint: `or ${mod}/ while typing` },
        { cap: palette, label: 'Palette' },
        { cap: 'Esc', label: 'Close' },
      ],
    },
  ];
}

/**
 * Every piece of text whose wording depends on the platform carries the other
 * platform's wording in `data-alt`, so the client can swap the two without a
 * round trip to the host. Text that reads the same on both carries nothing,
 * which keeps the swap list to the rows that actually differ.
 */
const altAttr = (here: string | undefined, there: string | undefined): string =>
  here !== undefined && there !== undefined && here !== there ? ` data-alt="${escapeHtml(there)}"` : '';

function renderKeysOverlay(isMac: boolean): string {
  const other = keysGroups(!isMac);
  const groups = keysGroups(isMac).map(
    ({ group, rows }, gi) => `<section class="keys-group"><div class="section-label">${escapeHtml(group)}</div>${rows
      .map(
        (row, ri) => {
          const alt = other[gi]?.rows[ri];
          return `<div class="keys-row"><span class="keys-cap"${altAttr(row.cap, alt?.cap)}>${escapeHtml(row.cap)}</span><span class="keys-label">${escapeHtml(row.label)}</span>${row.hint ? `<span class="keys-hint"${altAttr(row.hint, alt?.hint)}>${escapeHtml(row.hint)}</span>` : ''}</div>`;
        },
      )
      .join('')}</section>`,
  ).join('');
  return `<div class="keys-overlay" id="verdict-keys" hidden data-mac="${isMac}" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts">
    <div class="keys-panel" id="verdict-keys-panel" tabindex="-1">
      <header class="keys-head"><span class="keys-title">Keyboard</span><span class="keys-note">triage keys apply on the triage screen \u2014 the plain letters work there too, unless you are typing</span><span class="kbd">Esc</span></header>
      <div class="keys-grid">${groups}</div>
    </div>
  </div>`;
}

/**
 * Capture-phase on window so the open overlay swallows every key before any
 * screen-level keydown map — a triage verdict must not fire invisibly
 * behind the scrim — and `?` works on screens that bind no keys.
 * A scrim click closes; clicks on the panel itself do not.
 */
const KEYS_SCRIPT = `
;(() => {
  const overlay = document.getElementById('verdict-keys');
  if (!overlay) return;
  // The host guessed the notation from its own platform, which is the remote
  // machine under SSH, Containers, WSL or Codespaces. This script runs in the
  // client UI, which is the same process that resolved the mac keybinding
  // variant, so it is the one that knows. userAgentData first, userAgent as
  // the fallback; the deprecated platform field on navigator is not read.
  const ua = navigator.userAgentData;
  const clientMac = /mac/i.test((ua && ua.platform) || navigator.userAgent || '');
  if (clientMac !== (overlay.dataset.mac === 'true')) {
    overlay.querySelectorAll('[data-alt]').forEach((el) => {
      const shown = el.textContent;
      el.textContent = el.dataset.alt;
      el.dataset.alt = shown;
    });
    overlay.dataset.mac = String(clientMac);
  }
  const panel = document.getElementById('verdict-keys-panel');
  let back = null;
  const show = () => { back = document.activeElement; overlay.hidden = false; if (panel) panel.focus(); };
  const hide = () => {
    overlay.hidden = true;
    const el = back; back = null;
    if (el && el.isConnected && el.focus) el.focus({ preventScroll: true });
  };
  window.verdictKeysShow = show;
  // The other notation for a hint outside the overlay (a data-hint element), re-run after every patch.
  window.verdictKeysHints = () => {
    for (const el of document.querySelectorAll('[data-hint][data-alt]')) {
      if (el.dataset.mac === String(clientMac)) continue;
      const shown = el.textContent;
      el.textContent = el.dataset.alt; el.dataset.alt = shown; el.dataset.mac = String(clientMac);
    }
  };
  window.verdictKeysHints();
  const SCROLL = ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'];
  overlay.addEventListener('click', (ev) => { if (ev.target === overlay) hide(); });
  window.addEventListener('message', (ev) => { if (ev.data && ev.data.type === 'verdict:showKeys') show(); });
  window.addEventListener('keydown', (ev) => {
    if (!overlay.hidden) {
      if (ev.key === 'Escape') hide();
      else if (panel && SCROLL.includes(ev.key) && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
        const k = ev.key, page = panel.clientHeight * 0.9;
        panel.scrollTop = k === 'Home' ? 0 : k === 'End' ? panel.scrollHeight : panel.scrollTop + (k === 'ArrowUp' ? -40 : k === 'ArrowDown' ? 40 : k === 'PageUp' ? -page : page);
      }
      ev.preventDefault();
      ev.stopPropagation();
      return;
    }
    if (ev.key !== '?' || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const t = ev.target;
    if (t instanceof HTMLElement && t.closest('input, textarea, select, [contenteditable]')) return;
    ev.preventDefault();
    ev.stopPropagation();
    show();
  }, true);
})();
`;

/**
 * Shared region-patch mechanism (issue #39): lets a panel replace a piece of
 * an already-loaded page instead of the whole document, so the previous
 * screen never has to sit frozen for a whole fetch on navigation. Bundled
 * into every full-page bootstrap (see `renderPage`) — it is inert until an
 * `AppRoute.postRegions` call actually posts a `verdict:regions` message.
 *
 * `verdictReady` tells `AppSurface` this listener is armed; until it lands,
 * `postRegions` reports "not ready" and the caller falls back to a full
 * `setHtml`, so readiness is never load-bearing for correctness.
 */
export const REGIONS_SCRIPT = `
;(() => {
  window.verdictVscode.postMessage({ type: 'verdictReady' });

  // In-progress typing THIS PAGE WATCHED, per element id. A patch paints each
  // field from the host's state, which for a debounced commit is behind what
  // the reviewer has typed since: 'setInstructions' renders on every committed
  // keystroke and again when the context-usage estimate it schedules lands, so
  // the lagging value arrives over and over. Painting it back into the control
  // being typed in drops the keystrokes that followed it, then clamps the
  // restored caret to the end of the shorter text — the caret jumping
  // backwards and the same stretch being retyped are one defect, not two.
  //
  // So a patch's value is held off, but ONLY where this page watched the
  // reviewer produce the live value: an 'input' event whose value the control
  // still carries. A value the page never watched is host-authored — a
  // regenerated summary, a draft the host dropped for a thread that is gone —
  // and must still win, which is what stops this becoming "the DOM always wins".
  const typed = new Map();
  document.addEventListener('input', (ev) => {
    const el = ev.target;
    if (el && el.id) typed.set(el.id, el.value);
  }, true);
  // Forgotten on click, document blur and window blur — the three signals the
  // screens' own 'flushCommits' treats as "in-progress text has now been handed
  // to the host" (reviewFlowHtml.ts). After one of them the host's copy is
  // current, so the next patch carries its answer, not a stale echo. Residual
  // race: a click that only repositions the caret while an older patch is still
  // in flight can still repaint the committed text — self-healing, because that
  // same click flushed the commit and the render it triggers repaints what the
  // reviewer actually has.
  const forgetTyped = () => typed.clear();
  document.addEventListener('click', forgetTyped, true);
  document.addEventListener('blur', forgetTyped, true);
  window.addEventListener('blur', forgetTyped);
  // A fourth, page-initiated signal: a reply box whose sent text the page has
  // just taken off ends up empty with no click or blur. By id, so one field
  // never drops another's watch.
  window.verdictForgetTypedId = (id) => typed.delete(id);

  // The DOM state a patch would otherwise discard (design D8, task 9.1):
  // window scroll, per-container scroll and <details> expansion, captured
  // from elements carrying a stable id — an id is the only handle that can
  // match an element to its rebuilt self after innerHTML is replaced, so a
  // stateful element without one is simply not restored (the convention is
  // documented in docs/ARCHITECTURE.md).
  const captureView = () => {
    const open = {};
    for (const el of document.querySelectorAll('details[id]')) open[el.id] = el.open;
    const scrolls = {};
    for (const el of document.querySelectorAll('[id]')) {
      if (el.scrollTop || el.scrollLeft) scrolls[el.id] = { t: el.scrollTop, l: el.scrollLeft };
    }
    return { x: window.scrollX, y: window.scrollY, open, scrolls };
  };
  // Restore order is load-bearing: details first (opening one changes the
  // layout everything after lands in), then focus (focus() scrolls ancestor
  // containers to reveal its element, which would undo a container restore
  // that ran earlier), then container scrolls, then window scroll last.
  // Returns whether every restore verifiably landed — false when an id is
  // missing (a loading skeleton not yet holding the real content) or the
  // window scroll clamped against a document still too short for it.
  const applyView = (view, focus) => {
    let landed = true;
    for (const id of Object.keys(view.open)) {
      const el = document.getElementById(id);
      if (el) el.open = view.open[id]; else landed = false;
    }
    if (focus) {
      const el = document.getElementById(focus.id);
      if (el) {
        // The held value goes back BEFORE the caret: setSelectionRange clamps
        // to the current value's length, so a caret captured at 29 restored
        // against a stale 10-character value lands silently at 10.
        if (focus.value !== undefined && el.value !== focus.value) {
          el.value = focus.value;
          // Re-arm the watch on the element's rebuilt self: the 'input'
          // listener saw the element innerHTML has just destroyed, so without
          // this the NEXT stale patch finds nothing watched and clobbers what
          // this one held. The report is that it happens constantly, not once.
          typed.set(focus.id, focus.value);
        }
        el.focus();
        if (focus.start != null && focus.end != null) {
          // Direction too: without it a shift-extended selection comes back
          // with its anchor collapsed to the left edge, so extending it
          // further with the keyboard jumps instead of growing.
          try { el.setSelectionRange(focus.start, focus.end, focus.dir); } catch {}
        }
      }
    }
    for (const id of Object.keys(view.scrolls)) {
      const el = document.getElementById(id);
      if (el) { el.scrollTop = view.scrolls[id].t; el.scrollLeft = view.scrolls[id].l; } else landed = false;
    }
    window.scrollTo(view.x, view.y);
    if (window.scrollX !== view.x || window.scrollY !== view.y) landed = false;
    return landed;
  };

  // Per-route view state (design D8, task 9.4): saved when a navigation
  // patch swaps #app-route away from a route, reapplied when one swaps back,
  // so returning to a screen restores its scroll position and expanded
  // sections instead of resetting to top. Keyed by the routeKey AppSurface
  // sends on exactly those patches (the shell document stamps the first
  // route's key on #app-route), so a patch can never restore one route's
  // state onto another. Capped because the changeset routes are keyed per
  // changeset id — without a bound the map would grow with every changeset
  // visited for the life of the panel. Oldest-saved is evicted; re-saving on
  // each leave keeps a route the reviewer actually returns to alive.
  const ROUTE_STATES_MAX = 8;
  const routeStates = new Map();
  let currentRoute = document.getElementById('app-route')?.dataset.routeKey;
  // A route entered through a loading skeleton cannot take its saved state
  // yet: the containers are not in the DOM and the document is too short
  // for the scroll. The snapshot is held pending and reapplied on the next
  // patch for the same route (the content render), then dropped — a hard
  // bound, so a patch minutes later can never yank the viewport back to an
  // entry-time position the reviewer has since scrolled away from.
  let pendingView;

  window.addEventListener('message', (ev) => {
    const data = ev.data;
    if (!data || data.type !== 'verdict:regions') return;
    const entering = data.routeKey !== undefined && data.routeKey !== currentRoute;
    if (entering && currentRoute !== undefined) {
      routeStates.delete(currentRoute);
      routeStates.set(currentRoute, captureView());
      if (routeStates.size > ROUTE_STATES_MAX) routeStates.delete(routeStates.keys().next().value);
    }
    // A patch replaces innerHTML wholesale, which would otherwise drop focus
    // to <body> and send the next keystroke to a screen's keyboard handler
    // as though it were a real shortcut (the other half of #38 — a full
    // re-render used to do exactly this). Snapshot focus/selection and the
    // view state above, patch, then restore them.
    //
    // The value goes with them only under the 'typed' rule above. It used to
    // go never, on the premise that a host handler holding in-progress text
    // does not re-render from it (task 9.3) so the patch is always current;
    // 'setInstructions' breaks that premise deliberately, because the
    // context-usage estimate and the resolved '@file' chips have to repaint as
    // the text changes. The premise is now enforced here rather than assumed.
    const active = document.activeElement;
    let focus;
    if (active && active.id) {
      focus = { id: active.id };
      // Throws on an <input type=checkbox|number>, which has no selection —
      // focus alone is still worth restoring for those.
      try {
        focus.start = active.selectionStart;
        focus.end = active.selectionEnd;
        focus.dir = active.selectionDirection ?? undefined;
      } catch {}
      if (typed.has(active.id) && typed.get(active.id) === active.value) focus.value = active.value;
    }
    // A control with no id (a tab, chip, filter, row) is found again by its tag
    // and data-* attributes, inside the region it was in; several matches keep
    // their position. Never across a route change.
    let again;
    if (!entering && active && active !== document.body && !active.id) {
      let region = '';
      for (let p = active.parentElement; p; p = p.parentElement) if (p.id && p.id in data.regions) region = p.id;
      const key = (el) => el.tagName + '|' + (el.tagName === 'A' ? el.getAttribute('href') : '') + '|' + Array.from(el.attributes).filter((a) => a.name.startsWith('data-')).map((a) => a.name + '=' + a.value).join('&');
      const find = (box) => Array.from(box.querySelectorAll(active.tagName.toLowerCase())).filter((el) => !el.id && key(el) === wanted);
      const wanted = key(active);
      const box = region && document.getElementById(region);
      if (box) again = { region, find, index: Math.max(0, find(box).indexOf(active)) };
    }
    const before = entering ? undefined : captureView();
    for (const id of Object.keys(data.regions)) {
      // Not every region id exists on every screen (e.g. a page with no
      // breadcrumb) — skip rather than throw, and let the rest of the batch
      // still land.
      const el = document.getElementById(id);
      if (el) el.innerHTML = data.regions[id];
    }
    if (window.verdictKeysHints) window.verdictKeysHints();
    document.dispatchEvent(new Event('verdict:patched'));
    if (window.verdictClickPatched) window.verdictClickPatched(entering);
    if (entering) {
      currentRoute = data.routeKey;
      document.getElementById('app-route')?.setAttribute('data-route-key', data.routeKey);
      // No focus restore across a route change: the departed screen's field
      // is gone, and a coincidentally shared id would focus a stranger. A
      // route never seen (or evicted) starts at the top, exactly as a fresh
      // document used to.
      const saved = routeStates.get(data.routeKey);
      pendingView = saved && !applyView(saved) ? saved : undefined;
      if (!saved) window.scrollTo(0, 0);
      return;
    }
    if (pendingView) {
      applyView(pendingView, focus);
      pendingView = undefined;
    } else {
      applyView(before, focus);
    }
    if (again) {
      const box = document.getElementById(again.region);
      const found = box ? again.find(box) : [];
      if (found.length) found[Math.min(again.index, found.length - 1)].focus({ preventScroll: true });
    }
  });
})();
`;

/**
 * The shell document is size-budgeted (appShell.test.ts), and the screens'
 * rationale comments live inside their CSS and script strings. They are for
 * the reader of the source, not of the page, so the page never carries them:
 * block comments in CSS, and whole-line `//` comments in scripts.
 */
function dropCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}
function dropScriptComments(script: string): string {
  return script.split('\n').filter((line) => !line.trimStart().startsWith('//')).join('\n');
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * One screen's static assets, as the resident shell (design D7) needs them:
 * the union of every route's `css` and `script` is baked into one document
 * per panel lifetime, so both must be safe to coexist with every other
 * screen's — `css` is scoped under `className` (see `scopeRouteCss`), and
 * `script` must consist of `document`-level delegated listeners that match
 * nothing while the screen's markup is absent from `#app-route`.
 */
export interface RouteAssets {
  /** The ancestor class `css` is scoped under and the route content's wrapper carries. */
  className: string;
  css: string;
  script: string;
}

/**
 * Scopes a route's CSS under its ancestor class (task 8.2) with native CSS
 * nesting: `header { … }` inside `.route-dashboard { … }` resolves as
 * `.route-dashboard header { … }`. Without this, unioning the screens' CSS
 * into the resident shell (D7) lets same-named selectors fight — the
 * dashboard's and the posted screen's `.thead` disagree on column counts,
 * their `.skel-title`s on size, tuning's and onboarding's `h1` on font size.
 * Relaxed nesting (bare element selectors like `header`) needs Chromium 120;
 * the extension floor is VS Code 1.96, whose runtime is well past that.
 * Specificity only ever gains the one ancestor class, uniformly, so no
 * route rule can start losing to the shared base CSS it used to beat.
 */
export function scopeRouteCss(className: string, css: string): string {
  return `.${className} {\n${css}\n}`;
}

/**
 * Structural markers `renderPage` places around the two per-route regions of
 * every full-page document, so `AppSurface` can lift the route's content out
 * of the document a screen rendered and patch it into the resident shell
 * (D7) instead of assigning a whole document per navigation. HTML comments:
 * they survive an innerHTML round-trip harmlessly, and content cannot forge
 * one — every renderer escapes `<` before it could spell a comment open.
 */
const CRUMB_START = '<!--verdict:crumb-->';
const CRUMB_END = '<!--/verdict:crumb-->';
const ROUTE_START = '<!--verdict:route-->';
const ROUTE_END = '<!--/verdict:route-->';

/** The two shell regions a navigation swaps: the breadcrumb container and the route body. */
export interface RouteRegions {
  crumb: string;
  route: string;
}

/**
 * Recovers the swappable regions from a `renderPage` document. Returns
 * undefined for a document without the markers (`renderFallbackHtml`'s
 * script-free error pages), which callers must assign whole — those pages
 * carry no REGIONS_SCRIPT, so a patch could never reach them anyway.
 */
export function extractRouteRegions(html: string): RouteRegions | undefined {
  const crumbStart = html.indexOf(CRUMB_START);
  const crumbEnd = html.indexOf(CRUMB_END);
  const routeStart = html.indexOf(ROUTE_START);
  const routeEnd = html.indexOf(ROUTE_END);
  if (crumbStart === -1 || crumbEnd <= crumbStart || routeStart <= crumbEnd || routeEnd <= routeStart) {
    return undefined;
  }
  return {
    crumb: html.slice(crumbStart + CRUMB_START.length, crumbEnd),
    route: html.slice(routeStart + ROUTE_START.length, routeEnd),
  };
}

/**
 * The ‹ back control, delegated on `document` rather than bound to the
 * element (task 8.4): under the resident shell a navigation patches the
 * breadcrumb container's innerHTML, which silently drops any listener bound
 * to the old `#app-back` node — the button would go dead after the first
 * route change. Registered on every full page, breadcrumb or not, because
 * the shell outlives the route that first painted it: a breadcrumb patched
 * in later must already be wired.
 */
/**
 * The shared click-feedback script (C68), installed first in every full page's
 * bootstrap, right after `acquireVsCodeApi()`. It REPLACES `window.verdictVscode`
 * with a wrapper (the real API object is frozen, so assigning over its
 * `postMessage` would silently do nothing) and so reaches every screen script,
 * which all take `vscode` from `window.verdictVscode`.
 *
 * Wire protocol: a message posted during a click, key or change event gets a
 * `clickId` (unique per page); messages posted by timers, debounces or the
 * ready handshake get none. The host answers `verdict:stage {clickId, stage}`
 * and `verdict:done {clickId, ok, error?}`; the page then reports
 * `verdict:clickTiming {action, firstFeedbackMs, doneMs}` (durations from this
 * page's own clock, never a timestamp).
 *
 * The per-action flags come from `clickFeedback.ts` at render time, as
 * `<screen>:<type>` -> kind letter (n none, l local, w work, v navigate,
 * x external) plus `r` when retryable. No regexes and no backslashes in here:
 * the template literal eats a backslash. Comments live in this block, not in
 * the string, because the shell document's size is budgeted.
 */
const CLICK_SCRIPT = `;(() => {
const FLAGS = ${clickFlagsJson()};
const raw = window.verdictVscode;
const SKIP = { verdictReady: 1, 'verdict:clickTiming': 1 };
const CONTROL = 'button, a, [role=button], [data-busy-key]';
const pending = new Map();
const salt = Math.random().toString(36).slice(2, 8);
let seq = 0, act = null, err = null, tick = 0;
const now = () => window.performance.now();
const $ = (id) => document.getElementById(id);
const ctl = (t) => (t && t.closest ? t.closest(CONTROL) : null);
const keyOf = (el) => (!el ? '' : el.id ? 'i:' + el.id : el.getAttribute('data-busy-key') ? 'k:' + el.getAttribute('data-busy-key') : '');
const find = (c) => {
  if (c.key && c.key[0] === 'i') return $(c.key.slice(2));
  if (c.key) for (const el of document.querySelectorAll('[data-busy-key]')) if ('k:' + el.getAttribute('data-busy-key') === c.key) return el;
  return null;
};
const mark = (el, on, hard) => {
  if (!el) return;
  if (on) {
    el.setAttribute('aria-busy', 'true'); el.classList.add('is-busy');
    if (hard) el.setAttribute('aria-disabled', 'true');
  } else {
    el.removeAttribute('aria-busy'); el.classList.remove('is-busy');
    if (hard) el.removeAttribute('aria-disabled');
  }
};
const apply = () => { for (const c of pending.values()) { const el = find(c) || (c.el && c.el.isConnected ? c.el : null); if (el) { c.el = el; mark(el, true, c.hard); } } };
const unmark = (c) => { mark(find(c), false, c.hard); mark(c.el, false, c.hard); };
const screen = () => { const r = $('app-route'); const k = r && r.dataset.routeKey; return k ? k.split(':')[0] : ''; };
const render = () => {
  window.clearTimeout(tick);
  const box = $('app-stage'), text = $('app-stage-text'), retry = $('app-stage-retry'), dismiss = $('app-stage-dismiss');
  if (!box || !text) return;
  let c = null;
  for (const o of pending.values()) if (o.on) c = o;
  if (!c && !err) { box.classList.remove('is-active', 'is-error'); text.textContent = ''; retry.hidden = true; dismiss.hidden = true; return; }
  box.classList.add('is-active');
  box.classList.toggle('is-error', !!err);
  retry.hidden = !(err && err.retry);
  dismiss.hidden = !err;
  if (err) { text.textContent = err.text; return; }
  const t = now(), secs = Math.floor((t - c.t0) / 1000);
  const name = c.stage.endsWith('…') ? c.stage.slice(0, -1) : c.stage;
  text.textContent = t - c.last >= 15000 ? 'Still waiting on ' + name + ' (' + secs + ' s)' : secs >= 2 ? c.stage + ' (' + secs + ' s)' : c.stage;
  tick = window.setTimeout(render, 1000 - ((t - c.t0) % 1000));
};
const drop = (c, report) => {
  window.clearTimeout(c.timer);
  pending.delete(c.id);
  unmark(c);
  if (report && !c.host) raw.postMessage({ type: 'verdict:clickTiming', action: c.action, firstFeedbackMs: Math.round(c.first < 0 ? now() - c.t0 : c.first), doneMs: Math.round(now() - c.t0) });
};
const begin = (message, action, flag, el) => {
  err = null;
  if (flag[0] === 'v') for (const o of Array.from(pending.values())) if (o.nav) drop(o, false);
  const c = { id: salt + '-' + (++seq), action, msg: Object.assign({}, message), retry: flag.length > 1, nav: flag[0] === 'v', hard: flag[0] !== 'l', el, key: keyOf(el), t0: now(), first: -1, last: now(), stage: 'Working…', on: false, timer: 0 };
  pending.set(c.id, c);
  mark(el, true, c.hard);
  c.timer = window.setTimeout(() => { c.on = true; render(); }, 100);
  return c.id;
};
const send = (message) => {
  const type = message && typeof message.type === 'string' ? message.type : '';
  if (!act || !type || SKIP[type]) return raw.postMessage(message);
  const action = type === 'appBack' ? 'app:appBack' : screen() + ':' + type;
  const flag = FLAGS[action] || 'l';
  if (flag[0] === 'n') return raw.postMessage(message);
  const el = act.el && !act.el.closest('#app-stage') ? act.el : null;
  const id = begin(message, action, flag, el);
  return raw.postMessage(Object.assign({}, message, { clickId: id }));
};
window.verdictVscode = { postMessage: send, getState: () => raw.getState(), setState: (s) => raw.setState(s) };
window.verdictClickPatched = (entering) => {
  if (entering) for (const c of Array.from(pending.values())) if (!find(c) && !(c.el && c.el.isConnected)) drop(c, true);
  apply();
  render();
};
const arm = (ev) => {
  const el = ctl(ev.target);
  if (ev.type === 'click' && el && el.classList.contains('is-busy') && el.getAttribute('aria-busy') === 'true') { ev.preventDefault(); ev.stopImmediatePropagation(); return; }
  const mine = { el: ev.type !== 'keydown' || ev.key === 'Enter' || ev.key === ' ' ? el : null };
  act = mine;
  window.setTimeout(() => { if (act === mine) act = null; }, 0);
};
const disarm = () => { act = null; };
for (const type of ['click', 'keydown', 'change']) { window.addEventListener(type, arm, true); window.addEventListener(type, disarm); }
window.addEventListener('message', (ev) => {
  const d = ev.data;
  let c = d && typeof d.clickId === 'string' ? pending.get(d.clickId) : null;
  if (!c && d && d.type === 'verdict:stage' && typeof d.clickId === 'string' && d.clickId.startsWith('h:')) {
    c = { id: d.clickId, action: 'host', msg: {}, retry: false, nav: false, hard: false, el: null, key: '', t0: now(), first: -1, last: now(), stage: 'Working…', on: false, timer: 0, host: true };
    pending.set(c.id, c);
    c.timer = window.setTimeout(() => { c.on = true; render(); }, 100);
  }
  if (!c) return;
  if (d.type === 'verdict:stage') {
    if (c.first < 0) c.first = now() - c.t0;
    c.stage = String(d.stage); c.last = now();
    render();
  } else if (d.type === 'verdict:done') {
    if (c.first < 0) c.first = now() - c.t0;
    if (d.ok === false) err = { text: String(d.error || 'Something went wrong.'), msg: c.msg, retry: c.retry };
    drop(c, true);
    render();
  }
});
document.addEventListener('click', (ev) => {
  const t = ev.target;
  if (t.closest && t.closest('#app-stage-dismiss')) { err = null; render(); }
  else if (t.closest && t.closest('#app-stage-retry') && err) { const m = err.msg; err = null; render(); send(m); }
});
})();`;

/**
 * The stage line (C68): outside `#app-route` and `#app-breadcrumb`, so no
 * navigation patch replaces it. Always in the DOM so a polite live region
 * announces its text changes; `CLICK_SCRIPT` toggles `is-active`.
 */
const STAGE_HTML = '<div id="app-stage" class="app-stage" role="status" aria-live="polite"><span class="app-stage-bar" aria-hidden="true"></span><span id="app-stage-text" class="app-stage-text"></span><button id="app-stage-retry" class="app-stage-btn" type="button" hidden>Retry</button><button id="app-stage-dismiss" class="app-stage-btn" type="button" hidden>Dismiss</button></div>';

/**
 * An item word that opens its page on the site (C70): `label` as an anchor to
 * `url`, or just the escaped label when there is no web address, so a missing
 * address is never a dead link. `platformName` comes from the active
 * `Vocabulary` where one is at hand; the title never names a platform itself.
 * The busy key is the address, so `CLICK_SCRIPT` can mark the pressed link.
 */
export function renderWebLink(label: string, url: string | undefined, platformName?: string): string {
  if (!isWebAddress(url)) return escapeHtml(label);
  const title = platformName === undefined ? 'Open in your browser' : `Open on ${platformName}`;
  const href = escapeHtml(url);
  return `<a class="web-link" href="${href}" data-busy-key="web:${href}" title="${escapeHtml(title)}">${escapeHtml(label)}</a>`;
}

/**
 * Installed after `CLICK_SCRIPT`, so its capture listeners have already marked
 * the link pressed. A click on a site link posts `openWeb` and goes no further,
 * so the row around it does not also open its screen; Enter on a link stops
 * before the row's own Enter handler (the browser's click on the link follows).
 * No backslashes or regexes in here: the template literal eats a backslash.
 */
const WEB_LINK_SCRIPT = `;(() => {
const link = (ev) => (ev.target && ev.target.closest ? ev.target.closest('a.web-link') : null);
window.addEventListener('click', (ev) => {
  const a = link(ev);
  if (!a) return;
  ev.preventDefault(); ev.stopPropagation();
  window.verdictVscode.postMessage({ type: 'openWeb', url: a.getAttribute('href') });
}, true);
window.addEventListener('auxclick', (ev) => { if (link(ev)) ev.preventDefault(); }, true);
window.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && link(ev)) ev.stopPropagation(); }, true);
})();`;

const APP_BACK_SCRIPT = `document.addEventListener('click',(ev)=>{if(ev.target.closest('#app-back'))window.verdictVscode.postMessage({type:'appBack'});});`;

/**
 * Codicons for the extension chrome (issue #6). A webview gets no icon font
 * for free and its CSP blocks remote ones, so the caller passes the bundled
 * stylesheet's webview URI plus the webview's own `cspSource`; both style-src
 * and font-src have to admit that source for the font to load at all.
 */
export interface CodiconAssets {
  styleUri: string;
  cspSource: string;
}

/**
 * Full webview document with the strict CSP and the design system inlined.
 *
 * Every non-embedded page shares the resident shell's structure (task 8.2):
 * the breadcrumb lives in `#app-breadcrumb` and the route's content in
 * `#app-route`, both marker-wrapped so `AppSurface` can lift them out of
 * this document and patch them into the already-loaded shell instead of
 * assigning a new document per navigation (D7).
 */
export function renderPage(opts: {
  title: string;
  nonce: string;
  /**
   * Which modifier notation the keyboard overlay uses. Defaults to the
   * extension host's own platform; passed explicitly only by tests, so the
   * webview never has to guess it.
   */
  isMac?: boolean;
  css: string;
  body: string;
  script?: string;
  breadcrumb?: { parent?: string; current: string };
  /**
   * Scopes `css` under this ancestor class and wraps `body` in a div
   * carrying it (task 8.2), so the page's rules and markup stay well-formed
   * for the CSS/script union the resident shell is built from. Every
   * full-page screen passes its `RouteAssets.className` here.
   */
  routeClass?: string;
  /**
   * Pre-rendered breadcrumb container content, passed through verbatim in
   * place of `breadcrumb` — for `appShell.ts`, which re-hosts a breadcrumb
   * extracted from a route's own document and has no parts to rebuild it
   * from. Wins over `breadcrumb` when both are given.
   */
  breadcrumbHtml?: string;
  /**
   * Stamped on `#app-route` as `data-route-key` so REGIONS_SCRIPT knows
   * which route's content the document loaded with (task 9.4): the first
   * navigation away must save that route's view state under its own key,
   * and without the stamp the state of everything before the first
   * route-keyed patch would be lost. Passed only by `appShell.ts`, which is
   * the one caller that knows the `AppSurface` route id.
   */
  routeKey?: string;
  embedded?: boolean;
  /**
   * Opt an `embedded` page into REGIONS_SCRIPT and its `verdictReady`
   * handshake (issue #46 task 2.5). Every non-embedded page already gets it
   * unconditionally below; an embedded one otherwise does not, because the
   * only embedded caller today (the sidebar `WebviewView`) predates region
   * patching. Gated behind its own flag rather than folded into `embedded`
   * so a future embedded caller that has no use for it is unaffected.
   */
  regions?: boolean;
  codicons?: CodiconAssets;
}): string {
  const breadcrumb = opts.breadcrumb
    ? `<nav class="app-breadcrumb" aria-label="Breadcrumb"><button class="app-back" id="app-back" type="button">‹ ${escapeHtml(opts.breadcrumb.parent ?? 'Dashboard')}</button><span class="app-crumb-separator">/</span><span class="app-crumb-current" id="app-crumb-current">${escapeHtml(opts.breadcrumb.current)}</span></nav>`
    : '';
  const crumbContent = opts.breadcrumbHtml ?? breadcrumb;
  const routeContent = opts.routeClass ? `<div class="${opts.routeClass}">${opts.body}</div>` : opts.body;
  const routeKeyAttr = opts.routeKey ? ` data-route-key="${escapeHtml(opts.routeKey)}"` : '';
  const body = opts.embedded
    ? opts.body
    : `<main class="verdict-app">${STAGE_HTML}<div id="app-breadcrumb">${CRUMB_START}${crumbContent}${CRUMB_END}</div><div class="app-content" id="app-route"${routeKeyAttr}>${ROUTE_START}${routeContent}${ROUTE_END}</div></main>${renderKeysOverlay(opts.isMac ?? process.platform === 'darwin')}`;
  const keysScript = opts.embedded ? '' : KEYS_SCRIPT;
  const regionsScript = opts.embedded ? (opts.regions ? REGIONS_SCRIPT : '') : REGIONS_SCRIPT;
  const backScript = opts.embedded ? '' : APP_BACK_SCRIPT;
  // REGIONS_SCRIPT needs the vscode API to post `verdictReady`, so acquire it
  // for every full (non-embedded) page — not only when the caller supplies
  // its own script or a breadcrumb, as before #39 — and for an embedded page
  // that opted into regions, which the sidebar does. Without that last arm an
  // embedded caller passing `regions: true` and no script of its own emits
  // REGIONS_SCRIPT with no `window.verdictVscode` to post `verdictReady`
  // through: it throws, never arms, and because "not ready" falls back to a
  // full assignment the screen degrades to rebuilding itself on every change
  // with nothing anywhere reporting why.
  const bootstrap = opts.script || opts.breadcrumb || opts.regions || !opts.embedded
    ? `window.verdictVscode=acquireVsCodeApi();${opts.embedded ? '' : CLICK_SCRIPT + WEB_LINK_SCRIPT}${backScript}${opts.script ?? ''}${keysScript}${regionsScript}`
    : `${keysScript}${regionsScript}`;
  const script = bootstrap ? `<script nonce="${opts.nonce}">${dropScriptComments(bootstrap)}</script>` : '';
  const css = dropCssComments(opts.routeClass ? scopeRouteCss(opts.routeClass, opts.css) : opts.css);
  const codicons = opts.codicons;
  const styleSrc = codicons ? `'nonce-${opts.nonce}' ${codicons.cspSource}` : `'nonce-${opts.nonce}'`;
  const fontSrc = codicons ? ` font-src ${codicons.cspSource};` : '';
  const codiconLink = codicons
    ? `\n<link rel="stylesheet" href="${escapeHtml(codicons.styleUri)}">`
    : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${styleSrc}; script-src 'nonce-${opts.nonce}';${fontSrc}">${codiconLink}
<style nonce="${opts.nonce}">${dropCssComments(VERDICT_TOKENS_CSS + VERDICT_BASE_CSS + (opts.embedded ? '' : KEYS_CSS))}${css}</style>
<title>${escapeHtml(opts.title)}</title>
</head>
<body>
${body}
${script}
</body>
</html>`;
}
