/**
 * npm / pnpm / yarn lockfile parsers. Each one returns the same small dependency graph: the packages with exact
 * versions where the lockfile pins them, which of them the project asks for directly, and parent -> child edges.
 * Only the text of the files is read; nothing is installed.
 */
import { parse as parseYaml } from "yaml";

export type Ecosystem = "npm";

export interface PackageRef {
  ecosystem: Ecosystem;
  name: string;
  /** An exact version from a lockfile, or the range a manifest asks for when there is no lockfile. */
  version: string;
  /** True when `version` is an exact resolved version. */
  pinned: boolean;
}

export interface DepGraph {
  /** The file the graph came from, relative to the repo root. */
  source: string;
  packages: Map<string, PackageRef>;
  /** Keys of the packages the project itself depends on. */
  direct: Set<string>;
  /** [parent key, child key]. */
  edges: [string, string][];
}

export const packageKey = (p: Pick<PackageRef, "ecosystem" | "name" | "version">) => `${p.ecosystem}:${p.name}@${p.version}`;

class Builder {
  readonly graph: DepGraph;
  constructor(source: string) {
    this.graph = { source, packages: new Map(), direct: new Set(), edges: [] };
  }
  add(ecosystem: Ecosystem, name: string, version: string, pinned = true): string {
    const ref: PackageRef = { ecosystem, name, version, pinned };
    const key = packageKey(ref);
    if (!this.graph.packages.has(key)) this.graph.packages.set(key, ref);
    return key;
  }
  edge(parent: string, child: string) {
    if (parent !== child) this.graph.edges.push([parent, child]);
  }
  done(): DepGraph {
    const seen = new Set<string>();
    this.graph.edges = this.graph.edges.filter(([a, b]) => {
      const k = `${a}\u0000${b}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    return this.graph;
  }
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const keysOf = (v: unknown): string[] => (isObject(v) ? Object.keys(v) : []);
const DEP_FIELDS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"] as const;

/** package-lock.json / npm-shrinkwrap.json, lockfileVersion 1, 2 and 3. */
export function parsePackageLock(source: string, text: string, directNames: ReadonlySet<string> = new Set()): DepGraph {
  const lock = JSON.parse(text) as Json;
  const b = new Builder(source);
  if (isObject(lock.packages)) {
    const entries = lock.packages as Record<string, Json>;
    const keyAt = new Map<string, string>();
    for (const [path, e] of Object.entries(entries)) {
      if (!path.includes("node_modules/") || e.link === true || typeof e.version !== "string") continue;
      const name = typeof e.name === "string" ? e.name : path.slice(path.lastIndexOf("node_modules/") + "node_modules/".length);
      keyAt.set(path, b.add("npm", name, e.version));
    }
    // Node's lookup: the nearest node_modules/<name> walking up from the dependent's folder.
    const locate = (from: string, name: string): string | undefined => {
      let dir = from;
      for (;;) {
        const hit = keyAt.get(dir ? `${dir}/node_modules/${name}` : `node_modules/${name}`);
        if (hit) return hit;
        if (!dir) return undefined;
        const cut = dir.lastIndexOf("/node_modules/");
        dir = cut === -1 ? "" : dir.slice(0, cut);
      }
    };
    for (const [path, e] of Object.entries(entries)) {
      const names = DEP_FIELDS.flatMap((f) => keysOf(e[f]));
      const own = keyAt.get(path);
      // The root ("") and workspace folders (paths outside node_modules) are the project itself.
      const isProject = !path.includes("node_modules/");
      for (const name of names) {
        // Node's lookup: the folder's own node_modules first, then up to the root.
        const child = locate(path, name) ?? (isProject && path !== "" ? locate("", name) : undefined);
        if (!child) continue;
        if (isProject) b.graph.direct.add(child);
        else if (own) b.edge(own, child);
      }
    }
    return b.done();
  }
  // lockfileVersion 1: a nested `dependencies` tree; `requires` names what each entry needs.
  const walk = (deps: unknown, scope: Map<string, string>[], top: boolean) => {
    if (!isObject(deps)) return;
    const level = new Map<string, string>();
    for (const [name, e] of Object.entries(deps)) {
      if (isObject(e) && typeof e.version === "string" && !e.version.startsWith("file:")) level.set(name, b.add("npm", name, e.version));
    }
    const chain = [level, ...scope];
    for (const [name, e] of Object.entries(deps)) {
      const own = level.get(name);
      if (!own || !isObject(e)) continue;
      if (top && (directNames.size === 0 || directNames.has(name))) b.graph.direct.add(own);
      for (const req of keysOf(e.requires)) {
        const nested = isObject(e.dependencies) && isObject((e.dependencies as Json)[req]) ? ((e.dependencies as Json)[req] as Json).version : undefined;
        const child = typeof nested === "string" ? b.add("npm", req, nested) : chain.map((m) => m.get(req)).find(Boolean);
        if (child) b.edge(own, child);
      }
      if (isObject(e.dependencies)) walk(e.dependencies, chain, false);
    }
  };
  walk(lock.dependencies, [], true);
  // v1 hoists transitive packages to the top level too. Without the manifest, keep the top-level entries
  // no other package needs: the closest guess at what the project asked for.
  if (directNames.size === 0) {
    const children = new Set(b.graph.edges.map(([, c]) => c));
    for (const key of [...b.graph.direct]) if (children.has(key)) b.graph.direct.delete(key);
  }
  return b.done();
}

const stripPeers = (v: string) => v.replace(/\(.*$/, "");

/** pnpm-lock.yaml, lockfile v5.x (`/name/1.0.0`), v6 (`/name@1.0.0`) and v9 (`name@1.0.0` + snapshots). */
export function parsePnpmLock(source: string, text: string): DepGraph {
  const lock = parseYaml(text, { maxAliasCount: -1 }) as Json;
  const b = new Builder(source);
  // v5 writes peers as a `_peer@1.0.0` suffix (`/foo/1.0.0_react@17.0.2`); v6+ as `(peer@1.0.0)`.
  const v5 = Number.parseFloat(String(lock.lockfileVersion ?? "")) < 6;
  const strip = (v: string) => (v5 ? stripPeers(v).replace(/_.*$/, "") : stripPeers(v));
  const parseKey = (raw: string): { name: string; version: string } | undefined => {
    if (v5) {
      // `/name/1.0.0`, `/@scope/name/1.0.0_@types+react@17.0.2`: the version ends at the first `_`.
      const m = /^\/?((?:@[^/]+\/)?[^/@]+)\/([^/_()]+)/.exec(raw);
      return m ? { name: m[1]!, version: m[2]! } : undefined;
    }
    const key = stripPeers(raw.replace(/^\//, ""));
    const at = key.lastIndexOf("@");
    if (at > 0) return { name: key.slice(0, at), version: key.slice(at + 1) };
    const slash = key.lastIndexOf("/"); // v5: name/version
    return slash > 0 ? { name: key.slice(0, slash), version: key.slice(slash + 1) } : undefined;
  };
  const resolveRef = (name: string, ref: unknown): string | undefined => {
    const v = isObject(ref) ? ref.version : ref;
    if (typeof v !== "string" || /^(?:link|file|workspace):/.test(v)) return undefined;
    // A ref may be a bare version, or an alias/path form `/other@1.0.0` / `other@1.0.0`.
    if (v.startsWith("/") || (/^[@a-z]/i.test(v) && v.includes("@") && !/^\d/.test(v))) {
      const p = parseKey(v);
      return p ? b.add("npm", p.name, p.version) : undefined;
    }
    return b.add("npm", name, strip(v));
  };
  const importers = isObject(lock.importers) ? (lock.importers as Record<string, Json>) : { ".": lock };
  for (const imp of Object.values(importers)) {
    for (const f of ["dependencies", "devDependencies", "optionalDependencies"]) {
      const deps = imp[f];
      if (!isObject(deps)) continue;
      for (const [name, ref] of Object.entries(deps)) {
        const key = resolveRef(name, ref);
        if (key) b.graph.direct.add(key);
      }
    }
  }
  const withDeps = isObject(lock.snapshots) ? (lock.snapshots as Record<string, Json>) : isObject(lock.packages) ? (lock.packages as Record<string, Json>) : {};
  if (isObject(lock.packages)) {
    for (const raw of Object.keys(lock.packages)) {
      const p = parseKey(raw);
      if (p) b.add("npm", p.name, p.version);
    }
  }
  for (const [raw, e] of Object.entries(withDeps)) {
    const p = parseKey(raw);
    if (!p || !isObject(e)) continue;
    const own = b.add("npm", p.name, p.version);
    for (const f of ["dependencies", "optionalDependencies"]) {
      const deps = e[f];
      if (!isObject(deps)) continue;
      for (const [name, ref] of Object.entries(deps)) {
        const child = resolveRef(name, ref);
        if (child) b.edge(own, child);
      }
    }
  }
  return b.done();
}

/** `a@^1.0.0` / `@scope/a@npm:^1.0.0` -> the package name. */
const descriptorName = (d: string) => {
  const at = d.indexOf("@", d.startsWith("@") ? 1 : 0);
  return at === -1 ? d : d.slice(0, at);
};

/**
 * yarn.lock: classic (v1) and Berry (YAML with `__metadata`). `direct` comes from package.json: names, or
 * name -> range, which picks the one entry whose descriptor is that exact range when a name resolves to several
 * versions (the others are some dependency's copy).
 */
export function parseYarnLock(source: string, text: string, direct: ReadonlySet<string> | ReadonlyMap<string, string> = new Set()): DepGraph {
  const directNames = new Set(direct.keys());
  const b = new Builder(source);
  interface Entry { descriptors: string[]; version: string; deps: [string, string][] }
  const entries: Entry[] = [];
  if (/^__metadata:/m.test(text)) {
    const doc = parseYaml(text) as Record<string, Json>;
    for (const [head, e] of Object.entries(doc)) {
      if (head === "__metadata" || !isObject(e) || typeof e.version !== "string") continue;
      if (typeof e.resolution === "string" && /@(?:workspace|link|portal|file):/.test(e.resolution)) continue;
      entries.push({ descriptors: head.split(/,\s*/), version: e.version, deps: Object.entries(isObject(e.dependencies) ? e.dependencies : {}).map(([n, r]) => [n, String(r)]) });
    }
  } else {
    let cur: Entry | undefined;
    let inDeps = false;
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim() || line.startsWith("#")) continue;
      if (!line.startsWith(" ")) {
        cur = { descriptors: line.replace(/:$/, "").split(/,\s*/).map((d) => d.replace(/^"|"$/g, "")), version: "", deps: [] };
        entries.push(cur);
        inDeps = false;
        continue;
      }
      if (!cur) continue;
      const m = /^ {2}(\w+)(?:\s+"?([^"]*)"?)?:?$/.exec(line);
      if (m) {
        inDeps = m[1] === "dependencies" || m[1] === "optionalDependencies";
        if (m[1] === "version" && m[2]) cur.version = m[2];
        continue;
      }
      const dep = /^ {4}"?([^"\s]+)"?\s+"?([^"]*)"?$/.exec(line);
      if (inDeps && dep) cur.deps.push([dep[1]!, dep[2]!]);
    }
  }
  const byDescriptor = new Map<string, string>();
  const keyOf = new Map<Entry, string>();
  for (const e of entries) {
    if (!e.version || e.descriptors.length === 0) continue;
    const name = descriptorName(e.descriptors[0]!);
    const key = b.add("npm", name, e.version);
    keyOf.set(e, key);
    for (const d of e.descriptors) byDescriptor.set(d, key);
  }
  const ranges = direct instanceof Map ? (direct as ReadonlyMap<string, string>) : undefined;
  const exact = (d: string) => {
    const name = descriptorName(d);
    const range = ranges?.get(name);
    return range !== undefined && (d === `${name}@${range}` || d === `${name}@npm:${range}`);
  };
  // Names whose package.json range matches some descriptor exactly; for the rest, any entry of that name counts.
  const exactNames = new Set(entries.flatMap((e) => e.descriptors.filter(exact).map(descriptorName)));
  for (const e of entries) {
    const own = keyOf.get(e);
    if (!own) continue;
    const isDirect = e.descriptors.some((d) => {
      const name = descriptorName(d);
      return directNames.has(name) && (!exactNames.has(name) || exact(d));
    });
    if (isDirect) b.graph.direct.add(own);
    for (const [name, range] of e.deps) {
      const child = byDescriptor.get(`${name}@${range}`) ?? byDescriptor.get(`${name}@npm:${range}`) ?? byDescriptor.get(`${name}@${range.replace(/^npm:/, "")}`);
      if (child) b.edge(own, child);
    }
  }
  return b.done();
}
