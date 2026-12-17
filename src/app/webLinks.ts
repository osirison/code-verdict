/**
 * Where a site link points, decided in one place (C70). Every screen that makes
 * an item word a link takes its address through here, so the demo pod — whose
 * addresses name a host that does not exist — shows plain text everywhere, and
 * an item with no address never becomes a dead link.
 */
import type { Pod } from '../domain/types';
import { tryGetProvider } from '../platform/registry';
import { DEMO_POD_ID } from './demoPod';

/** The address as given, or `undefined` when the pod shows no links or there is none. */
export function webLinkFor(pod: Pick<Pod, 'id'>, url: string | undefined): string | undefined {
  return pod.id === DEMO_POD_ID || url === undefined || url === '' ? undefined : url;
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
