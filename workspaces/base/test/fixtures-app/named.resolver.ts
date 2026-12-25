import { Fqn, Output } from '@leyyo/core';
import { GraphqlQuery, GraphqlResolver } from '@leyyo/graphql';

/** A class of the application under a name of Leyyo. */
@GraphqlResolver()
@Fqn('leyyo.shop.NamedResolver')
export class NamedResolver {
  @GraphqlQuery()
  @Output('string')
  named(): string {
    return 'named';
  }
}
