# Contributing

Leyyo monorepo of GraphQL (the leyyo `mon` rules). The base package `@leyyo/graphql` lives in
`workspaces/base`; every other package is `@leyyo/graphql-{role}` in `workspaces/{role}`. The
root `workspaces` field lists them in build order. The design and its decisions are in
`docs/design.md`, what is still to build in `docs/todo.md`. The developer tools (version, commit,
publish, banner) come from the global leyyo CLI (`npm i -g @leyyo/cli-runner`); nothing a CI runs
needs it.

| Folder            | Package               | Role                                                                 |
| ----------------- | --------------------- | -------------------------------------------------------------------- |
| `workspaces/base` | `@leyyo/graphql`      | resolvers, the schema builder, running them in the `graphql` context |
| `workspaces/http` | `@leyyo/graphql-http` | the `/graphql` endpoint on the `http-server` of `@leyyo/server`      |
| `workspaces/ws`   | `@leyyo/graphql-ws`   | subscriptions over WebSocket (graphql-transport-ws) on the same port |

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

- Every package registers itself with `packageGuard` in `src/guard.ts`, the first import of its
  `index.ts`.

## Tests

- Vitest; tests live in each package's `test/` folder as `*.test.ts`, with hierarchical ids.
- Test runs are quiet: console output shows only for failing tests.

## Before committing

`npm run check` must pass. Every commit raises the version, the same in every workspace:
`leyyo commit "<message>"` raises the build number when needed. The pre-commit hook
(`leyyo guard`) refuses a commit whose version is not greater than the one in `HEAD`.
