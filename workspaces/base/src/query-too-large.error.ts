import { BadRequestError, ErrorDef } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/** An operation asks for more fields than `GRAPHQL_MAX_FIELDS`. */
@ErrorDef(FQN, {
  message: 'The operation asks for {{fields}} fields; at most {{maxFields}} are allowed',
})
export class QueryTooLargeError extends BadRequestError {}
