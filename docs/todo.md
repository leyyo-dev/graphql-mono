# To do

The decisions are in `docs/design.md`; this file lists what is still to build or to decide.

## Later

- [2][low] Write the Angular client: the GraphQL client over `HttpClient`, with the enum
  translation link. Postponed 2026-11-06; on 2026-11-22 the user kept it waiting: leyyo has no
  Angular project yet (no library, no application), so the client has no package to live in (the
  org's Angular library would hold it with the interceptors and the translation layer) and no
  application to use it. Write it with the first leyyo Angular application (e.g. `portal-ng` of
  the products) or the org's Angular library, whichever comes first.

## Docs out of date (user, 2026-11-17)

Found while writing `docs/use-cases.md`; the code is right, the docs follow it.

- [5][mid] `docs/design.md` mentions `@defer` / `@stream` only in the gateway-bulk note (they work
  over HTTP `multipart/mixed` and WebSocket), does not list `@GraphqlSubscription`, and shows
  `EntityResolver(Bike)` without `@GraphqlResolver(Bike)`.
- [6][mid] The hint of `leyyo.graphql.invalid-name` (`workspaces/base/src/resolver.ts` near 72)
  suggests `@GraphqlQuery({ name: 'orders' })`, but the decorator takes a plain string: the hint
  leads to code that does not compile.
