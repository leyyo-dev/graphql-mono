import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import type { DeveloperError } from '@leyyo/core';
import { formatType, Input, Output, stereotypes, type AnyClass } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  GraphqlField,
  GraphqlMutation,
  GraphqlQuery,
  GraphqlResolver,
  resolverClasses,
  resolversOf,
} from '@leyyo/graphql';

class Order {
  readonly id: string = '';
}

describe('[4.1] resolver methods', () => {
  test('[4.1.1] lists queries and mutations in written order, named after the method by default', () => {
    @GraphqlResolver()
    class OrderResolver {
      @GraphqlQuery()
      @Input('string')
      @Output('string[]')
      orders(): string[] {
        return [];
      }

      @GraphqlQuery('order')
      one(): string {
        return '';
      }

      @GraphqlMutation()
      @Output('boolean')
      cancelOrder(): boolean {
        return true;
      }

      helper(): void {
        // Not a resolver method.
      }
    }

    const endpoints = resolversOf(OrderResolver);
    testMatch.same(
      endpoints.map((e) => [e.member, e.kind, e.name]),
      [
        ['orders', 'query', 'orders'],
        ['one', 'query', 'order'],
        ['cancelOrder', 'mutation', 'cancelOrder'],
      ],
    );
    const [orders, one, cancel] = endpoints;
    assert.equal(orders?.input && formatType(orders.input), 'string');
    assert.equal(orders?.output && formatType(orders.output), 'string[]');
    assert.equal(one?.input, undefined);
    assert.equal(one?.output, undefined);
    assert.equal(cancel?.output && formatType(cancel.output), 'boolean');
    assert.equal(
      endpoints.every((e) => e.parent === undefined),
      true,
    );
  });

  test('[4.1.2] gives field resolvers the type of their resolver', () => {
    @GraphqlResolver(Order)
    class OrderFieldResolver {
      @GraphqlField()
      total(): number {
        return 0;
      }

      @GraphqlField('customerName')
      customer(): string {
        return '';
      }

      @GraphqlQuery()
      latestOrder(): undefined {
        return undefined;
      }
    }

    const endpoints = resolversOf(OrderFieldResolver);
    testMatch.same(
      endpoints.map((e) => [e.name, e.kind, e.parent]),
      [
        ['total', 'field', Order],
        ['customerName', 'field', Order],
        ['latestOrder', 'query', undefined],
      ],
    );
  });

  test('[4.1.3] defines the resolver stereotype', () => {
    assert.equal(stereotypes.has('resolver'), true);
  });

  test('[4.1.4] lets a query and a mutation share a name', () => {
    @GraphqlResolver()
    class SharedResolver {
      @GraphqlQuery('order')
      read(): string {
        return '';
      }

      @GraphqlMutation('order')
      write(): string {
        return '';
      }
    }

    testMatch.same(
      resolversOf(SharedResolver).map((e) => `${e.kind}:${e.name}`),
      ['query:order', 'mutation:order'],
    );
  });
  test('[4.1.5] lists every @GraphqlResolver class', () => {
    @GraphqlResolver()
    class ListedResolver {
      @GraphqlQuery()
      listed(): undefined {
        return undefined;
      }
    }
    assert.ok(resolverClasses().includes(ListedResolver));
  });
  test('[4.1.6] types a batch field by the item of its result list', () => {
    @GraphqlResolver(Order)
    class BatchResolver {
      @GraphqlField({ isBatch: true })
      @Output('string[]')
      label(): string[] {
        return [];
      }

      @GraphqlField({ name: 'size' })
      @Output('leyyo.core.Integer')
      count(): number {
        return 0;
      }
    }
    const [label, size] = resolversOf(BatchResolver);
    assert.equal(label?.isBatch, true);
    assert.equal(label.result && formatType(label.result), 'string');
    assert.equal(size?.name, 'size');
    assert.equal(size.isBatch, false);
  });
});

describe('[4.2] mistakes', () => {
  test('[4.2.1] refuses a name that is not a GraphQL name', () => {
    for (const name of ['order-list', '1st', '__type', '']) {
      const error = testTool.errorOf(() => {
        @GraphqlResolver()
        class BadNameResolver {
          @GraphqlQuery(name)
          orders(): undefined {
            return undefined;
          }
        }
        return resolversOf(BadNameResolver);
      }) as DeveloperError | undefined;
      assert.equal(error?.code, 'leyyo.graphql.invalid-name', name);
    }
  });

  test('[4.2.2] refuses a class without @GraphqlResolver', () => {
    class Plain {
      readonly name: string = 'plain';
    }
    assert.equal(
      testTool.codeOf(() => resolversOf(Plain)),
      'leyyo.graphql.not-resolver',
    );
  });

  test('[4.2.3] refuses a method with two operation decorators', () => {
    const error = testTool.errorOf(() => {
      @GraphqlResolver()
      class TwiceResolver {
        @GraphqlQuery()
        @GraphqlMutation()
        orders(): undefined {
          return undefined;
        }
      }
      return resolversOf(TwiceResolver);
    }) as DeveloperError | undefined;
    // The three are aliases of one definition, so the core refuses the second one.
    assert.equal(error?.code, 'leyyo.core.decorator.repeated');
  });

  test('[4.2.4] refuses a field resolver in a resolver without a type', () => {
    @GraphqlResolver()
    class NoTypeResolver {
      @GraphqlField()
      total(): number {
        return 0;
      }
    }
    const error = testTool.errorOf(() => resolversOf(NoTypeResolver)) as DeveloperError | undefined;
    assert.equal(error?.code, 'leyyo.graphql.field-without-type');
    assert.equal(error.params['member'], 'total');
  });

  test('[4.2.5] refuses two methods of the same field', () => {
    @GraphqlResolver()
    class RepeatedResolver {
      @GraphqlQuery('orders')
      first(): undefined {
        return undefined;
      }

      @GraphqlQuery()
      orders(): undefined {
        return undefined;
      }
    }
    const error = testTool.errorOf(() => resolversOf(RepeatedResolver)) as
      DeveloperError | undefined;
    assert.equal(error?.code, 'leyyo.graphql.name-repeated');
    assert.equal(error.params['name'], 'orders');
  });

  test('[4.2.6] refuses a resolver type that is not a class', () => {
    const error = testTool.errorOf(() => {
      @GraphqlResolver('Order' as unknown as AnyClass)
      class StringTypeResolver {}
      return StringTypeResolver;
    }) as DeveloperError | undefined;
    assert.equal(error?.code, 'leyyo.graphql.invalid-resolver-type');
  });

  test('[4.2.7] refuses a batch field whose result is not a list', () => {
    @GraphqlResolver(Order)
    class BadBatchResolver {
      @GraphqlField({ isBatch: true })
      @Output('string')
      label(): string {
        return '';
      }
    }
    assert.equal(
      testTool.codeOf(() => resolversOf(BadBatchResolver)),
      'leyyo.graphql.batch-output',
    );
  });
});
