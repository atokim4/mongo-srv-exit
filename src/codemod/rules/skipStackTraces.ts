import { Node, SyntaxKind } from 'ts-morph';
import { calledMethod, lineOf, removePropertyEdit, removeStatementEdit } from '../ast.js';
import type { Rule, RuleResult } from '../types.js';

const KEY = 'skipOriginalStackTraces';

/** Mongoose 9 throws `"skipOriginalStackTraces" is not a valid option to set`. Remove the setting. */
export const skipStackTraces: Rule = {
  id: 'skip-original-stack-traces',
  defaultOn: true,
  summary: "remove mongoose.set('skipOriginalStackTraces')",
  run(file) {
    const out: RuleResult = { edits: [], findings: [] };
    for (const call of file.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      if (calledMethod(call) !== 'set') continue;
      const [first] = call.getArguments();
      if (first && (Node.isStringLiteral(first) || Node.isNoSubstitutionTemplateLiteral(first)) && first.getLiteralText() === KEY) {
        const stmt = call.getParent();
        if (Node.isExpressionStatement(stmt)) {
          out.edits.push(removeStatementEdit(stmt));
          out.findings.push({ rule: 'skip-original-stack-traces', line: lineOf(call), kind: 'fixed', message: `removed set('${KEY}')` });
        } else {
          out.findings.push({ rule: 'skip-original-stack-traces', line: lineOf(call), kind: 'manual', message: `set('${KEY}') is chained/used as a value: remove by hand` });
        }
      } else if (first && Node.isObjectLiteralExpression(first)) {
        const prop = first.getProperty(KEY);
        if (!prop) continue;
        if (first.getProperties().length === 1) {
          const stmt = call.getParent();
          if (Node.isExpressionStatement(stmt)) out.edits.push(removeStatementEdit(stmt));
          else out.edits.push(removePropertyEdit(prop));
        } else out.edits.push(removePropertyEdit(prop));
        out.findings.push({ rule: 'skip-original-stack-traces', line: lineOf(prop), kind: 'fixed', message: `removed ${KEY} from set({...})` });
      }
    }
    return out;
  },
};
