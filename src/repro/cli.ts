#!/usr/bin/env node
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { startLab } from './lab.js';
import { CASES, DRIVERS, runCase, type CaseResult } from './scenarios.js';

/**
 * Runs every driver x case on localhost only and prints a matrix.
 * Usage: srv-repro [--json results/repro.json]
 */
async function main(): Promise<void> {
  const jsonIdx = process.argv.indexOf('--json');
  const jsonPath = jsonIdx > -1 ? process.argv[jsonIdx + 1] : undefined;

  const lab = await startLab();
  const results: CaseResult[] = [];
  try {
    for (const driver of DRIVERS) {
      for (const c of CASES) {
        const r = await runCase(lab, driver, c);
        results.push(r);
        const label = driver.viaMongoose ? `mongoose 8.24.15 (driver ${driver.version})` : `mongodb ${driver.version}`;
        console.log(`${label.padEnd(36)} ${c.id.padEnd(20)} ${r.outcome.padEnd(11)} rogueConns=${r.rogueConnections} srvQ=${r.srvQueries} ${r.ms}ms  ${r.detail}`);
      }
    }
  } finally {
    await lab.stop();
  }

  if (jsonPath) {
    await mkdir(dirname(jsonPath), { recursive: true });
    const meta = { node: process.version, platform: process.platform, ranAt: new Date().toISOString() };
    await writeFile(jsonPath, JSON.stringify({ meta, results }, null, 2) + '\n');
    console.log(`\nwrote ${jsonPath}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
