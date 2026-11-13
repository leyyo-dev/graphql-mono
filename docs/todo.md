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
- [3][low] Add `@defer` / `@stream` (subscriptions are done, 2026-11-13: `@GraphqlSubscription`,
  `@leyyo/graphql-ws`).
- [4][low] Add field access (IAM), when it comes.
