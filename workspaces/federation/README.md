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
🟩 experimental

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: experimental, no stability promise yet.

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
import { Field, Input, NoInput, Output, type HandlerContext } from '@leyyo/core';
import { GraphqlField, GraphqlResolver, graphqlEngine } from '@leyyo/graphql';
import {
  GraphqlExternal,
  GraphqlReference,
  GraphqlRequires,
  graphqlFederation,
} from '@leyyo/graphql-federation';

// Velo's rental fleet prices the catalog's bikes by their weight.
class BikeKeyDto {
  @Field('string')
  id!: string;
}

class BikeDto {
  @Field('string')
  id!: string;
  @GraphqlExternal()
  @Field('leyyo.core.Integer')
  weightGrams!: number;
}

@GraphqlResolver(BikeDto)
class BikeResolver {
  @GraphqlReference()
  // @key(fields: "id")
  @Input(BikeKeyDto)
  @Output(BikeKeyDto)
  bike(input: BikeKeyDto): BikeKeyDto {
    return input;
  }

  @GraphqlField()
  @GraphqlRequires('weightGrams')
  @Output('number')
  @NoInput()
  dayRate(_input: undefined, ctx: HandlerContext): number {
    return 10 + (graphqlEngine.parentOf(ctx) as BikeDto).weightGrams / 1000;
  }
}

graphqlFederation.enable(); // before the application starts
```

`enable()` adds a schema extension to `graphqlEngine` (`graphqlEngine.extend`), so every runtime
made afterwards, also the one `GraphqlHttpHost` makes when the application gets ready, answers:

- `_service { sdl }`: the subgraph's SDL with `extend schema @link(url:
"https://specs.apollo.dev/federation/v2.5", import: [...])` and the federation directives;
  `@defer` and `@stream` are left to the router.
- `_entities(representations: [_Any!]!): [_Entity]!`: each representation
  (`{ __typename: "Bike", id: "bike-7" }`) runs the reference resolver of its type, with its key
  fields as the input, through the input pipeline, the resolver's middleware and the output
  pipeline. A plain answer keeps the representation's other fields, the `@external` ones a
  `@requires` asked for, so a field resolver reads them from its parent. A representation that
  fails is `null` with its error; the others stay.

A reference resolver is not a field of the schema: `_entities` answers the entity of its
`@GraphqlResolver(Type)` (`Bike` above). Its `@Output` only whitelists what it returns, so an
output that is a key class of its own (`BikeKeyDto`) has no type in the SDL, as intended; the
router reads the answer as a `Bike`, and its other fields come from the representation or from the
field resolvers.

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

## Value types

A type several subgraphs serve as data without an identity of its own, a lookup (`BrandLookup`) or
the paging types (`HttpPagination`, `BrandLookupHttpList`), is printed `@shareable` on its own: its
class (or a parent) carries `@GraphqlValueType()` of `@leyyo/graphql`, or it is a paging DTO of
`@leyyo/common-http`. `LookupDto` of `@leyyo/entity-graphql` carries the marker, so every lookup type
composes when the catalog's `brandLookup(id)` and the rental fleet's `rentalBike.brand` both answer
`BrandLookup`:

```graphql
type BrandLookup implements Lookup @shareable {
  id: String!
  name: String!
  country: String
}

interface Lookup {
  id: String!
  name: String!
}

type HttpPagination @shareable { ... }
```

An interface never gets it (Federation allows `@shareable` on object types and fields only;
graphql-t155). A
type that is not a value still needs `@GraphqlShareable()` where two subgraphs resolve it.

A key names fields of its type (`'sku region'`); one naming a field the type lacks is a
`DeveloperError` (`leyyo.graphql.federation.unknown-key-field`), as is a reference in a resolver
without a type or a second reference of one type.

## The SDL as a file

`graphqlFederation.sdl(resolvers?)` returns the same SDL without a running application (every
loaded `@GraphqlResolver` by default, and the root fields of the `@Lazy()` resolvers not loaded,
from their records, without importing them, as `_service { sdl }` has them; graphql-t251), for a
build step or a registry of schemas (`rover subgraph publish`, `wgc subgraph publish`). A list
given by hand takes no record.

## Composition

`workspaces/federation-compose` of leyyo/graphql-mono (private, never published) composes the
SDLs of three Velo subgraphs with `@apollo/composition` in-process in its tests, so a change that
breaks the router's composition fails `npm run check` (graphql-t142, graphql-t241). It needs graphql 16, which that workspace
alone installs.
