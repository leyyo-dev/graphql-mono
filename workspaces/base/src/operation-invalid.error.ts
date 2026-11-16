import { BadRequestError, ErrorDef } from '@leyyo/core';

/**
 * A GraphQL request whose operation cannot be read: no query, variables that are not an object,
 * an operation name that is not a string (`field`: `query`, `variables`, `operationName`).
 */
@ErrorDef({
  message: 'The {{field}} of the request must be {{expected}}',
  fqn: 'leyyo.graphql.OperationInvalidError',
})
export class OperationInvalidError extends BadRequestError {}
