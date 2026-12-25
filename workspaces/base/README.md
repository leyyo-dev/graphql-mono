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
🟩 stable

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

# @leyyo/graphql

GraphQL for the Leyyo platform: resolvers on the DI of `@leyyo/core`, the schema built from their
DTOs, and their validators, pipes and middleware in the `graphql` context. What is still to build
is in `docs/todo.md` of leyyo/common-mono.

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

  @GraphqlSubscription()
  @Input(OrderIdDto)
  @Output(OrderDto)
  async *orderChanged(input: OrderIdDto): AsyncIterable<OrderDto> { ... }

  @GraphqlField()
  @Output('number')
  total(): number { ... }
}
```

The field name is the method name unless given (`@GraphqlQuery('order')`). `@GraphqlField`
resolves a field of the resolver's type. Arguments and results go through the same input
pipeline, middleware and output cast as an HTTP route. A `@GraphqlSubscription` returns an async
iterable: each item, through `@Output` (the type of one item), is an event, until the iterable
ends or the client stops (`return()`); one that answers once is a developer error
(`leyyo.graphql.subscription-not-iterable`).

Without `@Input` / `@Output` a method takes its types from its signature in `types.json`, as
`leyyo gen` records it: the type of its first parameter as the arguments, its return type
(`Promise<T>` and a stream of `T` as `T`) as the result, the record of the nearest parent class
when the class has none (`typeRecords.signatureOf` of `@leyyo/core`, as for an HTTP route). So a
plain interface of a `-types` package types a resolver with no DTO class; a written decorator
wins, and a recorded `void` is a field without arguments. The class needs an FQN
(`@Fqn(FQN.of('OrderResolver'))`), which keys its record.

A field name is a GraphQL name, letters, digits and `_`, not starting with a digit or `__`; any
other is `leyyo.graphql.invalid-name` where the decorator is written, and two methods of one field
are `leyyo.graphql.name-repeated`.

Every resolver and every subscription reads the operation's abort signal with
`ctx.get(GRAPHQL_SIGNAL)`, as a gRPC handler reads `ctx.get(GRPC_CALL).signal`. It is aborted when
the operation ends: a query or a mutation that answered, a subscription that is completed or whose
connection closed (also when `graphqlWs` closes at drain), and the signal the transport gave (a
WebSocket connection that closed). A subscription source that waits for events stops on it:

```ts
async *orderChanged(input: OrderIdDto, ctx: HandlerContext): AsyncIterable<OrderDto> {
  const signal = ctx.get(GRAPHQL_SIGNAL);
  while (!signal.aborted) {
    yield await orderEvents.next(input.orderId, { signal });
  }
}
```

When the client stops a subscription, `return()` ends a pending wait for the next event at once
and waits at most one second for the source's own `return()`: a source stopped inside an `await`
(not at a `yield`) ends only when that await settles, so one that ignores the signal never keeps
the transport waiting, but its own clean-up runs only when its await settles (graphql-t71).

### Lazy resolvers

A resolver of root fields may be `@Lazy()` of `@leyyo/core`: its file is imported on the first
call of one of its fields, not at start.

```ts
@Fqn(FQN.of('ReportResolver'))
@Lazy()
@GraphqlResolver()
export class ReportResolver {
  @GraphqlQuery('reports')
  @Input('velo.reports.ReportFilterDto')
  @Output('velo.reports.ReportDto[]')
  list(input: ReportFilterDto): Promise<ReportDto[]> { ... }
}
```

The schema is built at start, so `leyyo gen` writes what it needs into the class's record
(`src/leyyo.lazy.gen.ts`, kind `resolver`): each `@GraphqlQuery`, `@GraphqlMutation` and
`@GraphqlSubscription` with its name, and the `@Input` / `@Output` of the method as written (a type
name, not a class: the record holds literals); without them the signature of `types.json`, as for
an eager resolver. `graphqlEngine.create()` (and `GraphqlHttpHost`, `GraphqlWsHost`) puts these
fields into the schema; the first call loads the class, the calls meanwhile share the load, and
from then on every call runs as on an eager resolver (graphql-t244, graphql-t249). A load that
fails answers the field with a hidden error, logs `leyyo.graphql.lazy-load-failed`, and the next
call loads again (graphql-t245).

- The loaded class is compared with its record; a stale record (`leyyo gen` not run after the class
  changed) is the developer warning `leyyo.core.lazy.stale.record`, and a field the class no longer
  has with the same kind and name fails with `leyyo.graphql.lazy-field-missing` until the next
  start. A class with a record imported before the start (`LEYYO_LAZY=off`) is served from its
  class and only compared with its record (graphql-t246).
- Root fields only: `@GraphqlResolver(Type)` takes a class, which a record cannot hold, and a
  `@GraphqlField` in a record is `leyyo.graphql.lazy-field-resolver` at start (graphql-t247).
- A lazy field never skips the app's security middleware: `@Public` is known only once the class
  loads, so a `@Public` lazy resolver fails its load with `leyyo.graphql.lazy-public` (graphql-t248).
- What the schema reads from the class itself is left out of a lazy field: its description and
  deprecation (`@leyyo/doc`) and the federation directives of its methods.
- A list given by hand, `graphqlEngine.create({ resolvers })` or `schemaBuilder.build(resolvers)`,
  takes no record.

Each event runs in a fork of the operation's context, whenever and wherever the transport reads
it: its resolvers, its output cast and its field rules (`@CanView`, `@DenyView`) see the
subscriber's caller, tenant and language, and two subscribers never see each other's (graphql-t230,
graphql-t231). Each event
is a call of its own (`callRunner.run(..., { isForked: true })` of `@leyyo/core`), with
call-scoped instances of its own, completed when the event is answered. The call-scoped
instances of the subscription itself (a call-scoped resolver, what the method injected when it
started) live as long as the stream: they are completed and released when it ends, before its
last `next()` or `return()` settles. The later parts of `@defer` and `@stream` run in the
operation's context too.

## Schema

```ts
import { printSchema } from 'graphql';
import { schemaBuilder } from '@leyyo/graphql';

const schema = schemaBuilder.build([OrderResolver, CustomerResolver]);
printSchema(schema);
```

Types are named after the last segment of their FQN without `Dto` (`shop.order.OrderDto` →
`Order`), inputs with `Input`, generics after their arguments (`Page<OrderDto>` → `OrderPage`,
`Page<string | boolean>` → `StringOrBooleanPage`). A name is never numbered (graphql-t116,
graphql-t205): a name taken by
another type is the developer error `leyyo.core.contract.name-clash`, naming both; a class without
an FQN is named by its class name, with the warning `leyyo.core.fqn.missing`.
`@GraphqlName('OrderFilter')` on a DTO class gives its type that name as it is, as an input too
(`input OrderFilter`), for a schema that must keep its names (code made from an SDL). A union of
object types told apart by `variants` of `@leyyo/core` is a GraphQL union named after its members
(`BikeOrPart`), or as `graphqlUnions.name('SearchResult', [BikeDto, PartDto])` names it; members
told apart by `variants.define('__typename', undefined, { Bike: BikeDto, Part: PartDto })` are
found by the `__typename` of a plain value. The field may hold a string, a number or a boolean
(`{ ok: true; body } | { ok: false }` is `FoundOrMissing`, `ok: Boolean!`): a plain value is
matched by the value as it is, so `ok: 'true'` names no member.

`graphqlSdl.breakingChanges(sdl, schema)` compares an SDL with the schema of the code made from it
(the breaking ones of `findSchemaChanges`, graphql-js), leaving out what the builder does on purpose (a resolver
field nullable at its top) and the definitions of Apollo Federation; `graphqlSdl.schemaOf(sdl)`
reads an SDL without checking it (an `extend type Query` of a subgraph defines `Query`).

Scalars come from the field's format (its validator's `primitive`, leyyo/common-mono's
`docs/type-reflection.md`, "The primitive and the wire form"):

| Type                                                                              | Scalar                                           |
| --------------------------------------------------------------------------------- | ------------------------------------------------ |
| `string`, a format of primitive `string`                                          | `String`                                         |
| `boolean`                                                                         | `Boolean`                                        |
| `date`                                                                            | `DateTime` (ISO 8601 in UTC)                     |
| `bigint`                                                                          | `Long`, sent and read as a decimal text          |
| `number`                                                                          | `Float`                                          |
| an integer whose limits fit 32 bits (`Port`, `@Max`)                              | `Int`                                            |
| a safe integer (`leyyo.core.Integer`, `@Integer({ min: 18 })`) or one within 2^53 | `Float`                                          |
| an integer of larger limits, or of unknown ones no rule keeps safe                | `Long`                                           |
| a format with a scalar of its own (`leyyo.core.Email`)                            | that scalar, with `@specifiedBy(url:)` (`Email`) |

GraphQL's `Int` is 32-bit, so a value above 2,147,483,647 (an amount, a counter) would fail in the
answer: a field is `Int` only when its limits say it fits. `graphqlScalars.typeOf(name)` reads a
scalar back (`Long` → `bigint`, `Email` → `leyyo.core.Email`, `undefined` for one no format names),
for code made from an SDL.

The SDL as a file, without starting the service (for a schema registry, `rover subgraph publish
--schema`): `leyyo-build schema` of `@leyyo/build` after `leyyo-build manifest` in the package's
`build` writes `dist/schema.graphql` from the resolvers its built entry registers.

## Running operations

```ts
import { graphqlEngine } from '@leyyo/graphql';

const runtime = graphqlEngine.create({ resolvers: [OrderResolver] });
const result = await runtime.execute({ query: '{ orders { id status } }' });
```

Without `resolvers`, `graphqlEngine.create({ container })` takes the `@GraphqlResolver` classes of
that container (`resolverClasses(container)`), and `graphqlEngine.create()` those of the global
container, which sees every resolver of the process. The hosts of `@leyyo/graphql-http` and
`@leyyo/graphql-ws` give the container of their application, so an application with its own
`classes` serves only the resolvers it lists.

Each operation runs in its own `graphql` context: the app's middleware once, then every resolver
with its own middleware, in that context. A failed resolver nulls only its field; its error has
`extensions: { name, status, params, correlation }`: `name` is the FQN of the error's class
(`leyyo.core.NotFoundError`; only a hidden 5xx is `leyyo.core.InternalError`, `HIDDEN_ERROR_NAME` of `@leyyo/core`), `params` its public JSON's
params, with the reserved `$` ones as every Leyyo error answer carries them (`{ entity: 'task',
id: 3, $status: 404 }`, as in an HTTP body: `reviveError` of a caller reads `$status` of a class
it does not know). A field resolver reads its parent with
`graphqlEngine.parentOf(ctx)`.

A 5xx keeps its message and its `items` only when its class is shown
(`@ErrorDef({ isShown: true })`), as in an HTTP answer. `graphqlErrors.addFilter(filter)` changes
the errors every transport answers, as `httpErrorFilters.add(...)` does for HTTP: a filter gets
`{ error, status, body, standard }` and gives its own `GraphQLError` (keep `error` as its `cause`)
or `undefined` to let the next one answer; one that throws is logged and skipped
(graphql-t252, graphql-t253).

```ts
graphqlErrors.addFilter(({ error, standard, status }) =>
  status === 503
    ? new GraphQLError('Try again later', {
        cause: error,
        extensions: { ...standard.extensions, retryAfterSeconds: 30 },
      })
    : undefined,
);
```

`runtime.subscribe(request)` starts a subscription the same way (the app's middleware once, when
it starts) and gives its events, one `ExecutionResult` each; it runs any other operation like
`execute`. `execute` refuses a subscription: subscriptions run over WebSocket
(`@leyyo/graphql-ws`), never over HTTP (graphql-t69).

The schema has `@defer` and `@stream`: a client asks for a part of the answer to come later
(`{ order(id: 7) { id ... @defer { invoices { total } } } }`). `subscribe` gives the first result,
then each later part (`GraphqlPayload`). The first result names the parts to come:
`{ data, pending: [{ id: '0', path: [] }], hasNext: true }`; each later one fills them in
(`{ incremental: [{ id: '0', data }], completed: [{ id: '0' }], hasNext }`). `execute`, for a
transport that answers once, stops the later parts and answers an error.

## Batch fields

```ts
@GraphqlField({ isBatch: true })
@Output('CustomerDto[]')
@NoInput()
customer(_input: undefined, ctx: HandlerContext): Promise<CustomerDto[]> {
  const orders = graphqlEngine.parentsOf(ctx) as OrderDto[];
  return this.customers.getMany(orders.map((o) => o.customerId));
}
```

Called once with all the orders of the operation, not once per order; one result per parent, in
their order (graphql-t44).

A field resolver that takes no arguments carries `@NoInput()` (of `@leyyo/core`) and names its
first parameter `_input: undefined`. Without it, a method whose input has no type (`_input:
unknown`, no `@Input`, no signature recorded by `leyyo gen`) is refused at `graphqlEngine.create`
(`leyyo.core.handler.untyped-input`: "The input of X.customer is unknown"), as an unchecked input
would be.

## Field rules

With a security provider attached (the `security` area of `@leyyo/security`), the field rules
of a DTO (`@CanView`, `@DenyView`) work as in HTTP: a field the caller may not see is `null`, with
no error, and nullable in the schema. A `@GraphqlField` named like such a field never runs for that
caller; its field is `null` too (graphql-t75 to graphql-t78). The events of a subscription follow
the same rules as the answer of a query, for the caller who subscribed (graphql-t230,
graphql-t236, graphql-t237).

The rest of the output pipeline holds as in HTTP too, for queries and subscription events alike:
a property the `@Output` DTO does not declare is dropped before a field resolver reads the parent
(graphql-t236, graphql-t237); an `@Secret` field (read from input only) and an `@Exclude` field
are in no output type, so selecting one is a validation error; a `@Pii` field is sent as it is
and masked only in logs (graphql-t238).

```ts
class EmployeeDto {
  @Field('text')
  name!: string;
  @CanView({ role: ['hr'] })
  @Field('leyyo.core.Integer | undefined')
  bonus?: number;
}

@GraphqlResolver(EmployeeDto)
class EmployeeResolver {
  @GraphqlField()
  @Output('integer')
  @NoInput()
  bonus(_input: undefined, ctx: HandlerContext): number { ... } // runs only for the role hr
}
```

## Resolvers without security

Every resolver says who may call it: a security middleware (a decorator of `@leyyo/security` such
as `@Authenticate()` on the method or its class, or one the app uses for the `graphql` context)
or `@Public()` for a field open to everyone. `graphqlEngine.create` warns of every resolver that
says neither (`leyyo.graphql.resolver.unsecured`, also written to `.TODO.md` on a developer
machine). In production and staging (`DEPLOY_ENV`, else `NODE_ENV`; an unstated environment is
production) such a resolver is closed: its field answers a developer error
(`leyyo.graphql.unsecured-resolver`, a hidden 500 to the client) and the log names it.
`GRAPHQL_SHOULD_CLOSE_UNSECURED_HANDLERS=false` keeps it open there too, with the warning only;
`@Suppress('leyyo.graphql.resolver.unsecured', reason)` on the resolver silences the warning and
keeps it open. The resolvers of Leyyo's packages are not checked.

**Behaviour change (2026-12-25):** Leyyo's own resolver is told by its package, the
package.json named `@leyyo/...` above the file that writes
`@GraphqlResolver`, no longer by its name alone: one of the application whose FQN starts with `leyyo.` is
checked as any other, so it is closed in production without security or `@Public` (graphql-t271, graphql-t273).
When the file cannot be told or is one bundle of the application, it counts as the application's
(graphql-t274).

## Limits

| Env                                       | Default                                                                           |                                                             |
| ----------------------------------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `GRAPHQL_MAX_DEPTH`                       | `10`                                                                              | deepest nesting of fields                                   |
| `GRAPHQL_MAX_FIELDS`                      | `500`                                                                             | most fields of an operation                                 |
| `GRAPHQL_MAX_TOKENS`                      | `10000`                                                                           | most tokens of its text                                     |
| `GRAPHQL_MAX_COST`                        | `10000`                                                                           | highest cost of an operation                                |
| `GRAPHQL_INTROSPECTION`                   | on only with `IS_LOCAL` or a stated `development` (`DEPLOY_ENV`, else `NODE_ENV`) | `__schema` and `__type`                                     |
| `GRAPHQL_SHOULD_CLOSE_UNSECURED_HANDLERS` | `true`                                                                            | closes resolvers without security in production and staging |
| `GRAPHQL_PERSISTED_QUERIES`               | `true`                                                                            | automatic persisted queries                                 |
| `GRAPHQL_PERSISTED_MAX_QUERIES`           | `1000`                                                                            | most queries kept for their hashes                          |
| `GRAPHQL_PERSISTED_MAX_BYTES`             | `10485760`                                                                        | most bytes of them, two a character                         |

An operation beyond them is refused before anything runs, with no `data` (400 over HTTP):
`QueryTooDeepError` (`depth`, `maxDepth`), `QueryTooLargeError` (`fields`, `maxFields`),
`QueryTooCostlyError` (`cost`, `maxCost`),
`QueryTooLongError` (`maxTokens`; graphql-js stops parsing at the token past the limit) or
`IntrospectionOffError`. A text that cannot be parsed within the limit keeps the syntax error of
graphql-js (`Syntax Error: ...`, no `extensions`).

The cost of an operation is measured after its depth and fields: every field that is not a
scalar or an enum weighs 1, a resolver may give its own weight (`@GraphqlQuery({ cost: 50 })`,
`@GraphqlField({ cost: 5 })`, a whole number from 0), and the argument `first`, `last` or `limit`
of a field (a literal, a variable or the variable's default) multiplies the cost of what is asked
below it, also through a page (`orders(limit: 100) { items { customer { name } } }` costs
1 + 100 × 2). The schema's own fields cost nothing, and each fragment is measured once.

## Persisted queries

Automatic persisted queries, as Apollo's clients send them (`createPersistedQueryLink`): the
client sends `extensions.persistedQuery` with `version: 1` and `sha256Hash`, the hex SHA-256 of
the query's text, without the text. A hash the process does not hold is answered with
`PersistedQueryNotFoundError` (400, message `PersistedQueryNotFound`, which the client looks for);
the client sends the hash and the text, the process checks the hash
(`PersistedQueryMismatchError` when it is not the text's) and keeps the text for it once the query
is found valid and within the limits (graphql-t268), the least used forgotten first past
`GRAPHQL_PERSISTED_MAX_QUERIES` texts or `GRAPHQL_PERSISTED_MAX_BYTES` in all; a text of more than a
tenth of these bytes runs but is not kept (graphql-t267). A `GET` of the hash alone
(`?extensions={...}`) is then short and can be cached in front of the service. They decide nothing
about which queries run: any query is still taken with its text, and every limit above applies
to it. With `GRAPHQL_PERSISTED_QUERIES=false` a hash alone is `PersistedQueryNotSupportedError`
(message `PersistedQueryNotSupported`) and a text with a hash runs as a plain query. Each process
keeps its own queries; a client sent to another pod sends the text once more. The HTTP transport
reads them (`persistedQueries.resolve`, whose `persistedHash` it hands to the runtime with the
query); WebSocket operations send their text.

**Behaviour change (2026-12-25):** any text was kept before it was parsed, up to 1000 of the size of
a request body, so a caller without credentials could fill the memory. A transport of your own
passes `persistedHash` on in its `GraphqlRequest`, or nothing is kept.

## Enum names

GraphQL enum values must be names, so the kebab-case values of literals and string enums are
published with converted names; the conversion is one to one.

```ts
import { graphqlEnum } from '@leyyo/graphql';

graphqlEnum.from('in-progress', '2fa'); // ['IN_PROGRESS', '_2FA']
graphqlEnum.to(OrderStatusItems, 'IN_PROGRESS'); // ['in-progress']
```

Values fixed outside the org keep their form (the leyyo literal rule: country codes, health
states, OpenTelemetry values, the ORMs' referential actions). An uppercase or snake value is a
name already and is published as it is (`'TR'` → `TR`, `'UP'` → `UP`, `'always_on'` →
`always_on`); uppercase words joined by single spaces get `_` for each space (`'SET NULL'` →
`SET_NULL`, and back). Any other value that is not kebab-case is a `DeveloperError`
(`leyyo.graphql.enum.invalid-value`), two values of one list with the same name are one too
(`leyyo.graphql.enum.name-clash`); a name of no value is an `UnknownEnumNameError` (400).

## Breaking

- 2.0.20: an operation past `GRAPHQL_MAX_TOKENS` is answered
  with `QueryTooLongError` (`extensions: { name: 'leyyo.graphql.QueryTooLongError', status: 400,
params }`, 400 over HTTP) instead of the bare `Syntax Error: Document contains more than N
tokens` of graphql-js; tell it apart by `extensions.name`.
- 2.0.38: an `@Secret` field of an output DTO is no longer a field of its GraphQL type (it
  never had a value there: the output pipeline drops it, so a non-null one failed the event or
  the operation); a client that selects it gets a validation error instead (graphql-t238).
