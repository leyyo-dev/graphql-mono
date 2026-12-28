import { BadRequestError, ErrorDef } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/** An operation asks for the schema (`__schema`, `__type`) while introspection is off. */
@ErrorDef(FQN, {
  message: 'Introspection is off',
})
export class IntrospectionOffError extends BadRequestError {}
