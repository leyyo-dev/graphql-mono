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
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 graphql
🟩 resolver

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/graphql

GraphQL for the Leyyo platform: resolvers on the DI of `@leyyo/core`, the schema built from their
DTOs, and their validators, pipes and middleware in the `graphql` context. Work in progress; the
plan is in the repository's `docs/todo.md`.

```bash
npm install @leyyo/core @leyyo/graphql
```

## Enum names

GraphQL enum values must be names, so the kebab-case values of literals and string enums are
published with converted names; the conversion is one to one.

```ts
import { graphqlEnum } from '@leyyo/graphql';

graphqlEnum.from('in-progress', '2fa'); // ['IN_PROGRESS', '_2FA']
graphqlEnum.to(OrderStatusItems, 'IN_PROGRESS'); // ['in-progress']
```

A value that is not kebab-case is a `DeveloperError` (`leyyo.graphql.enum.invalid-value`); a name
of no value is an `UnknownEnumNameError` (400).
