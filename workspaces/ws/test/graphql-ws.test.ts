import { connect } from 'node:net';
import { afterAll, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import type { DeveloperError } from '@leyyo/core';
import {
  CALL_REQUEST,
  callLanguage,
  config,
  Container,
  defineAslRules,
  defineEnricher,
  Field,
  HIDDEN_ERROR_NAME,
  Input,
  Logger,
  NoInput,
  Output,
  PipelineSettings,
  provider,
  setFqn,
  type HandlerContext,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  GRAPHQL_SIGNAL,
  graphqlEngine,
  GraphqlQuery,
  GraphqlResolver,
  GraphqlSubscription,
} from '@leyyo/graphql';
import { graphqlWs, type GraphqlWsEndpoint } from '@leyyo/graphql-ws';
import { httpServer } from '@leyyo/server';
import { NodeHttpProvider } from '@leyyo/server-node';
import { createClient, type Client } from 'graphql-ws';
import WebSocket from 'ws';

/** The open sources of `quiet`, and the queries `held` waits in. */
const quiet = { live: 0, held: 0, gate: Promise.resolve() };

class TickDto {
  @Field('leyyo.core.Integer')
  n!: number;
}
setFqn(TickDto, 'ws_test.TickDto');

class TickInput {
  @Field('leyyo.core.Integer')
  count!: number;
}
setFqn(TickInput, 'ws_test.TickInput');

/** A propagated context field, as a service declares one. */
const tickTenant = defineAslRules<{ tenantId: string }>('ws_test.Tenant', {
  tenantId: { type: 'leyyo.core.PlainText', propagate: true, maxLength: 64 },
});

/** Whether the endless subscription was stopped after its client left. */
const endless = { isStopped: false };
/** The signal of the subscription that waits for it. */
const waiting: { signal?: AbortSignal } = {};

@GraphqlResolver()
class TickResolver {
  @GraphqlQuery()
  @Output('leyyo.core.PlainText')
  @NoInput()
  whoami(_input: undefined, ctx: HandlerContext): string {
    return ctx.get(CALL_REQUEST).headers['authorization'] ?? 'nobody';
  }

  @GraphqlQuery()
  @Output('leyyo.core.PlainText')
  @NoInput()
  passed(_input: undefined, ctx: HandlerContext): string {
    const { headers } = ctx.get(CALL_REQUEST);
    return JSON.stringify([headers['cookie'], headers['x-forwarded-for'], headers['host']]);
  }

  @GraphqlQuery()
  @Output('leyyo.core.PlainText')
  @NoInput()
  caller(_input: undefined, ctx: HandlerContext): string {
    const { query, ip } = ctx.get(CALL_REQUEST);
    return JSON.stringify([query, ip]);
  }

  @GraphqlQuery()
  @Output('leyyo.core.PlainText')
  @NoInput()
  peer(_input: undefined, ctx: HandlerContext): string {
    const { ip, peer } = ctx.get(CALL_REQUEST);
    return JSON.stringify([ip, peer]);
  }

  @GraphqlQuery()
  @Output('leyyo.core.PlainText')
  tenant(): string {
    return tickTenant.tenantId ?? 'none';
  }

  @GraphqlQuery()
  @Output('leyyo.core.PlainText')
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
  async *failing(): AsyncIterable<TickDto> {
    await testTool.settle(5);
    yield Object.assign(new TickDto(), { n: 1 });
    // Stands in for a driver's error with a message that must not reach the client.
    throw new TypeError('connection to db-7.internal:5432 refused');
  }

  @GraphqlSubscription()
  @Output(TickDto)
  @NoInput()
  async *untilAborted(_input: undefined, ctx: HandlerContext): AsyncIterable<TickDto> {
    const signal = ctx.get(GRAPHQL_SIGNAL);
    waiting.signal = signal;
    yield Object.assign(new TickDto(), { n: 1 });
    await new Promise((resolve) => {
      signal.addEventListener('abort', resolve, { once: true });
    });
  }

  /** Silent: no event, until its signal is aborted. */
  @GraphqlSubscription()
  @Output(TickDto)
  @NoInput()
  async *quiet(_input: undefined, ctx: HandlerContext): AsyncIterable<TickDto> {
    const signal = ctx.get(GRAPHQL_SIGNAL);
    quiet.live++;
    try {
      yield Object.assign(new TickDto(), { n: 1 });
      await new Promise((resolve) => {
        signal.addEventListener('abort', resolve, { once: true });
      });
    } finally {
      quiet.live--;
    }
  }

  /** A query that takes until the test ends it. */
  @GraphqlQuery()
  @Output('leyyo.core.PlainText')
  async held(): Promise<string> {
    quiet.held++;
    await quiet.gate;
    return 'held';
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
let closingEndpoint: GraphqlWsEndpoint;
let tinyEndpoint: GraphqlWsEndpoint;
let turkishEndpoint: GraphqlWsEndpoint;

/** The language a caller middleware would read from the request, set for the operation. */
const turkishDef = defineEnricher({ fqn: 'ws_test.Turkish', contexts: ['graphql'] });
turkishDef.setCallback(() => {
  callLanguage.set('tr');
});
const APP = 'https://app.test';

/** A client of graphql-transport-ws, with the payload of its connection_init. */
const clientOf = (
  params: Record<string, unknown> = {},
  headers: Record<string, string> = {},
  to = url,
  isKept = false,
): Client =>
  createClient({
    url: to,
    // By default the client closes its connection once no operation is left.
    lazy: !isKept,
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
  // Cuts a client that never answers the close after 100 ms; closed by its test.
  closingEndpoint = graphqlWs.mount(
    graphqlEngine.create({
      resolvers: [TickResolver],
      container: new Container({ classes: [TickResolver] }),
    }),
    { path: '/closing', closeTimeoutMs: 100 },
  );
  // Takes no more than 64 bytes waiting to go out.
  tinyEndpoint = graphqlWs.mount(
    graphqlEngine.create({
      resolvers: [TickResolver],
      container: new Container({ classes: [TickResolver] }),
    }),
    { path: '/tiny', maxBufferedBytes: 64 },
  );
  // Its operations run in Turkish, as a caller middleware would set it.
  turkishEndpoint = graphqlWs.mount(
    graphqlEngine.create({
      resolvers: [TickResolver],
      container: new Container({ classes: [TickResolver] }),
      pipeline: new PipelineSettings().use(turkishDef),
    }),
    { path: '/turkish' },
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
  await tinyEndpoint.close();
  await turkishEndpoint.close();
  await httpServer.close();
  httpServer.$testReset();
  provider.$testClear('http-server');
});

describe('subscriptions over WebSocket', () => {
  test('[graphql-t181] a subscription sends its events until it ends; a query answers once', async () => {
    const client = clientOf();
    const events = await all(client.iterate({ query: 'subscription { ticks(count: 3) { n } }' }));
    testMatch.same(
      events.map((e) => e.data),
      [{ ticks: { n: 1 } }, { ticks: { n: 2 } }, { ticks: { n: 3 } }],
    );
    testMatch.same(await all(client.iterate({ query: '{ whoami }' })), [
      { data: { whoami: 'nobody' } },
    ]);
    await client.dispose();
  });

  test('[graphql-t182] the connection_init payload is in the caller request, over the headers', async () => {
    const client = clientOf({ Authorization: 'Bearer t-1' });
    testMatch.same(await all(client.iterate({ query: '{ whoami }' })), [
      { data: { whoami: 'Bearer t-1' } },
    ]);
    await client.dispose();
  });

  test('[graphql-t183] a client that stops stops the resolver', async () => {
    const client = clientOf();
    for await (const event of client.iterate({ query: 'subscription { forever { n } }' })) {
      testMatch.same(event.data, { forever: { n: 1 } });
      break;
    }
    await vi.waitFor(
      () => {
        assert.equal(endless.isStopped, true);
      },
      { timeout: 1000 },
    );
    await client.dispose();
  });

  test('[graphql-t219] the query and the address of the upgrade request reach the caller request', async () => {
    const client = clientOf({}, {}, `${url}?client=web&v=2`);
    testMatch.same(await all(client.iterate({ query: '{ caller }' })), [
      { data: { caller: JSON.stringify([{ client: 'web', v: '2' }, '127.0.0.1']) } },
    ]);
    await client.dispose();
  });

  test("[graphql-t224] the peer is the upgrade's socket address; a client's X-Forwarded-For never changes it", async () => {
    const client = clientOf(
      { 'X-Forwarded-For': '203.0.113.7' },
      { 'x-forwarded-for': '203.0.113.7', 'x-real-ip': '203.0.113.7' },
    );
    testMatch.same(await all(client.iterate({ query: '{ peer }' })), [
      { data: { peer: JSON.stringify(['127.0.0.1', '127.0.0.1']) } },
    ]);
    await client.dispose();
  });

  test('[graphql-t184] browsers of other origins are refused; mounting needs an HTTP server', async () => {
    const client = clientOf({}, { origin: 'https://evil.test' });
    await assert.rejects(all(client.iterate({ query: '{ whoami }' })));
    await client.dispose();
    const allowed = clientOf({}, { origin: APP });
    assert.equal((await all(allowed.iterate({ query: '{ whoami }' }))).length, 1);
    await allowed.dispose();
    provider.$testClear('http-server');
    const error = testTool.errorOf(() =>
      graphqlWs.mount(graphqlEngine.create({ resolvers: [TickResolver] })),
    );
    assert.equal((error as DeveloperError).code, 'leyyo.graphql.no-server');
  });
});

describe('answers in parts', () => {
  test('[graphql-t185] a query with @defer sends its first result, then each later part', async () => {
    const client = clientOf();
    const payloads = await all(client.iterate({ query: '{ whoami ... @defer { later } }' }));
    assert.ok(payloads.length > 1);
    testMatch.like(payloads[0], { data: { whoami: 'nobody' } });
    assert.ok(JSON.stringify(payloads.slice(1)).includes('"later":"late"'));
    await client.dispose();
  });
});

describe('guards of the connection', () => {
  test('[graphql-t186] connection_init sets only the credential headers the upgrade request lacks', async () => {
    const client = clientOf(
      {
        Authorization: 'Bearer init',
        cookie: 'session=x',
        'X-Forwarded-For': '6.6.6.6',
        host: 'x',
      },
      { authorization: 'Bearer upgrade' },
    );
    testMatch.same(await all(client.iterate({ query: '{ whoami passed }' })), [
      {
        data: {
          whoami: 'Bearer upgrade',
          passed: JSON.stringify([undefined, undefined, `127.0.0.1:${String(port)}`]),
        },
      },
    ]);
    await client.dispose();
  });

  test('[graphql-t187] without allowedOrigins only a browser of the same origin connects', async () => {
    const other = clientOf({}, { origin: 'https://evil.test' }, openUrl);
    await assert.rejects(all(other.iterate({ query: '{ whoami }' })));
    await other.dispose();
    const same = clientOf({}, { origin: `http://127.0.0.1:${String(port)}` }, openUrl);
    assert.equal((await all(same.iterate({ query: '{ whoami }' }))).length, 1);
    await same.dispose();
  });

  test('[graphql-t188] a connection runs at most maxOperations operations at once', async () => {
    const client = clientOf({}, {}, openUrl);
    const running = client.iterate({ query: 'subscription { forever { n } }' });
    await running.next();
    await assert.rejects(all(client.iterate({ query: '{ whoami }' })));
    await running.return?.();
    await vi.waitFor(async () => {
      assert.equal((await all(client.iterate({ query: '{ whoami }' }))).length, 1);
    });
    await client.dispose();
  });

  test('[graphql-t265] the source of a silent subscription ends when its client completes it, on a connection that stays open', async () => {
    const client = clientOf({}, {}, url, true);
    for (let round = 0; round < 5; round++) {
      const running = client.iterate({ query: 'subscription { quiet { n } }' });
      await running.next();
      assert.equal(quiet.live, 1);
      await running.return?.();
      await vi.waitFor(() => {
        assert.equal(quiet.live, 0);
      });
    }
    await client.dispose();
  });

  test('[graphql-t266] an operation the client completed counts for maxOperations until its work ends', async () => {
    let release = (): void => undefined;
    quiet.gate = new Promise((resolve) => {
      release = resolve;
    });
    const client = clientOf({}, {}, openUrl, true);
    const running = client.iterate({ query: '{ held }' });
    void running.next().catch(() => undefined);
    await vi.waitFor(() => {
      assert.equal(quiet.held, 1);
    });
    await running.return?.();
    await assert.rejects(all(client.iterate({ query: '{ whoami }' })));
    release();
    await vi.waitFor(async () => {
      assert.equal((await all(client.iterate({ query: '{ whoami }' }))).length, 1);
    });
    await client.dispose();
  });

  test('[graphql-t189] a refused origin that resets the connection never ends the process', async () => {
    for (let index = 0; index < 5; index += 1) {
      await resetUpgrade(openEndpoint.path, 'https://evil.test');
    }
    // Time for the server to see the resets.
    await new Promise((resolve) => setTimeout(resolve, 50));
    const client = clientOf({}, {}, openUrl);
    assert.equal((await all(client.iterate({ query: '{ whoami }' }))).length, 1);
    await client.dispose();
  });

  test('[graphql-t190] the baggage of an untrusted caller never reaches the operation, by default', async () => {
    const client = clientOf({}, { baggage: 'ws_test.Tenant.tenantId=%22t-9%22' });
    testMatch.same(await all(client.iterate({ query: '{ tenant }' })), [
      { data: { tenant: 'none' } },
    ]);
    await client.dispose();
  });

  test('[graphql-t191] a trusted caller (SERVER_IS_BAGGAGE_TRUSTED) sets the propagated fields', async () => {
    config.$testReset();
    config.load({ sources: [testTool.source({ SERVER_IS_BAGGAGE_TRUSTED: true })] });
    try {
      const client = clientOf({}, { baggage: 'ws_test.Tenant.tenantId=%22t-9%22' });
      testMatch.same(await all(client.iterate({ query: '{ tenant }' })), [
        { data: { tenant: 't-9' } },
      ]);
      await client.dispose();
    } finally {
      config.$testReset();
      config.load({ sources: [testTool.source()] });
    }
  });

  test('[graphql-t192] without a setting of the HTTP server, PROPAGATION_TRUSTED_KINDS with graphql decides', async () => {
    const tenantOf = async (): Promise<unknown> => {
      const client = clientOf({}, { baggage: 'ws_test.Tenant.tenantId=%22t-9%22' });
      const payloads = await all(client.iterate({ query: '{ tenant }' }));
      await client.dispose();
      return payloads;
    };
    try {
      config.$testReset();
      config.load({ sources: [testTool.source({ PROPAGATION_TRUSTED_KINDS: 'event' }, 'env')] });
      testMatch.same(await tenantOf(), [{ data: { tenant: 'none' } }]);
      config.$testReset();
      config.load({
        sources: [testTool.source({ PROPAGATION_TRUSTED_KINDS: 'event;graphql' }, 'env')],
      });
      testMatch.same(await tenantOf(), [{ data: { tenant: 't-9' } }]);
    } finally {
      config.$testReset();
      config.load({ sources: [testTool.source()] });
    }
  });
});

describe('failures', () => {
  test('[graphql-t193] an error after the first event is answered as the HTTP path answers it: a 5xx without its message', async () => {
    const client = clientOf();
    const payloads = await all(client.iterate({ query: 'subscription { failing { n } }' }));
    testMatch.same(payloads[0]?.data, { failing: { n: 1 } });
    const error = payloads[1]?.errors?.[0];
    assert.equal(error?.message, 'Internal error');
    testMatch.like(error.extensions, { name: HIDDEN_ERROR_NAME, status: 500 });
    assert.ok(!JSON.stringify(payloads).includes('db-7'));
    await client.dispose();
  });

  test('[graphql-t194] a broken socket is logged by the leyyo logger, never the console, and its close reason says nothing of it', async () => {
    const lines: unknown[][] = [];
    // `error` is a getter that gives the method; typed as a plain property to spy on its getter.
    const proto = Logger.prototype as unknown as { readonly error: unknown };
    const logged = vi.spyOn(proto, 'error', 'get').mockReturnValue((...args: unknown[]) => {
      lines.push(args);
    });
    const printed = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const socket = connect(port, '127.0.0.1');
      socket.on('error', () => undefined);
      const answered: Buffer[] = [];
      socket.on('data', (chunk: Buffer) => {
        answered.push(chunk);
      });
      const closed = new Promise<void>((resolve) => {
        socket.once('close', () => {
          resolve();
        });
      });
      socket.write(
        `GET ${endpoint.path} HTTP/1.1\r\nHost: 127.0.0.1:${String(port)}\r\nConnection: Upgrade\r\n` +
          'Upgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: graphql-transport-ws\r\n' +
          'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n',
      );
      await vi.waitFor(() => {
        assert.ok(Buffer.concat(answered).toString('latin1').includes('101 Switching'));
      });
      // A client frame without a mask breaks the protocol (RFC 6455, 5.1): the socket fails.
      socket.write(Buffer.from([0x81, 0x01, 0x61]));
      await closed;
      await vi.waitFor(() => {
        assert.ok(lines.some((l) => l[0] === 'websocket connection failed'));
      });
      assert.equal(printed.mock.calls.length, 0);
      assert.ok(!Buffer.concat(answered).toString('latin1').includes('MASK'));
    } finally {
      logged.mockRestore();
      printed.mockRestore();
    }
  });
});

describe('ends of an operation', () => {
  test('[graphql-t195] a client that stops a subscription aborts its signal', async () => {
    const client = clientOf();
    for await (const event of client.iterate({ query: 'subscription { untilAborted { n } }' })) {
      testMatch.same(event.data, { untilAborted: { n: 1 } });
      assert.equal(waiting.signal?.aborted, false);
      break;
    }
    await vi.waitFor(
      () => {
        assert.equal(waiting.signal?.aborted, true);
      },
      { timeout: 1000 },
    );
    await client.dispose();
  });

  test('[graphql-t196] close cuts a client that never answers the close after closeTimeoutMs', async () => {
    const socket = connect(port, '127.0.0.1');
    socket.on('error', () => undefined);
    const answered: Buffer[] = [];
    socket.on('data', (chunk: Buffer) => {
      answered.push(chunk);
    });
    const closed = new Promise<void>((resolve) => {
      socket.once('close', () => {
        resolve();
      });
    });
    socket.write(
      `GET ${closingEndpoint.path} HTTP/1.1\r\nHost: 127.0.0.1:${String(port)}\r\nConnection: Upgrade\r\n` +
        'Upgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: graphql-transport-ws\r\n' +
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n',
    );
    await vi.waitFor(() => {
      assert.ok(Buffer.concat(answered).toString('latin1').includes('101 Switching'));
    });
    // The client never answers the close frame; ws alone would wait 30 seconds for it.
    const startedAt = performance.now();
    await closingEndpoint.close();
    assert.ok(performance.now() - startedAt < 2_000);
    await closed;
  });
});

describe('slow clients and languages', () => {
  test('[graphql-t197] past maxBufferedBytes the connection is closed with 1013 instead of buffering', async () => {
    const socket = new WebSocket(
      `ws://127.0.0.1:${String(port)}${tinyEndpoint.path}`,
      'graphql-transport-ws',
    );
    const closed = new Promise<{ code: number; reason: string }>((resolve) => {
      socket.once('close', (code, reason) => {
        resolve({ code, reason: String(reason) });
      });
    });
    socket.on('message', (data: Buffer) => {
      const message = JSON.parse(data.toString('utf8')) as { type: string };
      if (message.type === 'connection_ack') {
        // Its answer (the headers of the upgrade) is longer than 64 bytes.
        socket.send(
          JSON.stringify({ id: '1', type: 'subscribe', payload: { query: '{ passed }' } }),
        );
      }
    });
    socket.once('open', () => {
      socket.send(JSON.stringify({ type: 'connection_init' }));
    });
    testMatch.same(await closed, { code: 1013, reason: 'too much buffered' });
  });

  test('[graphql-t198] a payload names the language of a call that set one in extensions.language', async () => {
    const turkish = clientOf({}, {}, `ws://127.0.0.1:${String(port)}${turkishEndpoint.path}`);
    testMatch.same(await all(turkish.iterate({ query: '{ whoami }' })), [
      { data: { whoami: 'nobody' }, extensions: { language: 'tr' } },
    ]);
    const events = await all(turkish.iterate({ query: 'subscription { ticks(count: 2) { n } }' }));
    testMatch.same(
      events.map((e) => e.extensions),
      [{ language: 'tr' }, { language: 'tr' }],
    );
    await turkish.dispose();
    // A call without a language of its own names none; a hidden 5xx none either.
    const plain = clientOf();
    testMatch.same(await all(plain.iterate({ query: '{ whoami }' })), [
      { data: { whoami: 'nobody' } },
    ]);
    const failed = await all(plain.iterate({ query: 'subscription { failing { n } }' }));
    assert.equal(failed[1]?.extensions, undefined);
    await plain.dispose();
  });
});
