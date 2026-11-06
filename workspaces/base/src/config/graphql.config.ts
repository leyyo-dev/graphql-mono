import { Config, Field } from '@leyyo/core';

/** Limits of the operations a GraphQL runtime runs (`GRAPHQL_*`); read for every operation. */
@Config('leyyo.graphql.GraphqlConfig', { prefix: 'GRAPHQL' })
export class GraphqlConfig {
  /** The deepest nesting of fields an operation may ask for (`GRAPHQL_MAX_DEPTH`). */
  @Field('integer') maxDepth = 10;
  /** The most fields of one operation, aliases and fragments counted (`GRAPHQL_MAX_FIELDS`). */
  @Field('integer') maxFields = 500;
  /**
   * Whether clients may ask for the schema (`__schema`, `__type`; `GRAPHQL_INTROSPECTION`); off
   * in production (`DEPLOY_ENV`), on elsewhere, when left out.
   */
  @Field('boolean | undefined') introspection: boolean | undefined;
}
