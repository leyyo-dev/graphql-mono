import { BadRequestError, ErrorDef } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/**
 * A GraphQL request whose operation cannot be read: no query, variables that are not an object,
 * an operation name that is not a string (`field`: `query`, `variables`, `operationName`).
 */
@ErrorDef(FQN, {
  message: 'The {{field}} of the request must be {{expected}}',
})
export class OperationInvalidError extends BadRequestError {}
