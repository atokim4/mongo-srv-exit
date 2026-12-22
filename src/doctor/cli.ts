#!/usr/bin/env node
import { resolve } from 'node:path';
import { analyzeDependencies } from './deps.js';
import { findNodeTargets } from './engines.js';
import { renderText } from './render.js';
import { scanSource } from './source.js';
import { buildReport, exitCode } from './verdict.js';

const HELP = `mongo-srv-doctor [dir] [--json] [--strict]

Checks a Node.js project for GHSA-qmhq-mh7j-xr7c (mongodb driver <7.8.0 + mongodb+srv://)
and prints the cheapest safe route. Reads files only; never connects or resolves DNS.

  --json     machine-readable report
  --strict   exit 1 for any vulnerable driver, even when only mongodb:// was found
Exit codes: 0 not affected, 1 affected (or unproven scheme), 2 usage/read error`;

export async function run(argv: string[]): Promise<number> {
  if (argv.includes('-h') || argv.includes('--help')) {
    console.log(HELP);
    return 0;
  }
  const unknown = argv.filter((a) => a.startsWith('-') && !['--json', '--strict'].includes(a));
  if (unknown.length) {
    console.error(`unknown option ${unknown[0]}\n\n${HELP}`);
    return 2;
  }
  const dir = resolve(argv.find((a) => !a.startsWith('-')) ?? '.');
  try {
    const deps = await analyzeDependencies(dir);
    const [src, targets] = await Promise.all([scanSource(dir), findNodeTargets(dir, deps.manifest.engines)]);
    const report = buildReport(deps, src, targets);
    if (argv.includes('--json')) console.log(JSON.stringify(report, null, 2));
    else console.log(renderText(report));
    return exitCode(report, argv.includes('--strict'));
  } catch (err) {
    console.error(`mongo-srv-doctor: ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }
}

run(process.argv.slice(2)).then((code) => {
  process.exitCode = code;
});
