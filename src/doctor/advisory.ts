/**
 * Facts the doctor reasons with. Every value here was checked against the npm registry / GitHub advisory
 * on 2026-12-22 and is covered by the measurements in results/.
 */
export const ADVISORY = {
  id: 'GHSA-qmhq-mh7j-xr7c',
  cve: 'CVE-2026-126837',
  url: 'https://github.com/advisories/GHSA-qmhq-mh7j-xr7c',
  /** npm semver range of affected `mongodb` driver versions. */
  vulnerable: '>=3.3.3 <7.8.0',
  firstFixed: '7.8.0',
} as const;

/** First mongoose release whose own `mongodb` range can only resolve to a fixed driver (9.12.0 -> ~7.8). */
export const MONGOOSE_FIRST_FIXED = '9.12.0';

/** Minimum Node.js per driver major, from each release's `engines.node`. */
export const DRIVER_NODE_ENGINES: Record<string, string> = {
  '6': '>=16.20.1',
  '7': '>=20.19.0',
  '8': '>=22.24.0',
};

/**
 * The override pair we measured under mongoose 8.24.15's own suite (results/override-suite.json).
 * mongodb alone is not enough: mongoose 8 builds ObjectIds with its own bson 6, and driver 7 refuses
 * to serialize them ("Unsupported BSON version, bson types must be from bson 7.x.x").
 */
export const TESTED_OVERRIDE = { mongodb: '7.10.1', bson: '7.4.0' } as const;
