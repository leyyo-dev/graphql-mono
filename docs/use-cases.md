# Use cases

The reasons behind the features of the GraphQL layer (`@leyyo/graphql`, `@leyyo/graphql-http`,
`@leyyo/graphql-ws`), written down so the examples, the tutorials and the getting-started guide
can tell the story behind each API. One section per feature: the situation, what a NestJS team does
today, what Leyyo offers, and why it is shaped this way. The decisions themselves are in
`design.md`.

## Resolvers on the same DTOs, rules and middleware as REST (2026-11-06)

**Situation.** A service already has a REST API with DTOs, validation rules, views and security
middleware. The front end team now wants GraphQL for one screen that joins orders, customers and
bikes. Nobody wants to describe the same shapes and rules a second time.

**In NestJS.** `@nestjs/graphql` with code-first is mature and widely used. But its types are
their own: `@ObjectType()`, `@InputType()` and `@Field(() => Int)` sit next to the
class-validator decorators of the REST DTO, or on a copy of it, and guards, pipes and
interceptors need `GqlExecutionContext` to work in both worlds. Apollo or Mercurius brings its own
plugins and context on top.

**What Leyyo offers.** A resolver method is what a route is in HTTP: the same `@Input` and
`@Output` DTOs, the same rules, views and middleware, compiled by the same `compileHandler`. The
schema is built from the DTOs; nothing is declared twice.

```ts
@GraphqlResolver()
export class OrderResolver {
  @GraphqlQuery()
  @Input(PageQuery)
  @Output(generic(HttpList, OrderDto))
  orders(input: PageQuery): Promise<HttpList<OrderDto>> { ... }

  @GraphqlMutation()
  @Input(OrderCreateDto)
  @Output(OrderDto)
  createOrder(input: OrderCreateDto): Promise<OrderDto> { ... }
}
```

**What it brings.**

- One DTO serves REST, GraphQL and the OpenAPI document; a rule changed once changes everywhere.
- `GraphqlHttpHost` next to `HttpServerHost` mounts the `@GraphqlResolver` classes of the
  application (those of its container) at `/graphql` when the application gets ready, after the
  bootstrap hooks attached the server; there is no module to
  configure, and a test application with its own `classes` serves only its resolvers.
- Lists follow the same paging contract as REST (`PageQuery`, `HttpList` give
  `limit`, `offset` and `{ items, pagination }`).
- Every decorator carries the `Graphql` prefix, so a service that imports `@Query` (a field
  source of `@leyyo/common-http`) for REST imports the GraphQL ones without a clash.

**Why it is shaped this way.** graphql-js runs the schema; not Yoga, Mercurius or Apollo Server,
whose plugins and contexts would repeat what the DI, middleware and call scope of `@leyyo/core`
already do. Nest's GraphQL stays more mature and has the larger plugin ecosystem.

**graphql-u10** graphql-t165, graphql-t225

**graphql-d221** graphql-t99, graphql-t218 — A field name that is no GraphQL name (`order-list`, `1st`): Leyyo refuses it where the decorator is written, and its fix shows that decorator with a plain string (`@GraphqlQuery('orders')`)

## Resolvers typed by plain interfaces (2026-11-27)

**Situation.** The DTOs of a service live in its `{name}-types` package as plain interfaces, the
shapes the Angular front end already sends. The REST routes take them without a class; the
resolvers of the same service should too, instead of a DTO class written only for GraphQL.

**In NestJS.** Code-first GraphQL needs a class for every type: `@ObjectType()` and
`@InputType()` with `@Field(() => Int)` on each field. An interface leaves no trace at runtime,
so it cannot be an argument or a result; the team keeps a class next to the interface, or writes
the schema first.

**What Leyyo offers.** A resolver method without `@Input` / `@Output` takes its arguments from the
type of its first parameter and its result from its return type, as `leyyo extract` recorded them in
`types.json` (`Promise<T>` and a stream of `T` as `T`), the way an HTTP route does. The record of
a parent class serves a resolver that extends it; a written `@Input` or `@Output` still wins, and
a recorded `void` is a field without arguments.

```ts
// in orders-types, shared with the front end
export interface OrderFilter {
  status: string;
  limit?: number;
}

@GraphqlResolver()
@Fqn(FQN.of('OrderResolver'))
export class OrderResolver {
  @GraphqlQuery()
  orders(input: OrderFilter): Promise<OrderView[]> { ... }
}
```

**What it brings.**

- One interface is what the front end sends, what REST checks and what the GraphQL schema shows
  (`orders(status: String!, limit: Float): [OrderView!]`).
- The arguments are checked against the recorded shape like a DTO's fields.

**Why it is shaped this way.** The schema reads the same `typeRecords.signatureOf` as the handler
compiler, so the schema and the check of a call never disagree about a method's types.

**graphql-u220** graphql-t216, graphql-t217

## Schema names that never move, generics included (2026-11-06, 2026-11-26)

**Situation.** Two packages both have an `OrderDto`, and a service returns `Lookup<CustomerDto>`
and `HttpList<OrderDto>` from different queries. GraphQL names have no dots and no type
parameters.

**In NestJS.** Two classes with the same `@ObjectType` name clash at schema build. A generic
result needs a hand-written factory function (`function Paginated<T>(classRef)`) that names each
produced class by hand, and every team writes its own.

**What Leyyo offers.** The schema builder names every type from its FQN and its type arguments:
`shop.order.OrderDto` is `Order`, its input `OrderInput`, `Lookup<CustomerDto>` is `CustomerLookup`,
`HttpList<OrderDto>` is `OrderHttpList`, `Page<string | boolean>` is `StringOrBooleanPage`. A
short name already taken by another type is the developer error `leyyo.core.contract.name-clash`
with both types named; `@GraphqlName` renames one. No name carries a counter.

**What it brings.**

- Generic DTOs work in GraphQL as in REST, with no factory per generic.
- The schema is the same on every run; a client generated from it changes only when the code does.
- Type names only have to be unique within one service's schema (see "One schema per service"
  below); a subgraph's names are those of its SDL.

**graphql-u11** graphql-t117, graphql-t204, graphql-t205

**graphql-d206** graphql-t116, graphql-t118 — Two `OrderDto` of two packages in one schema: Leyyo refuses to build it and names both; a number would change with the load order

## The rules of a field written in the schema (2026-11-06)

**Situation.** A front-end developer explores the schema in a GraphQL IDE and wants to know that
`email` is checked as an email and `name` is 3 to 50 characters, before a request fails.

**In NestJS.** `@Field({ description })` is written by hand, apart from the class-validator
rules; the rules are invisible in the schema. Constraint directives (`@constraint`) come from
community packages, and graphql-js does not print directives of a schema made in code.

**What Leyyo offers.** The schema builder reads each field's JSON Schema from `@leyyo/doc` and
writes it into the schema: the `@Description`, a line of the rules in words (`Length 3 to 50;
Format email`), `@Deprecated` as the deprecation reason on fields and arguments, the default of a
pipe as the default of an input (`limit: Int! = 20`), and the JSON Schema itself under
`extensions.jsonSchema` for tools.

**What it brings.**

- Every rule that has a JSON Schema part shows in GraphQL with no extra work.
- A pipe that changes the wire type (`ToJsonString` sends a record as text) gives the field that
  scalar on that side, so the schema says what really travels.

**Why it is shaped this way.** GraphQL checks none of these rules; the input pipeline does, as in
REST. The schema only documents them.

**graphql-u12**

## Batch fields instead of DataLoader (2026-11-06)

**Situation.** A query asks for fifty orders and the customer of each. Resolved one by one, that
is fifty-one database calls (the N+1 problem).

**In NestJS.** With Apollo the team writes a DataLoader per relation, creates it per request
(request-scoped providers or the context factory) and calls `load(id)` in every field resolver.
Mercurius has loaders built in and solves it as well; Apollo has none.

**What Leyyo offers.** `@GraphqlField({ isBatch: true })` is called once for all the parents the
operation asks the field of. The method reads them with `graphqlEngine.parentsOf(ctx)` and returns
one result per parent, in their order.

```ts
@GraphqlResolver(OrderDto)
export class OrderFieldsResolver {
  @Inject(CustomerRepo)
  accessor customers!: CustomerRepo;

  @GraphqlField({ isBatch: true })
  @Output('CustomerDto[]')
  @NoInput()
  async customer(_input: undefined, ctx: HandlerContext): Promise<CustomerDto[]> {
    const parents = graphqlEngine.parentsOf(ctx) as OrderDto[];
    const found = await this.customers.getMany(parents.map((p) => p.customerId));
    const byId = new Map(found.map((c) => [c.id, c]));
    return parents.map((p) => byId.get(p.customerId)!);
  }
}
```

**What it brings.**

- N+1 is solved in the executor; no loader objects and no per-request wiring in user code.
- The batch is one call of the plan: its middleware and checks run once per batch, not once per
  parent. Calls with other arguments are batched apart.
- A list of the wrong length is a developer error (`leyyo.graphql.batch-length`) with a fix in
  its hint, never a silently shifted answer.
- The entity resolvers of leyyo/entity-mono use it for every relation (`customerRecord`, one
  `getMany` per operation).
- The parents are what the parent's resolver sent through its DTO, so `customerId` is a field of
  `OrderDto`. Reading one the DTO lacks is one developer error naming both
  (`leyyo.graphql.parent-field-unknown`, 2026-11-26), not fifty `undefined` customers.

**graphql-u13**

**graphql-d215** graphql-t212, graphql-t213 — A batch field reads a parent field its DTO does not declare: Leyyo fails once with the DTO and the field named; a DataLoader keyed by an undefined id quietly loads nothing

## Hidden fields answer `null` (2026-11-06, field resolvers 2026-11-14)

**Situation.** `Order.internalNote` is visible to staff only (`@CanView`), and `costPrice` only in
the admin view. The same `Order` type serves every caller.

**In NestJS.** Field-level authorization is a field middleware or a guard per field, or
graphql-shield, which answers an error for a refused field. A resolver on a hidden field still
runs unless someone remembers to check.

**What Leyyo offers.** One type per DTO with every field; a field the output pipeline may leave
out (by view, `@Expose`, or by caller, `@CanView`, `@DenyView`) is nullable, and when it is left
out it is `null`, with no error. A `@GraphqlField` named like such a field never runs for a caller
who may not see it (a batch field leaves that parent out of the batch).

**What it brings.**

- A caller cannot tell a hidden field from an empty one, so the schema leaks nothing.
- The same view and field rules as REST, with no second authorization model.
- A resolver can never hand out what the output pipeline hides.
- Under a fully `@Public` operation too (2026-11-26): it needs no token, but the staff who sends
  one reads `internalNote` (`ReadCaller` of `@leyyo/security` reads the caller there).

**Why it is shaped this way.** Not a type per view: a view picked at run time would have fields
its type lacks, and two types of one DTO share no fragments or field resolvers.

**graphql-u14**

## Middleware once per operation, `@Public` only when everything is public (2026-11-06)

**Situation.** A query of fifty fields should authenticate once, not fifty times. And a public
`shop` query must not open a private `ownerEmail` field below it.

**In NestJS.** Global guards and interceptors run per resolver call; `@Public()` is a
`SetMetadata` the team's own auth guard reads per resolver, and a query mixing public and private
fields is handled field by field.

**What Leyyo offers.** The app's middleware of the `graphql` context (enrichers, request checks,
interceptors such as `@Timeout`) runs once around the whole operation; a resolver runs only its
own class's and method's middleware, in a fork of the operation's context. The app's security
middleware is left out only when every resolver the operation selects, in every fragment, is
`@Public`.

**What it brings.**

- One authentication per operation, and claims written once are seen by every resolver.
- `{ shop { ownerEmail } }` with a public `shop` and a private `ownerEmail` is checked; one private
  resolver is enough.
- What a resolver writes into its context stays in its fork; sibling fields running at once never
  see each other's values (`graphqlEngine.parentOf(ctx)` is kept per call too).
- An app check of the `input` stage is refused at `create` (`leyyo.graphql.app-input-check`): an
  operation has no single input.

**graphql-u15**

## Limits on depth, fields, tokens and introspection (2026-11-06)

**Situation.** A public GraphQL endpoint receives a query nested forty levels deep, or one with ten
thousand aliases, or a megabyte of tokens. Each is cheap to send and expensive to run.

**In NestJS.** Nothing is on by default. Teams add graphql-depth-limit and
graphql-query-complexity as validation rules, and turn introspection off by hand per environment.
GraphQL Yoga's armor plugins do this well, outside Nest's default setup.

**What Leyyo offers.** `GraphqlConfig` (`GRAPHQL_*`) sets `maxDepth` (10), `maxFields` (500,
fragments expanded, aliases counted), `maxTokens` (10 000, checked while parsing) and
`introspection` (on only with `IS_LOCAL` or `DEPLOY_ENV=development`). A refused operation ends
before any middleware or resolver, with `QueryTooDeepError`, `QueryTooLargeError`,
`QueryTooLongError` or `IntrospectionOffError` (400 over HTTP).

**What it brings.**

- Safe defaults on every service, with no package to add.
- The config is read for every operation, so a change at run time counts at once.
- A client's introspection query fits the depth limit (the schema's own fields count only against
  `maxFields`), and each fragment is measured once, so a document of many spreads costs no more
  than its size.

**graphql-u16**

## Errors by class, partial results and texts in the caller's language (2026-11-06)

**Situation.** One field of a query fails with "order locked", another with a database outage.
The front end must recognize the first, show a translated text, and see nothing of the second.

**In NestJS.** An `HttpException` thrown in a resolver reaches the client as Apollo formats it,
with `extensions.code` and, depending on the setup, the original response or stack; hiding 5xx
details and translating messages are `formatError` work the team writes.

**What Leyyo offers.** A failed call becomes a `GraphQLError` with
`extensions: { name, status, params, correlation }`, never a code. A 5xx answers `Internal error`
and `leyyo.core.InternalError` only. Messages, and each item of a multiple error, are in the call's language,
and the answer names it: `Content-Language` over HTTP, `extensions.language` over graphql-ws.

**What it brings.**

- The front end tells errors apart by their class name, as in REST.
- A field with a resolver is nullable at its top, so its failure nulls only that field and the
  rest of the answer stays.
- No internal message leaves the service, also not through a subscription that fails after its
  first event or through a WebSocket close reason.
- Requests GraphQL cannot run (`OperationInvalidError`, `MutationOverGetError`, a wrong media
  type) answer in the same envelope as the operations' errors.

**graphql-u17**

## Kebab-case values as GraphQL enums (2026-11-06)

**Situation.** The platform's literals are kebab-case (`'in-progress'`, `'not-eq'`, `'2fa'`), but
a GraphQL enum value must be a name.

**In NestJS.** `registerEnumType` publishes the keys of a TypeScript enum; string literal unions
are not supported, and resolvers deal with whatever the enum keys are.

**What Leyyo offers.** `graphqlEnum.from(...)` names the values (`'in-progress'` → `IN_PROGRESS`,
`'2fa'` → `_2FA`, `'SET NULL'` → `SET_NULL`), one to one, and `graphqlEnum.to(items, ...names)`
maps names back, checked against the literal's `{Domain}Items`. graphql-js maps the values itself,
so resolvers take and return `'in-progress'`.

**What it brings.**

- Literals work in GraphQL with no enum type written by hand and no casing in resolver code.
- A value that is neither kebab-case nor a fixed outside form (`TR`, `always_on`) is refused at
  schema build (`leyyo.graphql.enum.invalid-value`), and two forms giving one name are refused
  too (`leyyo.graphql.enum.name-clash`).
- The rule is written once in the design, so the front end converts back the same way.

**graphql-u18**

## GraphQL over HTTP on any server provider (2026-11-06, CSRF 2026-11-15)

**Situation.** The service runs on Fastify today and may move to Express or plain `node:http`;
the GraphQL endpoint should neither care nor open a CSRF hole.

**In NestJS.** The Apollo and Mercurius drivers each bind to their platform (Mercurius to Fastify
only). Apollo Server 4 has `csrfPrevention`, on by default, and that works well.

**What Leyyo offers.** `graphqlHttp.mount(runtime, { path? })` adds `POST` and `GET` routes through
`httpServer.addRoute`, so the endpoint runs on every provider of leyyo/server-mono and in
`httpServer.dispatch` (the service's own bulk). It follows the GraphQL over HTTP spec:
`application/graphql-response+json` with the status of the first error, `GET` for queries only
(a mutation is 405 with `Allow: POST`), and a `POST` takes only `application/json` (415 otherwise),
which a browser cannot send cross-site without a preflight.

**What it brings.**

- One endpoint whatever the server; moving from Fastify to Express changes nothing.
- The correlation id, trace context and (from trusted callers only) W3C baggage are read as on
  REST routes.
- A client that asks only for `application/json` gets 200 for every operation, as older clients
  expect.

**graphql-u19**

## `@defer` and `@stream`

**Situation.** A bike page shows the bike at once and its reviews a second later. With one
answer the page waits for the slowest field.

**In NestJS.** Apollo Server supports incremental delivery only experimentally, behind a
prerelease of graphql-js; Yoga supports it. Neither is set up by `@nestjs/graphql` for you.

**What Leyyo offers.** The schema carries `@defer` and `@stream` (graphql-js 17). Over HTTP a
client that accepts `multipart/mixed` gets the answer in parts (`deferSpec=20220824`); over
graphql-ws each part is a message. A client that does not accept parts is told so instead of
getting half an answer.

**What it brings.**

- Faster first paint for slow fields, without a second endpoint.
- The `Content-Language` of an answer in parts is named only when the call set a language, as the
  later parts are not known yet.

**Why.** Only answers that come whole go through the gateway's bulk, so `@defer`, `@stream` and
subscriptions never go there.

**graphql-u20**

## Subscriptions on the HTTP port, with credentials and limits (2026-11-06, buffers 2026-11-16)

**Situation.** A dashboard subscribes to order updates from a browser. A browser cannot set an
`Authorization` header on a WebSocket, clients read at different speeds, and a client that leaves
must not keep a source waiting.

**In NestJS.** `subscriptions: { 'graphql-ws': { onConnect } }` works; reading the token from the
`connection_init` payload, checking `Origin`, limiting operations and buffers, and stopping a
source when the client leaves are code the team writes, often against Apollo's PubSub.

**What Leyyo offers.** `@GraphqlSubscription()` on an `async *` method; `graphqlWs.mount(runtime,
options)` serves graphql-transport-ws on the HTTP server's port and path. The `connection_init`
payload may set only the `credentialHeaders` (`['authorization']` by default) that the upgrade
lacks, so `@Authenticate` and the caller middleware read them as headers.

```ts
@GraphqlSubscription()
@Input(OrderWatchDto)
@Output(OrderDto)
async *orderChanged(input: OrderWatchDto, ctx: HandlerContext): AsyncIterable<OrderDto> {
  const signal = ctx.get(GRAPHQL_SIGNAL);
  while (!signal.aborted) {
    yield await this.bus.next(input.orderId, { signal });
  }
}
```

**What it brings.**

- Auth for browsers without a token in the URL, and a gateway's headers can never be overwritten
  by the client.
- `allowedOrigins` (same origin by default), `maxOperations` (100), `maxPayloadBytes` (1 MB),
  `connectionInitWaitTimeoutMs` and `maxBufferedBytes` (4 MB; a slow reader is closed with 1013
  instead of filling memory).
- `GRAPHQL_SIGNAL` aborts when the subscription completes or the connection closes, so a source
  that waits for events stops.
- `close()` closes the connections with 1001 within `closeTimeoutMs`, so the application drains.

**graphql-u21**

**graphql-e222** graphql-t219 — The query and the address of the upgrade request (`/graphql?client=web`) reach `CALL_REQUEST` of every operation of the connection; graphql-ws keeps the upgrade in a neutral form, never Node's `IncomingMessage`

## One schema per service, federation opt-in (2026-11-06, federation 2026-11-19)

**Situation.** A front end needs data of three services on one screen.

**In NestJS.** Apollo Federation (or Mercurius gateway) composes subgraphs into one graph with
`@key` and `_entities`; it is mature and powerful.

**What Leyyo offers.** By default each service serves its own schema at `/{basic-name}/graphql`
behind a gateway that only routes. A client that calls several services at once sends their
GraphQL requests as entries of the gateway's bulk (`POST /bulk`); each entry goes through the same
checks as a normal request. A service that should be part of one composed graph installs
`@leyyo/graphql-federation` (see "A subgraph of Apollo Federation 2" below).

**What it brings.**

- Without federation: no federation directives, no composition step and nothing
  GraphQL-specific in the gateway; type names only need to be unique within one service.
- Services never call each other through GraphQL; they use the HTTP contracts of
  `@leyyo/common-http`.

**Why it is shaped this way.** Only front ends call GraphQL. Federation pays off for one graph
owned by many teams; the platform's front ends already batch through the bulk, so it stays a
package a service opts into, and Leyyo builds no router of its own.

**graphql-u22**

## A subgraph of Apollo Federation 2 (2026-11-19, todo [7])

**Situation.** Velo's web shop wants one graph: the catalog service owns the bikes, the rental
fleet prices them by their weight, the people service owns the riders. The chain runs Apollo
Router (or WunderGraph Cosmo, Hive Gateway) and each service should join as a subgraph.

**In NestJS.** `@nestjs/graphql` with the Apollo federation driver: `@Directive('@key(fields:
"id")')` as a string on the class, `@ResolveReference()` on a method, and `buildSubgraphSchema`
underneath; the reference resolver bypasses the guards and pipes a route would run unless they
are wired again.

**What Leyyo offers.** `@leyyo/graphql-federation`: `graphqlFederation.enable()` adds
`_service { sdl }` and `_entities(representations:)` to every runtime; the entity and its key come
from a reference resolver on its `@GraphqlResolver(Type)`, the directives from typed decorators.

```ts
@GraphqlResolver(BikeDto)
class BikeResolver {
  @GraphqlReference()
  @Input(BikeKeyDto)
  @Output(BikeKeyDto) // @key(fields: "id")
  bike(input: BikeKeyDto): BikeKeyDto {
    return input;
  }

  @GraphqlField()
  @GraphqlRequires('weightGrams')
  @Output('number')
  @NoInput()
  dayRate(_input: undefined, ctx: HandlerContext): number { ... }
}
```

**What it brings.**

- The reference resolver runs like any resolver: the input pipeline casts the key fields, its
  middleware and the output pipeline run, and the router's token passes the app's security; the
  user's token the router forwards reaches the call context.
- `@GraphqlShareable`, `@GraphqlExternal`, `@GraphqlRequires`, `@GraphqlProvides`,
  `@GraphqlInaccessible`, `@GraphqlTag` and `@GraphqlKey` are decorators, not directive strings;
  a key naming a field the type lacks fails at the start.
- Value types are `@shareable` without a word: a lookup type (`@GraphqlValueType()` on `LookupDto`)
  and the paging types, so the catalog's `brandLookup` and the rental fleet's `rentalBike.brand`
  compose; in NestJS each such type needs `@Directive('@shareable')` by hand in every service.
- `graphqlFederation.sdl()` gives the subgraph SDL without starting the service, for the
  registry; a test composes Velo's subgraphs with Apollo's composition in-process.

**Why it is shaped this way.** Federation is a router's business; the subgraph side is only two
root fields and some directives, so it is an optional package over a hook of the engine, and the
base stays as it was for services without it.

**graphql-u23**

## Scalars from formats: `Int` only where it fits (2026-11-19, todo [8])

**Situation.** A Velo branch's ledger counts past 2⁵³, a bike's odometer in metres passes
2,147,483,647, a battery level is 0 to 100, and a staff address is an e-mail.

**In NestJS.** `@Field(() => Int)` is chosen by hand for each field; a number field defaults to
`Float`, an `Int` above 32 bits fails in the answer, a `bigint` needs a custom scalar, and an
e-mail is a plain `String` unless a scalar package is added.

**What Leyyo offers.** The scalar follows the field's format and its limits: `Int` only when the
limits fit 32 bits (`Integer<{ min: 0, max: 100 }>`, `Port`), `Float` within 2^53, `Long` (a
decimal text) above or without limits and for every `bigint`; `date` is `DateTime`; a format with
a scalar of its own is that scalar (`scalar Email @specifiedBy(url: ...)`).

**What it brings.**

- No answer fails because a counter outgrew 32 bits; no client rounds a large id.
- The scalar says what the value is, with the URL of its specification.
- `graphqlScalars.typeOf` reads a scalar back for code made from an SDL.

**Why it is shaped this way.** GraphQL's `Int` is 32-bit while JavaScript numbers are doubles;
the limits are already on the format, so the scalar is derived instead of written again.

**graphql-u24**

## Entity resolvers in one line (built in leyyo/entity-mono 4.1.33, lookups 2026-11-19)

**Situation.** Every entity needs the same GraphQL queries and mutations: one, list, filter,
lookups, create, replace, patch, remove, clone.

**In NestJS.** Each resolver is written by hand, or generated by a CRUD package for REST only.

**What Leyyo offers.** `@leyyo/entity-graphql` (in leyyo/entity-mono) serves them from the
entity's repository; each relation is typed as its lookup (`brand: BrandLookup`, implementing
`interface Lookup`) and gets a batch field for the full record (`brandRecord`):

```ts
@GraphqlResolver(Bike)
export class BikeResolver extends EntityResolver(Bike) {}
```

**What it brings.**

- `bike(id)`, `bikes`, `bikesFilter`, `bikeLookups`, `bikeLookupsOf(ids)`,
  `bikeLookup(id)`, `createProduct`, ... with the same rules as `EntityController` of REST.
- One front-end component renders any lookup (`... on Lookup`), and codegen sees each entity's lookup
  type.
- Own fields go on the subclass; a standard one changes by overriding its method.

**graphql-u25**

## A shared shape as a GraphQL interface (2026-11-19)

**Situation.** Combos of the web shop list brands, models and branches; each list item has the
same id, name, icon and color. The front end wants one component and one fragment for all of
them, and still the type of each.

**In NestJS.** `@InterfaceType()` and `implements: () => [Short]` on every `@ObjectType`, its
fields repeated or inherited, and a `resolveType` written by hand.

**What Leyyo offers.** `@GraphqlInterface()` on the shared DTO class; every DTO class that extends
it implements the interface, and a value of the interface type finds its type by its class or its
`__typename`.

```ts
@GraphqlInterface()
export class ShortDto {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  name!: string;
}

export class BrandShortDto extends ShortDto {
  @Field('leyyo.core.PlainText | undefined')
  country?: string;
}
// interface Short { id: String! name: String! }  type BrandShort implements Short { ... }
```

**What it brings.**

- The interface follows the class hierarchy that already exists; nothing is declared twice.
- Input types stay as they are: GraphQL has no input interfaces.

**graphql-u26**

## The SDL as a file (2026-11-19, built in leyyo/cli-mono)

**Situation.** The Velo web shop's catalog service is a subgraph of the chain's federated graph:
CI publishes its schema to the registry with `rover subgraph publish --schema` (or Cosmo's
`wgc`), which wants `schema.graphql` as a file, without starting the service.

**In NestJS.** Code-first writes `autoSchemaFile` when the application starts, so CI has to boot
the application (and whatever it connects to) to get the file.

**What Leyyo offers.** A build step of `@leyyo/build`, after the manifest:

```bash
... && leyyo-build manifest && leyyo-build schema
```

It imports the built package (`dist/index.js`, which registers the resolvers and starts nothing;
`main.ts` starts the service) in a Node.js process of its own and writes the output of
`schemaBuilder` over its `@GraphqlResolver` classes to `dist/schema.graphql`.

**What it brings.**

- The schema ships with every build, for the registry, for code generators of front ends, in
  version control and in reviews, next to the OpenAPI document.
- No server, no database and no environment of the service are needed in CI.
- The file is the schema the engine serves by default, from the same decorators.
- With `@leyyo/graphql-federation` the file is to be the subgraph SDL with its directives,
  `graphqlFederation.sdl()` (planned: the step calls it once leyyo/cli-mono wires it).

**graphql-u27**

## Names and unions kept from an SDL (2026-11-19, for leyyo/cli-mono [24])

**Situation.** The parts supplier's subgraph has an SDL its clients rely on: `input PartFilter`
(no `Input` at its end) and `union SearchResult = Bike | Part`. Code made from it must give these
names back, or every client query breaks.

**In NestJS.** Code-first names come from the class (`@InputType('PartFilter')`); a union is
`createUnionType({ name, types, resolveType })`, its `resolveType` written by hand.

**What Leyyo offers.** `@GraphqlName('PartFilter')` names a DTO's type as it is, as an input too;
`graphqlUnions.name('SearchResult', [BikeDto, PartDto])` names a union by its members, which
`variants` of `@leyyo/core` tell apart (`__typename` for code made from an SDL). `graphqlSdl.
breakingChanges(sdl, schema)` checks that the schema of the code keeps the SDL.

**What it brings.**

- No `resolveType` to write: the union finds a value's type by its class or its `__typename`.
- A name GraphQL refuses fails as the class is defined; one union has one name.
- The test of code made from an SDL fails on any field, argument or type a client would miss.

**graphql-u28**

## An Angular GraphQL client with the enum translation (planned, todo [2])

**Situation.** An Angular front end calls the GraphQL endpoints of several services and must see
`'in-progress'`, not `IN_PROGRESS`, as everywhere else.

**In NestJS.** The front end is outside Nest; Apollo Angular is the usual client, and enum names
reach application code as they are.

**What Leyyo plans.** A GraphQL client over Angular's `HttpClient` in the org's Angular library,
so the bulk interceptor collects its requests like any other, with a link that walks each answer
with the query and the schema and turns enum names back into values (and variables into names),
by the same rule as `graphqlEnum`. Postponed until that library exists. Not available yet.

**What it will bring.**

- Application code sees the same literal values in GraphQL, REST and the types packages.
- GraphQL requests batch through the gateway's bulk with no extra code.

**graphql-u29**

## One scalar rule for every integer (2026-11-26)

**Situation.** An age declared `@Field('number') @Integer({ min: 18 })` became `Long` (a decimal
text), while a plain `leyyo.core.Integer` was `Float`: the same safe integer got two scalars,
and a client read an age as a string.

**What Leyyo offers.** An integer is `Int` when both its limits fit 32 bits, `Float` when it is a
safe integer (its type is `leyyo.core.Integer` or its rule is `@Integer`) or its limits are within
2^53, and `Long` only when its limits are larger, or unknown on an integer no rule keeps safe.

**Why.** A scalar follows what the values can be, not which way the rule was written.

**graphql-u208** graphql-t207, graphql-t126

## At parity with NestJS

Some features work about as well in Nest, natively or with a well-known package, and need no story
of their own:

- Code-first schema from classes and `@nestjs/graphql`'s code-first mode; Nest's is more mature.
- Queries, mutations, field resolvers and subscriptions over graphql-ws.
- Answering `application/json` to older clients and `GET` for queries.
- A per-operation timeout (the app's `@Timeout`) and Nest's interceptors with rxjs `timeout`.

**graphql-u30**
