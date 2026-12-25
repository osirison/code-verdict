/**
 * A string whose scheme is http or https (C70). No `vscode` import, so both the
 * host's opener (`openPage.ts`) and the page-side link renderer (`theme.ts`)
 * decide the same way what counts as a web address.
 */
export function isWebAddress(url: unknown): url is string {
  if (typeof url !== 'string') return false;
  try {
    const { protocol } = new URL(url);
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}
