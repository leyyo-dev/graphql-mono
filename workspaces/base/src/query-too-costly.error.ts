import { BadRequestError, ErrorDef } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/** An operation costs more than `GRAPHQL_MAX_COST`. */
@ErrorDef(FQN, {
  message: 'The operation costs {{cost}}; at most {{maxCost}} is allowed',
})
export class QueryTooCostlyError extends BadRequestError {}
