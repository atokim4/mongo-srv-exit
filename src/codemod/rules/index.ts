import { filterQuery } from './filterQuery.js';
import { indexBackground } from './indexBackground.js';
import { preNext } from './preNext.js';
import { reportOnly } from './reportOnly.js';
import { returnDocument } from './returnDocument.js';
import { skipStackTraces } from './skipStackTraces.js';
import { updatePipeline } from './updatePipeline.js';
import type { Rule } from '../types.js';

export const RULES: Rule[] = [preNext, updatePipeline, skipStackTraces, filterQuery, returnDocument, indexBackground, reportOnly];
