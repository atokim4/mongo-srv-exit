import type { Report } from './verdict.js';

const STATUS_LINE: Record<Report['status'], string> = {
  'no-driver': 'No mongodb driver in this project. Nothing to do.',
  fixed: 'Every mongodb driver copy is >=7.8.0. Not affected.',
  vulnerable: 'A mongodb driver copy is inside the advisory range (>=3.3.3 <7.8.0).',
};

const EXPOSURE_LINE: Record<Report['exposure'], string> = {
  'srv-in-use': 'The app uses mongodb+srv:// so the SRV redirect applies.',
  'srv-possible': 'Could not prove the scheme: the URI comes from the environment. Treat it as mongodb+srv:// until checked.',
  'plain-only': 'Only mongodb:// host lists found. The advisory says these are not affected, but upgrade anyway.',
  'n/a': '',
};

export function renderText(r: Report): string {
  const out: string[] = [];
  out.push(`mongo-srv-doctor  ${r.advisory.id} / ${r.advisory.cve}`);
  out.push('');
  out.push(STATUS_LINE[r.status]);
  if (r.exposure !== 'n/a') out.push(EXPOSURE_LINE[r.exposure]);
  for (const w of r.warnings) out.push(`WARNING: ${w}`);
  for (const e of r.evidence) out.push(`  - ${e}`);

  if (r.deps.drivers.length) {
    out.push('');
    out.push(`Driver copies (${r.deps.lockfile ?? 'package.json ranges, no lockfile'}):`);
    for (const d of r.deps.drivers) {
      out.push(`  ${d.vulnerable ? 'VULNERABLE' : 'ok        '} mongodb@${d.version}${d.pinned ? '' : ' (range)'}`);
      for (const c of d.chains) out.push(`      via ${c.join(' > ')}`);
    }
  }
  if (r.deps.mongoose.length) out.push(`mongoose: ${r.deps.mongoose.map((m) => m.version).join(', ')}${r.deps.bson.length ? `   bson: ${r.deps.bson.join(', ')}` : ''}`);

  if (r.nodeTargets.length) {
    out.push('');
    out.push('Node.js targets (driver 7 needs >=20.19.0, driver 8 needs >=22.24.0):');
    for (const t of r.nodeTargets) out.push(`  ${t.source}: ${t.spec}  driver7=${t.driver7}  driver8=${t.driver8}`);
  }

  r.routes.forEach((route, i) => {
    out.push('');
    out.push(`Route ${i + 1}: ${route.title}  [${route.effort}]`);
    for (const s of route.steps) out.push(...s.split('\n').map((l, j) => (j === 0 ? `  * ${l}` : `    ${l}`)));
    for (const c of route.caveats) out.push(`  ! ${c}`);
  });
  out.push('');
  return out.join('\n');
}
