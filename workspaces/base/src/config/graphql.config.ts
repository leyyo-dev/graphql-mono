import { Config, Field } from '@leyyo/core';

/** Limits of the operations a GraphQL runtime runs (`GRAPHQL_*`); read for every operation. */
@Config('leyyo.graphql.GraphqlConfig', { prefix: 'GRAPHQL' })
export class GraphqlConfig {
  /** The deepest nesting of fields an operation may ask for (`GRAPHQL_MAX_DEPTH`). */
  @Field('leyyo.core.Integer') maxDepth = 10;
  /** The most fields of one operation, aliases and fragments counted (`GRAPHQL_MAX_FIELDS`). */
  @Field('leyyo.core.Integer') maxFields = 500;
  /**
   * The most tokens of an operation's text (`GRAPHQL_MAX_TOKENS`); a longer one is refused before
   * it is parsed through.
   */
  @Field('leyyo.core.Integer') maxTokens = 10_000;
  /**
   * Whether clients may ask for the schema (`__schema`, `__type`; `GRAPHQL_INTROSPECTION`). When
   * left out, on only on a developer machine (`IS_LOCAL`) or in `development` (`DEPLOY_ENV`), off
   * everywhere else.
   */
  @Field('boolean | undefined') introspection: boolean | undefined;
}
