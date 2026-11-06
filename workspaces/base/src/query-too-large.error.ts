import { BadRequestError, ErrorDef } from '@leyyo/core';

/** An operation asks for more fields than `GRAPHQL_MAX_FIELDS`. */
@ErrorDef({
  message: 'The operation asks for {{fields}} fields; at most {{maxFields}} are allowed',
  fqn: 'leyyo.graphql.QueryTooLargeError',
})
export class QueryTooLargeError extends BadRequestError {}
