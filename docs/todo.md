# To do

The decisions are in `docs/design.md`; this file lists what is still to build or to decide.

## Open decisions

None now; the engine, the middleware level and the context are decided in `docs/design.md`.

## @leyyo/graphql

- Done: `schemaBuilder.build(resolvers)`, a graphql-js schema from the resolvers and their DTOs:
  `Query`, `Mutation`, object and input types, enums, `DateTime` and `JSON`, field resolvers,
  the names of `docs/design.md` ("Schema names").
- Done: views and field access: one type per DTO, fields left out at run time nullable.
- Done: rules, descriptions, deprecations and pipe defaults from the JSON Schema of `@leyyo/doc`.
- Done: wire types of pipes that change a type, on their side.
- Literals and string enums as GraphQL enums through `graphqlEnum` (`docs/design.md`; the tool
  itself is done, with `UnknownEnumNameError`).
- Done: the `resolver` stereotype, `@GraphqlResolver`, `@GraphqlQuery`, `@GraphqlMutation`,
  `@GraphqlField` and `resolversOf`.
- Done: `graphqlEngine.create` / `runtime.execute`: one `graphql` context per operation, the app's
  middleware once, resolvers through `compileHandler` with `joinScope`, errors as
  `extensions: { name, status, params }`, partial results, `parentOf` for field resolvers.
- Done: durations per operation (`onDuration` or the log) and the app's `@Timeout` around it.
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
- Done: error texts in the call's language, `Content-Language` over HTTP.

## Elsewhere

- Done in leyyo/entity-mono 4.1.33: `@leyyo/entity-graphql`, `EntityResolver(entity)` with the
  standard fields and a batch `<relation>Record` field per relation (`docs/design.md`, "Entity
  resolvers"). A relation field itself is `JSON` (its `@Field('object')`), not a portion type.
- Done in leyyo/cli-mono 4.1.22: the manifest reads resolvers and their fields,
  `leyyo list resolvers`, `leyyo generate resolver [--type <Dto>]`.
- leyyo/cli-mono, open: the SDL. The manifest is read without running anything, while the SDL is
  the schema builder's output from the running decorators; a command that imports the package
  (or a build step) would write it. To decide when a document needs it.

## Later

- The Angular client (postponed 2026-11-06 to a later phase; the org's Angular library does not
  exist yet): the GraphQL client over `HttpClient`, with the enum translation link.
- Subscriptions, after the WebSocket phase (the `ws` area); `@defer` / `@stream`. Since
  @leyyo/core 4.1.63 a handler that returns an async iterable gives `result.stream` from
  `plan.invoke` (each item through the output pipeline, in the call's context; outcome, failure
  log and duration when it ends): a subscription resolver can use it directly.
- Field access (IAM), when it comes.
