/**
 * Static corpus run of mongoose9-codemod over public Mongoose 8 apps (pinned repo@sha, fetched as tarballs).
 * Nothing from the corpus is executed: files are only parsed. Per repo: fixes/manual findings by rule, whether every
 * rewritten file still parses, and whether a second run changes anything (idempotency). Diffs go to <out>/diffs.
 *
 *   npx tsx scripts/codemod-corpus.ts <corpusDir>    (corpusDir has pins.txt and src/<owner>__<repo>/)
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { ts } from 'ts-morph';
import { lineDiff } from '../src/codemod/diff.js';
import { runCodemod, transformText } from '../src/codemod/run.js';

const corpus = process.argv[2];
if (!corpus) throw new Error('usage: codemod-corpus.ts <corpusDir>');

const kindFor = (f: string) =>
  ({ '.ts': ts.ScriptKind.TS, '.tsx': ts.ScriptKind.TSX, '.jsx': ts.ScriptKind.JSX }[extname(f)] ?? ts.ScriptKind.JS);
const parseErrors = (name: string, text: string) => {
  const sf = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, kindFor(name));
  return ((sf as unknown as { parseDiagnostics: ts.Diagnostic[] }).parseDiagnostics ?? []).length;
};

const pins = (await readFile(join(corpus, 'pins.txt'), 'utf8')).trim().split('\n').map((l) => l.split(' ') as [string, string]);
const rows = [];
await mkdir(join(corpus, 'diffs'), { recursive: true });
for (const [repo, sha] of pins) {
  const dir = join(corpus, 'src', repo.replace('/', '__'));
  const res = await runCodemod({ dir, write: false });
  const count = (kind: string) => {
    const by: Record<string, number> = {};
    for (const f of res.findings) if (f.kind === kind) by[f.rule] = (by[f.rule] ?? 0) + 1;
    return by;
  };
  let newParseErrors = 0;
  let notIdempotent = 0;
  const diffs: string[] = [];
  for (const c of res.changes) {
    newParseErrors += Math.max(0, parseErrors(c.file, c.after) - parseErrors(c.file, c.before));
    if (transformText(c.after, { fileName: c.file }).after !== c.after) notIdempotent++;
    diffs.push(`--- ${repo}@${sha.slice(0, 12)} ${c.file}\n${lineDiff(c.before, c.after, 4).join('\n')}`);
  }
  if (diffs.length) await writeFile(join(corpus, 'diffs', `${repo.replace('/', '__')}.diff`), diffs.join('\n\n') + '\n');
  rows.push({
    repo,
    sha,
    files: res.filesScanned,
    changedFiles: res.changes.length,
    fixed: count('fixed'),
    manual: count('manual'),
    newParseErrors,
    notIdempotent,
  });
  console.error(`${repo}: ${res.filesScanned} files, ${res.changes.length} changed`);
}
const total = (key: 'fixed' | 'manual') => {
  const by: Record<string, number> = {};
  for (const r of rows) for (const [k, v] of Object.entries(r[key])) by[k] = (by[k] ?? 0) + v;
  return by;
};
const summary = {
  generated: new Date().toISOString(),
  repos: rows.length,
  reposWithChanges: rows.filter((r) => r.changedFiles > 0).length,
  reposWithPreNextFix: rows.filter((r) => (r.fixed['pre-next'] ?? 0) > 0).length,
  reposWithPreNextManual: rows.filter((r) => (r.manual['pre-next'] ?? 0) > 0).length,
  fixed: total('fixed'),
  manual: total('manual'),
  newParseErrors: rows.reduce((a, r) => a + r.newParseErrors, 0),
  notIdempotent: rows.reduce((a, r) => a + r.notIdempotent, 0),
  rows,
};
console.log(JSON.stringify(summary, null, 2));
