import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DeveloperError } from '@leyyo/core';
import {
  CALL_REQUEST,
  config,
  Container,
  Field,
  Input,
  Output,
  provider,
  setFqn,
  type ConfigSource,
  type HandlerContext,
} from '@leyyo/core';
import { graphqlEngine, GraphqlQuery, GraphqlResolver, GraphqlSubscription } from '@leyyo/graphql';
import { graphqlWs, type GraphqlWsEndpoint } from '@leyyo/graphql-ws';
import { httpServer } from '@leyyo/server';
import { NodeHttpProvider } from '@leyyo/server-node';
import { createClient, type Client } from 'graphql-ws';
import WebSocket from 'ws';

class TickDto {
  @Field('integer') n!: number;
}
setFqn(TickDto, 'ws_test.TickDto');

class TickInput {
  @Field('integer') count!: number;
}
setFqn(TickInput, 'ws_test.TickInput');

/** Whether the endless subscription was stopped after its client left. */
const endless = { isStopped: false };

@GraphqlResolver()
class TickResolver {
  @GraphqlQuery()
  @Output('text')
  whoami(_input: unknown, ctx: HandlerContext): string {
    return ctx.get(CALL_REQUEST).headers['authorization'] ?? 'nobody';
  }

  @GraphqlQuery()
  @Output('text')
  async later(): Promise<string> {
    await new Promise((resolve) => setTimeout(resolve, 5));
    return 'late';
  }

  @GraphqlSubscription()
  @Input(TickInput)
  @Output(TickDto)
  async *ticks(input: TickInput): AsyncIterable<TickDto> {
    for (let n = 1; n <= input.count; n++) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      yield Object.assign(new TickDto(), { n });
    }
  }

  @GraphqlSubscription()
  @Output(TickDto)
  async *forever(): AsyncIterable<TickDto> {
    try {
      for (let n = 1; ; n++) {
        await new Promise((resolve) => setTimeout(resolve, 5));
        yield Object.assign(new TickDto(), { n });
      }
    } finally {
      endless.isStopped = true;
    }
  }
}

let url = '';
let endpoint: GraphqlWsEndpoint;
const APP = 'https://app.test';

/** A client of graphql-transport-ws, with the payload of its connection_init. */
const clientOf = (params: Record<string, unknown> = {}, origin?: string): Client =>
  createClient({
    url,
    connectionParams: params,
    retryAttempts: 0,
    webSocketImpl: class extends WebSocket {
      constructor(address: string, protocols?: string | string[]) {
        super(address, protocols, origin === undefined ? {} : { headers: { origin } });
      }
    },
  });

async function all<T>(items: AsyncIterable<T>): Promise<T[]> {
  const got: T[] = [];
  for await (const item of items) {
    got.push(item);
  }
  return got;
}

beforeAll(async () => {
  const empty: ConfigSource = { name: 'empty', keys: () => [], get: () => undefined };
  config.load({ sources: [empty] });
  const http = NodeHttpProvider.create()
    .http({ port: 0, host: '127.0.0.1', contextPath: 'ticks' })
    .attach();
  httpServer.mount({ controllers: [] });
  endpoint = graphqlWs.mount(
    graphqlEngine.create({
      resolvers: [TickResolver],
      container: new Container({ classes: [TickResolver] }),
    }),
    { allowedOrigins: [APP] },
  );
  const address = await http.listen();
  url = `ws://127.0.0.1:${String(address.port)}${endpoint.path}`;
});

afterAll(async () => {
  config.$testReset();
  await endpoint.close();
  await httpServer.close();
  httpServer.$testReset();
  provider.$testClear('http-server');
});

describe('[2.1] subscriptions over WebSocket', () => {
  it('[2.1.1] a subscription sends its events until it ends; a query answers once', async () => {
    const client = clientOf();
    const events = await all(client.iterate({ query: 'subscription { ticks(count: 3) { n } }' }));
    expect(events.map((e) => e.data)).toEqual([
      { ticks: { n: 1 } },
      { ticks: { n: 2 } },
      { ticks: { n: 3 } },
    ]);
    expect(await all(client.iterate({ query: '{ whoami }' }))).toEqual([
      { data: { whoami: 'nobody' } },
    ]);
    await client.dispose();
  });

  it('[2.1.2] the connection_init payload is in the caller request, over the headers', async () => {
    const client = clientOf({ Authorization: 'Bearer t-1' });
    expect(await all(client.iterate({ query: '{ whoami }' }))).toEqual([
      { data: { whoami: 'Bearer t-1' } },
    ]);
    await client.dispose();
  });

  it('[2.1.3] a client that stops stops the resolver', async () => {
    const client = clientOf();
    for await (const event of client.iterate({ query: 'subscription { forever { n } }' })) {
      expect(event.data).toEqual({ forever: { n: 1 } });
      break;
    }
    await expect.poll(() => endless.isStopped, { timeout: 1000 }).toBe(true);
    await client.dispose();
  });

  it('[2.1.4] browsers of other origins are refused; mounting needs an HTTP server', async () => {
    const client = clientOf({}, 'https://evil.test');
    await expect(all(client.iterate({ query: '{ whoami }' }))).rejects.toBeDefined();
    await client.dispose();
    const allowed = clientOf({}, APP);
    expect(await all(allowed.iterate({ query: '{ whoami }' }))).toHaveLength(1);
    await allowed.dispose();
    provider.$testClear('http-server');
    let error: unknown;
    try {
      graphqlWs.mount(graphqlEngine.create({ resolvers: [TickResolver] }));
    } catch (e) {
      error = e;
    }
    expect((error as DeveloperError).code).toBe('leyyo.graphql.no-server');
  });
});

describe('[2.2] answers in parts', () => {
  it('[2.2.1] a query with @defer sends its first result, then each later part', async () => {
    const client = clientOf();
    const payloads = await all(client.iterate({ query: '{ whoami ... @defer { later } }' }));
    expect(payloads.length).toBeGreaterThan(1);
    expect(payloads[0]).toMatchObject({ data: { whoami: 'nobody' } });
    expect(JSON.stringify(payloads.slice(1))).toContain('"later":"late"');
    await client.dispose();
  });
});
