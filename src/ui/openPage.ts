import * as vscode from 'vscode';
import { isPodWebAddress } from '../app/webLinks';
import type { Pod } from '../domain/types';
import { stageText } from './vocab';
import { isWebAddress } from './webAddress';

/**
 * VS Code did not open the page. A panel's own message catch shows other
 * failures as a pop-up and answers the click done; this one it lets through, so
 * the dispatcher ends the click with the error on the stage line instead.
 */
export class PageNotOpenedError extends Error {
  constructor() {
    super(stageText('couldNotOpenPage'));
    this.name = 'PageNotOpenedError';
  }
}

/**
 * Opens a web page and waits for VS Code's answer (C68). `openExternal`
 * resolves `false` when the page could not be opened; that becomes a thrown
 * "Could not open the page", which the panel's dispatcher shows on the stage
 * line and the sidebar shows in its notice. Callers return or await this, so
 * the click stays pressed until the answer is in.
 */
export async function openPage(url: string): Promise<void> {
  if ((await vscode.env.openExternal(vscode.Uri.parse(url))) === false) {
    throw new PageNotOpenedError();
  }
}

/**
 * Opens a web address a page handed over (C70). A page can show text other
 * people wrote and can post anything, so only an http(s) address on the pod's
 * own site host goes to VS Code; `javascript:`, `command:`, `file:`, another
 * host, a look-alike host, another port, no pod and every non-string end as
 * "Could not open the page" without VS Code being asked. Otherwise the same
 * press-and-answer as `openPage`.
 */
export async function openWebLink(pod: Pod | undefined, url: unknown): Promise<void> {
  if (pod === undefined || !isPodWebAddress(pod, url)) throw new PageNotOpenedError();
  await openPage(url);
}

/**
 * Opens an address the extension itself holds, not one a page handed over (the
 * pipeline-failed pop-up's, read from the provider's own data). It needs no pod,
 * so it keeps only the http(s) check.
 */
export async function openOwnLink(url: unknown): Promise<void> {
  if (!isWebAddress(url)) throw new PageNotOpenedError();
  await openPage(url);
}
