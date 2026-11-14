import { describe, expect, it } from 'vitest';
import type { DeveloperError } from '@leyyo/core';
import { formatType, Input, Output, stereotypes, type AnyClass } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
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
  it('[4.1.1] lists queries and mutations in written order, named after the method by default', () => {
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
    expect(endpoints.map((e) => [e.member, e.kind, e.name])).toEqual([
      ['orders', 'query', 'orders'],
      ['one', 'query', 'order'],
      ['cancelOrder', 'mutation', 'cancelOrder'],
    ]);
    const [orders, one, cancel] = endpoints;
    expect(orders?.input && formatType(orders.input)).toBe('string');
    expect(orders?.output && formatType(orders.output)).toBe('string[]');
    expect(one?.input).toBeUndefined();
    expect(one?.output).toBeUndefined();
    expect(cancel?.output && formatType(cancel.output)).toBe('boolean');
    expect(endpoints.every((e) => e.parent === undefined)).toBe(true);
  });

  it('[4.1.2] gives field resolvers the type of their resolver', () => {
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
    expect(endpoints.map((e) => [e.name, e.kind, e.parent])).toEqual([
      ['total', 'field', Order],
      ['customerName', 'field', Order],
      ['latestOrder', 'query', undefined],
    ]);
  });

  it('[4.1.3] defines the resolver stereotype', () => {
    expect(stereotypes.has('resolver')).toBe(true);
  });

  it('[4.1.4] lets a query and a mutation share a name', () => {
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

    expect(resolversOf(SharedResolver).map((e) => `${e.kind}:${e.name}`)).toEqual([
      'query:order',
      'mutation:order',
    ]);
  });
  it('[4.1.5] lists every @GraphqlResolver class', () => {
    @GraphqlResolver()
    class ListedResolver {
      @GraphqlQuery()
      listed(): undefined {
        return undefined;
      }
    }
    expect(resolverClasses()).toContain(ListedResolver);
  });
  it('[4.1.6] types a batch field by the item of its result list', () => {
    @GraphqlResolver(Order)
    class BatchResolver {
      @GraphqlField({ isBatch: true })
      @Output('string[]')
      label(): string[] {
        return [];
      }

      @GraphqlField({ name: 'size' })
      @Output('integer')
      count(): number {
        return 0;
      }
    }
    const [label, size] = resolversOf(BatchResolver);
    expect(label?.isBatch).toBe(true);
    expect(label?.result && formatType(label.result)).toBe('string');
    expect(size?.name).toBe('size');
    expect(size?.isBatch).toBe(false);
  });
});

describe('[4.2] mistakes', () => {
  it('[4.2.1] refuses a name that is not a GraphQL name', () => {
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
      expect(error?.code, name).toBe('leyyo.graphql.invalid-name');
    }
  });

  it('[4.2.2] refuses a class without @GraphqlResolver', () => {
    class Plain {
      readonly name: string = 'plain';
    }
    expect(testTool.codeOf(() => resolversOf(Plain))).toBe('leyyo.graphql.not-resolver');
  });

  it('[4.2.3] refuses a method with two operation decorators', () => {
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
    expect(error?.code).toBe('leyyo.core.decorator.repeated');
  });

  it('[4.2.4] refuses a field resolver in a resolver without a type', () => {
    @GraphqlResolver()
    class NoTypeResolver {
      @GraphqlField()
      total(): number {
        return 0;
      }
    }
    const error = testTool.errorOf(() => resolversOf(NoTypeResolver)) as DeveloperError | undefined;
    expect(error?.code).toBe('leyyo.graphql.field-without-type');
    expect(error?.params['member']).toBe('total');
  });

  it('[4.2.5] refuses two methods of the same field', () => {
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
    expect(error?.code).toBe('leyyo.graphql.name-repeated');
    expect(error?.params['name']).toBe('orders');
  });

  it('[4.2.6] refuses a resolver type that is not a class', () => {
    const error = testTool.errorOf(() => {
      @GraphqlResolver('Order' as unknown as AnyClass)
      class StringTypeResolver {}
      return StringTypeResolver;
    }) as DeveloperError | undefined;
    expect(error?.code).toBe('leyyo.graphql.invalid-resolver-type');
  });

  it('[4.2.7] refuses a batch field whose result is not a list', () => {
    @GraphqlResolver(Order)
    class BadBatchResolver {
      @GraphqlField({ isBatch: true })
      @Output('string')
      label(): string {
        return '';
      }
    }
    expect(testTool.codeOf(() => resolversOf(BadBatchResolver))).toBe('leyyo.graphql.batch-output');
  });
});
