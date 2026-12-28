import { BadRequestError, ErrorDef } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/** A GraphQL enum name that is not the name of any value of its literal or enum. */
@ErrorDef(FQN, {
  message: '{{name}} is not a value of the enum',
})
export class UnknownEnumNameError extends BadRequestError {}
