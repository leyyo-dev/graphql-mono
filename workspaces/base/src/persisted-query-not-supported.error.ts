import { BadRequestError, ErrorDef } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/**
 * The client sent only the hash of a query while persisted queries are off (`GRAPHQL_PERSISTED_QUERIES=false`). The message is the one Apollo's clients look for.
 */
@ErrorDef(FQN, {
  message: 'PersistedQueryNotSupported',
})
export class PersistedQueryNotSupportedError extends BadRequestError {}
