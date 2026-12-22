import { Node, SyntaxKind } from 'ts-morph';
import { calledMethod, importsMongoose, lineOf, removePropertyEdit } from '../ast.js';
import type { Rule, RuleResult } from '../types.js';

/**
 * Opt-in. Mongoose 9 no longer supports `background` on Schema#index(); measured on 9.13.6 it is ignored, not an
 * error, so this is cleanup only.
 */
export const indexBackground: Rule = {
  id: 'index-background',
  defaultOn: false,
  summary: 'schema.index(..., { background }) -> drop the option (cleanup, opt-in)',
  run(file) {
    const out: RuleResult = { edits: [], findings: [] };
    const mongooseFile = importsMongoose(file);
    for (const call of file.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      if (calledMethod(call) !== 'index') continue;
      const callee = call.getExpression();
      if (!mongooseFile && !(Node.isPropertyAccessExpression(callee) && /schema/i.test(callee.getExpression().getText()))) continue;
      const [fields, opts] = call.getArguments();
      if (!fields || !Node.isObjectLiteralExpression(fields) || !opts || !Node.isObjectLiteralExpression(opts)) continue;
      const prop = opts.getProperty('background');
      if (!prop) continue;
      if (opts.getProperties().length === 1) out.edits.push({ start: fields.getEnd(), end: opts.getEnd(), text: '' });
      else out.edits.push(removePropertyEdit(prop));
      out.findings.push({ rule: 'index-background', line: lineOf(prop), kind: 'fixed', message: 'removed index option background' });
    }
    return out;
  },
};
