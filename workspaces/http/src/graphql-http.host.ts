import { containerOf, Injectable, OnReady } from '@leyyo/core';
import { graphqlEngine, graphqlLazy, resolverClasses } from '@leyyo/graphql';
import { HttpServerHost } from '@leyyo/server';
import { graphqlHttp } from './graphql-http.ts';

/**
 * Puts the GraphQL endpoint into the lifecycle: when the application gets ready, after the
 * bootstrap hooks attached the HTTP server (a setup class of the application may attach it in its
 * own `@OnBootstrap`, in any order, without a `before:`) and before `HttpServerHost` starts it, it
 * builds the runtime of the `@GraphqlResolver` classes of the application it runs in (those of its
 * container, not every resolver of the process) and mounts it at `/graphql`. Add it to the
 * container next to `HttpServerHost`; mount by hand (`graphqlHttp.mount`) for another path or
 * other options, without it.
 */
@Injectable()
export class GraphqlHttpHost {
  /**
   * Builds the runtime and adds its routes; nothing without resolvers.
   * @throws {DeveloperError} `leyyo.graphql.no-server` when there are resolvers but no HTTP
   * server, and the errors of `graphqlEngine.create`.
   */
  @OnReady({ before: [HttpServerHost] })
  serve(): void {
    const container = containerOf(this);
    if (resolverClasses(container).length === 0 && !graphqlLazy.isRecorded) {
      return;
    }
    graphqlHttp.mount(graphqlEngine.create({ container }));
  }
}
