import { BadRequestError, ErrorDef } from '@leyyo/core';

/** An operation nests its fields deeper than `GRAPHQL_MAX_DEPTH`. */
@ErrorDef({
  message: 'The operation is {{depth}} fields deep; at most {{maxDepth}} are allowed',
  fqn: 'leyyo.graphql.QueryTooDeepError',
})
export class QueryTooDeepError extends BadRequestError {}
