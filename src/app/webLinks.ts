/**
 * Where a site link points, decided in one place (C70). Every screen that makes
 * an item word a link takes its address through here, so the demo pod — whose
 * addresses name a host that does not exist — shows plain text everywhere, an
 * item with no address never becomes a dead link, and an address on any host
 * other than the pod's own site (a check run that points at an outside CI, a
 * link someone wrote into a description) is plain text too.
 */
import type { Pod } from '../domain/types';
import { tryGetProvider } from '../platform/registry';
import { DEMO_POD_ID } from './demoPod';

/**
 * The site's host (with its port) for a pod: the host of the project page the
 * provider would build for it, so a GitHub pod set to github.com, www.github.com
 * or api.github.com all name github.com, and a GitLab or enterprise host keeps
 * its port. Nothing for the demo pod, the fixture provider or an unusable URL.
 */
export function podSiteHost(pod: Pod): string | undefined {
  if (pod.id === DEMO_POD_ID) return undefined;
  const root = tryGetProvider(pod.providerId)?.repoWebUrl?.(pod.instanceUrl, 'x');
  if (root === undefined) return undefined;
  try {
    return new URL(root).host;
  } catch {
    return undefined;
  }
}

/**
 * True when `url` is an http(s) address on the pod's site host. `URL.host`
 * ignores userinfo and path, so `github.com@evil.example`, `github.com.evil.example`
 * and `evil.example/github.com` all fail, and another port fails too.
 */
export function isPodWebAddress(pod: Pod, url: unknown): url is string {
  if (typeof url !== 'string') return false;
  const host = podSiteHost(pod);
  if (host === undefined) return false;
  try {
    const parsed = new URL(url);
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.host === host;
  } catch {
    return false;
  }
}

/** The address as given, or `undefined` when the pod shows no links, there is none, or it is off the site. */
export function webLinkFor(pod: Pod, url: string | undefined): string | undefined {
  return url === undefined || url === '' || !isPodWebAddress(pod, url) ? undefined : url;
}

/**
 * A project's page: the connection's host plus the path the pod holds for it.
 * Nothing is stored for it, so pods saved earlier link too.
 */
export function repoPageUrl(pod: Pod, repoId: string): string | undefined {
  if (pod.id === DEMO_POD_ID) return undefined;
  const path = pod.repos?.find((repo) => repo.id === repoId)?.path;
  if (path === undefined) return undefined;
  return tryGetProvider(pod.providerId)?.repoWebUrl?.(pod.instanceUrl, path);
}
