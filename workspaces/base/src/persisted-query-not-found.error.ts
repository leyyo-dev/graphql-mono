import { BadRequestError, ErrorDef } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/**
 * The client sent only the hash of a query this process does not hold (`extensions.persistedQuery`); the client sends it again with its text. The message is the one Apollo's clients look for.
 */
@ErrorDef(FQN, {
  message: 'PersistedQueryNotFound',
})
export class PersistedQueryNotFoundError extends BadRequestError {}
