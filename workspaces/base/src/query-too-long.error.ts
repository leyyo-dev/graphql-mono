import { BadRequestError, ErrorDef } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/** An operation's text has more tokens than `GRAPHQL_MAX_TOKENS`; it is not parsed through. */
@ErrorDef(FQN, {
  message: 'The operation has more than {{maxTokens}} tokens',
})
export class QueryTooLongError extends BadRequestError {}
