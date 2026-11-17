# To do

The decisions are in `docs/design.md`; this file lists what is still to build or to decide.

## Elsewhere

- [1][low] Write the SDL in leyyo/cli-mono. The manifest is read without running anything, while
  the SDL is the schema builder's output from the running decorators; a command that imports the
  package (or a build step) would write it. To decide when a document needs it.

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
