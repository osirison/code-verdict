import * as vscode from 'vscode';
import { stageText } from './vocab';

/**
 * Progress for clicks outside the panel (C68). A palette command, key chord or
 * status-bar segment has no page to mark busy, so VS Code's own progress display
 * answers: a notification for lookups and setup, window progress for Refresh.
 * Each helper runs the work under the progress and lets its failure through, so
 * the caller's own error display still decides what the user reads.
 */

/**
 * A cancellable notification while a platform lookup runs ("Looking up…"). The
 * work gets the cancel token and decides what cancelling skips; the request
 * already in flight is not aborted, so cancelling means "do not act on the answer".
 */
export function lookUp<T>(work: (token: vscode.CancellationToken) => Promise<T>): Promise<T> {
  return Promise.resolve(vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Verdict: ${stageText('lookingUp')}`, cancellable: true },
    (_progress, token) => work(token),
  ));
}

/** How long "Up to date" stays up after a refresh that found nothing new. */
export const UP_TO_DATE_MS = 700;

/**
 * Window progress (the status bar spinner) while a refresh runs. The work may
 * report a short message under the title: "Up to date" when nothing changed.
 */
export function withWindowProgress<T>(
  title: string,
  work: (progress: vscode.Progress<{ message?: string }>) => Promise<T>,
): Promise<T> {
  return Promise.resolve(vscode.window.withProgress(
    { location: vscode.ProgressLocation.Window, title },
    (progress) => work(progress),
  ));
}

/** A notification, not cancellable, while setup work runs (sign-in, the debug pod). */
export function withNotification<T>(title: string, work: () => Promise<T>): Promise<T> {
  return Promise.resolve(vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title, cancellable: false },
    () => work(),
  ));
}
