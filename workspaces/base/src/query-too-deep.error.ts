import { BadRequestError, ErrorDef } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/** An operation nests its fields deeper than `GRAPHQL_MAX_DEPTH`. */
@ErrorDef(FQN, {
  message: 'The operation is {{depth}} fields deep; at most {{maxDepth}} are allowed',
})
export class QueryTooDeepError extends BadRequestError {}
