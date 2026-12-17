/**
 * The page stamps a `clickId` on every message posted during a click or key
 * (C68, `theme.ts` CLICK_SCRIPT). The page-script tests that assert which
 * message a click posts are about the message, not the id, so their host-API
 * stubs record it without the id. `clickFeedbackScript.test.ts` is the one
 * place that looks at the id itself.
 */
export function stripClickId(message: unknown): unknown {
  if (typeof message !== 'object' || message === null || !('clickId' in message)) return message;
  const copy = { ...(message as Record<string, unknown>) };
  delete copy.clickId;
  return copy;
}
