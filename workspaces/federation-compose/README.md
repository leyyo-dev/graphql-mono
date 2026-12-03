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

 ░███████  ░███████ ░█████████████ ░████████  ░███████  ░███████  ░███████
░██    ░██░██    ░██░██   ░██   ░██░██    ░██░██    ░██░██       ░██    ░██
░██       ░██    ░██░██   ░██   ░██░██    ░██░██    ░██ ░███████ ░█████████
░██    ░██░██    ░██░██   ░██   ░██░███   ░██░██    ░██       ░██░██
 ░███████  ░███████ ░██   ░██   ░██░██░█████  ░███████  ░███████  ░███████
                                   ░██
                                   ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 graphql
🟩 federation
🟩 testing

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/graphql-federation-compose

Private, never published: checks the subgraph SDL of `@leyyo/graphql-federation` against the
composition of Apollo Federation 2 (`@apollo/composition`), in-process, in its tests
(graphql-t241). Velo's
catalog, rental and people subgraphs compose into one supergraph; a field two subgraphs resolve
without `@shareable` is refused. A lookup type (`BrandLookup`) and the paging types served by the
catalog and the rental subgraphs compose as value types, and are refused without the marker.

It is a workspace of its own because `@apollo/composition` runs on graphql 16 while
`@leyyo/graphql` runs on graphql 17: npm installs graphql 16 and the Apollo packages inside this
workspace only, so each side loads its own copy, and the subgraphs are handed over as SDL text.
No rover or wgc binary is needed.

```bash
npm test -w @leyyo/graphql-federation-compose
```
