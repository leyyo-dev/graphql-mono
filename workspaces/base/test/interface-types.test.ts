// Resolvers typed by interfaces: their arguments and results are known only from types.json
// (`leyyo extract`), so the methods have no @Input / @Output and the types no class (graphql-209).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, onTestFinished, test } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  config,
  Container,
  formatType,
  Fqn,
  Output,
  packageAssets,
  typeRecords,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { printSchema } from 'graphql';
import {
  graphqlEngine,
  GraphqlQuery,
  GraphqlResolver,
  resolversOf,
  schemaBuilder,
} from '@leyyo/graphql';

/** The filter of the orders, as a Velo resolver takes it: an interface, not a DTO class. */
interface OrderFilter {
  status: string;
  limit?: number;
}

/** An order as the resolver answers it. */
interface OrderView {
  id: number;
  status: string;
}

@GraphqlResolver()
@Fqn('velo.shop.OrderResolver')
class OrderResolver {
  @GraphqlQuery()
  orders(input: OrderFilter): OrderView[] {
    return Array.from({ length: input.limit ?? 1 }, (_, i) => ({
      id: i + 1,
      status: input.status,
    }));
  }

  /** Its own @Output wins over the record. */
  @GraphqlQuery()
  @Output('leyyo.core.Integer')
  count(): number {
    return 2;
  }

  /** Recorded as taking nothing (`void`): no arguments. */
  @GraphqlQuery()
  ping(): string {
    return 'pong';
  }
}

/** Writes the types.json `leyyo extract` would write for `OrderResolver`, as the application's. */
function recordTypes(): void {
  const dir = mkdtempSync(join(tmpdir(), 'leyyo-graphql-interface-'));
  onTestFinished(() => {
    packageAssets.$testReset();
    typeRecords.$testReset();
    rmSync(dir, { recursive: true, force: true });
  });
  mkdirSync(join(dir, 'leyyo'));
  writeFileSync(
    join(dir, 'leyyo', 'types.json'),
    JSON.stringify({
      version: 1,
      package: { name: 'app' },
      types: {
        'velo.shop.OrderFilter': {
          fields: {
            status: { type: 'leyyo.core.PlainText' },
            limit: { type: 'leyyo.core.Integer | undefined' },
          },
        },
        'velo.shop.OrderView': {
          fields: {
            id: { type: 'leyyo.core.Integer' },
            status: { type: 'leyyo.core.PlainText' },
          },
        },
      },
      handlers: {
        'velo.shop.OrderResolver.orders': {
          input: 'velo.shop.OrderFilter',
          output: 'velo.shop.OrderView[]',
        },
        'velo.shop.OrderResolver.count': { input: 'void', output: 'string' },
        'velo.shop.OrderResolver.ping': { input: 'void', output: 'leyyo.core.PlainText' },
      },
    }),
  );
  packageAssets.useAppDir(dir);
  typeRecords.$testReset();
}

beforeEach(() => {
  config.load({ sources: [testTool.source()] });
});

afterEach(() => {
  config.$testReset();
});

describe('resolvers typed by interfaces', () => {
  test('[graphql-t216] a method without @Input / @Output takes its arguments and result from its recorded signature; its own decorator wins, a recorded void is no argument', () => {
    recordTypes();
    const [orders, count, ping] = resolversOf(OrderResolver);
    assert.ok(orders !== undefined && count !== undefined && ping !== undefined);
    assert.equal(orders.input && formatType(orders.input), 'velo.shop.OrderFilter');
    assert.equal(orders.output && formatType(orders.output), 'velo.shop.OrderView[]');
    assert.equal(count.output && formatType(count.output), 'leyyo.core.Integer');
    assert.equal(count.input, undefined);
    assert.equal(ping.input, undefined);
    const sdl = printSchema(schemaBuilder.build([OrderResolver]));
    assert.ok(sdl.includes('orders(status: String!, limit: Float): [OrderView!]'), sdl);
    assert.ok(sdl.includes('count: Float\n'), sdl);
    assert.ok(sdl.includes('ping: String\n'), sdl);
  });

  test('[graphql-t217] a query of a resolver typed by interfaces runs with its arguments checked', async () => {
    recordTypes();
    const runtime = graphqlEngine.create({
      resolvers: [OrderResolver],
      container: new Container({ classes: [OrderResolver] }),
    });
    testMatch.same(
      await runtime.execute({ query: '{ orders(status: "open", limit: 2) { id status } ping }' }),
      {
        data: {
          orders: [
            { id: 1, status: 'open' },
            { id: 2, status: 'open' },
          ],
          ping: 'pong',
        },
      },
    );
    const missing = await runtime.execute({ query: '{ orders { id } }' });
    assert.ok(missing.errors !== undefined && missing.errors.length > 0);
  });
});
