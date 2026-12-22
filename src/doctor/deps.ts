import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import semver from 'semver';
import { ADVISORY } from './advisory.js';
import { packageKey, parsePackageLock, parsePnpmLock, parseYarnLock, type DepGraph, type PackageRef } from './lockfiles.js';

export type PackageManager = 'npm' | 'pnpm' | 'yarn';

export interface Manifest {
  name?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  engines?: Record<string, string>;
  overrides?: Record<string, unknown>;
  resolutions?: Record<string, unknown>;
  pnpm?: { overrides?: Record<string, unknown> };
  packageManager?: string;
}

export interface DriverInstance {
  version: string;
  /** Exact version from a lockfile, or false when only a package.json range was available. */
  pinned: boolean;
  vulnerable: boolean;
  /** Shortest dependency chains from the project to this copy, e.g. ["mongoose@8.24.15", "mongodb@6.20.0"]. */
  chains: string[][];
}

export interface DependencyFindings {
  manager: PackageManager | null;
  lockfile: string | null;
  manifest: Manifest;
  drivers: DriverInstance[];
  /** Each mongoose copy with the mongodb/bson versions it actually resolves to (lockfile only). */
  mongoose: { version: string; pinned: boolean; driver?: string; bson?: string }[];
  /** Versions of `bson` in the tree (overrides must keep mongoose and the driver on one major). */
  bson: string[];
  /** True when the project lists `mongodb` itself in package.json. */
  directDriver: boolean;
}

const LOCKFILES: [string, PackageManager][] = [
  ['package-lock.json', 'npm'],
  ['npm-shrinkwrap.json', 'npm'],
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
];

export async function readManifest(dir: string): Promise<Manifest> {
  const path = join(dir, 'package.json');
  if (!existsSync(path)) throw new Error(`no package.json in ${dir}`);
  return JSON.parse(await readFile(path, 'utf8')) as Manifest;
}

function directRanges(m: Manifest): Map<string, string> {
  return new Map(Object.entries({ ...m.optionalDependencies, ...m.devDependencies, ...m.dependencies }));
}

/** Parses the first lockfile found; null when the project has none. */
export async function loadGraph(dir: string, manifest: Manifest): Promise<{ graph: DepGraph; manager: PackageManager; lockfile: string } | null> {
  for (const [file, manager] of LOCKFILES) {
    const path = join(dir, file);
    if (!existsSync(path)) continue;
    const text = await readFile(path, 'utf8');
    const ranges = directRanges(manifest);
    const graph =
      manager === 'npm' ? parsePackageLock(file, text, new Set(ranges.keys())) : manager === 'pnpm' ? parsePnpmLock(file, text) : parseYarnLock(file, text, ranges);
    return { graph, manager, lockfile: file };
  }
  return null;
}

/** Breadth-first shortest chains from any direct dependency to `target` (at most `limit`). */
export function chainsTo(graph: DepGraph, target: string, limit = 3): string[][] {
  const children = new Map<string, string[]>();
  for (const [p, c] of graph.edges) {
    const list = children.get(p);
    if (list) list.push(c);
    else children.set(p, [c]);
  }
  const label = (key: string) => {
    const ref = graph.packages.get(key);
    return ref ? `${ref.name}@${ref.version}` : key;
  };
  const found: string[][] = [];
  const queue: string[][] = [...graph.direct].map((d) => [d]);
  const seen = new Set<string>();
  while (queue.length && found.length < limit) {
    const path = queue.shift()!;
    const last = path[path.length - 1]!;
    if (last === target) {
      found.push(path.map(label));
      continue;
    }
    // A node already expanded on an equal-or-shorter path adds nothing new.
    if (seen.has(last)) continue;
    seen.add(last);
    for (const c of children.get(last) ?? []) if (!path.includes(c)) queue.push([...path, c]);
  }
  return found;
}

export function isVulnerable(version: string): boolean {
  const v = semver.valid(version) ?? semver.minVersion(version)?.version;
  return v ? semver.satisfies(v, ADVISORY.vulnerable) : false;
}

/** Without a lockfile, a range is "vulnerable" if any version it allows is in the advisory range. */
function rangeCanBeVulnerable(range: string): boolean {
  try {
    return semver.intersects(range, ADVISORY.vulnerable);
  } catch {
    return false;
  }
}

export async function analyzeDependencies(dir: string): Promise<DependencyFindings> {
  const manifest = await readManifest(dir);
  const ranges = directRanges(manifest);
  const loaded = await loadGraph(dir, manifest);

  if (!loaded) {
    const drivers: DriverInstance[] = [];
    const driverRange = ranges.get('mongodb');
    if (driverRange) drivers.push({ version: driverRange, pinned: false, vulnerable: rangeCanBeVulnerable(driverRange), chains: [[`mongodb@${driverRange}`]] });
    const mongooseRange = ranges.get('mongoose');
    return {
      manager: null,
      lockfile: null,
      manifest,
      drivers,
      mongoose: mongooseRange ? [{ version: mongooseRange, pinned: false }] : [],
      bson: [],
      directDriver: ranges.has('mongodb'),
    };
  }

  const { graph, manager, lockfile } = loaded;
  const byName = (name: string): PackageRef[] => [...graph.packages.values()].filter((p) => p.name === name);
  const drivers = byName('mongodb')
    .sort((a, b) => semver.compare(semver.coerce(a.version) ?? '0.0.0', semver.coerce(b.version) ?? '0.0.0'))
    .map((ref) => ({
      version: ref.version,
      pinned: ref.pinned,
      vulnerable: isVulnerable(ref.version),
      chains: chainsTo(graph, packageKey(ref)),
    }));
  return {
    manager,
    lockfile,
    manifest,
    drivers,
    mongoose: byName('mongoose').map((r) => {
      const key = packageKey(r);
      const childNamed = (name: string) =>
        graph.edges.filter(([p]) => p === key).map(([, c]) => graph.packages.get(c)).find((c) => c?.name === name)?.version;
      return { version: r.version, pinned: r.pinned, driver: childNamed('mongodb'), bson: childNamed('bson') };
    }),
    bson: [...new Set(byName('bson').map((r) => r.version))],
    directDriver: ranges.has('mongodb'),
  };
}
