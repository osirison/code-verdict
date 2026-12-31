import { describe, expect, it } from 'vitest';
import { DEFAULT_CRITERIA } from '../domain/criteria';
import { BUILTIN_AGENT_DESCRIPTOR } from './agents';
import { OMITTED_TITLE_TEXT } from './harnessToolDispatcher';
import type { Attachment, ReviewContext } from './reviewContext';
import { runStartPrompt, type RunStartPromptMember } from './runStartPrompt';

const LONG_DESCRIPTION = Array.from({ length: 1_300 }, (_, i) => `desc${String(i).padStart(4, '0')}.`.padEnd(10, '.')).join('');

const ATTACHMENT: Attachment = { id: 'att-1', kind: 'file', label: 'notes.md', path: 'docs/notes.md', content: 'ATTACHMENT-TEXT line one\nline two', truncated: false };

function context(overrides: Partial<ReviewContext> = {}): ReviewContext {
  return {
    title: 'TITLE-MARKER',
    description: LONG_DESCRIPTION,
    linkedItems: Array.from({ length: 7 }, (_, i) => ({
      number: String(100 + i),
      resolved: true,
      title: `LINKED-TITLE-${i}`,
      description: `LINKED-BODY-${i} ${'x'.repeat(500)}`,
      state: 'open' as const,
    })),
    ...overrides,
  };
}

function member(number: string, overrides: Partial<RunStartPromptMember> = {}): RunStartPromptMember {
  return { ref: { repoId: 'acme/repo', number }, baseSha: 'base', headSha: 'head', context: context(), ...overrides };
}

function prompt(members: readonly RunStartPromptMember[]): string {
  return runStartPrompt({ agent: BUILTIN_AGENT_DESCRIPTOR, criteria: DEFAULT_CRITERIA, effort: 'none', members });
}

describe('runStartPrompt: what the model is sent when a review starts', () => {
  it('sends a long description whole and no linked item text, whatever the context budgets say', () => {
    const text = prompt([member('1', { attachments: [ATTACHMENT] })]);
    expect(text).toContain(LONG_DESCRIPTION);
    expect(text).toContain('TITLE-MARKER');
    expect(text).toContain('ATTACHMENT-TEXT line one');
    expect(text).not.toContain('LINKED-BODY-');
    expect(text).not.toContain('LINKED-TITLE-');
  });

  it('carries the harness framing the run uses: the persona, the reply format and the tool contract', () => {
    const text = prompt([member('1')]);
    expect(text).toContain(BUILTIN_AGENT_DESCRIPTOR.label);
    expect(text).toContain('## Reply format');
  });

  it('leaves the description out when the Run screen switched it off, and says the title was left out when that is off', () => {
    const noDescription = prompt([member('1', { context: context({ includeDescription: false }) })]);
    expect(noDescription).not.toContain(LONG_DESCRIPTION.slice(0, 200));
    expect(noDescription).toContain('TITLE-MARKER');
    const noTitle = prompt([member('1', { context: context({ includeTitle: false }) })]);
    expect(noTitle).not.toContain('TITLE-MARKER');
    expect(noTitle).toContain(OMITTED_TITLE_TEXT);
    expect(noTitle).toContain(LONG_DESCRIPTION);
  });

  it('sends neither title nor description when the Run screen sends no context at all', () => {
    const text = prompt([member('1', { context: undefined })]);
    expect(text).not.toContain('TITLE-MARKER');
    expect(text).not.toContain(LONG_DESCRIPTION.slice(0, 200));
  });

  it('a switched-off description makes the estimate smaller by about its length', () => {
    const on = prompt([member('1')]).length;
    const off = prompt([member('1', { context: context({ includeDescription: false }) })]).length;
    expect(on - off).toBeGreaterThanOrEqual(LONG_DESCRIPTION.length);
  });

  it('a three-member changeset carries every member\'s description once', () => {
    const text = prompt([member('1'), member('2'), member('3', { attachments: [ATTACHMENT] })]);
    expect(text.split(LONG_DESCRIPTION).length - 1).toBe(3);
    expect(text).toContain('ATTACHMENT-TEXT line one');
    expect(text).not.toContain('LINKED-BODY-');
  });

  it('is sized by the context, not by any diff: it takes none', () => {
    const small = prompt([member('1', { context: context({ description: 'short' }) })]);
    expect(small.length).toBeLessThan(prompt([member('1')]).length);
    expect(small).not.toContain('@@');
  });
});
