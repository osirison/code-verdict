/**
 * The generated tables in `docs/SETTINGS.md` cannot drift from the code: this runs the same
 * `npm run settings:table -- --check` a maintainer would, so changing `PROFILE_TABLE` or
 * adding a setting without regenerating the docs fails here.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '..', '..');
const script = join(root, 'scripts', 'settings-table.mjs');
const docs = join(root, 'docs', 'SETTINGS.md');

function run(args: readonly string[]): { status: number | null; output: string } {
  const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

describe('docs/SETTINGS.md generated tables', () => {
  it('match what the script generates from PROFILE_TABLE and package.json', () => {
    const { status, output } = run(['--check']);
    expect(output).not.toMatch(/differ/);
    expect(status).toBe(0);
  });

  it('--check fails, and says which table, when a generated table has been edited by hand', () => {
    const dir = mkdtempSync(join(tmpdir(), 'settings-table-'));
    try {
      const copy = join(dir, 'SETTINGS.md');
      const original = readFileSync(docs, 'utf8');
      const edited = original.replace('| 15 minutes |', '| 16 minutes |');
      expect(edited).not.toBe(original);
      writeFileSync(copy, edited);
      const { status, output } = run(['--check', '--docs', copy]);
      expect(status).not.toBe(0);
      expect(output).toMatch(/profile table/);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });

  it('puts all 47 settings in exactly one bucket: 7 profiled, 2 profile settings, 38 not profiled', () => {
    const text = readFileSync(docs, 'utf8');
    expect(text).toMatch(/Profiled \(7\)/);
    expect(text).toMatch(/Profile settings \(2\)/);
    expect(text).toMatch(/Not profiled \(38\)/);
  });
});
