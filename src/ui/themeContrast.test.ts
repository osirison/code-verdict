/**
 * C135 (Q1): text and button labels reach 4.5:1 and diff line numbers 3:1 in the
 * dark token set, computed from the tokens themselves. Tints are composited over
 * the surface they sit on. Disabled controls are exempt.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { VERDICT_TOKENS_CSS } from './theme';

const SIDEBAR_CSS = readFileSync(join(__dirname, 'sidebarHtml.ts'), 'utf8');

const dark = VERDICT_TOKENS_CSS.slice(0, VERDICT_TOKENS_CSS.indexOf('[data-verdict-theme="light"]'));
const token = (name: string): string => {
  const m = new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6,8})`).exec(dark);
  if (!m) throw new Error(`no token ${name}`);
  return m[1] as string;
};
type Rgb = [number, number, number];
const rgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
/** A colour as drawn over `base`: an 8-digit token is blended by its alpha. */
const over = (hex: string, base: Rgb): Rgb => {
  const alpha = hex.length === 9 ? parseInt(hex.slice(7, 9), 16) / 255 : 1;
  const c = rgb(hex);
  return c.map((v, i) => v * alpha + (base[i] as number) * (1 - alpha)) as Rgb;
};
const lum = (c: Rgb): number => {
  const [r, g, b] = c.map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * (r as number) + 0.7152 * (g as number) + 0.0722 * (b as number);
};
const ratio = (a: Rgb, b: Rgb): number => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number]; return (hi + 0.05) / (lo + 0.05); };

const surfaces = ['bg', 'bg2', 'bg3', 'card', 'code', 'row'];
const texts = ['fg-max', 'fg-hi', 'fg', 'fg2', 'fg-dim', 'fg-dim2', 'fg-dimmer', 'link', 'ok', 'sev-blocker', 'sev-major', 'sev-minor', 'agent', 'brand-fg'];

describe('dark palette contrast (Q1)', () => {
  for (const t of texts) {
    for (const s of surfaces) {
      it(`${t} on ${s} is at least 4.5:1`, () => {
        expect(ratio(over(token(t), rgb(token(s))), rgb(token(s)))).toBeGreaterThanOrEqual(4.5);
      });
    }
  }

  const tints: Array<[string, string]> = [
    ['sev-blocker', 'sev-blocker-t'], ['sev-major', 'sev-major-t'], ['sev-minor', 'sev-minor-t'],
    ['ok', 'ok-t'], ['agent', 'agent-t'], ['fg-dim', 'nit-t'],
  ];
  for (const [text, tint] of tints) {
    it(`${text} on its tint ${tint} (over the card) is at least 4.5:1`, () => {
      const base = rgb(token('card'));
      expect(ratio(rgb(token(text)), over(token(tint), base))).toBeGreaterThanOrEqual(4.5);
    });
  }

  const buttons: Array<[string, string, string]> = [
    ['accent-fg', 'accent', 'accent'], ['accent-fg', 'accent-h', 'accent hover'], ['accent-fg', 'brand', 'brand'], ['accent-fg', 'brand-h', 'brand hover'],
    ['accent-fg', 'ok-strong', 'ok'], ['accent-fg', 'ok-strong-h', 'ok hover'],
  ];
  for (const [fg, bg, label] of buttons) {
    it(`button label on ${label} is at least 4.5:1`, () => {
      expect(ratio(rgb(token(fg)), rgb(token(bg)))).toBeGreaterThanOrEqual(4.5);
    });
  }

  it('text on the selected-row blue is at least 4.5:1', () => {
    for (const t of ['fg-hi', 'fg', 'fg2', 'fg-dim', 'link']) {
      expect(ratio(rgb(token(t)), rgb(token('sel'))), t).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('the "waiting on you" badge on a hovered posted-review row is at least 4.5:1', () => {
    expect(ratio(rgb(token('sev-minor')), over(token('sev-minor-t'), rgb(token('bg3'))))).toBeGreaterThanOrEqual(4.5);
  });

  it('faint sidebar text gets a token that reaches 4.5:1 on a hovered row', () => {
    const rule = /([^{}]*:hover [^{}]*)\{ color: var\(--([\w-]+)\); \} \/\* hovered-row text \*\//.exec(SIDEBAR_CSS);
    if (!rule) throw new Error('no hovered-row text rule');
    for (const part of ['.pod-meta', '.review-meta', '.issue-label', '.finding-title', '.finding-verdict', '.thread-meta']) {
      expect(rule[1], part).toContain(part);
    }
    expect(ratio(rgb(token(rule[2] as string)), rgb(token('hover')))).toBeGreaterThanOrEqual(4.5);
  });

  it('accent text on its tint and on the selected-row tint is at least 4.5:1', () => {
    expect(ratio(rgb(token('link')), over(token('sel-soft'), rgb(token('bg'))))).toBeGreaterThanOrEqual(4.5);
  });

  it('diff line numbers and +/- marks are at least 3:1 on the code surface and the diff colours', () => {
    expect(ratio(rgb(token('gutter')), rgb(token('code')))).toBeGreaterThanOrEqual(3);
    expect(ratio(rgb(token('gutter')), rgb(token('add-bg')))).toBeGreaterThanOrEqual(3);
    expect(ratio(rgb(token('gutter')), rgb(token('del-bg')))).toBeGreaterThanOrEqual(3);
    expect(ratio(rgb(token('add-fg')), rgb(token('add-bg')))).toBeGreaterThanOrEqual(4.5);
    expect(ratio(rgb(token('del-fg')), rgb(token('del-bg')))).toBeGreaterThanOrEqual(4.5);
  });
});
