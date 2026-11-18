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

    ░████                ░██                            ░██   ░██
   ░██                   ░██                            ░██
░████████░███████  ░████████ ░███████ ░██░████░██████░████████░██ ░███████ ░████████
   ░██  ░██    ░██░██    ░██░██    ░██░███         ░██  ░██   ░██░██    ░██░██    ░██
   ░██  ░█████████░██    ░██░█████████░██     ░███████  ░██   ░██░██    ░██░██    ░██
   ░██  ░██       ░██   ░███░██       ░██    ░██   ░██  ░██   ░██░██    ░██░██    ░██
   ░██   ░███████  ░█████░██ ░███████ ░██     ░█████░██  ░████░██ ░███████ ░██    ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 graphql
🟩 federation
🟩 subgraph

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/graphql-federation

Makes a Leyyo GraphQL service a subgraph of Apollo Federation 2, so it joins a supergraph that an
existing router runs (Apollo Router, WunderGraph Cosmo, Hive Gateway). Leyyo builds no router or
gateway of its own. Federation is opt-in: without this package a service keeps the model of
leyyo/graphql-mono's `docs/design.md`, with one schema and one client per service and
`POST /bulk` for calls to several services.

```bash
npm install @leyyo/core @leyyo/graphql @leyyo/graphql-federation
```

```ts
import { Field, Input, Output, type HandlerContext } from '@leyyo/core';
import { GraphqlField, GraphqlResolver, graphqlEngine } from '@leyyo/graphql';
import {
  GraphqlExternal,
  GraphqlReference,
  GraphqlRequires,
  graphqlFederation,
} from '@leyyo/graphql-federation';

// Velo's rental fleet prices the catalog's bikes by their weight.
class BikeKeyDto {
  @Field('string') id!: string;
}

class BikeDto {
  @Field('string') id!: string;
  @GraphqlExternal() @Field('leyyo.core.Integer') weightGrams!: number;
}

@GraphqlResolver(BikeDto)
class BikeResolver {
  @GraphqlReference() // @key(fields: "id")
  @Input(BikeKeyDto)
  @Output(BikeKeyDto)
  bike(input: BikeKeyDto): BikeKeyDto {
    return input;
  }

  @GraphqlField()
  @GraphqlRequires('weightGrams')
  @Output('number')
  dayRate(_input: unknown, ctx: HandlerContext): number {
    return 10 + (graphqlEngine.parentOf(ctx) as BikeDto).weightGrams / 1000;
  }
}

graphqlFederation.enable(); // before the application starts
```

`enable()` adds a schema extension to `graphqlEngine` (`graphqlEngine.extend`), so every runtime
made afterwards, also the one `GraphqlHttpHost` makes at bootstrap, answers:

- `_service { sdl }`: the subgraph's SDL with `extend schema @link(url:
"https://specs.apollo.dev/federation/v2.5", import: [...])` and the federation directives;
  `@defer` and `@stream` are left to the router.
- `_entities(representations: [_Any!]!): [_Entity]!`: each representation
  (`{ __typename: "Bike", id: "bike-7" }`) runs the reference resolver of its type, with its key
  fields as the input, through the input pipeline, the resolver's middleware and the output
  pipeline. A plain answer keeps the representation's other fields, the `@external` ones a
  `@requires` asked for, so a field resolver reads them from its parent. A representation that
  fails is `null` with its error; the others stay.

The router is a caller like any other: the app's security middleware checks the operations of
`_service` and `_entities` with the router's token, and the user's token the router forwards
reaches the call context through the same middleware.

## Decorators

| Decorator                              | On                                | Directive                                         |
| -------------------------------------- | --------------------------------- | ------------------------------------------------- |
| `@GraphqlReference(keys?)`             | a method of `@GraphqlResolver(T)` | `@key(fields:)` on `T`, one per key, `id` default |
| `@GraphqlKey(fields, { resolvable? })` | a DTO class                       | `@key`; `resolvable: false` for a stub            |
| `@GraphqlShareable()`                  | a DTO class, field or resolver    | `@shareable`                                      |
| `@GraphqlExternal()`                   | a DTO field                       | `@external`                                       |
| `@GraphqlRequires(fields)`             | a field resolver or a DTO field   | `@requires(fields:)`                              |
| `@GraphqlProvides(fields)`             | a resolver or a DTO field         | `@provides(fields:)`                              |
| `@GraphqlInaccessible()`               | a DTO class, field or resolver    | `@inaccessible`                                   |
| `@GraphqlTag(name)`                    | a DTO class, field or resolver    | `@tag(name:)`, repeatable                         |

A key names fields of its type (`'sku region'`); one naming a field the type lacks is a
`DeveloperError` (`leyyo.graphql.federation.unknown-key-field`), as is a reference in a resolver
without a type or a second reference of one type.

## The SDL as a file

`graphqlFederation.sdl(resolvers?)` returns the same SDL without a running application (every
loaded `@GraphqlResolver` by default), for a build step or a registry of schemas (`rover subgraph
publish`, `wgc subgraph publish`).

## Composition

`workspaces/federation-compose` of leyyo/graphql-mono (private, never published) composes the
SDLs of three Velo subgraphs with `@apollo/composition` in-process in its tests, so a change that
breaks the router's composition fails `npm run check`. It needs graphql 16, which that workspace
alone installs.
