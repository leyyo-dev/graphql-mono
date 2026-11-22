<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
                                     ░██                 ░██
                                     ░██                 ░██
 ░████████░██░████░██████  ░████████ ░████████  ░████████░██
░██    ░██░███         ░██ ░██    ░██░██    ░██░██    ░██░██
░██    ░██░██     ░███████ ░██    ░██░██    ░██░██    ░██░██
░██   ░███░██    ░██   ░██ ░███   ░██░██    ░██░██   ░███░██
 ░█████░██░██     ░█████░██░██░█████ ░██    ░██ ░█████░██░██
       ░██                 ░██                        ░██
 ░███████                  ░██                        ░██

░█████████████  ░███████ ░████████  ░███████
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██ ░███████ ░██    ░██ ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 monorepo

🟦 typescript

🟥 x-monorepo

# @leyyo/graphql-mono

GraphQL for the Leyyo platform: resolvers on the DI of `@leyyo/core`, with its validators, pipes
and middleware (enrichers, checks, interceptors, security) in the `graphql` context, served over
HTTP behind the gateway, subscriptions over WebSocket. Each workspace versions on its own.

The design is in [`docs/design.md`](docs/design.md), what is still to build in
`docs/todo.md` of leyyo/common-mono.

| Workspace          | Folder                          | Package                     | What it is                                                           |
| ------------------ | ------------------------------- | --------------------------- | -------------------------------------------------------------------- |
| base               | `workspaces/base`               | `@leyyo/graphql`            | resolvers, the schema builder, running them in the `graphql` context |
| http               | `workspaces/http`               | `@leyyo/graphql-http`       | the `/graphql` endpoint on the `http-server` of `@leyyo/server`      |
| ws                 | `workspaces/ws`                 | `@leyyo/graphql-ws`         | subscriptions over WebSocket (graphql-transport-ws) on the same port |
| federation         | `workspaces/federation`         | `@leyyo/graphql-federation` | opt-in: the service as a subgraph of Apollo Federation 2             |
| federation-compose | `workspaces/federation-compose` | private                     | checks the subgraph SDL with Apollo's composition (graphql 16)       |

## Commands

| Command                    | What it does                                                           |
| -------------------------- | ---------------------------------------------------------------------- |
| `npm run check`            | typecheck, lint, format check, knip and the tests                      |
| `npm run build`            | builds every workspace into its `dist/`                                |
| `npm test`                 | runs the tests of every workspace                                      |
| `npm run test:dist`        | runs the tests against the built `dist/` output                        |
| `npm run fix`              | formats and fixes lint problems                                        |
| `leyyo commit "<message>"` | commits everything, raising the version of every workspace when needed |
| `leyyo publish`            | pushes, tests, builds and publishes every workspace the registry lacks |
