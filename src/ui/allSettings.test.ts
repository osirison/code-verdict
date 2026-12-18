/**
 * The All settings table against `package.json`, which is the one list of what the extension
 * declares. Read straight from the file, not from `DECLARED_SETTING_KEYS`, so neither list can drift
 * together with the other.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  RESERVE_PAIR_WARNING,
  SETTING_GROUPS,
  SETTING_ROWS,
  genericRows,
  isAcceptableRowValue,
  reservePairWarning,
  rowsInGroup,
} from './allSettings';

interface Declared {
  type?: string;
  default?: unknown;
  minimum?: number;
  maximum?: number;
  enum?: string[];
}

const manifest = JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8')) as {
  contributes: { configuration: { properties: Record<string, Declared> } };
};
const declared = Object.fromEntries(
  Object.entries(manifest.contributes.configuration.properties).map(([name, spec]) => [name.replace(/^codeVerdict\./, ''), spec]),
);

describe('the All settings table', () => {
  it('lists every setting package.json declares exactly once, and nothing else', () => {
    const keys = SETTING_ROWS.map((row) => row.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect([...keys].sort()).toEqual(Object.keys(declared).sort());
    expect(keys).toHaveLength(48);
  });

  it('groups them as the screen says: 7, 5, 2, 5, 7, 2, 10, 1, 2, 1, 4, 2', () => {
    expect(SETTING_GROUPS.map((group) => rowsInGroup(group.id).length)).toEqual([7, 5, 2, 5, 7, 2, 10, 1, 2, 1, 4, 2]);
  });

  it('the Review depth group is the seven keys a profile sets', () => {
    expect(rowsInGroup('review').map((row) => row.key).sort()).toEqual([
      'harness.maxActivityEventsPerAttempt',
      'harness.maxElapsedSecondsPerAttempt',
      'harness.maxEvidenceMegabytesPerAttempt',
      'harness.maxModelTurnsPerAttempt',
      'harness.maxToolRequestsPerAttempt',
      'harness.requireInspectionMinRisk',
      'harness.scopeInvestigationToChangedFiles',
    ]);
  });

  it('each generic row has the type, default, bounds and options its setting declares', () => {
    for (const row of genericRows()) {
      const spec = declared[row.key]!;
      const type = spec.type === 'integer' ? 'number' : spec.type;
      expect(row.kind === 'enum' ? 'string' : row.kind, row.key).toBe(type);
      expect(row.default, row.key).toEqual(spec.default);
      expect(row.min, row.key).toBe(spec.minimum);
      expect(row.max, row.key).toBe(spec.maximum);
      expect(row.options, row.key).toEqual(spec.enum);
    }
  });

  it('accepts a value only inside the row\'s kind and bounds', () => {
    const poll = genericRows().find((row) => row.key === 'notifications.pollIntervalSeconds')!;
    expect([29, 30, 900, 901, '60', Number.NaN].map((value) => isAcceptableRowValue(poll, value))).toEqual([false, true, true, false, false, false]);
    const voice = genericRows().find((row) => row.key === 'agentVoice')!;
    expect([isAcceptableRowValue(voice, 'blunt'), isAcceptableRowValue(voice, 'loud')]).toEqual([true, false]);
    const flag = genericRows().find((row) => row.key === 'autoAdvance')!;
    expect([isAcceptableRowValue(flag, false), isAcceptableRowValue(flag, 'false')]).toEqual([true, false]);
    const url = genericRows().find((row) => row.key === 'instanceUrl')!;
    expect([isAcceptableRowValue(url, ''), isAcceptableRowValue(url, 3)]).toEqual([true, false]);
  });
});

describe('the reserve pair warning', () => {
  it('warns over 100, not at exactly 100, not under', () => {
    expect(reservePairWarning(60, 50)).toBe(RESERVE_PAIR_WARNING);
    expect(reservePairWarning(100, 1)).toBe(RESERVE_PAIR_WARNING);
    expect(reservePairWarning(60, 40)).toBeUndefined();
    expect(reservePairWarning(20, 15)).toBeUndefined();
  });

  it('says what the run does about it', () => {
    expect(RESERVE_PAIR_WARNING).toBe('These add up to more than 100, so both fall back to 20 and 15.');
  });
});
