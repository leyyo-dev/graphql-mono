import { containerOf, Injectable, OnDrain, OnReady } from '@leyyo/core';
import { graphqlEngine, graphqlLazy, resolverClasses } from '@leyyo/graphql';
import { HttpServerHost } from '@leyyo/server';
import { graphqlWs, type GraphqlWsEndpoint } from './graphql-ws.ts';

/**
 * Puts the subscriptions endpoint into the lifecycle: when the application gets ready, after the
 * bootstrap hooks attached the HTTP server and before `HttpServerHost` starts it, it builds the
 * runtime of the `@GraphqlResolver` classes of the application it runs in (those of its
 * container) and takes the WebSocket upgrades of `/graphql` when the schema has a subscription; it
 * closes the connections when the application drains. Add it next to `GraphqlHttpHost`; mount by
 * hand (`graphqlWs.mount`) for other options, without it.
 */
@Injectable()
export class GraphqlWsHost {
  private _endpoint: GraphqlWsEndpoint | undefined;

  /**
   * Builds the runtime and takes the upgrades; nothing without a subscription.
   * @throws {DeveloperError} `leyyo.graphql.no-server` and the errors of `graphqlEngine.create`.
   */
  @OnReady({ before: [HttpServerHost] })
  serve(): void {
    const container = containerOf(this);
    if (resolverClasses(container).length === 0 && !graphqlLazy.isRecorded) {
      return;
    }
    const runtime = graphqlEngine.create({ container });
    if (
      runtime.schema.getSubscriptionType() !== undefined &&
      runtime.schema.getSubscriptionType() !== null
    ) {
      this._endpoint = graphqlWs.mount(runtime);
    }
  }

  /** Closes the connections. */
  @OnDrain()
  async stop(): Promise<void> {
    await this._endpoint?.close();
    this._endpoint = undefined;
  }
}
