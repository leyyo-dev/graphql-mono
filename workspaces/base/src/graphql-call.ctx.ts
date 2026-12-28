import { defineAslRules } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/** What the context knows about the running GraphQL operation and resolver. */
export interface GraphqlCallFields {
  /**
   * `query`, `mutation` or `subscription` (OpenTelemetry `graphql.operation.type`).
   * @see OpenTelemetry Semantic Conventions
   */
  readonly operationType: 'query' | 'mutation' | 'subscription';
  /** The name of the operation, when it has one (`graphql.operation.name`). */
  readonly operationName: string;
  /** The field a resolver resolves, with its type: `Query.orders`, `Order.customer`. */
  readonly field: string;
}

/**
 * The running GraphQL call, written by the engine: `operationType` and `operationName` once per
 * operation, `field` in the fork of each resolver call. Small values only; never `propagate`.
 */
export const graphqlCall = defineAslRules<GraphqlCallFields>(FQN.of('GraphqlCall'), {
  operationType: {
    type: "'query' | 'mutation' | 'subscription'",
    kinds: ['graphql'],
    attribute: 'graphql.operation.type',
  },
  operationName: {
    type: 'leyyo.core.PlainText',
    kinds: ['graphql'],
    attribute: 'graphql.operation.name',
  },
  field: { type: 'leyyo.core.PlainText', kinds: ['graphql'] },
});
