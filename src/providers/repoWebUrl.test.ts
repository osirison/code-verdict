/**
 * A project's page address, built from the connection's host plus the project
 * path (C70). Each provider says what its host setting means.
 */
import { describe, expect, it } from 'vitest';
import { fixtureProvider } from './fixture/fixtureProvider';
import { githubProvider } from './github/githubProvider';
import { gitlabProvider } from './gitlab/gitlabProvider';

describe('GitLab repoWebUrl', () => {
  const url = (instance: string, path: string) => gitlabProvider.repoWebUrl?.(instance, path);

  it('joins the instance URL and the path', () => {
    expect(url('https://gitlab.com', 'hve/platform/core')).toBe('https://gitlab.com/hve/platform/core');
  });

  it('drops trailing slashes from the instance URL', () => {
    expect(url('https://gitlab.example//', 'hve/core')).toBe('https://gitlab.example/hve/core');
  });

  it('keeps a sub-path install', () => {
    expect(url('https://example.test/gitlab/', 'hve/core')).toBe('https://example.test/gitlab/hve/core');
  });

  it('returns nothing for an empty path or host', () => {
    expect(url('https://gitlab.example', '')).toBeUndefined();
    expect(url('', 'hve/core')).toBeUndefined();
  });
});

describe('GitHub repoWebUrl', () => {
  const url = (instance: string, path: string) => githubProvider.repoWebUrl?.(instance, path);

  it.each([
    'https://github.com',
    'https://github.com/',
    'https://www.github.com',
    'https://api.github.com',
  ])('maps %s to github.com', (instance) => {
    expect(url(instance, 'acme/core')).toBe('https://github.com/acme/core');
  });

  it('uses the Enterprise host as the site root', () => {
    expect(url('https://ghe.example.test/', 'acme/core')).toBe('https://ghe.example.test/acme/core');
  });

  it('returns nothing for an empty path', () => {
    expect(url('https://github.com', '')).toBeUndefined();
  });
});

describe('fixture repoWebUrl', () => {
  it('has no address: the demo data points at a host that does not exist', () => {
    expect(fixtureProvider.repoWebUrl?.('fixture://demo', 'hve/core')).toBeUndefined();
  });
});
