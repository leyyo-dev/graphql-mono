import { ErrorDef, MethodNotAllowedError } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/** A mutation sent with `GET`; GraphQL over HTTP takes mutations only with `POST`. */
@ErrorDef(FQN, {
  message: 'A mutation is sent with POST',
})
export class MutationOverGetError extends MethodNotAllowedError {}
