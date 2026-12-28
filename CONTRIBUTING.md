# Contributing

Leyyo monorepo of GraphQL (the leyyo `mon` rules). The base package `@leyyo/graphql` lives in
`workspaces/base`; every other package is `@leyyo/graphql-{role}` in `workspaces/{role}`. The
root `workspaces` field lists them in build order. The design and its decisions are in
`docs/design.md`, what is still to build in `docs/todo.md` of leyyo/common-mono. The developer tools (version, commit,
publish, banner) come from the global leyyo CLI (`npm i -g @leyyo/cli-runner`); nothing a CI runs
needs it.

| Folder                          | Package                     | Role                                                                                                              |
| ------------------------------- | --------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `workspaces/base`               | `@leyyo/graphql`            | resolvers, the schema builder, running them in the `graphql` context                                              |
| `workspaces/http`               | `@leyyo/graphql-http`       | the `/graphql` endpoint on the `http-server` of `@leyyo/server`                                                   |
| `workspaces/ws`                 | `@leyyo/graphql-ws`         | subscriptions over WebSocket (graphql-transport-ws) on the same port                                              |
| `workspaces/federation`         | `@leyyo/graphql-federation` | opt-in: the service as a subgraph of Apollo Federation 2                                                          |
| `workspaces/federation-compose` | private, never published    | the composition check of the subgraph SDL (`@apollo/composition` on graphql 16, installed in this workspace only) |

## Dependencies

- `@leyyo/core` comes from the registry (leyyo/common-mono publishes it). It is a peer dependency
  of every package, and a dev dependency for its own tests.
- `@leyyo/graphql` is a peer dependency of every other package, linked with `"*"` as a dev
  dependency once the package imports it (knip refuses an unused one).
- There is no `graphql-contracts` and no `graphql-types` yet; no package is for front ends.
- Inside this repository packages resolve to their source through the `@leyyo/graphql-mono`
  condition (tsconfig `customConditions`, Vitest `resolve.conditions`), in builds to `dist/`.

## Code

The code rules of leyyo/common-mono's `CONTRIBUTING.md` apply here as they are: English, JSDoc on
every export, `.ts` extensions in relative imports, `import type`, full strictness, no `any`,
standard TC39 decorators, `@leyyo/core` imported first.

- Every package registers itself with `packageGuard` in `src/leyyo/guard.ts`, the first import of its
  `index.ts`.
- A `@Lazy() @GraphqlResolver()` class (common-1665) is known at start by its record
  (`lazyRecords.of('resolver')`, written by `leyyo extract` with `LAZY_KINDS` of leyyo/cli-mono):
  `recordedResolversOf` of `resolver.ts` turns it into root fields without a class, `graphqlLazy`
  (`graphql-lazy.ts`) joins them to the default resolvers of `graphqlEngine.create()` and compares
  a loaded class with its record, and the engine loads the class through `lazyHost` on the first
  call. A change of what the schema reads of a resolver method changes the record in leyyo/cli-mono
  too (`docs/design.md`, "Lazy resolvers").

## Tests

- Vitest; tests live in each package's `test/` folder as `*.test.ts`, named by their id
  (`[graphql-t12] ...`, numbers from `commands/next-id.cjs` of leyyo/common-mono).
- `describe`/`test` are imported from `vitest` (never `it`); assertions use `node:assert`
  (`import { strict as assert } from 'node:assert'`), and `testMatch` of `@leyyo/core/testing`
  where it has no form (`same`, `like`, `error`, `anyOf`, `text`, `someOf`). Never Vitest's
  `expect`; ESLint asks for `test` and for an assertion in every test.
- Test runs are quiet: console output shows only for failing tests.
- Shared helpers come from the registry: `testTool` of `@leyyo/core/testing` (config sources, the
  errors a call throws, `settle`, `lifecycle`) and `guardSuite` of `@leyyo/test/vitest` for every
  `guard.test.ts`.

## Before committing

`npm run check` must pass. Packages version on their own: every commit raises the version of each package it changes and leaves the others as they are. Stage the files (`git add`), then `leyyo commit "<message>"` raises the build number of the changed packages when needed (`leyyo bump minor -w <workspace>` and the like for a bigger step). The pre-commit hook (`leyyo guard`) refuses a commit that leaves a changed package at its version in `HEAD` or moves the version of a package that did not change.
