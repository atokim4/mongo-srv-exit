import type { SourceFile } from 'ts-morph';

/** A text replacement in the ORIGINAL text of one file (start inclusive, end exclusive). */
export interface Edit {
  start: number;
  end: number;
  text: string;
}

export interface Finding {
  rule: string;
  file: string;
  line: number;
  /** fixed = the codemod rewrote it; manual = a human has to look (the codemod left it alone). */
  kind: 'fixed' | 'manual';
  message: string;
}

export interface RuleContext {
  /** Project-wide facts gathered before any rule runs. */
  globalUpdatePipeline: boolean;
}

export interface RuleResult {
  edits: Edit[];
  findings: Omit<Finding, 'file'>[];
}

export interface Rule {
  id: string;
  /** Default-on rules fix things that break at runtime or compile time on Mongoose 9. */
  defaultOn: boolean;
  summary: string;
  run(file: SourceFile, ctx: RuleContext): RuleResult;
}
