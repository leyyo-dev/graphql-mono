import { BadRequestError, ErrorDef } from '@leyyo/core';

/** A GraphQL enum name that is not the name of any value of its literal or enum. */
@ErrorDef({
  message: '{{name}} is not a value of the enum',
  fqn: 'leyyo.graphql.UnknownEnumNameError',
})
export class UnknownEnumNameError extends BadRequestError {}
