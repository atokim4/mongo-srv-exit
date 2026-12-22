import { Node, SyntaxKind } from 'ts-morph';
import { MONGOOSE_MODULES, lineOf } from '../ast.js';
import type { Edit, Rule, RuleResult } from '../types.js';

/** TypeScript: `FilterQuery` from 'mongoose' is `QueryFilter` in Mongoose 9 (the old name is gone). */
export const filterQuery: Rule = {
  id: 'filterquery-type',
  defaultOn: true,
  summary: 'TypeScript: FilterQuery -> QueryFilter',
  run(file) {
    const out: RuleResult = { edits: [], findings: [] };
    const namespaces = new Set<string>();
    for (const decl of file.getImportDeclarations()) {
      if (!MONGOOSE_MODULES.has(decl.getModuleSpecifierValue())) continue;
      const def = decl.getDefaultImport();
      if (def) namespaces.add(def.getText());
      const ns = decl.getNamespaceImport();
      if (ns) namespaces.add(ns.getText());
      const named = decl.getNamedImports();
      const fq = named.find((n) => n.getName() === 'FilterQuery');
      if (!fq) continue;
      const hasQF = named.some((n) => n.getName() === 'QueryFilter' && !n.getAliasNode());
      const alias = fq.getAliasNode();
      if (alias) {
        out.edits.push({ start: fq.getNameNode().getStart(), end: fq.getNameNode().getEnd(), text: 'QueryFilter' });
      } else {
        if (hasQF) out.edits.push(removeSpecifier(fq));
        else out.edits.push({ start: fq.getNameNode().getStart(), end: fq.getNameNode().getEnd(), text: 'QueryFilter' });
        // every other identifier named FilterQuery in this file refers to the import
        for (const id of file.getDescendantsOfKind(SyntaxKind.Identifier)) {
          if (id.getText() !== 'FilterQuery' || id.getFirstAncestorByKind(SyntaxKind.ImportDeclaration)) continue;
          const parent = id.getParent();
          if (Node.isQualifiedName(parent) && parent.getRight() === id) continue;
          if (Node.isPropertyAccessExpression(parent) && parent.getNameNode() === id) continue;
          out.edits.push({ start: id.getStart(), end: id.getEnd(), text: 'QueryFilter' });
        }
      }
      out.findings.push({ rule: 'filterquery-type', line: lineOf(fq), kind: 'fixed', message: 'FilterQuery -> QueryFilter' });
    }
    // mongoose.FilterQuery<T>
    for (const q of file.getDescendantsOfKind(SyntaxKind.QualifiedName)) {
      if (q.getRight().getText() === 'FilterQuery' && namespaces.has(q.getLeft().getText())) {
        out.edits.push({ start: q.getRight().getStart(), end: q.getRight().getEnd(), text: 'QueryFilter' });
        out.findings.push({ rule: 'filterquery-type', line: lineOf(q), kind: 'fixed', message: `${q.getText()} -> QueryFilter` });
      }
    }
    return out;
  },
};

function removeSpecifier(spec: Node): Edit {
  const next = spec.getNextSiblingIfKind(SyntaxKind.CommaToken);
  if (next) {
    const after = next.getNextSibling();
    return { start: spec.getStart(), end: after ? after.getStart() : next.getEnd(), text: '' };
  }
  const prevComma = spec.getPreviousSiblingIfKind(SyntaxKind.CommaToken);
  return { start: prevComma ? prevComma.getStart() : spec.getStart(), end: spec.getEnd(), text: '' };
}
