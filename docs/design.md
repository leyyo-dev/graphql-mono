# Design

The GraphQL layer of leyyo: resolvers on the DI of `@leyyo/core`, with its validators, pipes and
middleware (enrichers, checks, interceptors, security) in the `graphql` context.

## Decisions

### Schema names (2026-11-06, clashes decided again 2026-11-26)

GraphQL names have no dots, so every type of the schema gets a short name, named through
`contractNames` of `@leyyo/core` (a class by its FQN, a class the framework makes by the name
derived from its source, a class without an FQN by its class name with the warning
`leyyo.core.fqn.missing`). A name is never numbered: a short name already taken by another type
(another class, an enum, a union, a root or a built-in scalar) is the developer error
`leyyo.core.contract.name-clash`, naming both; `@GraphqlName` gives one of them another name.
Until 2026-11-26 the second type got a number from a counter (`Order001`), which changed with the
order the builder met the types and hid the clash.

1. A DTO class: the last segment of its FQN (its class name without one), without a trailing
   `Dto`: `shop.order.OrderDto` → `Order`.
2. A DTO used as input (arguments) is a GraphQL input type of its own: the name and `Input`:
   `OrderInput`.
3. A generic class: the names of its arguments, then its own: `Lookup<CustomerDto>` →
   `CustomerLookup`, `HttpList<OrderDto>` → `OrderHttpList`. An argument without a name of its own
   is named from its parts: a list `CustomerListPage`, a union `StringOrBooleanPage`, an
   intersection with `And`, a tuple with `Tuple`, a literal by its value (`SedanPage`). Until
   2026-11-26 it was `Generics001` (a counter).
4. A literal or enum: the last segment of its FQN: `leyyo.scheduler.RunStatus` → `RunStatus`;
   its values through `graphqlEnum`.
5. Views (decided again 2026-11-06, replacing `OrderAdmin`): one type per DTO with every field.
   A field the output pipeline may leave out at run time is nullable: sent only in some views
   (`@Expose`), or only to some callers (`@CanView`, `@DenyView`). The view (`@Output({ view })`
   or a middleware's `VIEW`) and the field rules work as in HTTP; a field left out is `null`, with
   no error, so a caller cannot tell a hidden field from an empty one (unlike Hot Chocolate and
   graphql-shield, which answer an error). A `@GraphqlField` named like a field with view rules
   (2026-11-14) never runs for a caller who may not see that field and is `null` (a batch field is
   left out of the batch); otherwise a resolver would give what the output pipeline hides. Not a
   type per view: a view picked at run time would have fields its type lacks, and two types of one
   DTO share no fragments or field resolvers. A field that never leaves for any caller is in no
   output type: `@Exclude`, and `@Secret` (2026-12-02, common-1598: it was a field of the type
   before, always `null`, and a non-null one failed the operation).
6. `Map`, `Record`, `object`, `unknown` and unions of several types are the `JSON` scalar.
7. Arguments: the fields of the `@Input` DTO are the arguments of the field
   (`orders(status: RunStatus, limit: Int)`); nested objects are input types. An input that is
   not a DTO is one argument, `input`.
8. Scalars come from the field's format, not a table (decided 2026-11-18, built 2026-11-19, todo
   [8]; the user's limits 2026-11-19): the primitive of a format (`primitive` of its validator,
   leyyo/common-mono [124]) gives `string` → `String`, `boolean` → `Boolean`, `date` →
   `DateTime` (ISO 8601 in UTC), `bigint` → `Long` (a decimal text both ways), `number` →
   `Float`. A format that names its own scalar gets it, with `@specifiedBy(url:)`
   (`leyyo.core.Email` → `scalar Email`). An integer (a `number` whose JSON Schema says
   `integer`) is `Int` only when its limits (`minimum`, `maximum` of the type or the field's
   rules) fit GraphQL's 32 bits; `Float` within 2^53 and for every safe integer, whether its type
   (`leyyo.core.Integer`) or its rule (`@Integer({ min: 18 })` on a `number`) makes it one (one
   rule for both, graphql-203, 2026-11-26: an age is no `Long`); `Long` when its limits are
   larger, or unknown on an integer no rule keeps safe. GraphQL's `Int` is 32-bit, so
   an amount or a counter above 2,147,483,647 failed in the answer before. A validator named as
   a type without a primitive is the core's `DeveloperError` (`leyyo.core.format.no-primitive`).
   An id of text or integer (`PlainText | Integer`, as `EntityId` is sent) is `ID`. Back from an
   SDL (leyyo/cli-mono [24]), `graphqlScalars.typeOf(name)` gives the type expression of a scalar
   (`Long` → `bigint`, `Int` → `leyyo.core.Integer`, `ID` → `leyyo.core.PlainText | leyyo.core.Integer`, `Email` → `leyyo.core.Email`); an unknown
   one is `undefined`, written as `unknown` with a `TODO`, never `string`.
9. Nullability: a type without `undefined` is non-null (`!`); `T | undefined` is nullable.
   A field with a resolver (`@GraphqlQuery`, `@GraphqlMutation`, `@GraphqlField`) is nullable at
   its top: its call can fail on its own, and its error then nulls only that field, so the rest
   of the answer stays (partial results).
10. Defaults: an input field with a default (a class field initializer, `limit = 20`) may be left
    out: it carries the default (`limit: Int! = 20`) when GraphQL can write it (text, number,
    boolean, a list of them), and is nullable otherwise; the input pipeline sets it.
11. Lists follow `pag` with the DTOs of `@leyyo/common-http`: `@Input(PageQuery)` gives
    `limit` and `offset` with their defaults, `@Output(generic(HttpList, OrderDto))` the
    `{ items, pagination }` type (`OrderHttpList`, `HttpPagination`). The filter body
    (`FilterRequest`) comes with the entity package (leyyo/entity-mono).

### HTTP endpoint (2026-11-06)

- `graphqlHttp.mount(runtime, { path? })` adds `POST` and `GET` routes to the attached HTTP
  server at the context path and `/graphql` (`/orders-api/graphql`), before it listens.
- GraphQL over HTTP: `POST` with `{ query, variables, operationName }`; `GET` with the same in
  the query (`variables` as JSON text), for queries only (a mutation is 405, `Allow: POST`).
- Answers are `application/graphql-response+json`: 200 with `data`, else the status of the
  first error (the 403 of a refusing check), 400 for a request GraphQL cannot run. A client that
  asks only for `application/json` gets that, with 200 for every operation.
- The correlation id comes from the request's headers and goes back in the answer's;
  `HTTP_REQUEST` is in the context, so middleware reads the headers as in HTTP.
- A `POST` takes only `application/json` (2026-11-15): a form, multipart or text body is what a
  browser sends cross-site without a preflight (CSRF), so it is answered 415
  (`UnsupportedMediaTypeError` of `@leyyo/core`). Without `Content-Type` only a body that is an
  object already passes: an in-process dispatch (the service's own bulk drops `Content-Type`);
  a network request without one has no parsed body.
- The headers of the caller are read by `propagation.fromInbound` of `@leyyo/core`: the trace
  context always, the W3C `baggage` only from a trusted caller. The transport's own setting wins
  (`HttpServerProvider.isBaggageTrusted`: `.http({ isBaggageTrusted })`, else
  `SERVER_IS_BAGGAGE_TRUSTED`, the same as the server's own routes); without one
  `PROPAGATION_TRUSTED_KINDS` of `@leyyo/core` decides (none by default). The same holds for
  `graphqlWs`, on the headers of the upgrade.
- `GraphqlHttpHost` (next to `HttpServerHost` in the container) mounts the runtime of the
  `@GraphqlResolver` classes of its application's container (`containerOf(this)`) at `/graphql`
  when the application gets ready (`@OnReady({ before: [HttpServerHost] })`, as `WebHost` of
  leyyo/app-mono does), after every bootstrap hook, so a setup class that attaches the server in
  its own `@OnBootstrap` needs no order (graphql-228), and before the server starts; nothing
  without resolvers, `leyyo.graphql.no-server` without a server. `GraphqlWsHost` builds its
  runtime the same way. `graphqlEngine.create({ container })` without `resolvers` takes those of
  `container` (`resolverClasses(container)`), the global container by default, which sees every
  registered one. So a test application with its own `classes` serves only the resolvers it
  lists, as the HTTP server, the broker listeners and the scheduler do (common-156).
- Only an import loads a host package (`import '@leyyo/graphql-http';` in `src/main.ts`, or
  `leyyo add @leyyo/graphql-http`); since graphql-228 no setup class imports `GraphqlHttpHost`. An
  application whose container sees `@GraphqlResolver` classes while neither `@leyyo/graphql-http`
  nor `@leyyo/graphql-ws` is loaded is warned of at start (graphql-235): the developer warning
  `leyyo.graphql.host.missing`, logged once after the bootstrap hooks (a lifecycle extension of
  `@leyyo/graphql`), names the package and the import. A warning, not a failure: a library may
  register resolvers for an application that serves them elsewhere. `leyyo doctor` reports the
  same from the source.
- The routes go through `httpServer.addRoute` (leyyo/server-mono 4.1.28): on the provider and
  in the router of `httpServer`, so `httpServer.dispatch` (the service's own bulk,
  `@leyyo/app-bulk`) answers them like a controller's route. The gateway's bulk sends its
  entries over the network, so it reaches them anyway.

### Rules and documents (2026-11-06)

- Decided instead of `graphql` named properties on every validator and pipe (the plan in
  leyyo/common-mono, leyyo/doc-mono and leyyo/rule-mono `docs/todo.md`): the schema builder
  reads each field's JSON Schema from `@leyyo/doc` (`SchemaBuilder`, by side), which the rules
  already give, so every rule that has a `json-schema` part shows in GraphQL too.
- A field shows: its `@Description`, then a line of its rules in words (`Length 3 to 50;
Format email; each item: ...`); its `@Deprecated` as `@deprecated(reason)`, on fields and
  arguments (the reason is `Use <use>` of `@Deprecated({ since, removeIn, use })` of `@leyyo/core`,
  or the text given to the deprecated `@Deprecated` of `@leyyo/doc`; without either GraphQL's
  `No longer supported`, graphql-242); the default of a pipe (`Default(...)`) as the default of an input; and its JSON
  Schema under `extensions.jsonSchema` for tools. A type shows the `@Description` of its class,
  a resolver field that of its method.
- The rule line shows only what the rules add, not the keywords of the field's own type (a
  date's `date-time`).
- Wire types: when a pipe changes the type on its side (its JSON Schema `type` is a scalar of
  another kind, `ToJsonString` sends a record as a text), the field has that scalar on that side
  (`values: String!` in the type, `values: JSON!` in the input), with the same nullability.
- No directives (`@constraint(...)`): graphql-js does not print the directives of a schema made
  in code. GraphQL checks none of the rules; the input pipeline does.

### Limits and introspection (2026-11-06)

- `GraphqlConfig` (`GRAPHQL_*`), read for every operation (so a change at run time counts):
  | Setting                                                          | Env                     | Default                                                            |
  | ---------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------ |
  | deepest nesting of fields                                        | `GRAPHQL_MAX_DEPTH`     | `10`                                                               |
  | most fields of an operation, fragments expanded, aliases counted | `GRAPHQL_MAX_FIELDS`    | `500`                                                              |
  | most tokens of the operation's text, checked while parsing       | `GRAPHQL_MAX_TOKENS`    | `10000`                                                            |
  | introspection (`__schema`, `__type`)                             | `GRAPHQL_INTROSPECTION` | on only with `IS_LOCAL` or `DEPLOY_ENV=development`, off elsewhere |
- The check runs after validation and before any middleware or resolver; a refused operation
  has no `data` (400 over HTTP): `QueryTooDeepError` (`depth`, `maxDepth`),
  `QueryTooLargeError` (`fields`, `maxFields`), `IntrospectionOffError`. Past
  `GRAPHQL_MAX_TOKENS` graphql-js stops parsing with a syntax error that names the limit only in
  its message; the engine lexes the text again up to that token (only on that failing path) and
  answers `QueryTooLongError` (`maxTokens`) when the error stands at it.
- The schema's own fields (`__schema`, `__type` and everything below them) count against
  `GRAPHQL_MAX_FIELDS` but not against `GRAPHQL_MAX_DEPTH`, so a client's introspection query
  fits the depth; `__typename` is always allowed. Each fragment is measured once and the walk
  stops at the first limit passed, so a document of many spreads costs no more than its size.
- An operation reads the config, so it needs the config loaded: the lifecycle does it at its
  `config` stage; tests load it (`config.load(...)`).

### Batch fields (2026-11-06)

- N+1 is solved in the executor, not in resolvers: `@GraphqlField({ isBatch: true })` is called
  once for all the parents the operation asks the field of, instead of once per parent. No
  DataLoader in user code.
- The method reads the parents with `graphqlEngine.parentsOf(ctx)` and returns one result per
  parent, in their order. Its `@Output` is that list (`@Output('CustomerDto[]')`), so the
  output cast checks it; the field's type is its item. Another `@Output` is
  `leyyo.graphql.batch-output`.
- The calls of one pass wait until the pass is over (a resolved promise, then
  `process.nextTick`, as DataLoader does) and run as one call of the plan: its middleware runs
  once per batch. Calls with other arguments (the JSON of their args) are batched apart.
- A batch that fails fails each of its calls with the same error. A result list of another
  length is a developer error (`leyyo.graphql.batch-length`, logged), so each call gets
  `leyyo.core.InternalError`.
- The parents are what the parent's resolver sent through its `@Output` DTO, as for `parentOf`,
  not the records it returned (graphql-211, 2026-11-26): the DTO is the contract of the type, the
  output pipeline has already left out what the caller may not see, and mapping each sent object
  back to its record would need a second copy of every answer. A field the DTO does not declare is
  therefore never on a parent; reading one throws `leyyo.graphql.parent-field-unknown` with the
  resolver, the DTO and the field (`parentView`, a `Proxy` over each parent; `then`, `toJSON` and a
  few other probes of generic code pass). One developer error instead of one "got undefined" per
  parent from the output cast. A parent of a resolver without a DTO is given as it is.

### Execution (2026-11-06)

- `graphqlEngine.create({ resolvers, container?, pipeline? })` builds the schema and compiles
  every resolver method once; `runtime.execute({ query, variables, operationName }, prepare?)`
  runs one operation and never throws.
- Each operation runs in its own `asl.run('graphql')`. The resolvers are compiled with
  `joinScope: true` (leyyo/core 4.1.53), so they run in that context, not in one of their own.
- The app's middleware of the `graphql` context runs once per operation: enrichers, then request
  checks, then its interceptors around the whole operation. The resolvers are compiled with an
  empty pipeline (the app's duration settings only), so they run their class's and method's
  middleware alone.
- Durations: the whole operation is measured, from before the app's middleware to the answer,
  and classified by the app's duration limits; it goes to `onDuration` (target
  `graphql.{operation name or kind}`) or into the log, once per operation. Each resolver
  reports its own call besides.
- Timeouts: the app's `@Timeout` (`pipeline.use(registry.get(Timeout), ms)`) is an interceptor,
  so it wraps the whole operation and ends it with a 504 (`leyyo.core.InternalError` to the client); a
  resolver's own `@Timeout` ends only its field.
- An app check of the `input` stage is refused at `create` (`leyyo.graphql.app-input-check`): an
  operation has no single input. Put it on the resolvers.
- `@Public`: the app's security middleware is left out only when every resolver the operation
  selects is `@Public` (on its method or its class): its root fields and the field resolvers
  below them, in every fragment of the document. A field without a resolver of its own (a
  property of the parent, introspection fields `__*`) decides nothing. One private resolver,
  e.g. `{ shop { ownerEmail } }` with a public `shop` and a private `ownerEmail`, and it runs.
  The app's other middleware still runs, `ReadCaller` of `@leyyo/security` among it: a public
  operation that carries credentials still reads its caller, so the field rules (`@CanView`) see
  its roles (graphql-210, 2026-11-26; `docs/design.md` of leyyo/security-mono).
- The events of a subscription are read by the transport later, outside the operation's
  context; each runs in a fork of it, bound when the subscription starts (`asl.bind`), as a call
  of its own (`callRunner.run(CONTEXT, next, { isForked: true })`): the caller, the tenant and the
  language of the subscriber hold for its resolvers and its field rules, and each event has
  call-scoped instances of its own. The operation's call stays open until the stream ends, so the
  call-scoped instances of the subscription body live as long as it; `complete`/`release` run
  before the last `next()` or `return()` settles (common-1594, 13b-19 and 13b-20, 2026-12-02).
  The later parts of `@defer` / `@stream` are bound to the operation's context, without a fork.
- Answers in parts: `runtime.subscribe(request)` runs a subscription, and a query or a mutation
  with `@defer` or `@stream`, giving its first result and then each later part
  (`{ incremental, completed, hasNext }`). Two transports send the parts: WebSocket
  (`@leyyo/graphql-ws`) and HTTP for a client that accepts `multipart/mixed`. Over plain HTTP JSON
  the later parts are stopped and the operation is answered with an error asking for one of them.
  The HTTP endpoint streams at most `maxSubscriptions` subscriptions at once (1000 by default, per
  process and mount), a 429 beyond. Its iterator of parts is written by hand: the `return()` of an
  async generator waits for the pending `next()`, so a client that left held a silent source open
  (2026-12-24, graphql-t262, graphql-t263).
- A field resolver reads its parent with `graphqlEngine.parentOf(ctx)`: what the parent's
  resolver sent, as plain data. It is kept per call (a `WeakMap` of the handler context), never in
  the shared context, so sibling fields running at once never see each other's parent.
- Errors: a failed call becomes a `GraphQLError` with
  `extensions: { name, status, params, correlation }`, never a code; 5xx with `Internal error`
  and `leyyo.core.InternalError` (`HIDDEN_ERROR_NAME` of `@leyyo/core`) only. An app middleware that refuses ends the operation without `data`.
  Syntax and validation errors come from graphql-js as they are. A subscription whose source
  throws after its first event ends with one more payload carrying the error made the same way,
  so a 5xx message never leaves through graphql-ws (2026-11-15). `@leyyo/graphql-ws` binds
  graphql-ws itself (its `makeServer`, not `useServer` of `graphql-ws/use/ws`), so failures go to
  the leyyo logger and a close reason never carries an error message.
- Error texts (as in HTTP): the message of an error, and of each item of a multiple error
  (`extensions.items`), is in the call's language (`errorI18n.localize`, the language the
  middleware set in the operation's context); a 5xx keeps `Internal error`.
- `Content-Language` (one rule for every Leyyo transport, 2026-11-16; before, only answers with
  errors carried it, hidden 5xx too): it names the locale of the texts an answer carries
  (`callLanguage.locale`, the tag the language policy of leyyo/core accepted: `pt` by default,
  `pt-BR` once `@leyyo/i18n-locale` is attached) and is given only when there are such texts: a
  public Leyyo error (`extensions.name`, not `leyyo.core.InternalError`) while the process has error texts,
  or data of a call that set a language of its own (`callLanguage.given`). GraphQL's own errors
  (syntax, validation) are English and name none. `graphqlLanguage.of(payload, call)` of
  `@leyyo/graphql` decides. Over HTTP it is the `Content-Language` header with
  `Vary: Accept-Language` (an answer in parts names the language of a call that set one, as its
  parts are not known yet); over graphql-ws, which has no headers, `extensions.language` of each
  payload.
- Refused requests over HTTP (2026-11-16): a request GraphQL cannot run before any operation
  (no query, variables that are not an object, an operation name that is not a string:
  `OperationInvalidError` with `field` and `expected`, 400; a mutation over `GET`:
  `MutationOverGetError`, 405 with `Allow: POST`; another media type: `UnsupportedMediaTypeError`, 415) is answered in the envelope of the operations' errors (`graphqlErrors.from`):
  `{ errors: [{ message, extensions: { name, status, params } }] }`, the message from the error
  texts in the default language (no caller middleware ran yet).
- graphql-ws keeps at most `maxBufferedBytes` (4 MB by default, `0` for no limit) waiting to go
  out per connection: a message beyond it closes the connection with 1013 (`too much buffered`)
  instead of buffering without end for a client that reads slower than it is sent to, as
  `@leyyo/websocket`'s providers do (2026-11-16).

### Resolvers (2026-11-06)

- Every decorator carries the `Graphql` prefix, like `@HttpApi`: `@leyyo/common-http` already
  exports `@Query` (a field source), and a service with REST and GraphQL imports both.
- `@GraphqlResolver(Type?)` is the host (stereotype `resolver`, files `*.resolver.ts`); its type
  is the GraphQL type whose fields `@GraphqlField` resolves.
- `@GraphqlQuery(name?)`, `@GraphqlMutation(name?)`, `@GraphqlSubscription(name?)` and
  `@GraphqlField(name?)` are aliases of one endpoint (`leyyo.graphql.GraphqlOperation`), so a method
  has only one of them. A subscription method answers an async iterable of its events. The name is the
  method name by default and must be a GraphQL name.
- Arguments and result come from `@Input` and `@Output`, as in HTTP. `resolversOf(cls)` lists the
  methods for the schema builder and the executor.
- A field resolver reaches its parent object through the call's context (a token, with the
  executor).

### Lazy resolvers (2026-12-14, common-1665)

- The schema is built at start, so a `@Lazy()` resolver's record carries what the schema reads of
  its methods: `leyyo extract` (`LAZY_KINDS` of leyyo/cli-mono) records `@GraphqlQuery`,
  `@GraphqlMutation`, `@GraphqlSubscription`, `@GraphqlField`, `@Input` and `@Output` as written,
  `{ options, methods: [{ member, decorator, args }] }` under the kind `resolver`; a method without
  `@Input` / `@Output` takes its types from `types.json` by `{FQN}.{member}`
  (`typeRecords.handler`), as an eager one takes them from its class. `recordedResolversOf` turns a
  record into endpoints without a `host` (`lazy` names the class).
- Root fields only: the type of `@GraphqlResolver(Type)` is a class, which a record of literals
  cannot name (`leyyo extract` reports its options as not literal); a recorded `@GraphqlField` fails the
  start.
- The engine makes one `lazyHost` of `@leyyo/core` per lazy resolver and runtime; the first call
  of a field loads the class, then each recorded field gets the resolve function an eager class
  would give it (compiled plan, `unsecuredResolvers`, subscriptions). A field the loaded class no
  longer has with the same kind and name fails with a hidden error until the next start.
- Whether an operation skips the app's security is decided before it runs from the schema, so a
  lazy field counts as not public, and a `@Public` lazy class fails its load
  (`leyyo.graphql.lazy-public`) instead of being secured otherwise than it says.
- The record holds the decorators as written, the class only what they stored (`@GraphqlQuery()`
  and `@GraphqlQuery('orders')` on `orders` store alike), so `graphqlLazy.verify` compares what the
  schema reads of both (member, kind, name, argument and result types) and hands a stale one to
  `lazyRecords.verify` for core's warning.
- Records join only the default resolvers of `graphqlEngine.create()` (those of the container); a
  list given by hand takes none. Descriptions, deprecations and federation directives come from
  the class, so a lazy field has none.

### Entity resolvers (2026-11-06, built in leyyo/entity-mono 4.1.33)

- `@leyyo/entity-graphql` in `workspaces/graphql` of leyyo/entity-mono, next to
  `@leyyo/entity-http`; peers `@leyyo/entity` and `@leyyo/graphql`.
- Written like `EntityController`:
  `@GraphqlResolver(Bike) class BikeResolver extends EntityResolver(Bike) {}` serves every
  standard field (the class keeps its own `@GraphqlResolver`, which makes it a resolver); own fields go on the subclass, a standard one changes by
  overriding its method.
- GraphQL names, the entity's in camelCase: queries `bike(id)`, `bikes(limit, offset)`,
  `bikesFilter(where, orderBy, query, limit, offset)`, `bikeLookups(query, limit)`; mutations
  `createProduct`, `replaceProduct(id, revision, ...)`, `patchProduct(id, revision, ...)`,
  `removeProduct(id)`, `cloneProduct(id, ...)`. Lists answer `HttpList` of the view.
- Relations (lookups since 2026-11-19, leyyo/entity-mono todo [34], the user's decision: lookups are a
  GraphQL concept, not another entity): a relation field is typed as the lookup the views fill it
  with, `brand: BrandLookup`, a relation of many `[BrandLookup!]`, instead of `JSON` `{ id }`. Every
  lookup type implements `interface Lookup { id: ID!, name: String! }` (`LookupDto` with
  `@GraphqlInterface()`, the keys of `BaseLookup` of `@leyyo/entity-types`), and also
  `interface DisplayLookup` (`icon`, `color`, `bgColor`, `url`) when the entity has display keys, and adds
  one field per relation or enum of the entity's ref, typed with the target's lookup type
  (`BikeModelLookup.brand: BrandLookup`, `BikeModelLookup.category: BikeCategoryLookup`).
  `lookupTypes.of(Brand)` gives the DTO class (`velo.catalog.BrandLookup`). No lookup type has
  `isDeleted` (2026-11-19, the user's decision): a related record without a source is
  `{ id, name: "?{id}" }`, the same whether it never existed, was deleted or cannot be read;
  whether a record was deleted is not information for front ends.
- Enums (2026-11-19, the user's decision): every enum list has its own lookup type named after its
  FQN (`defineLiteral`), `BikeCategoryLookup` (`velo.catalog.BikeCategoryLookup`) for
  `velo.catalog.BikeCategory`, implementing `interface Lookup`; `id: ID!` is the key, not the
  GraphQL enum (a GraphQL enum is not a subtype of `ID!`, so it could not implement `Lookup`), and
  `name` the value's text the views fill. An enum field, top level or in a ref, is typed with
  it (`[BikeCategoryLookup!]` for many) instead of `JSON`; a list without an FQN is the developer
  error `leyyo.entity.graphql.unnamed-enum`. A type of its own per list, not one shared
  `EnumLookup`, so each can grow fields later, as `BikeModelLookup` carries `brand`.
  `lookupTypes.ofEnum(BikeCategoryItems)` gives the DTO class.
- The lookup field is a batch field with the relation's name that replaces the entity's
  `@Field('object')` in the output type (a resolver field with the name of a DTO field replaces
  it; inputs keep `{ id }`). It only hands on what `repo.views` filled, one read per target entity
  through the lookup cache or the remote's `lookupsOf`; it reads nothing itself. Each relation also
  keeps its batch field `brandRecord: Brand`, one `getMany` per operation, for the full view.
- Lookup queries, as the lookup routes of `@leyyo/entity-http`: `bikeLookups(query, limit, offset)`
  (the `suggest` scope, only the lookup fields read), `bikeLookupsOf(ids)` (at most 1000, in the
  order of the ids, a missing or hidden record left out, `pagination` empty) and
  `bikeLookup(id)`, answering `BikeLookup`. In a lookup query the nested relations of a lookup type
  are `null`: they are filled where a view embeds the lookup. Refs stay out of GraphQL.
- Federation: a lookup type stays a local value type, not an entity stub, also for a relation to
  another service's entity: its keys come from this service's lookup cache, so the router has
  nothing to fetch, and a stub would make the owner resolve `BrandLookup` by key. The entity
  reference of todo [7] belongs on `brandRecord` of such a relation (`Brand @key(fields: "id",
resolvable: false)`), not built yet. A lookup type served by several subgraphs (the brand service's
  `brandLookup`, the bike service's `bike.brand`) is a value type in both, like `HttpPagination`,
  and needs `@shareable` to compose: `LookupDto` carries `@GraphqlValueType()` (see "Federation").

### Names as given (2026-11-19, for leyyo/cli-mono todo [24])

Code made from an SDL must give the same schema (the user, 2026-11-19), so a name can be given
instead of made:

- `@GraphqlName('OrderFilter')` on a DTO class: the name of its type as it is, in both
  directions (no `Input` added); a generic type is still named after its arguments. A name GraphQL
  does not take is `leyyo.graphql.invalid-name`; a name taken by another type is
  `leyyo.core.contract.name-clash`, as for a made name (never a number).
- `graphqlUnions.name('SearchResult', [BikeDto, PartDto])`: a union has no class to carry a
  decorator, so it is named by its members, in any order, next to their `variants`. One set of
  members has one name, one name one set (`leyyo.graphql.union-name-conflict`).
- An SDL union carries no discriminator: its members are told apart by `__typename`
  (`variants.define('__typename', undefined, { Bike: BikeDto, Part: PartDto })`, a field on the
  wire only), or by their class when the resolver answers instances.
- The test of such code compares the SDL with the schema of the code: `graphqlSdl.breakingChanges`
  answers the changes of `findSchemaChanges` (graphql-js) that break a client of the SDL, but a
  resolver field nullable at its top (rule 9 above, on purpose) and the definitions of Apollo
  Federation, which the subgraph's printer adds. Not an equality of the printed SDL: the builder
  makes resolver fields nullable, and the order of fields and types is its own (the user,
  2026-11-19).

### Interfaces (2026-11-19, for leyyo/entity-mono todo [34])

- `@GraphqlInterface()` on a DTO class makes its output type a GraphQL interface
  (`LookupDto` -> `interface Lookup`); every output type whose class extends it implements it, the
  interfaces of the interfaces too, as GraphQL wants them. The class decorator is not inherited
  (`inherit: 'none'`): a subclass implements the interface, it is not one.
- The resolver fields of an interface (`@GraphqlResolver(LookupDto)`) are fields of the types that
  implement it.
- A field typed with the interface itself finds the type of a value by its class (`instanceof`,
  the most specific implementing type of the schema), else by the value's `__typename`.
- As an input the class is an ordinary input type: GraphQL has no input interfaces.

### Engine (2026-11-06)

- graphql-js runs the schema. The endpoint is a small handler of its own on the routes of the
  `http-server` provider, so it plugs into the express and fastify providers of
  leyyo/server-mono alike. graphql-http was planned, but the providers already read the body,
  and it would run graphql-js itself, around the runtime (2026-11-06, while writing the endpoint). Not Yoga, Mercurius or Apollo Server: their plugins and contexts repeat what the DI,
  middleware and ASL of `@leyyo/core` already do.

### Middleware and context (2026-11-06)

- A resolver method is what a route is in HTTP: it is the handler that `compileHandler` runs.
- The app's middleware (`pipeline.use`: enrichers, security, ...) runs once per operation, not
  once per field: a query of fifty fields authenticates once.
- The middleware of a resolver class and method runs on every call of that resolver, for
  `@Query` / `@Mutation` and `@ResolveField` alike; only what is written on the resolver.
- Plain properties (fields without a resolver) run no middleware; graphql-js's default resolver
  reads them.
- One `graphql` context per operation; each resolver call runs in an `asl.fork` of it (decided
  again 2026-11-06 with the leyyo rule `ctx.9.5`, replacing "never in a fork"): the fork starts
  with the operation's values (what the app's middleware wrote: claims, language) and writes its
  own `field`; what a resolver sets stays in its fork. A batch field runs in one fork per batch.
  The batches live in graphql-js's context value, not in the context's `memo`.
- Call fields (`ctx.9`): `graphqlCall` (`leyyo.graphql.GraphqlCall`, kind `graphql`, never
  `propagate`) holds `operationType` and `operationName`, written once per operation with
  `setAll`, and `field` (`Query.orders`, `Order.customer`), written in the fork of each resolver
  call.
- The transport's big objects (the HTTP request) are not in the context (`ctx.6.2`): `execute`
  takes them as `locals` and puts them with `setLocal` into the handler context of the operation
  and of every resolver call.

### Callers (2026-11-06)

- Only front ends call GraphQL. Services never call each other through GraphQL: there is no
  `graphql-client` context and no client package.
- Every request comes through the gateway, which only routes: each service serves its own schema
  at `/{basic-name}/graphql`, and the front end has one client per service. No stitching and
  nothing GraphQL-specific in gateway-mono. Type names only need to be unique within one
  service's schema. Federation is opt-in (see "Federation" below): a service that installs
  `@leyyo/graphql-federation` and calls `graphqlFederation.enable()` is also a subgraph of a
  supergraph an existing router runs; without it this section holds as it is.
- A client (front end, mobile, ...) that calls several services at once sends their GraphQL
  requests through the gateway's bulk (`POST /bulk`): each entry is a plain
  `POST /{basic-name}/graphql` with `{ query, variables, operationName }` and goes through the same
  checks as a normal request; the answer of an entry is the service's GraphQL answer as it is.
  Several queries to one service are one operation with several root fields, not several entries.
- The server takes one operation per request; no array batching (Apollo's `BatchHttpLink`). The
  bulk covers it.
- On the front end the GraphQL client goes through `HttpClient`, so the bulk interceptor of the
  org's Angular library collects its requests like any other; the enum translation runs in the
  GraphQL client's link, above `HttpClient`, so it doesn't depend on the bulk.
- Only answers that come whole go through the bulk: no `@defer` / `@stream` and no subscriptions
  there.

### Enum and literal values (2026-11-06)

GraphQL enum values must be names (`[_A-Za-z][_0-9A-Za-z]*`), so the kebab-case values of
literals and string enums (`'in-progress'`, `'not-eq'`, `'2fa'`) are published as GraphQL enums
with converted names.

- The conversion is `graphqlEnum` (class `GraphqlEnum`):
  ```ts
  interface GraphqlEnum {
    /** The GraphQL names of the values: `'in-progress'` → `'IN_PROGRESS'`, `'2fa'` → `'_2FA'`, `'SET NULL'` → `'SET_NULL'`. */
    from(...values: string[]): string[];
    /** The values of the names, checked against `items`. */
    to<L extends string>(items: readonly L[], ...names: string[]): L[];
  }
  ```
- `from`: upper case, `-` → `_`, and a leading `_` when the value starts with a digit. A
  kebab-case value never starts with `-`, so a leading `_` comes only from the prefix and the
  conversion is one to one (an `X_` prefix would not be: `'x-2fa'` and `'2fa'` both give `X_2FA`).
  Only `__` is reserved in GraphQL; upper case also keeps `TRUE`, `FALSE`, `NULL` valid.
- Every value must be kebab-case (`^[a-z0-9]+(-[a-z0-9]+)*$`) or a value fixed outside the org,
  which keeps its form (the leyyo `lit.2.1`, decided 2026-11-14; before, only uppercase country
  codes): uppercase words joined by `_` or single spaces (`^[A-Z0-9]+([ _][A-Z0-9]+)*$`: `TR`,
  `UP`, `DEGRADED`, `CASCADE`, `SET NULL`) or lowercase snake with at least one `_`
  (`^[a-z0-9]+(_[a-z0-9]+)+$`: the OpenTelemetry sampler `always_on`). Such a value is its own name;
  a space becomes `_` (`'SET NULL'` → `SET_NULL`), and `to` maps the name back to the value. The
  schema builder refuses another value with a `DeveloperError` (`leyyo.graphql.enum.invalid-value`).
  Two forms can give one name (`set-null`, `SET NULL`, `SET_NULL`), so `from` names a whole list
  in one call and refuses a clash (`leyyo.graphql.enum.name-clash`); a list holds one form.
- `to` checks the names against the literal's `{Domain}Items` and infers `L` from them; never a
  bare cast.
- On the server, graphql-js maps the values itself (`GraphQLEnumType` with
  `values: { IN_PROGRESS: { value: 'in-progress' } }`): resolvers take and return `'in-progress'`.
  The schema builder calls `from` once to name the values.
- The front end translates at its boundary: a generic link or interceptor walks each response
  with the query document and the schema (`TypeInfo`) and turns enum names back, and turns
  variables into names. Application code always sees `'in-progress'`, as in the types packages
  and in REST.
- `graphqlEnum` lives in `@leyyo/graphql` only. The front end writes the same conversion itself,
  in the org's Angular library (the leyyo `web.1.2`, `web.1.3`: a front end installs no runtime
  package of the backend, and `one.1.1.1` would make a shared package load `@leyyo/core`). This
  section is the rule both sides follow; both test it with the same cases. Decided 2026-11-06,
  instead of a shared `@leyyo/graphql-common`.
- Types the front end needs later (e.g. the shape of an error's `extensions`) go into a
  `@leyyo/graphql-types` package, types only, without a guard (`mon.2.1`, `one.1.1.3`).

### The SDL as a file (2026-11-19)

- The SDL is written at build time, by `leyyo-build schema` of `@leyyo/build` (leyyo/cli-mono),
  like `leyyo-build manifest` (the user, 2026-11-19): it imports the built entry of the package in
  a Node.js process of its own and writes `printSchema(schemaBuilder.build(resolverClasses()))` to
  `dist/schema.graphql`, the schema `graphqlEngine.create()` serves by default. The manifest is
  read without running anything; the SDL needs the decorators run, so it is a step of its own.
- No new API here: `schemaBuilder` and `resolverClasses` build the schema from the loaded classes
  without a container or a server. Importing a package must not start it; an application keeps
  its start in `main.ts`.
- A package opts in by naming the step in its `build`; it is not run for every package that
  depends on `@leyyo/graphql` (libraries of resolvers such as `@leyyo/entity-graphql` are no
  subgraphs). `@leyyo/build` never depends on `@leyyo/graphql`: it takes it, and `graphql`, from
  the package's folder (an optional peer).
- With federation (todo [7]) the file must be the subgraph SDL with the federation directives;
  `printSchema` leaves applied directives out, so the step calls
  `graphqlFederation.sdl(resolvers?: readonly AnyClass[]): string` of
  `@leyyo/graphql-federation` (every loaded `@GraphqlResolver` by default; what
  `_service { sdl }` answers) when the package has it.

### Federation (2026-11-19, todo [7])

- Opt-in, in `@leyyo/graphql-federation`: a service joins a supergraph of Apollo Federation 2
  run by an existing router (Apollo Router, WunderGraph Cosmo, Hive Gateway). Leyyo builds no
  router or gateway of its own, and gateway-mono stays free of GraphQL. Without the package the
  model of "Callers" stays as it is.
- `graphqlFederation.enable()` adds a schema extension to the engine (`graphqlEngine.extend`, the
  base's hook for packages that add root fields), so every runtime made afterwards answers
  `_service { sdl }` and, with entities, `_entities(representations:)`. The base marks every
  type and field of the schema with its origin (`extensions.leyyo`, `originOf`): the DTO class
  of a type, the DTO field or the resolver method of a field; the extension reads the
  decorators from there.
- An entity is the type of a `@GraphqlResolver(Type)` with a `@GraphqlReference(keys?)` method:
  `@key(fields:)` per key, `id` by default; its input is the key DTO (the representation's
  fields through the input pipeline, unknown ones dropped), its output the entity. The base now
  puts the type of every `@GraphqlResolver(Type)` into the schema, also one only `_entities`
  reaches. A plain answer keeps the representation's other fields, so the `@external` fields a
  `@requires` asked for reach the field resolver as its parent. A failing representation is
  `null` with its error; the others stay. The reference runs once per representation (no
  batching yet).
- `@GraphqlKey(fields, { resolvable })` on a DTO class adds a key (a stub of another subgraph's
  entity with `resolvable: false`); `@GraphqlShareable`, `@GraphqlExternal`, `@GraphqlRequires`,
  `@GraphqlProvides`, `@GraphqlInaccessible` and `@GraphqlTag` go on DTO classes, DTO fields and
  resolver methods, where a resolver asks for them. Every decorator carries the `Graphql` prefix.
- Value types (the user, 2026-11-19): a type several subgraphs serve as data without an identity
  of its own is `@shareable` on its own, so composition accepts the catalog's `brandLookup(id):
BrandLookup` next to the rental fleet's `rentalBike.brand: BrandLookup`. The marker is neutral and
  lives in the base: `@GraphqlValueType()` on a DTO class, inherited by its subclasses
  (`isGraphqlValueType(cls)`), and the paging DTOs of `@leyyo/common-http` (`HttpPagination`,
  `HttpList` and every list bound to an item, `BrandLookupHttpList`) are value types by their FQN,
  matched by identity (`findByFqn`), so neither `@leyyo/common-http` nor
  `@leyyo/entity-graphql` depends on federation, and common-http not on GraphQL at all.
  `@leyyo/entity-graphql` puts the marker on `LookupDto`, so every lookup type (`BrandLookup`, the enum
  lookup types) is one. Only the federation package gives it a meaning: `@shareable` on each such
  object type, once (also with `@GraphqlShareable` by hand). Chosen over a rule inside the
  federation package (implementers of a marked interface, FQNs) because a value type is a fact of
  the schema, not of federation, and another reader (a gateway of contracts, a codegen) may use it.
- Federation's rules behind it: `@shareable` on a type covers every field of that definition,
  the resolver fields (`@GraphqlField`) of this subgraph too, so a value type's added fields must
  answer alike wherever they are resolved; it is allowed on object types and fields only, never
  on an interface (`interface Lookup` stays bare: no subgraph resolves an interface's fields); next
  to `@key` it is allowed (key fields are shareable anyway) and printed as well. A field of a
  type that is neither a value type nor marked by hand is still refused when two subgraphs resolve
  it (`INVALID_FIELD_SHARING`); the compose tests check both.
- The SDL is `printSchema` of the built schema, its directives added on the parsed document,
  `extend schema @link(url: "https://specs.apollo.dev/federation/v2.5", import: [...])` first;
  `@defer` and `@stream` are left out (the router has its own).
- The router is a caller like any other: `_service` and `_entities` never skip the app's
  security middleware, so the router's token is checked; the user's token it forwards reaches
  the call context through the same middleware, and a `@Public` reference resolver skips only
  its own checks.
- The composition is checked in a test, in-process, with `@apollo/composition` (the user,
  2026-11-19; no rover or wgc binaries): it runs on graphql 16, `@leyyo/graphql` on graphql 17,
  so the check lives in the private workspace `workspaces/federation-compose`, where npm installs
  graphql 16 and the Apollo packages for that workspace alone; the subgraphs go over as SDL
  text.

### Packages (2026-11-06)

| Folder                          | Package                     | Role                                                                 |
| ------------------------------- | --------------------------- | -------------------------------------------------------------------- |
| `workspaces/base`               | `@leyyo/graphql`            | resolvers, the schema builder, running them in the `graphql` context |
| `workspaces/http`               | `@leyyo/graphql-http`       | the `/graphql` endpoint on the `http-server` of `@leyyo/server`      |
| `workspaces/ws`                 | `@leyyo/graphql-ws`         | subscriptions over WebSocket (graphql-transport-ws) on the same port |
| `workspaces/federation`         | `@leyyo/graphql-federation` | opt-in: the service as a subgraph of Apollo Federation 2             |
| `workspaces/federation-compose` | private                     | the composition check of the subgraph SDL                            |

No `graphql-contracts` (nothing shared between backends) and no `graphql-types` yet. The standard
queries and mutations of an entity belong to leyyo/entity-mono (`@leyyo/entity-graphql`), as
`@leyyo/entity-http` does for REST.
