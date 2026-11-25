import { BadRequestError, ErrorDef } from '@leyyo/core';

/** An operation's text has more tokens than `GRAPHQL_MAX_TOKENS`; it is not parsed through. */
@ErrorDef({
  message: 'The operation has more than {{maxTokens}} tokens',
  fqn: 'leyyo.graphql.QueryTooLongError',
})
export class QueryTooLongError extends BadRequestError {}
