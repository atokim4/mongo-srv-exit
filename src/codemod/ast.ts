import { Node, SyntaxKind, type CallExpression, type SourceFile } from 'ts-morph';

export const MONGOOSE_MODULES = new Set(['mongoose']);

/** Does the file import or require mongoose (any form)? */
export function importsMongoose(file: SourceFile): boolean {
  if (file.getImportDeclarations().some((d) => MONGOOSE_MODULES.has(d.getModuleSpecifierValue()))) return true;
  return file.getDescendantsOfKind(SyntaxKind.CallExpression).some((c) => {
    const callee = c.getExpression();
    const arg = c.getArguments()[0];
    return (
      (callee.getText() === 'require' || callee.getKind() === SyntaxKind.ImportKeyword) &&
      arg !== undefined &&
      Node.isStringLiteral(arg) &&
      MONGOOSE_MODULES.has(arg.getLiteralValue())
    );
  });
}

/** `a.b.name(...)` -> "name", else undefined. Optional chaining included. */
export function calledMethod(call: CallExpression): string | undefined {
  const callee = call.getExpression();
  return Node.isPropertyAccessExpression(callee) ? callee.getName() : undefined;
}

export function receiverText(call: CallExpression): string {
  const callee = call.getExpression();
  return Node.isPropertyAccessExpression(callee) ? callee.getExpression().getText() : '';
}

export function lineOf(node: Node): number {
  return node.getStartLineNumber();
}

/** Remove `prop` from an object literal, taking its trailing (or leading) comma with it. */
export function removePropertyEdit(prop: Node): { start: number; end: number; text: string } {
  const parent = prop.getParentOrThrow();
  if (!Node.isObjectLiteralExpression(parent)) throw new Error('not an object literal property');
  const props = parent.getProperties();
  const idx = props.indexOf(prop as never);
  if (props.length === 1) {
    return { start: parent.getStart(), end: parent.getEnd(), text: '{}' };
  }
  if (idx < props.length - 1) {
    // `a, b` -> drop `a, ` up to the start of the next property
    return { start: prop.getStart(), end: props[idx + 1]!.getStart(), text: '' };
  }
  // last property: drop from the end of the previous one (its comma included) to our end; a trailing comma stays
  return { start: props[idx - 1]!.getEnd(), end: prop.getEnd(), text: '' };
}

/** Remove a whole statement including its line when it sits alone on that line. */
export function removeStatementEdit(stmt: Node): { start: number; end: number; text: string } {
  const full = stmt.getSourceFile().getFullText();
  let start = stmt.getStart();
  let end = stmt.getEnd();
  const lineStart = full.lastIndexOf('\n', start - 1) + 1;
  const before = full.slice(lineStart, start);
  const nl = full.indexOf('\n', end);
  const lineEnd = nl === -1 ? full.length : nl + 1;
  const after = full.slice(end, nl === -1 ? full.length : nl);
  if (/^\s*$/.test(before) && /^\s*$/.test(after)) {
    start = lineStart;
    end = lineEnd;
  } else {
    // shares the line with other code: also take the whitespace in front of it
    while (start > lineStart && /[ \t]/.test(full[start - 1]!)) start--;
  }
  return { start, end, text: '' };
}

export function isBooleanLiteral(node: Node | undefined): node is Node {
  return !!node && (node.getKind() === SyntaxKind.TrueKeyword || node.getKind() === SyntaxKind.FalseKeyword);
}
