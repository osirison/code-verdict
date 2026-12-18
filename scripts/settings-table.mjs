/**
 * Regenerates the two generated parts of docs/SETTINGS.md, between marker comments:
 *
 *   profiles - the Quick / Standard / Thorough table, from PROFILE_TABLE
 *              (src/domain/settingsProfiles.ts)
 *   buckets  - every `codeVerdict.*` key in package.json, in three groups: the seven the
 *              profiles set, the two profile settings, and the rest
 *
 *   node scripts/settings-table.mjs                  rewrite the docs
 *   node scripts/settings-table.mjs --check          exit 1 if the docs differ, change nothing
 *   node scripts/settings-table.mjs --docs <file>    work on another file (the test uses this)
 *
 * `npm run settings:table` is the same thing. PROFILE_TABLE is TypeScript, so it is bundled in
 * memory with esbuild (already a devDependency) and imported from the result; nothing is written
 * to disk for that. Paths come from this file's own location, not from the current directory.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const args = process.argv.slice(2);
const check = args.includes('--check');
const docsFlag = args.indexOf('--docs');
const docsPath = docsFlag >= 0 && args[docsFlag + 1] ? resolve(args[docsFlag + 1]) : join(root, 'docs', 'SETTINGS.md');

/** The two settings that choose profiles. They are not profiled themselves. */
const PROFILE_SETTINGS = ['codeVerdict.profile', 'codeVerdict.repositories'];

/** Plain names and how to show each profiled value. A new row in PROFILE_TABLE must be added here, or the script stops. */
const ROWS = {
  maxElapsedSecondsPerAttempt: { name: 'Time limit for one attempt', show: (v) => `${String(v / 60)} minutes` },
  maxModelTurnsPerAttempt: { name: 'Back-and-forth turns with the model', show: (v) => String(v) },
  maxToolRequestsPerAttempt: { name: 'Tool calls (reads, diffs, searches)', show: (v) => String(v) },
  maxEvidenceMegabytesPerAttempt: { name: 'Cited evidence held at once', show: (v) => `${String(v)} MB` },
  maxActivityEventsPerAttempt: { name: 'Activity log entries kept', show: (v) => String(v) },
  requireInspectionMinRisk: {
    name: 'Files that must be read before a review can finish',
    show: (v) => ({ high: 'high-risk only', medium: 'medium and high risk', low: 'every file' })[v],
  },
  scopeInvestigationToChangedFiles: { name: 'Reading limited to the changed files', show: (v) => (v ? 'yes' : 'no') },
};

async function loadProfileTable() {
  const bundled = await build({
    entryPoints: [join(root, 'src', 'domain', 'settingsProfiles.ts')],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    logLevel: 'silent',
  });
  const code = bundled.outputFiles[0].text;
  const module = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
  return module.PROFILE_TABLE;
}

function profileTable(table) {
  const lines = ['| What it sets | Setting | Quick | Standard | Thorough |', '| --- | --- | --- | --- | --- |'];
  for (const row of table) {
    const plain = ROWS[row.settingKey];
    if (!plain) throw new Error(`scripts/settings-table.mjs has no plain name for profiled setting "${row.settingKey}"; add it to ROWS.`);
    lines.push(
      `| ${plain.name} | \`harness.${row.settingKey}\` | ${plain.show(row.quick)} | ${plain.show(row.standard)} | ${plain.show(row.thorough)} |`,
    );
  }
  return lines.join('\n');
}

function bucketList(table) {
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const keys = Object.keys(manifest.contributes.configuration.properties).filter((key) => key.startsWith('codeVerdict.'));
  const profiled = table.map((row) => `codeVerdict.harness.${row.settingKey}`);
  for (const key of [...profiled, ...PROFILE_SETTINGS]) {
    if (!keys.includes(key)) throw new Error(`package.json declares no "${key}".`);
  }
  const rest = keys.filter((key) => !profiled.includes(key) && !PROFILE_SETTINGS.includes(key));
  const group = (title, list) => [`**${title} (${String(list.length)})**`, '', ...list.map((key) => `- \`${key}\``), ''];
  return [
    `${String(keys.length)} settings, each in exactly one group.`,
    '',
    ...group('Profiled', profiled),
    ...group('Profile settings', PROFILE_SETTINGS),
    ...group('Not profiled', rest),
  ]
    .join('\n')
    .trimEnd();
}

const REGIONS = [
  { id: 'profiles', label: 'profile table' },
  { id: 'buckets', label: 'bucket list' },
];

function markers(id) {
  return { begin: `<!-- settings-table:${id}:begin -->`, end: `<!-- settings-table:${id}:end -->` };
}

/** The text between a region's markers, or `undefined` if either marker is missing. */
function bounds(text, id) {
  const { begin, end } = markers(id);
  const from = text.indexOf(begin);
  const to = text.indexOf(end);
  if (from < 0 || to < from) return undefined;
  return { start: from + begin.length, stop: to };
}

const table = await loadProfileTable();
const generated = { profiles: profileTable(table), buckets: bucketList(table) };

const original = readFileSync(docsPath, 'utf8');
let updated = original;
const differing = [];
for (const { id, label } of REGIONS) {
  const at = bounds(updated, id);
  if (!at) {
    console.error(`settings-table: ${docsPath} has no ${markers(id).begin} ... ${markers(id).end} pair.`);
    process.exit(2);
  }
  const wanted = `\n${generated[id]}\n`;
  if (updated.slice(at.start, at.stop) !== wanted) {
    differing.push(label);
    updated = `${updated.slice(0, at.start)}${wanted}${updated.slice(at.stop)}`;
  }
}

if (check) {
  if (differing.length > 0) {
    console.error(`settings-table: the ${differing.join(' and ')} in docs/SETTINGS.md differ from the code. Run: npm run settings:table`);
    process.exit(1);
  }
  console.log('settings-table: docs/SETTINGS.md is up to date.');
} else if (differing.length > 0) {
  writeFileSync(docsPath, updated);
  console.log(`settings-table: rewrote the ${differing.join(' and ')}.`);
} else {
  console.log('settings-table: nothing to change.');
}
