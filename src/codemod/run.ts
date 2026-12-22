import { readFile, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { Node, Project, SyntaxKind, type SourceFile } from 'ts-morph';
import { engineFit, findNodeTargets } from '../doctor/engines.js';
import { calledMethod } from './ast.js';
import { RULES } from './rules/index.js';
import type { Edit, Finding, Rule, RuleContext } from './types.js';

export const MONGOOSE9_NODE = '>=20.19.0';

export interface CodemodOptions {
  dir: string;
  write?: boolean;
  /** Rule ids to run; default = every default-on rule. */
  rules?: string[];
}

export interface FileChange {
  file: string;
  before: string;
  after: string;
}

export interface CodemodResult {
  filesScanned: number;
  changes: FileChange[];
  findings: Finding[];
}

const GLOBS = ['**/*.{js,cjs,mjs,jsx,ts,cts,mts,tsx}'];
const IGNORE = ['node_modules', 'dist', 'build', 'coverage', '.next', '.nuxt', 'out', 'vendor', '.git'];

export function selectRules(ids?: string[]): Rule[] {
  if (!ids || ids.length === 0) return RULES.filter((r) => r.defaultOn);
  const unknown = ids.filter((id) => !RULES.some((r) => r.id === id));
  if (unknown.length) throw new Error(`unknown rule ${unknown.join(', ')} (known: ${RULES.map((r) => r.id).join(', ')})`);
  return RULES.filter((r) => ids.includes(r.id));
}

export function applyEdits(text: string, edits: Edit[]): string {
  const sorted = [...edits].sort((a, b) => b.start - a.start || b.end - a.end);
  let out = text;
  let floor = Infinity;
  for (const e of sorted) {
    if (e.end > floor) throw new Error(`overlapping edits at ${e.start}-${e.end}`);
    out = out.slice(0, e.start) + e.text + out.slice(e.end);
    floor = e.start;
  }
  return out;
}

export function loadProject(dir: string): Project {
  const project = new Project({
    compilerOptions: { allowJs: true, checkJs: false, noEmit: true, jsx: 4 /* ReactJSX */ },
    skipAddingFilesFromTsConfig: true,
    skipFileDependencyResolution: true,
  });
  project.addSourceFilesAtPaths([
    ...GLOBS.map((g) => `${dir}/${g}`),
    ...IGNORE.map((d) => `!${dir}/**/${d}/**`),
    `!${dir}/**/*.d.ts`,
    `!${dir}/**/*.min.js`,
  ]);
  return project;
}

function hasGlobalUpdatePipeline(files: SourceFile[]): boolean {
  return files.some((f) =>
    f.getDescendantsOfKind(SyntaxKind.CallExpression).some((c) => {
      const [a, b] = c.getArguments();
      return (
        calledMethod(c) === 'set' &&
        a !== undefined &&
        Node.isStringLiteral(a) &&
        a.getLiteralValue() === 'updatePipeline' &&
        b?.getKind() === SyntaxKind.TrueKeyword
      );
    }),
  );
}

/** Apply rules in order to one file in place. Each rule sees the output of the previous one. */
function transformFile(file: SourceFile, rules: Rule[], ctx: RuleContext): Omit<Finding, 'file'>[] {
  const findings: Omit<Finding, 'file'>[] = [];
  // later rules see edited text; map their line numbers back to the file as it was on disk
  let toOriginal = (n: number) => n;
  for (const rule of rules) {
    const res = rule.run(file, ctx);
    const map = toOriginal;
    findings.push(...res.findings.map((f) => ({ ...f, line: map(f.line) })));
    if (res.edits.length) {
      const text = file.getFullText();
      const step = lineMapper(text, res.edits);
      toOriginal = (n) => map(step(n));
      file.replaceWithText(applyEdits(text, res.edits));
    }
  }
  return findings;
}

const newlines = (s: string) => s.split('\n').length - 1;

/** For text edited by `edits`: new line number -> line number in `text` (edited regions map to their first line). */
export function lineMapper(text: string, edits: Edit[]): (n: number) => number {
  const lineAt = (pos: number) => newlines(text.slice(0, pos)) + 1;
  const es = [...edits]
    .sort((a, b) => a.start - b.start)
    .map((e) => ({
      s: lineAt(e.start),
      oldEnd: lineAt(e.end),
      added: newlines(e.text),
      // an edit starting at column 0 (whole lines removed/replaced): the region's last line is the old end line
      atLineStart: e.start === 0 || text[e.start - 1] === '\n',
    }));
  return (n) => {
    let shift = 0;
    for (const e of es) {
      const newStart = e.s + shift;
      if (n < newStart) break;
      if (n <= newStart + e.added) {
        if (n === newStart + e.added && e.atLineStart) return e.oldEnd;
        return Math.min(e.s + (n - newStart), e.oldEnd);
      }
      shift += e.added - (e.oldEnd - e.s);
    }
    return n - shift;
  };
}

/** In-memory single-file transform (tests, editor integrations). */
export function transformText(
  text: string,
  opts: { fileName?: string; rules?: string[]; globalUpdatePipeline?: boolean } = {},
): { after: string; findings: Omit<Finding, 'file'>[] } {
  const project = new Project({ useInMemoryFileSystem: true, compilerOptions: { allowJs: true, noEmit: true } });
  const file = project.createSourceFile(opts.fileName ?? 'model.ts', text);
  const findings = transformFile(file, selectRules(opts.rules), { globalUpdatePipeline: opts.globalUpdatePipeline ?? false });
  return { after: file.getFullText(), findings };
}

/** Run the selected rules over every source file. Each rule sees the output of the previous one. */
export async function runCodemod(opts: CodemodOptions): Promise<CodemodResult> {
  const rules = selectRules(opts.rules);
  const project = loadProject(opts.dir);
  const files = project.getSourceFiles();
  const ctx: RuleContext = { globalUpdatePipeline: hasGlobalUpdatePipeline(files) };
  const changes: FileChange[] = [];
  const findings: Finding[] = [];
  for (const file of files) {
    const rel = relative(opts.dir, file.getFilePath());
    const before = file.getFullText();
    findings.push(...transformFile(file, rules, ctx).map((f) => ({ ...f, file: rel })));
    const after = file.getFullText();
    if (after !== before) changes.push({ file: rel, before, after });
  }
  // write only what changed (project.save() would also touch files ts-morph pulled in on its own)
  if (opts.write) await Promise.all(changes.map((c) => writeFile(join(opts.dir, c.file), c.after)));

  // Mongoose 9 needs Node >= 20.19
  const pkg = await readFile(`${opts.dir}/package.json`, 'utf8').then(JSON.parse, () => undefined);
  for (const t of await findNodeTargets(opts.dir, pkg?.engines)) {
    const fit = engineFit(t.spec, MONGOOSE9_NODE);
    if (fit !== 'ok') {
      findings.push({
        rule: 'node-engine',
        file: t.source,
        line: 0,
        kind: 'manual',
        message: `${t.source} = ${t.spec}: Mongoose 9 needs Node ${MONGOOSE9_NODE} (${fit === 'too-old' ? 'too old' : 'may float below it'})`,
      });
    }
  }
  return { filesScanned: files.length, changes, findings };
}
