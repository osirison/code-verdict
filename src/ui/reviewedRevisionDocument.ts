/**
 * A file as it was at the reviewed commit, as a read-only document (issue #70).
 *
 * "In diff" mode opens the flagged file beside the review screen and marks the
 * flagged line. It used to open the reviewer's workspace copy, which is whatever
 * branch happens to be checked out: after a push, or on another branch, the line
 * marked there is not the line the review read. This serves the head the review
 * read instead, from the local object store the screen already holds a read of
 * (`../app/reviewedDiff.ts`), and shows it through a scheme of its own that has
 * no way to be saved: a content provider's documents are read-only.
 *
 * **Silence, not substitutes.** The locator finds nothing when the revision is
 * not available, the file is not in it, or the flagged code is not in its text.
 * It never falls back to the workspace file and never to the forge: a marked
 * line in the wrong revision is worse than no editor view, and the review
 * screen shows the finding in every case.
 *
 * The URI names the repository, the head and the path, and its path ends in the
 * file's own name, so the tab says which file it is. The text is held here by
 * URI, bounded: an entry is the whole file at one head, which never changes, so
 * there is nothing to keep fresh, only something to forget.
 */
import * as vscode from 'vscode';
import { documentCandidates, resolveAnchor } from '../domain/anchor';
import type { InDiffLocator } from './inDiffEditor';

export const REVIEWED_REVISION_SCHEME = 'code-verdict-reviewed';

/** How many files' texts are kept; the oldest is forgotten first. */
const DEFAULT_CAPACITY = 64;

export class ReviewedRevisionDocuments implements vscode.TextDocumentContentProvider {
  private readonly texts = new Map<string, string>();

  constructor(private readonly capacity = DEFAULT_CAPACITY) {}

  /** Make `text` the content of `path` at `headSha` in `repoId`, and name it. */
  publish(repoId: string, headSha: string, path: string, text: string): vscode.Uri {
    const uri = vscode.Uri.from({
      scheme: REVIEWED_REVISION_SCHEME,
      path: `/${path}`,
      query: `repo=${encodeURIComponent(repoId)}&head=${encodeURIComponent(headSha)}`,
    });
    const key = uri.toString();
    this.texts.delete(key);
    this.texts.set(key, text);
    while (this.texts.size > this.capacity) {
      const oldest = this.texts.keys().next();
      if (oldest.done) break;
      this.texts.delete(oldest.value);
    }
    return uri;
  }

  /** The text published for `uri`, and empty for anything else: no other file is ever read for it. */
  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.texts.get(uri.toString()) ?? '';
  }
}

/** The one instance the extension registers and the review screens publish to. */
export const reviewedRevisions = new ReviewedRevisionDocuments();

export function registerReviewedRevisionDocuments(documents: ReviewedRevisionDocuments = reviewedRevisions): vscode.Disposable {
  // A tab VS Code restores after a restart names a file this provider holds no text for; close it
  // rather than show an empty read-only file under the real path.
  closeRestoredTabs();
  return vscode.workspace.registerTextDocumentContentProvider(REVIEWED_REVISION_SCHEME, documents);
}

function closeRestoredTabs(): void {
  try {
    const groups = vscode.window?.tabGroups;
    if (!groups) return;
    const tabs = groups.all
      .flatMap((group) => group.tabs)
      .filter((tab) => (tab.input as { uri?: { scheme?: string } } | undefined)?.uri?.scheme === REVIEWED_REVISION_SCHEME);
    if (tabs.length === 0) return;
    void Promise.resolve(groups.close(tabs)).catch(() => undefined);
  } catch {
    // A host without tab groups has nothing to close.
  }
}

/**
 * The editor's locator for the reviewed revision. `head` says which repository
 * and head the screen is of right now, and `read` gives a file's text at that
 * head from the held read (or nothing).
 */
export function reviewedRevisionLocator(
  documents: ReviewedRevisionDocuments,
  head: () => { readonly repoId: string; readonly headSha: string } | undefined,
  read: (headSha: string, path: string) => Promise<string | undefined>,
  /** An item's file as the provider names it (in a multi-root workspace the item's path can carry a root label). */
  providerPath: (path: string) => string = (path) => path,
): InDiffLocator {
  return async (anchor) => {
    const at = head();
    if (!at) return undefined;
    const file = providerPath(anchor.file);
    let text: string | undefined;
    try {
      text = await read(at.headSha, file);
    } catch {
      return undefined;
    }
    if (text === undefined) return undefined;
    const resolved = resolveAnchor(documentCandidates(text), anchor);
    if (resolved.state === 'lost') return undefined;
    let document: vscode.TextDocument;
    try {
      document = await vscode.workspace.openTextDocument(documents.publish(at.repoId, at.headSha, file, text));
    } catch {
      return undefined;
    }
    if (resolved.line < 1 || resolved.line > document.lineCount) return undefined;
    return { document, line: resolved.line };
  };
}
