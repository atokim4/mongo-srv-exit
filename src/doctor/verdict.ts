import semver from 'semver';
import { ADVISORY, DRIVER_NODE_ENGINES, MONGOOSE_FIRST_FIXED, TESTED_OVERRIDE } from './advisory.js';
import type { DependencyFindings, PackageManager } from './deps.js';
import { engineFit, type EngineFit, type NodeTarget } from './engines.js';
import type { Hazard, Scheme, SourceFindings } from './source.js';

export type Status = 'no-driver' | 'fixed' | 'vulnerable';
/** How the app connects: srv-in-use (seen), srv-possible (URI from env with unknown scheme, or nothing found), plain-only. */
export type Exposure = 'srv-in-use' | 'srv-possible' | 'plain-only' | 'n/a';

export interface Route {
  id: 'mongoose-9-bump' | 'mongoose-9-upgrade' | 'override' | 'driver-bump' | 'host-list';
  title: string;
  effort: 'minutes' | 'hours' | 'days';
  steps: string[];
  caveats: string[];
}

export interface Report {
  advisory: typeof ADVISORY;
  status: Status;
  exposure: Exposure;
  evidence: string[];
  deps: Omit<DependencyFindings, 'manifest'>;
  nodeTargets: (NodeTarget & { driver7: EngineFit; driver8: EngineFit })[];
  hazards: Hazard[];
  /** Problems that are not this CVE but will break the app (e.g. a half-applied override). */
  warnings: string[];
  routes: Route[];
}

const HAZARD_TEXT: Record<Hazard['rule'], string> = {
  'objectid-from-number': 'new ObjectId(<number>) throws on bson 7',
  'isvalidobjectid-number': 'isValidObjectId(<number>) turns false on bson 7',
  'watch-hydrate': 'watch(..., { hydrate: true }) is rejected by the server on driver 7 ("$changeStream.hydrate is an unknown field")',
  'direct-bson-import': 'imports bson directly: keep it on the same 7.x as the override',
};

const major = (v: string) => semver.coerce(v)?.major ?? NaN;

function exposureOf(src: SourceFindings): { exposure: Exposure; evidence: string[] } {
  const evidence: string[] = [];
  const srv = src.literals.filter((l) => l.scheme === 'srv');
  for (const l of srv.slice(0, 5)) evidence.push(`mongodb+srv:// at ${l.file}:${l.line}${l.envVar ? ` (${l.envVar})` : ''}`);
  if (srv.length) return { exposure: 'srv-in-use', evidence };

  const unknownVars = [...new Set(src.envRefs.map((r) => r.name))].filter((n) => !src.envSchemes.has(n));
  for (const n of unknownVars.slice(0, 5)) {
    const ref = src.envRefs.find((r) => r.name === n)!;
    evidence.push(`URI from env ${n} (${ref.file}:${ref.line}), scheme not visible in repo files`);
  }
  if (unknownVars.length) return { exposure: 'srv-possible', evidence };

  const plain = src.literals.filter((l) => l.scheme === 'plain');
  if (plain.length) {
    for (const l of plain.slice(0, 3)) evidence.push(`mongodb:// at ${l.file}:${l.line}${l.envVar ? ` (${l.envVar})` : ''}`);
    return { exposure: 'plain-only', evidence };
  }
  evidence.push('no connection string or URI env variable found in scanned files');
  return { exposure: 'srv-possible', evidence };
}

export function overrideSnippet(manager: PackageManager | null): string {
  const { mongodb, bson } = TESTED_OVERRIDE;
  switch (manager) {
    case 'pnpm':
      return JSON.stringify({ pnpm: { overrides: { 'mongoose>mongodb': mongodb, 'mongoose>bson': bson } } }, null, 2);
    case 'yarn':
      return JSON.stringify({ resolutions: { 'mongoose/mongodb': mongodb, 'mongoose/bson': bson } }, null, 2);
    default:
      return JSON.stringify({ overrides: { mongoose: { mongodb, bson } } }, null, 2);
  }
}

function routesFor(deps: DependencyFindings, hazards: Hazard[], exposure: Exposure): Route[] {
  const routes: Route[] = [];
  const vulnerableDrivers = deps.drivers.filter((d) => d.vulnerable);
  const viaMongoose = vulnerableDrivers.some((d) => d.chains.some((c) => c[0]?.startsWith('mongoose@')));
  const mongooseMajors = [...new Set(deps.mongoose.map((m) => major(m.version)))];
  const install = deps.manager === 'pnpm' ? 'pnpm install' : deps.manager === 'yarn' ? 'yarn install' : 'npm install';

  if (mongooseMajors.includes(9)) {
    routes.push({
      id: 'mongoose-9-bump',
      title: `Bump mongoose within 9.x to >=${MONGOOSE_FIRST_FIXED}`,
      effort: 'minutes',
      steps: [`set "mongoose": "^9.13.6" (9.12.0 is the first 9.x whose driver range is ~7.8)`, install, 'run your tests'],
      caveats: ['9.0.0-9.11.x depend on mongodb ~7.0 to ~7.7, all inside the advisory range'],
    });
  }
  if (mongooseMajors.some((m) => m < 9) || (viaMongoose && !mongooseMajors.includes(9))) {
    routes.push({
      id: 'mongoose-9-upgrade',
      title: 'Upgrade mongoose to 9.13.x (long-term fix)',
      effort: 'days',
      steps: [
        'Node.js >=20.19 is required by mongoose 9 and driver 7',
        'run mongoose9-codemod (this repo): rewrites pre-hook next(), update pipelines, skipOriginalStackTraces, FilterQuery; lists the rest as file:line',
        'work through the rest of https://mongoosejs.com/docs/migrating_to_9.html (UUID, custom-method hooks, TypeScript types)',
        `set "mongoose": "^9.13.6", ${install}, run the full test suite`,
      ],
      caveats: mongooseMajors.some((m) => m < 8) ? ['from mongoose <8 you also cross the 7->8 and older migration guides'] : [],
    });
  }
  if (mongooseMajors.includes(8)) {
    const hazardCaveats = hazards
      .filter((h) => h.rule !== 'direct-bson-import')
      .map((h) => `${h.file}:${h.line} ${HAZARD_TEXT[h.rule]}`);
    const bsonImports = hazards.filter((h) => h.rule === 'direct-bson-import');
    routes.push({
      id: 'override',
      title: `Stay on mongoose 8, override mongodb ${TESTED_OVERRIDE.mongodb} + bson ${TESTED_OVERRIDE.bson}`,
      effort: 'hours',
      steps: [`add to package.json:\n${overrideSnippet(deps.manager)}`, `${install}, then check the tree shows one bson 7.x under mongoose`, 'run your tests'],
      caveats: [
        'overriding mongodb alone breaks mongoose 8: its bson 6 ObjectIds are rejected by driver 7 ("Unsupported BSON version")',
        'measured with mongoose 8.24.15\'s own suite: 4 of 4,185 tests fail on a single node, 6 on a replica set (stock: 0); the causes are listed below when your code hits them',
        ...(deps.directDriver ? ['you also list mongodb in package.json: raise that range to the same 7.x or npm refuses the override'] : []),
        ...hazardCaveats,
        ...bsonImports.map((h) => `${h.file}:${h.line} ${HAZARD_TEXT[h.rule]}`),
      ],
    });
  }
  if (vulnerableDrivers.length && !viaMongoose) {
    routes.push({
      id: 'driver-bump',
      title: 'Upgrade the mongodb driver (or the package that pins it) to >=7.8.0',
      effort: 'hours',
      steps: vulnerableDrivers.flatMap((d) => d.chains.map((c) => `mongodb@${d.version} via ${c.join(' > ')}`)),
      caveats: ['driver 6->7 has breaking changes; see the driver upgrade notes'],
    });
  }
  if (exposure !== 'plain-only') {
    routes.push({
      id: 'host-list',
      title: 'Same-day workaround: replace mongodb+srv:// with a mongodb:// host list',
      effort: 'minutes',
      steps: [
        'list the real hosts (Atlas UI "Connect > Drivers > older driver" string, or the SRV + TXT records)',
        'mongodb://h1:27017,h2:27017,h3:27017/<db>?tls=true&replicaSet=<name>&authSource=admin',
        'redeploy with the new env value',
      ],
      caveats: ['no SRV lookups at all, so the advisory does not apply', 'you must update the list yourself if the cluster topology changes'],
    });
  }
  return routes;
}

/** mongoose 8 on driver 7 but still on its own bson 6: every insert throws BSONVersionError (measured). */
function overrideWarnings(deps: DependencyFindings): string[] {
  const out: string[] = [];
  for (const m of deps.mongoose) {
    if (major(m.version) !== 8 || !m.driver || !m.bson) continue;
    if (major(m.driver) >= 7 && major(m.bson) < 7) {
      out.push(
        `mongoose@${m.version} runs driver mongodb@${m.driver} with bson@${m.bson}: inserts fail with "Unsupported BSON version". Override bson to ${TESTED_OVERRIDE.bson} as well.`,
      );
    }
  }
  return out;
}

export function buildReport(deps: DependencyFindings, src: SourceFindings, nodeTargets: NodeTarget[]): Report {
  const { manifest: _manifest, ...depsOut } = deps;
  const status: Status = deps.drivers.length === 0 ? 'no-driver' : deps.drivers.some((d) => d.vulnerable) ? 'vulnerable' : 'fixed';
  const { exposure, evidence } = status === 'vulnerable' ? exposureOf(src) : { exposure: 'n/a' as const, evidence: [] };
  return {
    advisory: ADVISORY,
    status,
    exposure,
    evidence,
    deps: depsOut,
    nodeTargets: nodeTargets.map((t) => ({ ...t, driver7: engineFit(t.spec, DRIVER_NODE_ENGINES['7']!), driver8: engineFit(t.spec, DRIVER_NODE_ENGINES['8']!) })),
    hazards: src.hazards,
    warnings: overrideWarnings(deps),
    routes: status === 'vulnerable' ? routesFor(deps, src.hazards, exposure) : [],
  };
}

export function exitCode(report: Report, strict: boolean): number {
  if (report.warnings.length) return 1;
  if (report.status !== 'vulnerable') return 0;
  if (report.exposure === 'plain-only' && !strict) return 0;
  return 1;
}

export type { Scheme };
