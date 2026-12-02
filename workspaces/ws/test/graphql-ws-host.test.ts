import type { AddressInfo } from 'node:net';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Injectable, OnBootstrap, Output } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { GraphqlQuery, GraphqlResolver, GraphqlSubscription } from '@leyyo/graphql';
import { GraphqlWsHost } from '@leyyo/graphql-ws';
import { HttpServerHost } from '@leyyo/server';
import { NodeHttpProvider } from '@leyyo/server-node';
import { createClient } from 'graphql-ws';
import WebSocket from 'ws';

@GraphqlResolver()
class GreetingResolver {
  @GraphqlQuery()
  @Output('leyyo.core.PlainText')
  hello(): string {
    return 'hi';
  }

  @GraphqlSubscription()
  @Output('leyyo.core.PlainText')
  async *greetings(): AsyncIterable<string> {
    await Promise.resolve();
    yield 'hi';
  }
}

describe('lifecycle', () => {
  test('[graphql-t234] takes the upgrades after a setup class of the application attached the server in its bootstrap', async () => {
    let http: NodeHttpProvider | undefined;
    @Injectable()
    class GreetingSetup {
      @OnBootstrap()
      attach(): void {
        http = NodeHttpProvider.create()
          .http({ port: 0, host: '127.0.0.1', contextPath: 'greetings' })
          .attach();
      }
    }
    // The setup comes last and says nothing about the order.
    const lifecycle = testTool.lifecycle([
      HttpServerHost,
      GraphqlWsHost,
      GreetingResolver,
      GreetingSetup,
    ]);
    await lifecycle.start();
    try {
      assert.ok(http !== undefined);
      const { port } = http.native.address() as AddressInfo;
      const client = createClient({
        url: `ws://127.0.0.1:${String(port)}/greetings/graphql`,
        retryAttempts: 0,
        webSocketImpl: WebSocket,
      });
      const got: unknown[] = [];
      for await (const event of client.iterate({ query: 'subscription { greetings }' })) {
        got.push(event.data);
      }
      await client.dispose();
      testMatch.same(got, [{ greetings: 'hi' }]);
    } finally {
      await lifecycle.stop();
    }
  });
});
