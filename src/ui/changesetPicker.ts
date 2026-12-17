import * as vscode from 'vscode';
import type { PodData } from '../app/podQuery';
import type { Pod } from '../domain/types';
import type { ChangeRequestRef } from '../platform/types';
import { getProvider } from '../platform/registry';

export interface ChangesetPickItem extends vscode.QuickPickItem {
  ref: ChangeRequestRef;
  crTitle: string;
}

/**
 * "New changeset": pick two or more change requests (or paste a URL, which the
 * picker matches against each row's `detail`). The picker is handed the items as
 * a promise, so it opens at once and shows VS Code's busy state while the pod's
 * data loads (C68), instead of the click doing nothing until the list is built.
 * A pod that fails to load rejects, and the caller shows the error.
 */
export function pickChangesetMembers(pod: Pod, data: Promise<PodData>): Thenable<ChangesetPickItem[] | undefined> {
  const vocabulary = getProvider(pod.providerId).vocabulary;
  const items = data.then((loaded): ChangesetPickItem[] => loaded.changeRequests.map((cr) => ({
    label: `${vocabulary.formatCrRef(cr.ref.number)} · ${cr.title}`,
    description: pod.repos?.find((repo) => repo.id === cr.ref.repoId)?.path ?? cr.ref.repoId,
    detail: cr.webUrl,
    ref: cr.ref,
    crTitle: cr.title,
  })));
  return vscode.window.showQuickPick(items, {
    canPickMany: true,
    matchOnDetail: true,
    title: `New changeset — ${vocabulary.changeRequestNounPlural} that ship together`,
    placeHolder: `Pick two or more, or paste a ${vocabulary.changeRequestNoun} URL to find it`,
  });
}
