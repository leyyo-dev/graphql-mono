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
- [3][low] Add subscriptions, after the WebSocket phase (the `ws` area); `@defer` / `@stream`.
  - Since @leyyo/core 4.1.63 a handler that returns an async iterable gives `result.stream` from
    `plan.invoke` (each item through the output pipeline, in the call's context; outcome, failure
    log and duration when it ends): a subscription resolver can use it directly.
- [4][low] Add field access (IAM), when it comes.
