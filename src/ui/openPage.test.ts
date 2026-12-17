/**
 * `openWebLink` (C70): the one door for a web address a page handed over. Only
 * http and https are opened; everything else ends as "Could not open the page"
 * without VS Code being asked.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({
  opened: [] as string[],
  answer: true as boolean | undefined,
}));

vi.mock('vscode', () => ({
  env: {
    openExternal: (uri: string) => {
      host.opened.push(uri);
      return Promise.resolve(host.answer);
    },
  },
  Uri: { parse: (value: string) => value },
}));

beforeEach(() => {
  host.opened = [];
  host.answer = true;
});

describe('openWebLink', () => {
  it('opens an https address through VS Code', async () => {
    const { openWebLink } = await import('./openPage.js');
    await openWebLink('https://gitlab.example/hve/core/-/merge_requests/7');
    expect(host.opened).toEqual(['https://gitlab.example/hve/core/-/merge_requests/7']);
  });

  it('opens an http address', async () => {
    const { openWebLink } = await import('./openPage.js');
    await openWebLink('http://git.internal/acme/core/pull/7');
    expect(host.opened).toHaveLength(1);
  });

  it.each([
    'javascript:alert(1)',
    'command:workbench.action.reloadWindow',
    'file:///etc/passwd',
    'vscode://file/etc/passwd',
    '//example.test/a',
    'not a url',
    '',
  ])('refuses %j without calling VS Code', async (url) => {
    const { openWebLink, PageNotOpenedError } = await import('./openPage.js');
    await expect(openWebLink(url)).rejects.toBeInstanceOf(PageNotOpenedError);
    expect(host.opened).toEqual([]);
  });

  it.each([undefined, null, 42, {}, ['https://example.test']])('refuses a non-string %j', async (url) => {
    const { openWebLink, PageNotOpenedError } = await import('./openPage.js');
    await expect(openWebLink(url)).rejects.toBeInstanceOf(PageNotOpenedError);
    expect(host.opened).toEqual([]);
  });

  it('says "Could not open the page" when VS Code answers false', async () => {
    host.answer = false;
    const { openWebLink } = await import('./openPage.js');
    await expect(openWebLink('https://example.test/a')).rejects.toThrow('Could not open the page');
  });
});
