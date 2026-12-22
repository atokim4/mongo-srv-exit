#!/usr/bin/env node
// For every mongoose version downloaded last week: which mongodb would a fresh install resolve to today,
// and is that inside the advisory range (>=3.3.3 <7.8.0)? Inputs are raw registry/download JSON files.
// Usage: download-census.mjs <mongoose-downloads.json> <mongoose-registry.json> <mongodb-registry.json>
import { readFileSync } from 'node:fs';
import semver from 'semver';

const [dlPath, mongoosePath, mongodbPath] = process.argv.slice(2);
const downloads = JSON.parse(readFileSync(dlPath, 'utf8')).downloads;
const mongoose = JSON.parse(readFileSync(mongoosePath, 'utf8'));
const mongodb = JSON.parse(readFileSync(mongodbPath, 'utf8'));
const driverVersions = Object.keys(mongodb.versions).filter((v) => semver.valid(v) && !semver.prerelease(v));

const VULNERABLE = '>=3.3.3 <7.8.0';
const total = Object.values(downloads).reduce((a, b) => a + b, 0);
const buckets = { vulnerable: 0, fixed: 0, below_range: 0, no_driver: 0 };
const byMajor = {};
const resolvedCounts = {};
for (const [v, n] of Object.entries(downloads)) {
  const range = mongoose.versions[v]?.dependencies?.mongodb;
  let bucket = 'no_driver';
  if (range) {
    const resolved = semver.maxSatisfying(driverVersions, range);
    if (resolved) {
      bucket = semver.satisfies(resolved, VULNERABLE) ? 'vulnerable' : semver.lt(resolved, '3.3.3') ? 'below_range' : 'fixed';
      resolvedCounts[resolved] = (resolvedCounts[resolved] ?? 0) + n;
    }
  }
  buckets[bucket] += n;
  const major = semver.valid(v) ? semver.major(v) : v.split('.')[0];
  byMajor[major] ??= { vulnerable: 0, fixed: 0, below_range: 0, no_driver: 0 };
  byMajor[major][bucket] += n;
}
const pct = (n) => ((100 * n) / total).toFixed(1) + '%';
const top = Object.entries(resolvedCounts).sort((a, b) => b[1] - a[1]).slice(0, 8);
console.log(JSON.stringify({ total, buckets, share: Object.fromEntries(Object.entries(buckets).map(([k, n]) => [k, pct(n)])), byMajor, topResolvedDrivers: top }, null, 2));
