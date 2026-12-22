import {
  Node,
  SyntaxKind,
  type ArrowFunction,
  type Block,
  type CallExpression,
  type FunctionDeclaration,
  type FunctionExpression,
  type Statement,
} from 'ts-morph';
import { importsMongoose, lineOf, removeStatementEdit } from '../ast.js';
import type { Edit, Rule, RuleResult } from '../types.js';

type HookFn = FunctionExpression | ArrowFunction | FunctionDeclaration;

/**
 * Mongoose 9 no longer passes `next` to pre middleware. We rewrite a hook only when every use of `next` is a direct
 * call in a position where turning it into `return` / `throw` cannot change control flow:
 *   next() / next(null)  -> return            (or nothing when it is the last statement of the hook)
 *   next(new Error(..))  -> throw new Error(..)
 *   next(x)              -> if (x) throw x; return;   (kareem 8 only treats a truthy argument as an error)
 * Anything else (next passed along, called in a nested callback, in a loop, not terminal, a throw that a
 * surrounding try would catch) is reported for a human and the hook is left untouched.
 */
export const preNext: Rule = {
  id: 'pre-next',
  defaultOn: true,
  summary: 'pre middleware: drop the next parameter (async/throw style)',
  run(file) {
    const out: RuleResult = { edits: [], findings: [] };
    const mongooseFile = importsMongoose(file);
    const done = new Set<Node>();
    for (const call of file.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const hook = matchPreHook(call, mongooseFile);
      if (!hook) continue;
      if (hook === 'isAsync') {
        out.findings.push({
          rule: 'pre-next',
          line: lineOf(call),
          kind: 'manual',
          message: 'isAsync middleware pre(hook, true, fn(next, done)) is not supported in Mongoose 9: rewrite as an async function',
        });
        continue;
      }
      let fn: HookFn;
      if (Node.isFunctionExpression(hook) || Node.isArrowFunction(hook)) fn = hook;
      else {
        const decl = resolveFunction(hook);
        if (decl !== undefined && hookParams(decl).length === 0) continue;
        const why = decl === undefined ? 'declared elsewhere' : onlyUsedAsHook(decl, mongooseFile);
        if (why !== true || decl === undefined) {
          out.findings.push({
            rule: 'pre-next',
            line: lineOf(call),
            kind: 'manual',
            message: `pre hook uses a function reference (${hook.getText()}, ${why}): check it does not take next`,
          });
          continue;
        }
        if (done.has(decl)) continue;
        done.add(decl);
        fn = decl;
      }
      const res = convert(fn);
      if ('reason' in res) {
        out.findings.push({ rule: 'pre-next', line: lineOf(fn), kind: 'manual', message: res.reason });
      } else if (res.edits.length) {
        out.edits.push(...res.edits);
        out.findings.push({
          rule: 'pre-next',
          line: lineOf(fn),
          kind: 'fixed',
          message: `pre(${hookName(call)}) no longer takes next`,
        });
      }
    }
    return out;
  },
};

function hookName(call: CallExpression): string {
  return call.getArguments()[0]?.getText() ?? '?';
}

/** `<x>.pre(name|[names]|/re/, [opts,] fn)` on something that is plausibly a mongoose Schema. */
function matchPreHook(call: CallExpression, mongooseFile: boolean): HookFn | Node | 'isAsync' | undefined {
  const callee = call.getExpression();
  if (!Node.isPropertyAccessExpression(callee) || callee.getName() !== 'pre') return undefined;
  const args = call.getArguments();
  if (args.length < 2) return undefined;
  const first = args[0]!;
  const nameOk =
    Node.isStringLiteral(first) ||
    Node.isNoSubstitutionTemplateLiteral(first) ||
    Node.isRegularExpressionLiteral(first) ||
    (Node.isArrayLiteralExpression(first) && first.getElements().every((e) => Node.isStringLiteral(e)));
  if (!nameOk) return undefined;
  // Without a mongoose import, accept only receivers that are named like a schema (plugins get `schema` as a param).
  if (!mongooseFile && !/schema/i.test(callee.getExpression().getText())) return undefined;
  if (args[1]!.getKind() === SyntaxKind.TrueKeyword) return 'isAsync';
  const fn = args[args.length - 1]!;
  if (Node.isFunctionExpression(fn) || Node.isArrowFunction(fn)) return fn;
  if (Node.isIdentifier(fn) || Node.isPropertyAccessExpression(fn)) return fn;
  return undefined;
}

function resolveFunction(ref: Node): HookFn | undefined {
  if (!Node.isIdentifier(ref)) return undefined;
  const decl = ref.getSymbol()?.getDeclarations()[0];
  if (!decl || decl.getSourceFile() !== ref.getSourceFile()) return undefined;
  if (Node.isFunctionDeclaration(decl) && decl.getBody()) return decl;
  if (Node.isVariableDeclaration(decl)) {
    const init = decl.getInitializer();
    if (init && (Node.isFunctionExpression(init) || Node.isArrowFunction(init))) return init;
  }
  return undefined;
}

/** A named hook function may be rewritten only when nothing but pre() registrations in this file can call it. */
function onlyUsedAsHook(fn: HookFn, mongooseFile: boolean): true | string {
  const owner = Node.isFunctionDeclaration(fn) ? fn : fn.getParentIfKind(SyntaxKind.VariableDeclaration);
  if (!owner) return 'not a plain declaration';
  const nameNode = owner.getNameNode();
  if (!nameNode || !Node.isIdentifier(nameNode)) return 'not a plain declaration';
  const stmt = Node.isFunctionDeclaration(owner) ? owner : owner.getVariableStatement();
  if (stmt?.isExported() || (Node.isFunctionDeclaration(owner) && owner.isDefaultExport())) return 'exported';
  const target = nameNode.getSymbol()?.compilerSymbol;
  for (const id of fn.getSourceFile().getDescendantsOfKind(SyntaxKind.Identifier)) {
    if (id === nameNode || id.getText() !== nameNode.getText()) continue;
    // `{ h }` resolves to the property symbol, so count it as a use without asking
    if (Node.isShorthandPropertyAssignment(id.getParent())) return `also used at line ${lineOf(id)}`;
    if (id.getSymbol()?.compilerSymbol !== target) continue;
    const call = id.getParent();
    const asHook =
      Node.isCallExpression(call) && call.getArguments().at(-1) === id && matchPreHook(call, mongooseFile) === id;
    if (!asHook) return `also used at line ${lineOf(id)}`;
  }
  return true;
}

/** Parameters minus a TypeScript `this` parameter. */
function hookParams(fn: HookFn) {
  return fn.getParameters().filter((p) => p.getName() !== 'this');
}

function convert(fn: HookFn): { edits: Edit[] } | { reason: string } {
  const params = hookParams(fn);
  if (params.length === 0) return { edits: [] };
  if (params.length > 1) return { reason: `pre hook takes ${params.length} parameters (next + options?): rewrite by hand` };
  const param = params[0]!;
  const nameNode = param.getNameNode();
  if (!Node.isIdentifier(nameNode) || param.isRestParameter() || param.hasInitializer()) {
    return { reason: 'pre hook parameter is not a plain identifier' };
  }
  const body = fn.getBody();
  if (!Node.isBlock(body)) return { reason: 'arrow hook with an expression body uses next: rewrite by hand' };
  const name = nameNode.getText();
  const target = nameNode.getSymbol();

  const edits: Edit[] = [];
  const uses = body.getDescendantsOfKind(SyntaxKind.Identifier).filter((id) => id.getText() === name);
  for (const id of uses) {
    if (Node.isShorthandPropertyAssignment(id.getParent())) {
      return { reason: `${name} is passed on as { ${name} } (line ${lineOf(id)}): rewrite by hand` };
    }
    if (target && id.getSymbol()?.compilerSymbol !== target.compilerSymbol) continue; // shadowed by an inner binding
    const call = id.getParent();
    if (!Node.isCallExpression(call) || call.getExpression() !== id) {
      return { reason: `${name} is used as a value (line ${lineOf(id)}), not only called: rewrite by hand` };
    }
    if (enclosingFunction(call) !== fn) {
      return { reason: `${name}() is called inside a nested callback (line ${lineOf(call)}): promisify by hand` };
    }
    const args = call.getArguments();
    if (args.length > 1) return { reason: `${name}() called with ${args.length} arguments (line ${lineOf(call)})` };
    const stmt = call.getParent();
    const isReturn = Node.isReturnStatement(stmt);
    if (!(Node.isExpressionStatement(stmt) || isReturn)) {
      return { reason: `${name}() result is used in an expression (line ${lineOf(call)})` };
    }
    if (!isReturn && !isTerminal(stmt, body)) {
      return { reason: `${name}() is not the last thing the hook does on its path (line ${lineOf(call)}): code after it would change meaning` };
    }
    const arg = args[0];
    const kind = classifyArg(arg);
    if (kind === 'special') return { reason: `${name}(${arg!.getText()}) uses skipMiddlewareFunction/overwriteMiddlewareResult: rewrite by hand` };
    if (kind !== 'none' && insideTryBlock(stmt, body)) {
      return { reason: `${name}(err) inside a try block (line ${lineOf(call)}): a throw there would be caught, rewrite by hand` };
    }
    const lastOfBody = isLastOf(stmt, body);
    const unbraced = !Node.isBlock(stmt.getParent()) && !Node.isCaseClause(stmt.getParent());
    let text: string;
    if (kind === 'none') text = lastOfBody ? '' : 'return;';
    else if (kind === 'error') text = `throw ${arg!.getText()};`;
    else {
      const a = arg!.getText();
      const guard = `if (${unwrap(arg!).getText()}) throw ${a};`;
      // nothing runs after a terminal statement, so the guard alone is enough there
      text = lastOfBody || isTerminal(stmt, body) ? guard : unbraced ? `{ ${guard} return; }` : `${guard} return;`;
    }
    edits.push(text === '' ? removeStatementEdit(stmt) : { start: stmt.getStart(), end: stmt.getEnd(), text });
  }

  // drop the parameter (keep a TS `this` parameter), keep async-ness and everything else
  const all = fn.getParameters();
  const keep = all.filter((p) => p !== param).map((p) => p.getText());
  if (Node.isArrowFunction(fn) && !fn.getFirstChildByKind(SyntaxKind.OpenParenToken)) {
    edits.push({ start: param.getStart(), end: param.getEnd(), text: '()' });
  } else {
    const open = fn.getFirstChildByKindOrThrow(SyntaxKind.OpenParenToken);
    const close = fn.getFirstChildByKindOrThrow(SyntaxKind.CloseParenToken);
    edits.push({ start: open.getEnd(), end: close.getStart(), text: keep.join(', ') });
  }
  return { edits };
}

function enclosingFunction(node: Node): Node | undefined {
  return node.getFirstAncestor(
    (a) =>
      Node.isFunctionExpression(a) ||
      Node.isArrowFunction(a) ||
      Node.isFunctionDeclaration(a) ||
      Node.isMethodDeclaration(a) ||
      Node.isGetAccessorDeclaration(a) ||
      Node.isSetAccessorDeclaration(a) ||
      Node.isConstructorDeclaration(a),
  );
}

function classifyArg(arg: Node | undefined): 'none' | 'error' | 'maybe' | 'special' {
  if (!arg) return 'none';
  if (arg.getKind() === SyntaxKind.NullKeyword) return 'none';
  if (Node.isIdentifier(arg) && arg.getText() === 'undefined') return 'none';
  if (/skipMiddlewareFunction|overwriteMiddlewareResult/.test(arg.getText())) return 'special';
  if (Node.isNewExpression(arg)) return 'error';
  // anything else, catch variables included (`throw null` is legal), keeps kareem 8's truthiness check
  return 'maybe';
}

/** `err as Error`, `err!`, `(err)` -> `err` (for the guard condition only). */
function unwrap(n: Node): Node {
  while (Node.isAsExpression(n) || Node.isNonNullExpression(n) || Node.isParenthesizedExpression(n)) n = n.getExpression();
  return n;
}

function meaningful(block: Block): Statement[] {
  return block.getStatements().filter((s) => !Node.isEmptyStatement(s));
}

function isLastOf(stmt: Node, body: Block): boolean {
  return stmt.getParent() === body && meaningful(body).at(-1) === stmt;
}

/** Is `stmt` the last statement executed on its path before the hook body ends? */
function isTerminal(stmt: Node, body: Block): boolean {
  let node: Node = stmt;
  for (;;) {
    const parent = node.getParent();
    if (!parent) return false;
    if (Node.isBlock(parent)) {
      if (meaningful(parent).at(-1) !== node) return false;
      if (parent === body) return true;
      const gp = parent.getParent();
      if (!gp) return false;
      if (Node.isIfStatement(gp) || Node.isBlock(gp)) node = Node.isBlock(gp) ? parent : gp;
      else if (Node.isTryStatement(gp)) {
        if (gp.getFinallyBlock() === parent) return false;
        node = gp;
      } else if (Node.isCatchClause(gp)) node = gp.getParentOrThrow();
      else return false;
      continue;
    }
    if (Node.isIfStatement(parent) && (parent.getThenStatement() === node || parent.getElseStatement() === node)) {
      node = parent;
      continue;
    }
    return false;
  }
}

function insideTryBlock(stmt: Node, body: Block): boolean {
  for (let n: Node | undefined = stmt; n && n !== body; n = n.getParent()) {
    const p = n.getParent();
    if (p && Node.isTryStatement(p) && p.getTryBlock() === n) return true;
  }
  return false;
}

