import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import semver from 'semver';

export interface NodeTarget {
  source: string;
  spec: string;
}

export type EngineFit = 'ok' | 'too-old' | 'check';

/** Where a project says which Node.js it runs on. Only the first FROM node:* line of a Dockerfile counts. */
export async function findNodeTargets(dir: string, engines?: Record<string, string>): Promise<NodeTarget[]> {
  const targets: NodeTarget[] = [];
  if (engines?.node) targets.push({ source: 'package.json engines.node', spec: engines.node });
  const readIf = async (file: string) => (existsSync(join(dir, file)) ? readFile(join(dir, file), 'utf8') : undefined);
  for (const file of ['.nvmrc', '.node-version']) {
    const text = (await readIf(file))?.trim();
    if (text) targets.push({ source: file, spec: text.replace(/^v/, '') });
  }
  const tools = await readIf('.tool-versions');
  const toolLine = tools?.split(/\r?\n/).find((l) => /^(?:nodejs|node)\s+/.test(l));
  if (toolLine) targets.push({ source: '.tool-versions', spec: toolLine.split(/\s+/)[1] ?? '' });
  const docker = await readIf('Dockerfile');
  const from = docker && /^\s*FROM\s+(?:--platform=\S+\s+)?(?:docker\.io\/)?(?:library\/)?node:([^\s@]+)/im.exec(docker);
  if (from) targets.push({ source: 'Dockerfile FROM', spec: from[1]! });
  return targets.filter((t) => t.spec);
}

/**
 * Does the target satisfy a driver's engines range? A bare major ("20", "lts", "node:22-alpine") floats to the
 * newest release of that line, so it is reported as "check" unless every release of the major is fine/too old.
 */
export function engineFit(spec: string, required: string): EngineFit {
  const tag = spec.replace(/-.*$/, '').replace(/^v/, '');
  if (/^(?:lts|current|latest|lts\/\*|node)$/i.test(tag)) return 'check';
  if (/^\d+$/.test(tag)) {
    const major = `${tag}.x`;
    if (semver.subset(major, required)) return 'ok';
    if (!semver.intersects(major, required)) return 'too-old';
    return 'check';
  }
  if (semver.valid(semver.coerce(tag)) && /^\d+\.\d+(\.\d+)?$/.test(tag)) {
    return semver.satisfies(semver.coerce(tag)!, required) ? 'ok' : 'too-old';
  }
  const range = semver.validRange(spec);
  if (!range) return 'check';
  const min = semver.minVersion(range);
  if (min && semver.satisfies(min, required)) return 'ok';
  return semver.intersects(range, required) ? 'check' : 'too-old';
}
