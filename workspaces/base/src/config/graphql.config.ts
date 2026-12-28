import { Config, Field } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * Limits of the operations a GraphQL runtime runs (`GRAPHQL_*`); read for every operation, the
 * closing of resolvers without security when a runtime is created.
 */
@Config(FQN, { prefix: 'GRAPHQL' })
export class GraphqlConfig {
  /** The deepest nesting of fields an operation may ask for (`GRAPHQL_MAX_DEPTH`). */
  @Field('leyyo.core.Integer')
  maxDepth = 10;
  /** The most fields of one operation, aliases and fragments counted (`GRAPHQL_MAX_FIELDS`). */
  @Field('leyyo.core.Integer')
  maxFields = 500;
  /**
   * The highest cost of an operation (`GRAPHQL_MAX_COST`): every field that is not a scalar or an
   * enum weighs 1, or the `cost` of its resolver's decorator; the argument `first`, `last` or
   * `limit` of a field multiplies the cost of what is asked below it.
   */
  @Field('leyyo.core.Integer')
  maxCost = 10_000;
  /**
   * The most tokens of an operation's text (`GRAPHQL_MAX_TOKENS`); a longer one is refused before
   * it is parsed through.
   */
  @Field('leyyo.core.Integer')
  maxTokens = 10_000;
  /**
   * Whether clients may ask for the schema (`__schema`, `__type`; `GRAPHQL_INTROSPECTION`). When
   * left out, on only on a developer machine (`IS_LOCAL`) or in a stated `development`
   * (`deployment.environment` of `@leyyo/core`: `DEPLOY_ENV`, else `NODE_ENV`), off everywhere
   * else, also when no environment is stated.
   */
  @Field('boolean | undefined')
  introspection: boolean | undefined;
  /**
   * `GRAPHQL_SHOULD_CLOSE_UNSECURED_HANDLERS`: whether a resolver with neither security nor
   * `@Public` is closed in production and staging (`DEPLOY_ENV`, else `NODE_ENV`; its field
   * answers a developer error, 500), on by default; `false` keeps it open there too, with the
   * warning only (`leyyo.graphql.resolver.unsecured`), as in every other environment.
   */
  @Field('boolean')
  shouldCloseUnsecuredHandlers = true;
  /**
   * Automatic persisted queries (`GRAPHQL_PERSISTED_QUERIES`, on by default): a client may send
   * the SHA-256 hash of a query (`extensions.persistedQuery`) instead of its text once the process
   * holds it. They save the bytes of a long query and let a `GET` of it be cached; they decide
   * nothing about which queries run (any query is still taken with its text).
   */
  @Field('boolean')
  persistedQueries = true;
  /**
   * The most queries held for their hashes (`GRAPHQL_PERSISTED_MAX_QUERIES`), the least used one
   * forgotten first. Only a query that is valid and within the limits is kept.
   */
  @Field('leyyo.core.Integer')
  persistedMaxQueries = 1000;
  /**
   * The most bytes of the queries held (`GRAPHQL_PERSISTED_MAX_BYTES`, 10 MiB), two for each
   * character; a query of more than a tenth of them is run but not held.
   */
  @Field('leyyo.core.Integer')
  persistedMaxBytes = 10_485_760;
}
