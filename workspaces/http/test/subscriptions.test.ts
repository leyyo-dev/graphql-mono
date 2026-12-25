import { afterAll, afterEach, beforeAll, beforeEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  config,
  Container,
  Field,
  Input,
  NoInput,
  Output,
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
import { graphqlHttp, SubscriptionLimitError } from '@leyyo/graphql-http';
import { httpServer } from '@leyyo/server';
import { NodeHttpProvider } from '@leyyo/server-node';

class CountDto {
  @Field('leyyo.core.Integer')
  count!: number;
}
setFqn(CountDto, 'http_test.CountDto');

/** The sources open now. */
let live = 0;

@GraphqlResolver()
class QuietResolver {
  @GraphqlQuery()
  @Output('string')
  hello(): string {
    return 'hi';
  }

  /** One event, then silence until the client leaves. */
  @GraphqlSubscription()
  @Output('leyyo.core.Integer')
  @NoInput()
  async *quiet(_input: undefined, ctx: HandlerContext): AsyncIterable<number> {
    const signal = ctx.get(GRAPHQL_SIGNAL);
    live++;
    try {
      yield 1;
      await new Promise((resolve) => {
        signal.addEventListener('abort', resolve, { once: true });
      });
    } finally {
      live--;
    }
  }

  @GraphqlSubscription()
  @Input(CountDto)
  @Output('leyyo.core.Integer')
  async *upTo(input: CountDto): AsyncIterable<number> {
    for (let n = 1; n <= input.count; n++) {
      await testTool.settle(1);
      yield n;
    }
  }
}

let http: NodeHttpProvider;
let url = '';
/** `maxSubscriptions` of the next mount. */
let maxSubscriptions = 3;

beforeEach(async () => {
  config.load({ sources: [testTool.source()] });
  http = NodeHttpProvider.create()
    .http({ port: 0, host: '127.0.0.1', contextPath: 'quiet' })
    .attach();
  httpServer.mount({ controllers: [] });
  graphqlHttp.mount(
    graphqlEngine.create({
      resolvers: [QuietResolver],
      container: new Container({ classes: [QuietResolver] }),
    }),
    { maxSubscriptions },
  );
  const address = await http.listen();
  url = `http://127.0.0.1:${String(address.port)}/quiet/graphql`;
});

afterEach(async () => {
  await http.close();
  httpServer.$testReset();
  provider.$testReset();
  config.$testReset();
  live = 0;
});

/** Asks for `query` in parts. */
const ask = (query: string, signal?: AbortSignal): Promise<Response> =>
  fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'multipart/mixed' },
    body: JSON.stringify({ query }),
    ...(signal === undefined ? {} : { signal }),
  });

/** Waits until `isTrue`, at most a second. */
async function until(isTrue: () => boolean): Promise<void> {
  for (let round = 0; round < 100 && !isTrue(); round++) {
    await testTool.settle(10);
  }
}

describe('subscriptions over multipart/mixed', () => {
  test('[graphql-t262] the source of a silent subscription ends when its client leaves, not at its next event', async () => {
    const client = new AbortController();
    const reply = await ask('subscription { quiet }', client.signal);
    assert.equal(reply.status, 200);
    const first = await reply.body?.getReader().read();
    assert.ok(new TextDecoder().decode(first?.value as Uint8Array).includes('"quiet":1'));
    assert.equal(live, 1);
    client.abort();
    await until(() => live === 0);
    assert.equal(live, 0);
  });

  test('[graphql-t263] one subscription more than maxSubscriptions is a 429; a place comes back when a client leaves or a subscription ends', async () => {
    const clients = [new AbortController(), new AbortController(), new AbortController()];
    for (const client of clients) {
      assert.equal((await ask('subscription { quiet }', client.signal)).status, 200);
    }
    const refused = await ask('subscription { quiet }');
    assert.equal(refused.status, 429);
    testMatch.like(await refused.json(), {
      errors: [{ extensions: { name: 'leyyo.graphql.http.SubscriptionLimitError', status: 429 } }],
    });
    assert.ok(new SubscriptionLimitError({ maxSubscriptions: 3 }).message.includes('3'));
    // A query takes no place.
    assert.equal((await ask('{ hello }')).status, 200);
    clients[0]?.abort();
    await until(() => live === 2);
    // Each ends on its own and gives its place back; so does one that is refused before it opens.
    for (let round = 0; round < 5; round++) {
      const ended = await ask('subscription { upTo(count: 2) }');
      const text = await ended.text();
      assert.equal(ended.status, 200, text);
      assert.ok(text.includes('"upTo":2'));
      assert.ok(text.endsWith('\r\n-----\r\n'));
      assert.equal((await ask('subscription { nothing }')).status, 400);
    }
    clients.forEach((c) => {
      c.abort();
    });
    await until(() => live === 0);
    assert.equal(live, 0);
  });

  describe('with maxSubscriptions 0', () => {
    beforeAll(() => {
      maxSubscriptions = 0;
    });
    afterAll(() => {
      maxSubscriptions = 3;
    });

    test('[graphql-t269] no number of subscriptions is refused', async () => {
      const clients = Array.from({ length: 5 }, () => new AbortController());
      for (const client of clients) {
        assert.equal((await ask('subscription { quiet }', client.signal)).status, 200);
      }
      clients.forEach((c) => {
        c.abort();
      });
      await until(() => live === 0);
      assert.equal(live, 0);
    });
  });
});
