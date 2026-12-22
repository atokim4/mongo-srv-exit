import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyEdits, lineMapper, runCodemod, transformText } from '../src/codemod/run.js';

const run = promisify(execFile);
const ROOT = join(__dirname, '..');
const fix = (code: string, rules?: string[], fileName = 'model.js') => transformText(code, { rules, fileName });
const once = (code: string, rules?: string[], fileName?: string) => {
  const a = fix(code, rules, fileName);
  const b = fix(a.after, rules, fileName);
  expect(b.after).toBe(a.after); // idempotent
  expect(b.findings.filter((f) => f.kind === 'fixed')).toEqual([]);
  return a;
};
const M = "const mongoose = require('mongoose');\n";

describe('pre-next', () => {
  const R = ['pre-next'];
  it('hash-on-save: early return next(), catch next(err), trailing next()', () => {
    const { after } = once(
      `${M}s.pre('save', async function (next) {
  if (!this.isModified('password')) return next();
  try {
    this.password = await hash(this.password);
  } catch (err) {
    return next(err);
  }
  next();
});`,
      R,
    );
    expect(after).toBe(`${M}s.pre('save', async function () {
  if (!this.isModified('password')) return;
  try {
    this.password = await hash(this.password);
  } catch (err) {
    if (err) throw err; return;
  }
});`);
  });

  it('if/else branches, new Error, unbraced', () => {
    const { after } = once(`${M}s.pre('validate', function (next) {
  if (bad) next(new Error('x'));
  else next();
});`, R);
    expect(after).toContain("if (bad) throw new Error('x');\n  else return;");
    expect(after).toContain('function ()');
  });

  it('next(x) of unknown value keeps kareem 8 truthiness: if (x) throw x', () => {
    const { after } = once(`${M}s.pre('save', function (next) {
  if (a) return next(this.err);
  next(problem);
});`, R);
    expect(after).toContain('if (a) { if (this.err) throw this.err; return; }');
    expect(after).toContain('  if (problem) throw problem;\n});');
  });

  it('arrow hooks, regex and array hook names, options object, TS this-param', () => {
    expect(once(`${M}s.pre(/^find/, next => { x(); next(); });`, R).after).toContain('s.pre(/^find/, () => { x(); });');
    expect(once(`${M}s.pre(['save', 'validate'], (next) => { next(); });`, R).after).toContain("(['save', 'validate'], () => { });");
    expect(once(`${M}s.pre('deleteOne', { document: true }, function (next) { next(); });`, R).after).toContain('function () { }');
    const ts = once(`import { Schema } from 'mongoose';
s.pre('save', function (this: IUser, next: () => void) { this.a = 1; next(); });`, R, 'm.ts').after;
    expect(ts).toContain('function (this: IUser) { this.a = 1; }');
  });

  it('plugin file without a mongoose import: only schema-named receivers', () => {
    const plugin = `module.exports = function (schema) { schema.pre('save', function (next) { next(); }); };`;
    expect(once(plugin, R).after).toContain("schema.pre('save', function () { })");
    const router = `app.pre('save', function (next) { next(); });`;
    expect(fix(router, R).after).toBe(router);
  });

  it.each([
    ['next in a nested callback', `s.pre('save', function (next) { setTimeout(() => next(), 1); });`, /nested callback/],
    ['code after next()', `s.pre('save', function (next) { next(); this.a = 1; });`, /not the last thing/],
    ['next passed as value', `s.pre('save', function (next) { other(next); });`, /used as a value/],
    ['next passed in an object', `s.pre('save', function (next) { other({ next }); });`, /passed on as/],
    ['next inside a loop', `s.pre('save', function (next) { for (const x of y) { next(); } });`, /not the last thing/],
    ['throw inside try', `s.pre('save', function (next) { try { return next(new Error('x')); } catch (e) { log(e); } });`, /try block/],
    ['two params', `s.pre('save', function (next, opts) { next(); });`, /2 parameters/],
    ['isAsync', `s.pre('save', true, function (next, done) { next(); done(); });`, /isAsync/],
    ['skipMiddlewareFunction', `s.pre('save', function (next) { return next(mongoose.skipMiddlewareFunction(1)); });`, /skipMiddlewareFunction/],
    ['an imported hook function', `const { h } = require('./hooks');\ns.pre('save', h);`, /declared elsewhere/],
    ['a hook function also exported', `function h(next) { next(); }\ns.pre('save', h);\nmodule.exports = { h };`, /exported/],
    ['a hook function passed on in an object', `function h(next) { next(); }\ns.pre('save', h);\nregister({ h });`, /also used at line 4/],
    ['a hook function also called directly', `const h = function (next) { next(); };\ns.pre('save', h);\nh(() => {});`, /also used at line 4/],
  ])('leaves %s alone and reports it', (_n, body, reason) => {
    const code = `${M}${body}`;
    const r = fix(code, R);
    expect(r.after).toBe(code);
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]!.kind).toBe('manual');
    expect(r.findings[0]!.message).toMatch(reason);
  });

  it('named hook functions in the same file, registered once or on several hooks', () => {
    const { after, findings } = once(`${M}function guard(next) {
  if (this.getUpdate().locked) return next(new Error('locked'));
  next();
}
const stamp = (next) => { mark(); next(); };
s.pre('updateOne', guard);
s.pre('findOneAndUpdate', guard);
s.pre('save', stamp);`, R);
    expect(after).toContain(`function guard() {
  if (this.getUpdate().locked) throw new Error('locked');
}`);
    expect(after).toContain('const stamp = () => { mark(); };');
    expect(findings.filter((f) => f.kind === 'fixed')).toHaveLength(2);
  });

  it('TS catch variable with a cast: guard on the variable, throw keeps the cast', () => {
    const { after } = once(`import { Schema } from 'mongoose';
s.pre('save', async function (next) {
  try {
    await x();
  } catch (error) {
    next(error as Error);
  }
});`, R, 'u.ts');
    expect(after).toContain('    if (error) throw error as Error;\n');
  });

  it('shadowed next in an inner function is not the hook param', () => {
    const { after } = once(`${M}s.pre('save', function (next) { [1].forEach(function (next) { return next; }); next(); });`, R);
    expect(after).toContain("s.pre('save', function () { [1].forEach(function (next) { return next; }); });");
  });

  it('a hook with no params is untouched', () => {
    const code = `${M}s.pre('save', async function () { await x(); });`;
    expect(fix(code, R)).toEqual({ after: code, findings: [] });
  });
});

describe('update-pipeline', () => {
  const R = ['update-pipeline'];
  it('adds the option, merges into literals, skips native collections and existing flags', () => {
    const { after, findings } = once(`${M}User.updateOne({}, [{ $set: { a: 1 } }]);
User.updateMany(f, [s], {});
User.findOneAndUpdate(f, [s], { upsert: true });
User.findByIdAndUpdate(id, [s], { updatePipeline: false });
User.collection.updateOne(f, [s]);
db.collection('users').updateOne(f, [s]);
User.updateOne(f, { $set: { a: 1 } });
User.updateOne(f, [s], opts);`, R);
    expect(after).toContain('User.updateOne({}, [{ $set: { a: 1 } }], { updatePipeline: true });');
    expect(after).toContain('User.updateMany(f, [s], { updatePipeline: true });');
    expect(after).toContain('User.findOneAndUpdate(f, [s], { updatePipeline: true, upsert: true });');
    expect(after).toContain('{ updatePipeline: false }'); // explicit choice kept
    expect(after).toContain('User.collection.updateOne(f, [s]);');
    expect(after).toContain("db.collection('users').updateOne(f, [s]);");
    expect(findings.filter((f) => f.kind === 'manual').map((f) => f.line)).toEqual([9]);
  });
  it('does nothing when updatePipeline is set globally', () => {
    const code = `${M}User.updateOne({}, [s]);`;
    expect(transformText(code, { rules: R, globalUpdatePipeline: true }).after).toBe(code);
  });
});

describe('skip-original-stack-traces / filterquery-type / opt-in rules', () => {
  it('removes the setting in both forms', () => {
    const { after } = once(`${M}mongoose.set('skipOriginalStackTraces', true);
mongoose.set({ strictQuery: true, skipOriginalStackTraces: true });
mongoose.set({ skipOriginalStackTraces: true });
x();`, ['skip-original-stack-traces']);
    expect(after).toBe(`${M}mongoose.set({ strictQuery: true });\nx();`);
  });

  it('FilterQuery -> QueryFilter: named, aliased, namespace, already imported', () => {
    const r = ['filterquery-type'];
    expect(once(`import { FilterQuery, Model } from 'mongoose';\nfunction f(q: FilterQuery<T>): FilterQuery<T> { return q; }`, r, 'a.ts').after).toBe(
      `import { QueryFilter, Model } from 'mongoose';\nfunction f(q: QueryFilter<T>): QueryFilter<T> { return q; }`,
    );
    expect(once(`import type { FilterQuery as FQ } from 'mongoose';\nlet q: FQ<T>;`, r, 'b.ts').after).toBe(
      `import type { QueryFilter as FQ } from 'mongoose';\nlet q: FQ<T>;`,
    );
    expect(once(`import mongoose from 'mongoose';\nlet q: mongoose.FilterQuery<T>;`, r, 'c.ts').after).toBe(
      `import mongoose from 'mongoose';\nlet q: mongoose.QueryFilter<T>;`,
    );
    expect(once(`import { QueryFilter, FilterQuery } from 'mongoose';\nlet q: FilterQuery<T>;`, r, 'd.ts').after).toBe(
      `import { QueryFilter } from 'mongoose';\nlet q: QueryFilter<T>;`,
    );
    const other = `import { FilterQuery } from './my-types';\nlet q: FilterQuery<T>;`;
    expect(fix(other, r, 'e.ts').after).toBe(other);
  });

  it('return-document (opt-in): boolean literals only', () => {
    const { after, findings } = once(`${M}M.findOneAndUpdate(f, u, { new: true, lean: true });
M.findByIdAndUpdate(id, u, { returnOriginal: true });
M.findOneAndReplace(f, d, { new: flag });`, ['return-document']);
    expect(after).toContain("{ returnDocument: 'after', lean: true }");
    expect(after).toContain("{ returnDocument: 'before' }");
    expect(after).toContain('{ new: flag }');
    expect(findings.map((f) => f.kind)).toEqual(['fixed', 'fixed', 'manual']);
  });

  it('index-background (opt-in)', () => {
    const { after } = once(`${M}s.index({ a: 1 }, { background: true });\ns.index({ b: 1 }, { unique: true, background: false });`, ['index-background']);
    expect(after).toBe(`${M}s.index({ a: 1 });\ns.index({ b: 1 }, { unique: true });`);
  });

  it('default rule set excludes the opt-in rules', () => {
    const code = `${M}M.findOneAndUpdate(f, u, { new: true });`;
    expect(fix(code).after).toBe(code);
  });
});

describe('report-only checks', () => {
  it('flags each guide item with file:line and rewrites nothing', () => {
    const code = `${M}const s = new mongoose.Schema({ u: 'UUID', v: { type: mongoose.Schema.Types.UUID } });
doc.updateOne({ a: 1 }, null, (err) => {});
const { promiseOrCallback } = require('mongoose');
conn.useDb('x', { noListener: true });
s.path('arr').caster;
mongoose.isValidObjectId(6);
new mongoose.Types.ObjectId(42);
new User(obj, null, true);
s.methods.foo = function (cb) { cb(); };
s.pre('foo', function () {});
s.pre('deleteOne', { document: true, query: false }, function () {});
s.doValidate(v, function (err) {});
M.bulkWrite([{ updateOne: { filter: {}, update: [{ $set: { a: 1 } }] } }]);`;
    const { after, findings } = fix(code, ['report'], 'x.js');
    expect(after).toBe(code);
    const byRule = Object.fromEntries(findings.map((f) => [f.rule, f.line]));
    expect(byRule).toEqual({
      'uuid-type': 2,
      'doc-updateone-callback': 3,
      'promise-or-callback': 4,
      'usedb-nolistener': 5,
      'schematype-caster': 6,
      'objectid-number': 8,
      'model-skipid': 9,
      'custom-method-hook': 11,
      'subdoc-deleteone': 12,
      'do-validate': 13,
      'update-pipeline': 14,
    });
    expect(findings.filter((f) => f.rule === 'uuid-type')).toHaveLength(2);
    expect(findings.filter((f) => f.rule === 'objectid-number')).toHaveLength(2);
    expect(fix(`${M}M.create<IUser>({});`, ['report'], 'y.ts').findings[0]!.rule).toBe('create-generic');
  });
});

describe('edit plumbing', () => {
  it('applyEdits rejects overlaps', () => {
    expect(() => applyEdits('abcdef', [{ start: 1, end: 3, text: '' }, { start: 2, end: 4, text: '' }])).toThrow(/overlapping/);
  });
  it('line numbers of later rules point at the original file', () => {
    const code = `${M}s.pre('save', function (next) {\n  a();\n  next();\n});\nUser.updateOne({}, [s]);`;
    const { findings } = fix(code);
    expect(findings.find((f) => f.rule === 'update-pipeline')!.line).toBe(6);
    const map = lineMapper('a\nb\nc\nd', [{ start: 2, end: 4, text: '' }]); // drops "b\n"
    expect([1, 2, 3].map(map)).toEqual([1, 3, 4]);
  });
});

describe('behaviour on real Mongoose: fixture app before (8.24.15) vs after codemod (9.13.6)', () => {
  let server: MongoMemoryServer;
  let work: string;
  const setup = async (name: string, mongooseDir: string, rewrite: boolean | string[]) => {
    const dir = join(work, name);
    await cp(join(ROOT, 'fixtures', 'codemod-app'), dir, { recursive: true });
    await mkdir(join(dir, 'node_modules'));
    await symlink(join(ROOT, 'node_modules', mongooseDir), join(dir, 'node_modules', 'mongoose'), 'dir');
    if (rewrite) await runCodemod({ dir, write: true, rules: Array.isArray(rewrite) ? rewrite : undefined });
    return dir;
  };
  const scenario = async (dir: string) => {
    const { stdout } = await run(process.execPath, ['scenario.js'], {
      cwd: dir,
      timeout: 30_000,
      env: { ...process.env, MONGO_URI: server.getUri(), DB_NAME: dir.replace(/\W/g, '_').slice(-40) },
    }).catch((e) => e as { stdout: string });
    return JSON.parse(stdout.trim().split('\n').at(-1)!);
  };

  beforeAll(async () => {
    server = await MongoMemoryServer.create();
    work = await mkdtemp(join(tmpdir(), 'codemod-behaviour-'));
  });
  afterAll(async () => {
    await server?.stop();
    if (work) await rm(work, { recursive: true, force: true });
  });

  it('index-background is cleanup only: Mongoose 9.13.6 builds an index declared with background: true', async () => {
    const m9 = (await import('mongoose-9')).default;
    const conn = await m9.createConnection(server.getUri(), { dbName: 'bgcheck' }).asPromise();
    const schema = new m9.Schema({ a: String });
    schema.index({ a: 1 }, { background: true });
    const M = conn.model('Bg', schema);
    await M.init();
    const names = (await M.collection.indexes()).map((i) => i.name);
    await conn.close();
    expect(names).toContain('a_1');
  });

  it('same observable results; the untouched code breaks on 9', { timeout: 240_000 }, async () => {
    const before8 = await scenario(await setup('before8', 'mongoose-8', false));
    const before9 = await scenario(await setup('before9', 'mongoose-9', false));
    const after9 = await scenario(await setup('after9', 'mongoose-9', true));
    const after8 = await scenario(await setup('after8', 'mongoose-8', true));
    expect(before8.mongoose).toBe('8');
    expect(before8.hashedOnCreate).toBe(true);
    expect(before8.forbidden).toEqual({ error: 'name is forbidden' });
    expect(before8.localsProblem).toEqual({ error: 'locals problem' });
    expect(before8.falsyProblem).toEqual({ ok: 'saved' });
    expect(before8.addTag).toEqual({ ok: ['x'] });
    expect(before8.rename).toEqual({ ok: 'Bob!' });
    expect(before9.crashed ?? JSON.stringify(before9)).toMatch(/skipOriginalStackTraces|next is not a function|updatePipeline/);
    const { mongoose: _a, ...b8 } = before8;
    const { mongoose: v9, ...a9 } = after9;
    expect(v9).toBe('9');
    expect(a9).toEqual(b8);
    const { mongoose: _c, ...a8 } = after8; // the rewritten code still runs on 8, so it can ship before the bump
    expect(a8).toEqual(b8);
    // ablation: leave out one fixing rule at a time -> Mongoose 9 must diverge from the 8 baseline
    const ablation: Record<string, unknown> = {};
    for (const rule of ['pre-next', 'update-pipeline', 'skip-original-stack-traces']) {
      const rest = ['pre-next', 'update-pipeline', 'skip-original-stack-traces'].filter((r) => r !== rule);
      const res = await scenario(await setup(`without-${rule}`, 'mongoose-9', rest));
      ablation[`without ${rule}`] = res;
      const { mongoose: _v, ...r } = res;
      expect(r).not.toEqual(b8);
    }
    await writeFile(join(ROOT, 'results', 'codemod-behaviour.json'), JSON.stringify({ before8, before9, after9, after8, ablation }, null, 2) + '\n');
    const rewritten = await readFile(join(work, 'after9', 'models', 'legacy.js'), 'utf8');
    expect(rewritten).toBe(await readFile(join(ROOT, 'fixtures', 'codemod-app', 'models', 'legacy.js'), 'utf8'));
  });
});
