import { ErrorDef, MethodNotAllowedError } from '@leyyo/core';

/** A mutation sent with `GET`; GraphQL over HTTP takes mutations only with `POST`. */
@ErrorDef({
  message: 'A mutation is sent with POST',
  fqn: 'leyyo.graphql.MutationOverGetError',
})
export class MutationOverGetError extends MethodNotAllowedError {}
