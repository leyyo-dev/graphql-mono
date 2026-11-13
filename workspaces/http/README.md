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

░██         ░██      ░██
░██         ░██      ░██
░████████░████████░████████░████████
░██    ░██  ░██      ░██   ░██    ░██
░██    ░██  ░██      ░██   ░██    ░██
░██    ░██  ░██      ░██   ░███   ░██
░██    ░██   ░████    ░████░██░█████
                           ░██
                           ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 graphql
🟩 http

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/graphql-http

The GraphQL endpoint of a Leyyo service, served by the `http-server` of `@leyyo/server`.

```bash
npm install @leyyo/core @leyyo/graphql @leyyo/graphql-http
```

```ts
import { graphqlEngine } from '@leyyo/graphql';
import { graphqlHttp } from '@leyyo/graphql-http';

FastifyProvider.create().http({ contextPath: 'orders-api' }).attach();
graphqlHttp.mount(graphqlEngine.create({ resolvers: [OrderResolver] }));
// POST /orders-api/graphql  { "query": "{ orders { id } }" }
```

Or let the lifecycle do it: add `GraphqlHttpHost` to the container next to `HttpServerHost`, and
every `@GraphqlResolver` is served at `/graphql`.

- `POST` for every operation, `GET` for queries only (a mutation is 405).
- `application/graphql-response+json`: 200 with `data`, else the status of the first error; a
  client that asks only for `application/json` gets 200.
- A client that accepts `multipart/mixed` gets an answer with `@defer` or `@stream` in parts
  (`multipart/mixed; boundary="-"; deferSpec=20220824`, as Apollo and urql read it); another gets
  an error for such an operation.
- The correlation id of the request comes back in the answer; middleware reads the request
  through `HTTP_REQUEST`.
