# To do

The decisions are in `docs/design.md`; this file lists what is still to build or to decide.

## Open decisions

- The engine: graphql-js with graphql-http (recommended: small, framework-agnostic), or Yoga /
  Mercurius.
- The level middleware runs at: the operation, the root field or every field.
- Whether field resolvers run in the operation's `graphql` context or in a `fork` of it.

## @leyyo/graphql

- Schema (code-first SDL) from the `@Input` and `@Output` DTOs: `input` and `type`, mapped types
  (`PartialType`, `PickType`, ...), views (`@Expose`, `@Exclude`).
- Scalars: `DateTime` (UTC ISO), `JSON`, `Url`, `Email`.
- Literals and string enums as GraphQL enums through `graphqlEnum` (`docs/design.md`).
- A `resolver` stereotype; `@GraphqlResolver`, `@Query`, `@Mutation`, `@ResolveField`.
- Running a resolver through `compileHandler` in the `graphql` context: enrichers, checks,
  security, input pipeline, interceptors, output cast; `@Timeout` and durations per operation.
- Errors as `extensions: { name, status, params }`, never a code (`err.1.1`); 5xx with the generic
  message only; partial results (`data` and `errors`).
- A DataLoader per request (ASL `memo`), batching field resolvers onto `getMany` of repositories.
- Lists (`pag`): the `{ items, pagination }` type and the `FilterRequest` input.
- Limits: query depth and complexity; introspection off in production.

## @leyyo/graphql-http

- The `/graphql` endpoint on the `http-server` provider of `@leyyo/server` (express, fastify).
- One operation per request; no array batching (the gateway's bulk covers it).

## Elsewhere

- leyyo/core and leyyo/rule-mono: validators and pipes give their `graphql` part, as they give
  `json-schema` (leyyo/common-mono and leyyo/doc-mono `docs/todo.md`).
- leyyo/entity-mono: `@leyyo/entity-graphql`, the standard queries and mutations of an entity.
- leyyo/cli-mono: `leyyo list resolvers`, `leyyo generate resolver`; the SDL in the
  `leyyo-build` manifest and in leyyo/doc-mono.
- The org's Angular library: the GraphQL client over `HttpClient`, with the enum translation link.

## Later

- Subscriptions, after the WebSocket phase (the `ws` area); `@defer` / `@stream`.
- Field access (IAM), when it comes.
