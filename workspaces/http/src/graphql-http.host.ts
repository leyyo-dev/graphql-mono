import { Injectable, OnBootstrap } from '@leyyo/core';
import { graphqlEngine, resolverClasses } from '@leyyo/graphql';
import { graphqlHttp } from './graphql-http.ts';

/**
 * Puts the GraphQL endpoint into the lifecycle: at bootstrap, before `HttpServerHost` starts the
 * server, it builds the runtime of every `@GraphqlResolver` and mounts it at `/graphql`. Add it to
 * the container next to `HttpServerHost`; mount by hand (`graphqlHttp.mount`) for another path or
 * other options, without it.
 */
@Injectable()
export class GraphqlHttpHost {
  /**
   * Builds the runtime and adds its routes; nothing without resolvers.
   * @throws {DeveloperError} `leyyo.graphql.no-server` when there are resolvers but no HTTP
   * server, and the errors of `graphqlEngine.create`.
   */
  @OnBootstrap()
  serve(): void {
    if (resolverClasses().length === 0) {
      return;
    }
    graphqlHttp.mount(graphqlEngine.create());
  }
}
