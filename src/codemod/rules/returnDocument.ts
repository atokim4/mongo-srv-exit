import { Node, SyntaxKind } from 'ts-morph';
import { calledMethod, isBooleanLiteral, lineOf } from '../ast.js';
import type { Rule, RuleResult } from '../types.js';

const METHODS = new Map([
  ['findOneAndUpdate', 2],
  ['findByIdAndUpdate', 2],
  ['findOneAndReplace', 2],
]);

/**
 * Opt-in. `new` / `returnOriginal` are deprecated (warning) since Mongoose 9.2, not removed. `returnDocument`
 * already works on Mongoose 8, so this can ship before the upgrade. Only boolean literals are rewritten.
 */
export const returnDocument: Rule = {
  id: 'return-document',
  defaultOn: false,
  summary: "{ new: true } -> { returnDocument: 'after' } (deprecation, opt-in)",
  run(file) {
    const out: RuleResult = { edits: [], findings: [] };
    for (const call of file.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const idx = METHODS.get(calledMethod(call) ?? '');
      if (idx === undefined) continue;
      const opts = call.getArguments()[idx];
      if (!opts || !Node.isObjectLiteralExpression(opts)) continue;
      const props = ['new', 'returnOriginal'].map((k) => opts.getProperty(k)).filter((p) => p !== undefined);
      if (props.length === 0) continue;
      if (props.length > 1 || opts.getProperty('returnDocument')) {
        out.findings.push({ rule: 'return-document', line: lineOf(opts), kind: 'manual', message: 'conflicting new/returnOriginal/returnDocument options' });
        continue;
      }
      const prop = props[0]!;
      if (!Node.isPropertyAssignment(prop) || !isBooleanLiteral(prop.getInitializer())) {
        out.findings.push({ rule: 'return-document', line: lineOf(prop), kind: 'manual', message: `${prop.getText()} is not a boolean literal` });
        continue;
      }
      const isTrue = prop.getInitializerOrThrow().getKind() === SyntaxKind.TrueKeyword;
      const after = prop.getName() === 'new' ? isTrue : !isTrue;
      out.edits.push({ start: prop.getStart(), end: prop.getEnd(), text: `returnDocument: '${after ? 'after' : 'before'}'` });
      out.findings.push({ rule: 'return-document', line: lineOf(prop), kind: 'fixed', message: `${prop.getText()} -> returnDocument '${after ? 'after' : 'before'}'` });
    }
    return out;
  },
};
