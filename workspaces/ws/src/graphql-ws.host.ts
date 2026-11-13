import { Injectable, OnBootstrap, OnDrain } from '@leyyo/core';
import { graphqlEngine, resolverClasses } from '@leyyo/graphql';
import { graphqlWs, type GraphqlWsEndpoint } from './graphql-ws.ts';

/**
 * Puts the subscriptions endpoint into the lifecycle: at bootstrap, before `HttpServerHost` starts
 * the server, it builds the runtime of every `@GraphqlResolver` and takes the WebSocket upgrades
 * of `/graphql` when the schema has a subscription; it closes the connections when the
 * application drains. Add it next to `GraphqlHttpHost`; mount by hand (`graphqlWs.mount`) for
 * other options, without it.
 */
@Injectable()
export class GraphqlWsHost {
  private _endpoint: GraphqlWsEndpoint | undefined;

  /**
   * Builds the runtime and takes the upgrades; nothing without a subscription.
   * @throws {DeveloperError} `leyyo.graphql.no-server` and the errors of `graphqlEngine.create`.
   */
  @OnBootstrap()
  serve(): void {
    if (resolverClasses().length === 0) {
      return;
    }
    const runtime = graphqlEngine.create();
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
