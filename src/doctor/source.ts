import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, extname, join, relative } from 'node:path';

/**
 * Static scan of the app's own files. Connection string VALUES are never stored or printed:
 * a hit keeps only the scheme, the file/line and (for env files) the variable name.
 */

export type Scheme = 'srv' | 'plain';

export interface ConnectionHit {
  file: string;
  line: number;
  scheme: Scheme;
  /** Env variable name when the hit is an assignment in an env/compose file. */
  envVar?: string;
}

export interface EnvRef {
  name: string;
  file: string;
  line: number;
}

export interface Hazard {
  rule: 'objectid-from-number' | 'isvalidobjectid-number' | 'direct-bson-import' | 'watch-hydrate';
  file: string;
  line: number;
  text: string;
}

export interface SourceFindings {
  filesScanned: number;
  literals: ConnectionHit[];
  /** Env variables the code reads that look like a MongoDB URI. */
  envRefs: EnvRef[];
  /** Scheme of those variables where an env/compose/example file shows it. */
  envSchemes: Map<string, Set<Scheme>>;
  hazards: Hazard[];
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', '.next', '.nuxt', '.output', 'vendor', '.turbo', '.cache', 'out']);
const CODE_EXT = new Set(['.js', '.cjs', '.mjs', '.jsx', '.ts', '.cts', '.mts', '.tsx', '.vue', '.svelte']);
const CONFIG_EXT = new Set(['.json', '.yml', '.yaml', '.toml', '.ini']);
const MAX_BYTES = 1_000_000;

const URI_VAR = /^(?:[A-Z0-9_]*MONGO[A-Z0-9_]*|DB_?UR[IL]|DATABASE_UR[IL]|[A-Z0-9_]*_DB_UR[IL])$/i;
const ENV_READ = /process\.env(?:\.([A-Za-z_][A-Za-z0-9_]*)|\[\s*['"`]([A-Za-z_][A-Za-z0-9_]*)['"`]\s*\])|import\.meta\.env\.([A-Za-z_][A-Za-z0-9_]*)|Deno\.env\.get\(\s*['"`]([A-Za-z_][A-Za-z0-9_]*)['"`]/g;
const ENV_ASSIGN = /^\s*(?:export\s+|-\s+)?["']?([A-Za-z_][A-Za-z0-9_]*)["']?\s*[:=]\s*["']?(mongodb(?:\+srv)?):\/\//;
const LITERAL = /mongodb(\+srv)?:\/\//g;

function isEnvFile(name: string): boolean {
  return name === '.env' || name.startsWith('.env.') || name.endsWith('.env') || /^docker-compose.*\.ya?ml$|^compose.*\.ya?ml$/.test(name) || name === 'app.yaml' || name === 'render.yaml' || name === 'fly.toml';
}

async function* walk(root: string, dir = root): AsyncGenerator<string> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) yield* walk(root, full);
    } else if (e.isFile()) {
      const ext = extname(e.name);
      if (CODE_EXT.has(ext) || CONFIG_EXT.has(ext) || isEnvFile(e.name) || e.name === 'Dockerfile') yield full;
    }
  }
}

const HAZARDS: [Hazard['rule'], RegExp][] = [
  // bson 7 dropped the "number = timestamp" ObjectId constructor (measured: TypeError under the override).
  ['objectid-from-number', /\bObjectId\(\s*(?:\d[\d_]*|Date\.now\(\)|Math\.floor\([^)]*\))\s*\)/],
  // mongoose.isValidObjectId(6) is true on bson 6 and false on bson 7.
  ['isvalidobjectid-number', /\bisValidObjectId\(\s*\d[\d_]*\s*\)/],
  ['direct-bson-import', /(?:require\(\s*['"]bson['"]\s*\)|from\s+['"]bson['"])/],
];

export async function scanSource(root: string): Promise<SourceFindings> {
  const findings: SourceFindings = { filesScanned: 0, literals: [], envRefs: [], envSchemes: new Map(), hazards: [] };
  for await (const file of walk(root)) {
    const info = await stat(file);
    if (info.size > MAX_BYTES) continue;
    const text = await readFile(file, 'utf8');
    findings.filesScanned++;
    const rel = relative(root, file);
    const name = basename(file);
    const envLike = isEnvFile(name);
    const code = CODE_EXT.has(extname(name));
    const lines = text.split(/\r?\n/);
    const watchesChanges = code && /\.watch\(/.test(text);
    lines.forEach((line, i) => {
      const lineNo = i + 1;
      if (envLike) {
        const m = ENV_ASSIGN.exec(line);
        if (m) {
          const scheme: Scheme = m[2] === 'mongodb+srv' ? 'srv' : 'plain';
          findings.literals.push({ file: rel, line: lineNo, scheme, envVar: m[1] });
          const set = findings.envSchemes.get(m[1]!) ?? new Set<Scheme>();
          set.add(scheme);
          findings.envSchemes.set(m[1]!, set);
          return;
        }
      }
      for (const m of line.matchAll(LITERAL)) {
        // Template/docs placeholders like "mongodb+srv://<user>:<password>@" still prove which scheme the app expects.
        findings.literals.push({ file: rel, line: lineNo, scheme: m[1] ? 'srv' : 'plain' });
        break;
      }
      if (code) {
        for (const m of line.matchAll(ENV_READ)) {
          const varName = m[1] ?? m[2] ?? m[3] ?? m[4];
          if (varName && URI_VAR.test(varName)) findings.envRefs.push({ name: varName, file: rel, line: lineNo });
        }
        for (const [rule, re] of HAZARDS) {
          if (re.test(line)) findings.hazards.push({ rule, file: rel, line: lineNo, text: line.trim().slice(0, 120) });
        }
        // Mongoose 8 forwards watch()'s `hydrate` option; driver 7 sends it to the server, which rejects
        // "$changeStream.hydrate" (measured in mongoose's replica-set suite).
        if (watchesChanges && /\bhydrate\s*:\s*true\b/.test(line)) {
          findings.hazards.push({ rule: 'watch-hydrate', file: rel, line: lineNo, text: line.trim().slice(0, 120) });
        }
      }
    });
  }
  return findings;
}
