#!/usr/bin/env node
import { resolve } from 'node:path';
import { lineDiff } from './diff.js';
import { RULES } from './rules/index.js';
import { runCodemod } from './run.js';

const HELP = `mongoose9-codemod [dir] [--write] [--json] [--rules id,id] [--all]

Rewrites the Mongoose 8 -> 9 breaking changes that are mechanically certain and lists the rest as file:line.
Dry run by default (prints a diff); --write saves files. Running it twice changes nothing the second time.

Rules (* = on by default):
${RULES.map((r) => `  ${r.defaultOn ? '*' : ' '} ${r.id.padEnd(28)} ${r.summary}`).join('\n')}

  --rules a,b   run only these rules      --all   every rule, opt-in ones included
Exit codes: 0 nothing left for a human, 1 manual findings remain, 2 usage/read error`;

export async function run(argv: string[]): Promise<number> {
  if (argv.includes('-h') || argv.includes('--help')) {
    console.log(HELP);
    return 0;
  }
  const flags = new Set(['--write', '--json', '--all', '--rules']);
  const bad = argv.find((a) => a.startsWith('-') && !flags.has(a));
  if (bad) {
    console.error(`unknown option ${bad}\n\n${HELP}`);
    return 2;
  }
  const ri = argv.indexOf('--rules');
  const ruleArg = ri >= 0 ? argv[ri + 1] : undefined;
  if (ri >= 0 && (!ruleArg || ruleArg.startsWith('-'))) {
    console.error('--rules needs a comma-separated list');
    return 2;
  }
  const positional = argv.filter((a, k) => !a.startsWith('-') && !(ri >= 0 && k === ri + 1));
  const dir = resolve(positional[0] ?? '.');
  const rules = argv.includes('--all') ? RULES.map((r) => r.id) : ruleArg?.split(',').map((s) => s.trim());
  try {
    const res = await runCodemod({ dir, write: argv.includes('--write'), rules });
    const manual = res.findings.filter((f) => f.kind === 'manual');
    if (argv.includes('--json')) {
      console.log(JSON.stringify({ filesScanned: res.filesScanned, changed: res.changes.map((c) => c.file), findings: res.findings }, null, 2));
    } else {
      for (const c of res.changes) {
        console.log(`\n--- ${c.file}`);
        console.log(lineDiff(c.before, c.after).join('\n'));
      }
      const fixed = res.findings.filter((f) => f.kind === 'fixed');
      console.log(`\n${res.filesScanned} files scanned, ${res.changes.length} ${argv.includes('--write') ? 'rewritten' : 'would change (dry run, add --write)'}, ${fixed.length} fixes`);
      if (manual.length) {
        console.log(`\n${manual.length} need a human:`);
        for (const f of manual) console.log(`  ${f.file}${f.line ? `:${f.line}` : ''}  [${f.rule}] ${f.message}`);
      }
    }
    return manual.length ? 1 : 0;
  } catch (err) {
    console.error(`mongoose9-codemod: ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }
}

run(process.argv.slice(2)).then((code) => {
  process.exitCode = code;
});
