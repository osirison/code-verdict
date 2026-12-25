/**
 * `openWebLink` (C70): the one door for a web address a page handed over. Only
 * an http(s) address on the pod's own site host is opened; everything else ends
 * as "Could not open the page" without VS Code being asked.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEMO_POD_ID } from '../app/demoPod';
import type { Pod } from '../domain/types';
import { registerBuiltInProviders } from '../registry';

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

function pod(over: Partial<Pod> = {}): Pod {
  return {
    id: 'p1',
    name: 'Squad',
    providerId: 'gitlab',
    instanceUrl: 'https://gitlab.example/',
    sources: [],
    criteria: { severityFloor: 'minor', minConfidence: 70, categories: [], extraInstructions: '' },
    agentId: '',
    repos: [],
    ...over,
  };
}

beforeEach(() => {
  registerBuiltInProviders();
  host.opened = [];
  host.answer = true;
});

describe('openWebLink', () => {
  it('opens an https address on the site host through VS Code', async () => {
    const { openWebLink } = await import('./openPage.js');
    await openWebLink(pod(), 'https://gitlab.example/hve/core/-/merge_requests/7');
    expect(host.opened).toEqual(['https://gitlab.example/hve/core/-/merge_requests/7']);
  });

  it('opens an http address on an http site host, port included', async () => {
    const { openWebLink } = await import('./openPage.js');
    await openWebLink(pod({ instanceUrl: 'http://git.internal:8080' }), 'http://git.internal:8080/acme/core/-/merge_requests/7');
    expect(host.opened).toHaveLength(1);
  });

  it.each(['github.com', 'www.github.com', 'api.github.com'])('a GitHub pod set to %s opens github.com addresses', async (name) => {
    const { openWebLink } = await import('./openPage.js');
    await openWebLink(pod({ providerId: 'github', instanceUrl: `https://${name}` }), 'https://github.com/acme/core/pull/7');
    expect(host.opened).toEqual(['https://github.com/acme/core/pull/7']);
  });

  it.each([
    'javascript:alert(1)',
    'command:workbench.action.reloadWindow',
    'file:///etc/passwd',
    'vscode://file/etc/passwd',
    '//gitlab.example/a',
    'not a url',
    '',
    'https://other.example/a',
    'https://gitlab.example.evil.example/a',
    'https://evil.example/gitlab.example/a',
    'https://gitlab.example@evil.example/a',
    'https://gitlab.example:8443/a',
  ])('refuses %j without calling VS Code', async (url) => {
    const { openWebLink, PageNotOpenedError } = await import('./openPage.js');
    await expect(openWebLink(pod(), url)).rejects.toBeInstanceOf(PageNotOpenedError);
    expect(host.opened).toEqual([]);
  });

  it('refuses a look-alike of github.com on a GitHub pod', async () => {
    const { openWebLink, PageNotOpenedError } = await import('./openPage.js');
    const gh = pod({ providerId: 'github', instanceUrl: 'https://api.github.com' });
    for (const url of ['https://github.com.evil.example/a', 'https://evil.example/github.com/a', 'https://github.com@evil.example/a', 'https://github.com:444/a', 'https://gist.github.com/a']) {
      await expect(openWebLink(gh, url)).rejects.toBeInstanceOf(PageNotOpenedError);
    }
    expect(host.opened).toEqual([]);
  });

  it('refuses everything for the demo pod, the fixture provider and a missing pod', async () => {
    const { openWebLink, PageNotOpenedError } = await import('./openPage.js');
    await expect(openWebLink(pod({ id: DEMO_POD_ID }), 'https://gitlab.example/a')).rejects.toBeInstanceOf(PageNotOpenedError);
    await expect(openWebLink(pod({ providerId: 'fixture' }), 'https://gitlab.example/a')).rejects.toBeInstanceOf(PageNotOpenedError);
    await expect(openWebLink(undefined, 'https://gitlab.example/a')).rejects.toBeInstanceOf(PageNotOpenedError);
    expect(host.opened).toEqual([]);
  });

  it.each([undefined, null, 42, {}, ['https://gitlab.example']])('refuses a non-string %j', async (url) => {
    const { openWebLink, PageNotOpenedError } = await import('./openPage.js');
    await expect(openWebLink(pod(), url)).rejects.toBeInstanceOf(PageNotOpenedError);
    expect(host.opened).toEqual([]);
  });

  it('says "Could not open the page" when VS Code answers false', async () => {
    host.answer = false;
    const { openWebLink } = await import('./openPage.js');
    await expect(openWebLink(pod(), 'https://gitlab.example/a')).rejects.toThrow('Could not open the page');
  });
});

describe('openOwnLink', () => {
  it('opens any http(s) address the extension itself holds, with no pod', async () => {
    const { openOwnLink } = await import('./openPage.js');
    await openOwnLink('https://ci.elsewhere.example/run/3');
    expect(host.opened).toEqual(['https://ci.elsewhere.example/run/3']);
  });

  it.each(['javascript:alert(1)', 'file:///x', undefined, 7])('refuses %j', async (url) => {
    const { openOwnLink, PageNotOpenedError } = await import('./openPage.js');
    await expect(openOwnLink(url)).rejects.toBeInstanceOf(PageNotOpenedError);
    expect(host.opened).toEqual([]);
  });
});
