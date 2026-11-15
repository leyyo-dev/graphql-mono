import { connect } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DeveloperError } from '@leyyo/core';
import {
  CALL_REQUEST,
  config,
  Container,
  defineAslRules,
  Field,
  Input,
  Output,
  provider,
  setFqn,
  type HandlerContext,
} from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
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

/** A propagated context field, as a service declares one. */
const tickTenant = defineAslRules<{ tenantId: string }>('ws_test.Tenant', {
  tenantId: { type: 'text', propagate: true },
});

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
  passed(_input: unknown, ctx: HandlerContext): string {
    const { headers } = ctx.get(CALL_REQUEST);
    return JSON.stringify([headers['cookie'], headers['x-forwarded-for'], headers['host']]);
  }

  @GraphqlQuery()
  @Output('text')
  tenant(): string {
    return tickTenant.tenantId ?? 'none';
  }

  @GraphqlQuery()
  @Output('text')
  async later(): Promise<string> {
    await testTool.settle(5);
    return 'late';
  }

  @GraphqlSubscription()
  @Input(TickInput)
  @Output(TickDto)
  async *ticks(input: TickInput): AsyncIterable<TickDto> {
    for (let n = 1; n <= input.count; n++) {
      await testTool.settle(5);
      yield Object.assign(new TickDto(), { n });
    }
  }

  @GraphqlSubscription()
  @Output(TickDto)
  async *forever(): AsyncIterable<TickDto> {
    try {
      for (let n = 1; ; n++) {
        await testTool.settle(5);
        yield Object.assign(new TickDto(), { n });
      }
    } finally {
      endless.isStopped = true;
    }
  }
}

let url = '';
let openUrl = '';
let port = 0;
let endpoint: GraphqlWsEndpoint;
let openEndpoint: GraphqlWsEndpoint;
const APP = 'https://app.test';

/** A client of graphql-transport-ws, with the payload of its connection_init. */
const clientOf = (
  params: Record<string, unknown> = {},
  headers: Record<string, string> = {},
  to = url,
): Client =>
  createClient({
    url: to,
    connectionParams: params,
    retryAttempts: 0,
    webSocketImpl: class extends WebSocket {
      constructor(address: string, protocols?: string | string[]) {
        super(address, protocols, { headers });
      }
    },
  });

/**
 * Sends an upgrade by hand and resets the connection (TCP RST) as soon as the server answers, as
 * a client that goes away does; resolves once the socket closed.
 */
function resetUpgrade(path: string, origin: string): Promise<void> {
  const socket = connect(port, '127.0.0.1');
  socket.on('error', () => undefined);
  socket.once('data', () => {
    socket.resetAndDestroy();
  });
  const closed = new Promise<void>((resolve) => {
    socket.once('close', () => {
      resolve();
    });
  });
  socket.write(
    `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${String(port)}\r\nConnection: Upgrade\r\n` +
      'Upgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: graphql-transport-ws\r\n' +
      `Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nOrigin: ${origin}\r\n\r\n`,
  );
  return closed;
}

async function all<T>(items: AsyncIterable<T>): Promise<T[]> {
  const got: T[] = [];
  for await (const item of items) {
    got.push(item);
  }
  return got;
}

beforeAll(async () => {
  config.load({ sources: [testTool.source()] });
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
  // Without allowedOrigins, and one operation at a time.
  openEndpoint = graphqlWs.mount(
    graphqlEngine.create({
      resolvers: [TickResolver],
      container: new Container({ classes: [TickResolver] }),
    }),
    { path: '/open', maxOperations: 1 },
  );
  const address = await http.listen();
  port = address.port;
  url = `ws://127.0.0.1:${String(address.port)}${endpoint.path}`;
  openUrl = `ws://127.0.0.1:${String(address.port)}${openEndpoint.path}`;
});

afterAll(async () => {
  config.$testReset();
  await endpoint.close();
  await openEndpoint.close();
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
    const client = clientOf({}, { origin: 'https://evil.test' });
    await expect(all(client.iterate({ query: '{ whoami }' }))).rejects.toBeDefined();
    await client.dispose();
    const allowed = clientOf({}, { origin: APP });
    expect(await all(allowed.iterate({ query: '{ whoami }' }))).toHaveLength(1);
    await allowed.dispose();
    provider.$testClear('http-server');
    const error = testTool.errorOf(() =>
      graphqlWs.mount(graphqlEngine.create({ resolvers: [TickResolver] })),
    );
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

describe('[2.3] guards of the connection', () => {
  it('[2.3.1] connection_init sets only the credential headers the upgrade request lacks', async () => {
    const client = clientOf(
      {
        Authorization: 'Bearer init',
        cookie: 'session=x',
        'X-Forwarded-For': '6.6.6.6',
        host: 'x',
      },
      { authorization: 'Bearer upgrade' },
    );
    expect(await all(client.iterate({ query: '{ whoami passed }' }))).toEqual([
      {
        data: {
          whoami: 'Bearer upgrade',
          passed: JSON.stringify([undefined, undefined, `127.0.0.1:${String(port)}`]),
        },
      },
    ]);
    await client.dispose();
  });

  it('[2.3.2] without allowedOrigins only a browser of the same origin connects', async () => {
    const other = clientOf({}, { origin: 'https://evil.test' }, openUrl);
    await expect(all(other.iterate({ query: '{ whoami }' }))).rejects.toBeDefined();
    await other.dispose();
    const same = clientOf({}, { origin: `http://127.0.0.1:${String(port)}` }, openUrl);
    expect(await all(same.iterate({ query: '{ whoami }' }))).toHaveLength(1);
    await same.dispose();
  });

  it('[2.3.3] a connection runs at most maxOperations operations at once', async () => {
    const client = clientOf({}, {}, openUrl);
    const running = client.iterate({ query: 'subscription { forever { n } }' });
    await running.next();
    await expect(all(client.iterate({ query: '{ whoami }' }))).rejects.toBeDefined();
    await running.return?.();
    await expect
      .poll(async () => (await all(client.iterate({ query: '{ whoami }' }))).length)
      .toBe(1);
    await client.dispose();
  });

  it('[2.3.4] a refused origin that resets the connection never ends the process', async () => {
    for (let index = 0; index < 5; index += 1) {
      await resetUpgrade(openEndpoint.path, 'https://evil.test');
    }
    // Time for the server to see the resets.
    await new Promise((resolve) => setTimeout(resolve, 50));
    const client = clientOf({}, {}, openUrl);
    expect(await all(client.iterate({ query: '{ whoami }' }))).toHaveLength(1);
    await client.dispose();
  });

  it('[2.3.5] the baggage of an untrusted caller never reaches the operation, by default', async () => {
    const client = clientOf({}, { baggage: 'ws_test.Tenant.tenantId=%22t-9%22' });
    expect(await all(client.iterate({ query: '{ tenant }' }))).toEqual([
      { data: { tenant: 'none' } },
    ]);
    await client.dispose();
  });

  it('[2.3.6] a trusted caller (SERVER_IS_BAGGAGE_TRUSTED) sets the propagated fields', async () => {
    config.$testReset();
    config.load({ sources: [testTool.source({ SERVER_IS_BAGGAGE_TRUSTED: true })] });
    try {
      const client = clientOf({}, { baggage: 'ws_test.Tenant.tenantId=%22t-9%22' });
      expect(await all(client.iterate({ query: '{ tenant }' }))).toEqual([
        { data: { tenant: 't-9' } },
      ]);
      await client.dispose();
    } finally {
      config.$testReset();
      config.load({ sources: [testTool.source()] });
    }
  });
});
