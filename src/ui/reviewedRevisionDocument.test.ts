import { beforeEach, describe, expect, it, vi } from 'vitest';

const WORKSPACE_TEXT = 'WORKSPACE COPY\n  return cache.get(key);\n';
const HEAD_TEXT = ['// at the reviewed commit', 'export function token() {', '  return cache.get(key);', '}'].join('\n');

const host = vi.hoisted(() => ({
  provider: undefined as { provideTextDocumentContent(uri: unknown): string } | undefined,
  scheme: undefined as string | undefined,
  opened: [] as unknown[],
  tabGroups: undefined as { all: Array<{ tabs: unknown[] }>; close: (tabs: unknown[]) => unknown } | undefined,
}));

vi.mock('vscode', () => {
  const uri = (parts: { scheme: string; path: string; query?: string }) => ({
    ...parts,
    toString: () => `${parts.scheme}:${parts.path}?${parts.query ?? ''}`,
  });
  return {
    Uri: { from: uri },
    Disposable: class {
      constructor(readonly dispose: () => void) {}
    },
    window: {
      get tabGroups() {
        return host.tabGroups;
      },
    },
    workspace: {
      registerTextDocumentContentProvider: (scheme: string, provider: { provideTextDocumentContent(uri: unknown): string }) => {
        host.scheme = scheme;
        host.provider = provider;
        return { dispose: vi.fn() };
      },
      // What the editor does: a custom scheme is answered by its provider; any other
      // scheme would be a file on disk, which here holds the workspace copy.
      openTextDocument: async (target: { scheme: string }) => {
        host.opened.push(target);
        const text = target.scheme === host.scheme ? (host.provider?.provideTextDocumentContent(target) ?? '') : WORKSPACE_TEXT;
        const lines = text.split('\n');
        return { uri: target, getText: () => text, lineCount: lines.length, lineAt: (index: number) => ({ range: { line: index + 1 } }) };
      },
    },
  };
});

const ANCHOR = { file: 'src/auth/token.ts', line: 3, code: '  return cache.get(key);' };
const HEAD = 'a'.repeat(40);

describe('the reviewed revision document (issue #70)', () => {
  beforeEach(() => {
    host.provider = undefined;
    host.scheme = undefined;
    host.opened = [];
    host.tabGroups = undefined;
  });

  it('closes the tabs of its scheme when it is registered: a tab restored after a restart has no text to show', async () => {
    const { registerReviewedRevisionDocuments, REVIEWED_REVISION_SCHEME, ReviewedRevisionDocuments } = await import('./reviewedRevisionDocument.js');
    const restored = { input: { uri: { scheme: REVIEWED_REVISION_SCHEME, path: '/src/a.ts' } } };
    const other = { input: { uri: { scheme: 'file', path: '/src/a.ts' } } };
    const noInput = { input: undefined };
    const close = vi.fn(async () => true);
    host.tabGroups = { all: [{ tabs: [restored, other] }, { tabs: [noInput] }], close };

    registerReviewedRevisionDocuments(new ReviewedRevisionDocuments());

    expect(close).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledWith([restored]);
  });

  it('registers without error when the host has no tab groups, and closes nothing when no tab uses the scheme', async () => {
    const { registerReviewedRevisionDocuments, ReviewedRevisionDocuments } = await import('./reviewedRevisionDocument.js');
    expect(() => registerReviewedRevisionDocuments(new ReviewedRevisionDocuments())).not.toThrow();
    const close = vi.fn(async () => true);
    host.tabGroups = { all: [{ tabs: [{ input: { uri: { scheme: 'file' } } }] }], close };
    registerReviewedRevisionDocuments(new ReviewedRevisionDocuments());
    expect(close).not.toHaveBeenCalled();
  });

  it('registers one read-only scheme and serves the head text published for a URI', async () => {
    const { registerReviewedRevisionDocuments, REVIEWED_REVISION_SCHEME, ReviewedRevisionDocuments } = await import('./reviewedRevisionDocument.js');
    const documents = new ReviewedRevisionDocuments();
    registerReviewedRevisionDocuments(documents);
    expect(host.scheme).toBe(REVIEWED_REVISION_SCHEME);

    const uri = documents.publish('acme/core', HEAD, 'src/auth/token.ts', HEAD_TEXT);

    expect(uri).toMatchObject({ scheme: REVIEWED_REVISION_SCHEME, path: '/src/auth/token.ts' });
    expect(host.provider?.provideTextDocumentContent(uri)).toBe(HEAD_TEXT);
  });

  it('serves nothing for a revision it was never given, and never the workspace file’s text', async () => {
    const { ReviewedRevisionDocuments } = await import('./reviewedRevisionDocument.js');
    const documents = new ReviewedRevisionDocuments();
    const known = documents.publish('acme/core', HEAD, 'src/auth/token.ts', HEAD_TEXT);
    const otherHead = { ...known, query: known.query.replace(HEAD, 'b'.repeat(40)), toString: () => 'other' };
    const otherPath = documents.publish('acme/core', HEAD, 'src/other.ts', 'x');

    expect(documents.provideTextDocumentContent(otherHead as never)).toBe('');
    expect(documents.provideTextDocumentContent({ scheme: 'code-verdict-reviewed', path: '/nope', query: '', toString: () => 'nope' } as never)).toBe('');
    expect(documents.provideTextDocumentContent(otherPath)).toBe('x');
    expect(documents.provideTextDocumentContent(known)).not.toContain('WORKSPACE');
  });

  it('forgets the oldest texts once too many are held', async () => {
    const { ReviewedRevisionDocuments } = await import('./reviewedRevisionDocument.js');
    const documents = new ReviewedRevisionDocuments(2);
    const first = documents.publish('acme/core', HEAD, 'a.ts', 'a');
    documents.publish('acme/core', HEAD, 'b.ts', 'b');
    documents.publish('acme/core', HEAD, 'c.ts', 'c');
    expect(documents.provideTextDocumentContent(first)).toBe('');
  });

  describe('the locator', () => {
    it('reads the file at the reviewed head, opens the custom-scheme document, and finds the line in that text', async () => {
      const { ReviewedRevisionDocuments, reviewedRevisionLocator, REVIEWED_REVISION_SCHEME } = await import('./reviewedRevisionDocument.js');
      const documents = new ReviewedRevisionDocuments();
      host.scheme = REVIEWED_REVISION_SCHEME;
      host.provider = documents;
      const read = vi.fn(async (_head: string, _path: string) => HEAD_TEXT);
      const locate = reviewedRevisionLocator(documents, () => ({ repoId: 'acme/core', headSha: HEAD }), read);

      const located = await locate(ANCHOR);

      expect(read).toHaveBeenCalledWith(HEAD, 'src/auth/token.ts');
      expect(located?.document.uri).toMatchObject({ scheme: REVIEWED_REVISION_SCHEME });
      // The head's text, not the workspace copy; the quoted code is on line 3 of it.
      expect(located?.document.getText()).toBe(HEAD_TEXT);
      expect(located?.line).toBe(3);
      expect(host.opened.every((target) => (target as { scheme: string }).scheme === REVIEWED_REVISION_SCHEME)).toBe(true);
    });

    it('in a multi-root workspace reads and names the provider-relative path, not the root-labelled one', async () => {
      const { ReviewedRevisionDocuments, reviewedRevisionLocator, REVIEWED_REVISION_SCHEME } = await import('./reviewedRevisionDocument.js');
      const { providerRelativePath } = await import('../app/modelVisiblePath.js');
      const documents = new ReviewedRevisionDocuments();
      host.scheme = REVIEWED_REVISION_SCHEME;
      host.provider = documents;
      // Like the source: it knows the provider-relative path only.
      const read = vi.fn(async (_head: string, path: string) => (path === 'src/auth/token.ts' ? HEAD_TEXT : undefined));
      const locate = reviewedRevisionLocator(documents, () => ({ repoId: 'acme/core', headSha: HEAD }), read, (path) => providerRelativePath(path, 'web'));

      const located = await locate({ ...ANCHOR, file: 'web/src/auth/token.ts' });

      expect(read).toHaveBeenCalledWith(HEAD, 'src/auth/token.ts');
      expect(located?.line).toBe(3);
      expect(located?.document.uri).toMatchObject({ scheme: REVIEWED_REVISION_SCHEME, path: '/src/auth/token.ts' });
    });

    it.each([
      ['the revision is not available', () => ({ repoId: 'acme/core', headSha: HEAD }), async () => undefined],
      ['the file is not in the reviewed revision', () => ({ repoId: 'acme/core', headSha: HEAD }), async () => undefined],
      ['the flagged code is gone from the reviewed revision', () => ({ repoId: 'acme/core', headSha: HEAD }), async () => 'export const unrelated = 1;\n'],
      ['the review has no head', () => undefined, async () => HEAD_TEXT],
    ])('finds nothing, and opens nothing, when %s', async (_name, head, text) => {
      const { ReviewedRevisionDocuments, reviewedRevisionLocator } = await import('./reviewedRevisionDocument.js');
      const documents = new ReviewedRevisionDocuments();
      const locate = reviewedRevisionLocator(documents, head, text);

      expect(await locate(ANCHOR)).toBeUndefined();
      // Nothing was opened: in particular not the workspace file.
      expect(host.opened).toEqual([]);
    });

    it('finds nothing when reading throws', async () => {
      const { ReviewedRevisionDocuments, reviewedRevisionLocator } = await import('./reviewedRevisionDocument.js');
      const locate = reviewedRevisionLocator(new ReviewedRevisionDocuments(), () => ({ repoId: 'acme/core', headSha: HEAD }), async () => {
        throw new Error('store gone');
      });
      expect(await locate(ANCHOR)).toBeUndefined();
      expect(host.opened).toEqual([]);
    });
  });
});
