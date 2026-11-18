# To do

The decisions are in `docs/design.md`; this file lists what is still to build or to decide.

## Elsewhere

- [1][low] Write the SDL in leyyo/cli-mono. The manifest is read without running anything, while
  the SDL is the schema builder's output from the running decorators; a command that imports the
  package (or a build step) would write it. To decide when a document needs it.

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
