import { BadRequestError, ErrorDef } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/** The text of a persisted query does not have the SHA-256 hash the client sent with it. */
@ErrorDef(FQN, {
  message: 'The query does not have the hash sent with it',
})
export class PersistedQueryMismatchError extends BadRequestError {}
