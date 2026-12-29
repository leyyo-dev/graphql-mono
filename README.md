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

_Application components for GraphQL APIs and resolvers._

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

| Workspace                                                                                               | Package                                                                                                | What it is                                                                       |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| [base](https://github.com/leyyo-dev/graphql-mono/tree/main/workspaces/base)                             | [`@leyyo/graphql`](https://www.npmjs.com/package/@leyyo/graphql)                                       | resolvers, the schema builder, running them in the `graphql` context             |
| [http](https://github.com/leyyo-dev/graphql-mono/tree/main/workspaces/http)                             | [`@leyyo/graphql-http`](https://www.npmjs.com/package/@leyyo/graphql-http)                             | the `/graphql` endpoint on the `http-server` of `@leyyo/server`                  |
| [ws](https://github.com/leyyo-dev/graphql-mono/tree/main/workspaces/ws)                                 | [`@leyyo/graphql-ws`](https://www.npmjs.com/package/@leyyo/graphql-ws)                                 | subscriptions over WebSocket (graphql-transport-ws) on the same port             |
| [federation](https://github.com/leyyo-dev/graphql-mono/tree/main/workspaces/federation)                 | [`@leyyo/graphql-federation`](https://www.npmjs.com/package/@leyyo/graphql-federation)                 | opt-in: the service as a subgraph of Apollo Federation 2                         |
| [federation-compose](https://github.com/leyyo-dev/graphql-mono/tree/main/workspaces/federation-compose) | [`@leyyo/graphql-federation-compose`](https://www.npmjs.com/package/@leyyo/graphql-federation-compose) | checks the subgraph SDL with Apollo's composition (graphql 16) (private package) |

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
