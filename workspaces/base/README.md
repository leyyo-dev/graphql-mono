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

## Resolvers

```ts
@GraphqlResolver(Order)
export class OrderResolver {
  @GraphqlQuery()
  @Input(OrderFilterDto)
  @Output('OrderDto[]')
  orders(input: OrderFilterDto): Promise<OrderDto[]> { ... }

  @GraphqlMutation()
  @Input(CancelOrderDto)
  @Output(OrderDto)
  cancelOrder(input: CancelOrderDto): Promise<OrderDto> { ... }

  @GraphqlField()
  @Output('number')
  total(): number { ... }
}
```

The field name is the method name unless given (`@GraphqlQuery('order')`). `@GraphqlField`
resolves a field of the resolver's type. Arguments and results go through the same input
pipeline, middleware and output cast as an HTTP route.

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
