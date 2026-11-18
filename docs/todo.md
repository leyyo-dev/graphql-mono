# To do

The decisions are in `docs/design.md`; this file lists what is still to build or to decide.

## Elsewhere

- [1][hot] Write the SDL in leyyo/cli-mono (raised to hot 2026-11-18, the user: a subgraph of [7] is
  published to a registry from CI with `rover subgraph publish --schema` or `wgc`, which need the
  file without running the service). The manifest is read without running anything, while
  the SDL is the schema builder's output from the running decorators; a command that imports the
  package (or a build step) would write it.

## Federation (user, 2026-11-18)

- [7][hot] Let a service be a **subgraph of Apollo Federation 2**, in an optional package
  (`@leyyo/graphql-federation`), so a Leyyo service joins a supergraph run by an existing router
  (Apollo Router, WunderGraph Cosmo, Hive Gateway); Leyyo builds no router or gateway of its own,
  and gateway-mono stays free of GraphQL.
  - `_service { sdl }` with the federation directives, and `_entities(representations)` that
    resolves each representation by `__typename` through a reference resolver of the entity.
  - `@key` from the entity's FQN and type record (its id fields), plus `@shareable`, `@external`,
    `@requires`, `@provides`, `@inaccessible` and `@tag` where a resolver asks for them.
  - The router is a caller like any other: its token is checked by the security layer, and the
    user's token it forwards keeps reaching the call context.
  - Without the package the model of `docs/design.md` stays as it is (one schema per service,
    one client per service, `POST /bulk`); update that section to say federation is opt-in.
  - Check it against the router's composition (`rover supergraph compose` or Cosmo's `wgc`) in a
    test, and add its use case and samples row (prd.7).

## Later

- [2][low] Write the Angular client (postponed 2026-11-06 to a later phase; the org's Angular
  library does not exist yet): the GraphQL client over `HttpClient`, with the enum translation
  link.

## Docs out of date (user, 2026-11-17)

Found while writing `docs/use-cases.md`; the code is right, the docs follow it.

- [5][mid] `docs/design.md` mentions `@defer` / `@stream` only in the gateway-bulk note (they work
  over HTTP `multipart/mixed` and WebSocket), does not list `@GraphqlSubscription`, and shows
  `EntityResolver(Product)` without `@GraphqlResolver(Product)`.
- [6][mid] The hint of `leyyo.graphql.invalid-name` (`workspaces/base/src/resolver.ts` near 72)
  suggests `@GraphqlQuery({ name: 'orders' })`, but the decorator takes a plain string: the hint
  leads to code that does not compile.

## Scalars from formats (user, 2026-11-18)

- [8][hot] Derive the GraphQL scalar of a field from its format instead of a table
  (`SCALARS` and `JSON_SCHEMA_SCALARS` in `workspaces/base/src/schema-builder.ts`): `string` →
  `String`, `boolean` → `Boolean`, `date` → `DateTime`, and a format's own named scalar
  (`scalar Email @specifiedBy(url: ...)`) when it gives one (leyyo/common-mono [124]).
  - Fix `Int`: GraphQL `Int` is 32-bit, and today `integer` and every format of JSON Schema type
    `integer` map to `GraphQLInt`, so a value above 2,147,483,647 (an amount, a counter, a
    Snowflake id) fails in the answer. Map to `Int` only a format whose limits fit in 32 bits;
    others to `Float` (within 2^53) or a `Long` scalar sent as text, and `bigint` always to text.
  - The reverse for leyyo/cli-mono [24] (code from an SDL): a table from scalar names to format
    FQNs; the JS type comes from the format's `primitive`; an unknown scalar is `unknown` with a
    `TODO`, never taken as `string`.
