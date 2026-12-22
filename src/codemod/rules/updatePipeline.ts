import { Node, SyntaxKind } from 'ts-morph';
import { calledMethod, lineOf, receiverText } from '../ast.js';
import type { Rule, RuleResult } from '../types.js';

const METHODS = new Set(['updateOne', 'updateMany', 'findOneAndUpdate', 'findByIdAndUpdate']);
/** Receivers that are native driver collections, not mongoose models or queries. */
const NATIVE = /(?:^|\.)(?:collection\s*\(.*\)|collection|coll|col)$|Collection$/;

/**
 * Mongoose 9 throws on an update pipeline (array update) unless `updatePipeline: true` is set. Mongoose 8 accepts
 * the option too, so the rewritten call runs on both. Skipped project-wide when mongoose.set('updatePipeline', true)
 * is already there.
 */
export const updatePipeline: Rule = {
  id: 'update-pipeline',
  defaultOn: true,
  summary: 'array (pipeline) updates: add updatePipeline: true',
  run(file, ctx) {
    const out: RuleResult = { edits: [], findings: [] };
    if (ctx.globalUpdatePipeline) return out;
    for (const call of file.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const method = calledMethod(call);
      if (!method || !METHODS.has(method)) continue;
      if (NATIVE.test(receiverText(call))) continue;
      const args = call.getArguments();
      const updateIdx = 1; // (filter|id, update, options) for all four
      const update = args[updateIdx];
      if (!update || !Node.isArrayLiteralExpression(update)) {
        if (args.length <= 2 && Node.isArrayLiteralExpression(args[0]) && method === 'updateOne') {
          out.findings.push({
            rule: 'update-pipeline',
            line: lineOf(call),
            kind: 'manual',
            message: 'doc.updateOne([pipeline]) needs { updatePipeline: true } on Mongoose 9',
          });
        }
        continue;
      }
      const opts = args[updateIdx + 1];
      if (opts === undefined) {
        out.edits.push({ start: update.getEnd(), end: update.getEnd(), text: ', { updatePipeline: true }' });
      } else if (Node.isObjectLiteralExpression(opts)) {
        if (opts.getProperty('updatePipeline')) continue;
        const props = opts.getProperties();
        if (props.length === 0) out.edits.push({ start: opts.getStart(), end: opts.getEnd(), text: '{ updatePipeline: true }' });
        else out.edits.push({ start: props[0]!.getStart(), end: props[0]!.getStart(), text: 'updatePipeline: true, ' });
      } else {
        out.findings.push({
          rule: 'update-pipeline',
          line: lineOf(call),
          kind: 'manual',
          message: `${method}() with a pipeline and non-literal options (${opts.getText()}): add updatePipeline: true`,
        });
        continue;
      }
      out.findings.push({ rule: 'update-pipeline', line: lineOf(call), kind: 'fixed', message: `${method}() pipeline: updatePipeline: true` });
    }
    return out;
  },
};
