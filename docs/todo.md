# To do

The decisions are in `docs/design.md`; this file lists what is still to build or to decide.

## Open decisions

None now; the engine, the middleware level and the context are decided in `docs/design.md`.

## @leyyo/graphql

- Done: `schemaBuilder.build(resolvers)`, a graphql-js schema from the resolvers and their DTOs:
  `Query`, `Mutation`, object and input types, enums, `DateTime` and `JSON`, field resolvers,
  the names of `docs/design.md` ("Schema names").
- Done: views and field access: one type per DTO, fields left out at run time nullable.
- Schema, still open: the `graphql` parts of validators and pipes (descriptions, directives);
  pipes that change a type (the wire type of inputs); descriptions from `@Doc` / texts.
- Literals and string enums as GraphQL enums through `graphqlEnum` (`docs/design.md`; the tool
  itself is done, with `UnknownEnumNameError`).
- Done: the `resolver` stereotype, `@GraphqlResolver`, `@GraphqlQuery`, `@GraphqlMutation`,
  `@GraphqlField` and `resolversOf`.
- Done: `graphqlEngine.create` / `runtime.execute`: one `graphql` context per operation, the app's
  middleware once, resolvers through `compileHandler` with `joinScope`, errors as
  `extensions: { name, status, params }`, partial results, `parentOf` for field resolvers.
- Execution, still open: `@Timeout` and durations per operation (each resolver has its own now);
  the language of error texts (`callLanguage`) as in HTTP.
- Done: batch field resolvers (`@GraphqlField({ isBatch: true })`, `graphqlEngine.parentsOf`)
  instead of DataLoader; repositories plug in with `getMany` from the resolver.
- Done: lists with `PageQuery` and `HttpList<T>` of `@leyyo/common-http`; input defaults.
  `FilterRequest` comes with `@leyyo/entity-graphql`.
- Done: limits and introspection (`GraphqlConfig`: `GRAPHQL_MAX_DEPTH`, `GRAPHQL_MAX_FIELDS`,
  `GRAPHQL_INTROSPECTION`).

## @leyyo/graphql-http

- Done: `graphqlHttp.mount(runtime)`: `POST` and `GET` at `/{context path}/graphql`, GraphQL over
  HTTP statuses and media types, the correlation id, `HTTP_REQUEST`.
- Done: `GraphqlHttpHost`, mounting every resolver at `/graphql` at bootstrap.
- Done: the service's own bulk: the routes go through `httpServer.addRoute`.
- Still open: localized error texts (`callLanguage`).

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
