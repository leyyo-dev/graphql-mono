import { Fqn, Output } from '@leyyo/core';
import { GraphqlQuery, GraphqlResolver } from '@leyyo/graphql';

// Stands in for a package of Leyyo with a resolver of its own (see its package.json).
@GraphqlResolver()
@Fqn('leyyo.probe.ProbeResolver')
export class ProbeResolver {
  @GraphqlQuery()
  @Output('string')
  probe(): string {
    return 'ok';
  }
}
