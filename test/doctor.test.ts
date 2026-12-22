import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { analyzeDependencies, isVulnerable } from '../src/doctor/deps.js';
import { engineFit, findNodeTargets } from '../src/doctor/engines.js';
import { scanSource } from '../src/doctor/source.js';
import { buildReport, exitCode, type Report } from '../src/doctor/verdict.js';

const fixture = (name: string) => join(__dirname, '..', 'fixtures', name);

async function doctor(dir: string): Promise<Report> {
  const deps = await analyzeDependencies(dir);
  const [src, targets] = await Promise.all([scanSource(dir), findNodeTargets(dir, deps.manifest.engines)]);
  return buildReport(deps, src, targets);
}

describe('advisory range', () => {
  it.each([
    ['3.3.2', false],
    ['3.3.3', true],
    ['6.20.0', true],
    ['6.22.0', true],
    ['7.7.0', true],
    ['7.8.0', false],
    ['7.10.1', false],
    ['8.0.0', false],
  ])('mongodb %s vulnerable=%s', (v, expected) => {
    expect(isVulnerable(v)).toBe(expected);
  });
});

describe('fixtures (real lockfiles)', () => {
  it('npm + mongoose 8 + srv in .env.example: vulnerable, srv-in-use, three routes', async () => {
    const r = await doctor(fixture('npm-mongoose8-srv'));
    expect(r.status).toBe('vulnerable');
    expect(r.exposure).toBe('srv-in-use');
    expect(r.deps.drivers.map((d) => d.version)).toEqual(['6.20.0']);
    expect(r.deps.drivers[0]!.chains).toEqual([['mongoose@8.24.15', 'mongodb@6.20.0']]);
    expect(r.routes.map((x) => x.id)).toEqual(['mongoose-9-upgrade', 'override', 'host-list']);
    expect(r.hazards.map((h) => h.rule).sort()).toEqual(['isvalidobjectid-number', 'objectid-from-number']);
    expect(exitCode(r, false)).toBe(1);
  });

  it('never stores connection string values', async () => {
    const r = await doctor(fixture('npm-mongoose8-srv'));
    expect(JSON.stringify(r)).not.toMatch(/cluster0|password/);
  });

  it('pnpm + mongoose 9.5.0: still vulnerable, cheap in-major bump offered first', async () => {
    const r = await doctor(fixture('pnpm-mongoose9-old'));
    expect(r.status).toBe('vulnerable');
    expect(r.exposure).toBe('srv-possible');
    expect(r.deps.drivers[0]!.version).toBe('7.1.1');
    expect(r.routes[0]!.id).toBe('mongoose-9-bump');
    expect(r.routes.some((x) => x.id === 'override')).toBe(false);
  });

  it('yarn v1 + direct driver 6 + plain mongodb:// only: vulnerable but exit 0 unless --strict', async () => {
    const r = await doctor(fixture('yarn-direct-driver6'));
    expect(r.status).toBe('vulnerable');
    expect(r.exposure).toBe('plain-only');
    expect(r.routes.map((x) => x.id)).toEqual(['driver-bump']);
    expect(exitCode(r, false)).toBe(0);
    expect(exitCode(r, true)).toBe(1);
  });

  it.each(['npm', 'pnpm', 'yarn'])('%s override snippet output resolves to a fixed driver with one bson 7', async (pm) => {
    const r = await doctor(fixture(`${pm}-mongoose8-override`));
    expect(r.status).toBe('fixed');
    expect(r.warnings).toEqual([]);
    expect(r.deps.mongoose).toEqual([{ version: '8.24.15', pinned: true, driver: '7.10.1', bson: '7.4.0' }]);
    expect(exitCode(r, true)).toBe(0);
  });

  it('half override (mongodb only) is flagged even though the CVE is fixed', async () => {
    const r = await doctor(fixture('npm-mongoose8-half-override'));
    expect(r.status).toBe('fixed');
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatch(/bson@6\.10\.4/);
    expect(exitCode(r, false)).toBe(1);
  });

  it('no lockfile: judges the package.json range', async () => {
    const r = await doctor(fixture('nolock-driver7'));
    expect(r.status).toBe('fixed');
    expect(r.deps.drivers[0]!.pinned).toBe(false);
  });
});

describe('source scan', () => {
  const dirs: string[] = [];
  afterAll(async () => {
    await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
  });
  async function project(files: Record<string, string>): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'msd-'));
    dirs.push(dir);
    for (const [name, text] of Object.entries(files)) {
      await mkdir(join(dir, name, '..'), { recursive: true });
      await writeFile(join(dir, name), text);
    }
    return dir;
  }

  it('reads env var names in all common forms and maps their scheme from env files', async () => {
    const dir = await project({
      'a.js': "connect(process.env.MONGO_URL)\nconnect(process.env['DB_URI'])\nconst x = process.env.PORT",
      'b.ts': 'connect(import.meta.env.VITE_MONGODB_URI)',
      '.env.production': 'MONGO_URL="mongodb://h1:27017"\n',
      'docker-compose.yml': 'services:\n  api:\n    environment:\n      DB_URI: mongodb+srv://x.example.net/db\n',
    });
    const s = await scanSource(dir);
    expect(s.envRefs.map((r) => r.name).sort()).toEqual(['DB_URI', 'MONGO_URL', 'VITE_MONGODB_URI']);
    expect(Object.fromEntries([...s.envSchemes].map(([k, v]) => [k, [...v]]))).toEqual({ DB_URI: ['srv'], MONGO_URL: ['plain'] });
  });

  it('skips node_modules and build output', async () => {
    const dir = await project({ 'node_modules/x/i.js': "'mongodb+srv://a'", 'dist/i.js': "'mongodb+srv://a'", 'src/i.js': "'mongodb://a'" });
    const s = await scanSource(dir);
    expect(s.literals).toEqual([{ file: join('src', 'i.js'), line: 1, scheme: 'plain' }]);
  });

  it('flags bson-7 hazards only for numeric ObjectId input', async () => {
    const dir = await project({
      'h.js': [
        'new ObjectId(111)',
        'new mongoose.Types.ObjectId(Date.now())',
        "new ObjectId('64b0c0ffee0000000000abcd')",
        'new ObjectId()',
        'isValidObjectId(6)',
        'isValidObjectId(id)',
        "import { ObjectId } from 'bson'",
      ].join('\n'),
    });
    const s = await scanSource(dir);
    expect(s.hazards.map((h) => `${h.line}:${h.rule}`)).toEqual(['1:objectid-from-number', '2:objectid-from-number', '5:isvalidobjectid-number', '7:direct-bson-import']);
  });
});

describe('watch hydrate hazard', () => {
  it('flags hydrate: true only in files that call .watch(', async () => {
    const { mkdtemp: mk, writeFile: wf } = await import('node:fs/promises');
    const dir = await mk(join(tmpdir(), 'msd-'));
    await wf(join(dir, 'a.js'), "const cs = Model.watch([], {\n  fullDocument: 'updateLookup',\n  hydrate: true\n});");
    await wf(join(dir, 'b.js'), 'const opts = { hydrate: true };');
    const s = await scanSource(dir);
    await rm(dir, { recursive: true, force: true });
    expect(s.hazards.map((h) => `${h.file}:${h.line}:${h.rule}`)).toEqual(['a.js:3:watch-hydrate']);
  });
});

describe('node engine fit', () => {
  it.each([
    ['>=18', '>=20.19.0', 'check'],
    ['>=20.19', '>=20.19.0', 'ok'],
    ['18', '>=20.19.0', 'too-old'],
    ['20', '>=20.19.0', 'check'],
    ['22', '>=20.19.0', 'ok'],
    ['20-alpine', '>=22.24.0', 'too-old'],
    ['22.11.0', '>=22.24.0', 'too-old'],
    ['22.24.0', '>=22.24.0', 'ok'],
    ['24-slim', '>=22.24.0', 'ok'],
    ['lts', '>=22.24.0', 'check'],
    ['^16 || ^18', '>=20.19.0', 'too-old'],
  ])('%s vs %s -> %s', (spec, required, fit) => {
    expect(engineFit(spec, required)).toBe(fit);
  });

  it('reads engines, .nvmrc and the Dockerfile base image', async () => {
    const t = await findNodeTargets(fixture('npm-mongoose8-srv'), { node: '>=18' });
    expect(t).toEqual([
      { source: 'package.json engines.node', spec: '>=18' },
      { source: '.nvmrc', spec: '20' },
    ]);
  });
});
