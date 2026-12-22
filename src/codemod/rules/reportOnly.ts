import { Node, SyntaxKind, type SourceFile } from 'ts-morph';
import { calledMethod, importsMongoose, isBooleanLiteral, lineOf } from '../ast.js';
import type { Rule, RuleResult } from '../types.js';

/** Built-in document/query/model/aggregate middleware names (Mongoose 8 docs/middleware.md). */
const BUILTIN_HOOKS = new Set([
  'validate', 'save', 'remove', 'updateOne', 'deleteOne', 'init', 'count', 'countDocuments', 'deleteMany', 'distinct',
  'estimatedDocumentCount', 'find', 'findOne', 'findOneAndDelete', 'findOneAndReplace', 'findOneAndUpdate',
  'findOneAndRemove', 'replaceOne', 'updateMany', 'update', 'aggregate', 'insertMany', 'bulkWrite', 'createCollection',
]);

/**
 * Breaking changes from the official 8 -> 9 migration guide that cannot be fixed without knowing intent.
 * Every hit is a file:line for a human; nothing is rewritten.
 */
export const reportOnly: Rule = {
  id: 'report',
  defaultOn: true,
  summary: 'report-only checks (no rewrite)',
  run(file) {
    const out: RuleResult = { edits: [], findings: [] };
    const mongooseFile = importsMongoose(file);
    const add = (node: Node, rule: string, message: string) =>
      out.findings.push({ rule, line: lineOf(node), kind: 'manual', message });

    const customMethods = collectCustomMethods(file);

    for (const node of file.getDescendants()) {
      if (Node.isCallExpression(node)) {
        const m = calledMethod(node);
        const args = node.getArguments();
        const last = args.at(-1);
        if (m === 'updateOne' && last && (Node.isFunctionExpression(last) || Node.isArrowFunction(last))) {
          add(node, 'doc-updateone-callback', 'updateOne(..., callback): callbacks are gone in Mongoose 9, await it');
        }
        if (m === 'doValidate' && args.some((a) => Node.isFunctionExpression(a) || Node.isArrowFunction(a))) {
          add(node, 'do-validate', 'Schema#doValidate() returns a promise in Mongoose 9 (signature: value, scope, options)');
        }
        if (m === 'useDb' && args[1] && Node.isObjectLiteralExpression(args[1]) && args[1].getProperty('noListener')) {
          add(node, 'usedb-nolistener', 'useDb(..., { noListener }) throws in Mongoose 9: only { useCache } is allowed');
        }
        if ((m === 'isValidObjectId' || node.getExpression().getText() === 'isValidObjectId') && args[0] && isNumeric(args[0])) {
          add(node, 'objectid-number', 'isValidObjectId(<number>) is false in Mongoose 9');
        }
        if ((m === 'create' || m === 'insertOne') && node.getTypeArguments().length > 0) {
          add(node, 'create-generic', `${m}<T>() no longer takes a type argument in Mongoose 9 (input is Partial<RawDocType>)`);
        }
        if (m === 'bulkWrite' && args[0] && Node.isArrayLiteralExpression(args[0])) {
          const pipe = args[0]
            .getDescendantsOfKind(SyntaxKind.PropertyAssignment)
            .find((p) => p.getName() === 'update' && Node.isArrayLiteralExpression(p.getInitializer()));
          if (pipe) add(pipe, 'update-pipeline', 'bulkWrite update pipeline: check updatePipeline on Mongoose 9');
        }
        if (m === 'pre' && args[0] && Node.isStringLiteral(args[0])) {
          const name = args[0].getLiteralValue();
          if (!BUILTIN_HOOKS.has(name) && customMethods.has(name)) {
            add(node, 'custom-method-hook', `pre('${name}') on a custom method/static: Mongoose 9 only runs it if ${name}() is async or returns a promise (no callbacks)`);
          }
          const opts = args.length >= 3 ? args[1] : undefined;
          if (name === 'deleteOne' && opts && Node.isObjectLiteralExpression(opts) && /document\s*:\s*true/.test(opts.getText())) {
            add(node, 'subdoc-deleteone', "document deleteOne hooks: on subdocuments they now run only when the parent is saved/deleted");
          }
        }
      } else if (Node.isNewExpression(node)) {
        const callee = node.getExpression().getText();
        const args = node.getArguments();
        if (/(?:^|\.)ObjectId$/.test(callee) && args[0] && isNumeric(args[0])) {
          add(node, 'objectid-number', `new ${callee}(<number>) throws in Mongoose 9`);
        }
        if (mongooseFile && args.length === 3 && isBooleanLiteral(args[2]) && /^[A-Z]/.test(callee) && !/ObjectId$/.test(callee)) {
          add(node, 'model-skipid', `new ${callee}(obj, fields, <boolean>): the boolean skipId 3rd argument is gone, pass { skipId }`);
        }
      } else if (Node.isIdentifier(node)) {
        const t = node.getText();
        if (t === 'promiseOrCallback') add(node, 'promise-or-callback', 'promiseOrCallback was removed from Mongoose 9');
        else if (t === 'use$geoWithin') add(node, 'use-geowithin', 'Query.use$geoWithin was removed (always true now)');
      } else if (Node.isPropertyAccessExpression(node)) {
        const n = node.getName();
        if (mongooseFile && (n === 'caster' || n === 'casterConstructor' || n === '$embeddedSchemaType')) {
          add(node, 'schematype-caster', `SchemaType .${n} was removed: use .embeddedSchemaType / .Constructor`);
        }
        if (/(?:Schema\.Types|SchemaTypes)\.UUID$/.test(node.getText())) {
          add(node, 'uuid-type', 'UUID paths are bson.UUID objects in Mongoose 9 (were strings via getter): check comparisons/JSON');
        }
      } else if (Node.isPropertyAssignment(node) && mongooseFile) {
        const init = node.getInitializer();
        if (init && Node.isStringLiteral(init) && init.getLiteralValue() === 'UUID') {
          add(node, 'uuid-type', "'UUID' paths are bson.UUID objects in Mongoose 9 (were strings via getter): check comparisons/JSON");
        }
      }
    }
    return out;
  },
};

function isNumeric(n: Node): boolean {
  return Node.isNumericLiteral(n) || (Node.isPrefixUnaryExpression(n) && Node.isNumericLiteral(n.getOperand()));
}

/** Names given to schema.methods.X / statics.X / .method('X') / .static('X') in this file. */
function collectCustomMethods(file: SourceFile): Set<string> {
  const names = new Set<string>();
  for (const pa of file.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)) {
    const left = pa.getExpression();
    if (Node.isPropertyAccessExpression(left) && ['methods', 'statics'].includes(left.getName())) names.add(pa.getName());
  }
  for (const call of file.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const m = calledMethod(call);
    const a = call.getArguments()[0];
    if ((m === 'method' || m === 'static') && a && Node.isStringLiteral(a)) names.add(a.getLiteralValue());
  }
  return names;
}
