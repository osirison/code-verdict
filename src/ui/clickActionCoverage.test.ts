/**
 * Every message a main-panel screen's page script can post has an explicit
 * entry in the click-feedback table (C68).
 *
 * Shaped like `webviewCsp.test.ts`: the failure this guards against is a *new*
 * button arriving without feedback. A per-button test cannot see that, so the
 * message types are collected from each screen's own page script source and
 * checked against `CLICK_ACTIONS`. A type with no entry would get the silent
 * default (busy mark, no stage, no Retry) without anyone having decided it.
 * The review screen and the changeset review are covered by their own tests.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLICK_ACTIONS, isClickAction } from './clickFeedback';

/** Route id up to the first colon, and the module holding that screen's page script. */
const SCREENS: Array<{ screen: string; file: string; typed?: string[] }> = [
  { screen: 'dashboard', file: 'dashboardHtml.ts' },
  { screen: 'posted', file: 'postedReviewsHtml.ts', typed: ['replyDraft'] },
  { screen: 'changeset', file: 'changesetHtml.ts' },
  { screen: 'settings', file: 'settingsHtml.ts' },
  { screen: 'tuning', file: 'tuningHtml.ts' },
  { screen: 'onboarding', file: 'onboardingHtml.ts', typed: ['setName'] },
];

/** `post({ type: 'x'`, `vscode.postMessage({ type: 'x'` and the `on('id', 'x')` helper. */
const POSTS = [
  /post\(\s*\{\s*type:\s*'(\w+)'/g,
  /postMessage\(\s*\{\s*type:\s*'(\w+)'/g,
  /\bon\('[\w-]+',\s*'(\w+)'/g,
];

function postedTypes(file: string): string[] {
  const source = readFileSync(join(__dirname, file), 'utf8');
  const found = new Set<string>();
  for (const pattern of POSTS) {
    for (const match of source.matchAll(pattern)) found.add(match[1]!);
  }
  return [...found].sort();
}

describe('click action coverage', () => {
  for (const { screen, file, typed } of SCREENS) {
    it(`${screen}: every message type the page script posts has a table entry`, () => {
      const types = postedTypes(file);
      expect(types.length).toBeGreaterThan(0);
      const missing = types.filter((type) => !isClickAction(`${screen}:${type}`));
      expect(missing).toEqual([]);
    });

    it(`${screen}: typed-text message types carry no feedback`, () => {
      for (const type of typed ?? []) expect(CLICK_ACTIONS[`${screen}:${type}`]?.kind).toBe('none');
    });
  }

  it('the table has no entry for a screen outside the list above or the review screens', () => {
    const known = new Set([...SCREENS.map((s) => s.screen), 'app', 'review', 'changesetReview']);
    const strays = Object.keys(CLICK_ACTIONS).filter((key) => !known.has(key.split(':')[0]!));
    expect(strays).toEqual([]);
  });

  it('settings Clear Cache says it is clearing the cache', () => {
    expect(CLICK_ACTIONS['settings:clearCache']).toMatchObject({ kind: 'work', stage: 'clearingCache' });
  });
});
