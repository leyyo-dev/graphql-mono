import { BadRequestError, ErrorDef } from '@leyyo/core';

/** An operation asks for the schema (`__schema`, `__type`) while introspection is off. */
@ErrorDef({
  message: 'Introspection is off',
  fqn: 'leyyo.graphql.IntrospectionOffError',
})
export class IntrospectionOffError extends BadRequestError {}
