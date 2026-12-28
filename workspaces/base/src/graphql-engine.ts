import {
  type AnyClass,
  asl,
  BaseError,
  callHandler,
  callRunner,
  CommonConfig,
  compileHandler,
  config,
  type Container,
  deployment,
  DeveloperError,
  durationLimits,
  fieldGuard,
  HandlerContext,
  type HandlerPlan,
  lazyHost,
  type LazyHost,
  logger,
  pipeline as globalPipeline,
  PipelineSettings,
  registry,
  setupError,
  toErrorResult,
  type Token,
  type TraceSpan,
  tracing,
  type UnitLoadOptions,
} from '@leyyo/core';
import {
  experimentalExecuteIncrementally,
  subscribe,
  getOperationAST,
  GraphQLError,
  Lexer,
  parse,
  Source,
  TokenKind,
  TypeInfo,
  validate,
  visit,
  visitWithTypeInfo,
  BREAK,
  type DocumentNode,
  type ExecutionResult,
  type SubsequentIncrementalExecutionResult,
  type GraphQLFieldResolver,
  type GraphQLResolveInfo,
  type GraphQLSchema,
  type OperationDefinitionNode,
  type SelectionSetNode,
} from 'graphql';
import { graphqlCall } from './graphql-call.ctx.ts';
import { parentView } from './parent-view.ts';
import { graphqlErrors } from './graphql-errors.ts';
import { GRAPHQL_SIGNAL } from './graphql-signal.ts';
import { GraphqlConfig } from './config/graphql.config.ts';
import { IntrospectionOffError } from './introspection-off.error.ts';
import { persistedQueries } from './persisted-queries.ts';
import { QueryTooDeepError } from './query-too-deep.error.ts';
import { queryCost } from './query-cost.ts';
import { QueryTooCostlyError } from './query-too-costly.error.ts';
import { QueryTooLargeError } from './query-too-large.error.ts';
import { QueryTooLongError } from './query-too-long.error.ts';
import { graphqlLazy, type GraphqlLazyResolver } from './graphql-lazy.ts';
import { resolverClasses, resolversOf, type GraphqlEndpoint } from './resolver.ts';
import { schemaBuilder } from './schema-builder.ts';
import { unsecuredResolvers } from './unsecured-resolvers.ts';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('GraphqlRuntime'));

/** Options of `graphqlEngine.create`. */
export interface GraphqlEngineOptions {
  /**
   * The `@GraphqlResolver` classes of the service; by default those of `container` (every one of
   * the process with the global container).
   */
  readonly resolvers?: readonly AnyClass[];
  /** Where the resolver instances come from; the global container by default. */
  readonly container?: Container;
  /** The application's middleware and duration settings; the global `pipeline` by default. */
  readonly pipeline?: PipelineSettings;
}

/** What a schema extension may use of the runtime it extends. */
export interface GraphqlExtensionTools {
  /** The resolver classes the schema was built from. */
  readonly resolvers: readonly AnyClass[];
  /**
   * The resolve function of a method with an endpoint of the `graphql` context (a decorator made
   * with `defineEndpoint({ context: 'graphql' })`), compiled like a resolver's: its own
   * middleware, the input and output pipelines, in a fork of the operation's context. It counts
   * as public for the app's security middleware only when the method or its class is `@Public`.
   */
  resolverOf(host: AnyClass, member: string): GraphQLFieldResolver<unknown, unknown>;
  /**
   * Marks a resolve function the extension made around others: an operation that selects its field
   * skips the app's security middleware only when `isPublic` (every resolver it calls is
   * `@Public`). An unmarked function decides nothing, as a plain property does.
   */
  mark(resolve: GraphQLFieldResolver<unknown, unknown>, isPublic: boolean): void;
}

/**
 * Changes the schema of every runtime after it is built: the hook of optional packages that add
 * root fields of their own (`@leyyo/graphql-federation`: `_service`, `_entities`).
 */
export interface GraphqlSchemaExtension {
  /** A name for errors and logs. */
  readonly name: string;
  /** The schema the runtime serves, made from the built one; return it as it is to add nothing. */
  extend(schema: GraphQLSchema, tools: GraphqlExtensionTools): GraphQLSchema;
}

/** One GraphQL request, as transport reads it from HTTP. */
export interface GraphqlRequest {
  readonly query: string;
  readonly variables?: Readonly<Record<string, unknown>>;
  readonly operationName?: string;
  /**
   * The hash to keep the query for once it is found valid and within the limits, as
   * `persistedQueries.resolve` gave it.
   */
  readonly persistedHash?: string;
}

/**
 * One payload of `subscribe`: the result of an event of a subscription, or of an operation with
 * `@defer` / `@stream` its first result, then each later part (`{ incremental, completed,
 * hasNext }`).
 */
export type GraphqlPayload = ExecutionResult | SubsequentIncrementalExecutionResult;

/** A value of the transport for the handler contexts of an operation: a token and its value. */
export type GraphqlLocal = readonly [Token<unknown>, unknown];

/** The schema of a service and how to run operations on it; made once at startup. */
export interface GraphqlRuntime {
  readonly schema: GraphQLSchema;
  /**
   * Runs one operation in its own `graphql` context: the app's enrichers and request checks once
   * (its security middleware left out when every resolver the operation selects, root fields and
   * field resolvers alike, is `@Public`), its interceptors
   * around the operation, then each resolver with its own middleware in a fork of that context.
   * Never throws: errors are in `errors`, with `extensions: { name, status, params }`. `prepare`
   * lets the transport put its own data into the context before the middleware runs; `locals`
   * are put with `setLocal` into the handler context of the operation and of every resolver call
   * (the request of the transport, which stays out of the context, `ctx.6.2`).
   */
  execute(
    request: GraphqlRequest,
    prepare?: (ctx: HandlerContext) => void,
    locals?: readonly GraphqlLocal[],
  ): Promise<ExecutionResult>;
  /**
   * Runs an operation whose answer may come in parts, the way `execute` runs one (the app's
   * middleware once, when it starts): a subscription gives its events as they come, one
   * `ExecutionResult` each, until the resolver's iterable ends or the loop is broken off; a query
   * or a mutation with `@defer` or `@stream` gives its first result, then each later part. One
   * that cannot start, or answers at once, gives its single result. The transports that send
   * parts call it: WebSocket (`@leyyo/graphql-ws`), HTTP for a client that accepts
   * `multipart/mixed`.
   */
  subscribe(
    request: GraphqlRequest,
    prepare?: (ctx: HandlerContext) => void,
    locals?: readonly GraphqlLocal[],
  ): Promise<AsyncIterable<GraphqlPayload> | ExecutionResult>;
}

/** Makes the GraphQL runtime of a service from its resolvers. */
export interface GraphqlEngine {
  /**
   * Builds the schema and compiles every resolver method once.
   * @throws {DeveloperError} `leyyo.graphql.app-input-check` when the app has a check of the
   * `input` stage for `graphql` (an operation has no single input), and the errors of
   * `schemaBuilder.build` and `compileHandler`.
   */
  create(options?: GraphqlEngineOptions): GraphqlRuntime;
  /**
   * Adds an extension that changes the schema of every runtime created afterwards, in the order
   * they were added (`graphqlFederation.enable()` adds its own). Returns the function that removes
   * it again.
   */
  extend(extension: GraphqlSchemaExtension): () => void;
  /**
   * The parent object of a `@GraphqlField` call: what the resolver of the parent sent, as plain
   * data (`total(_input, ctx) { const order = graphqlEngine.parentOf(ctx) as OrderView; ... }`).
   * `undefined` outside a field resolver.
   */
  parentOf(ctx: HandlerContext): unknown;
  /**
   * The parents of a batch field call (`@GraphqlField({ isBatch: true })`), in the order its
   * results must have; `undefined` outside a batch field.
   */
  parentsOf(ctx: HandlerContext): readonly unknown[] | undefined;
}

/** The calls of a batch field waiting for one run: same field, same arguments. */
interface Batch {
  /** The field with its type, for the context of the run: `Order.customer`. */
  readonly field: string;
  readonly args: unknown;
  readonly locals: readonly GraphqlLocal[];
  readonly parents: unknown[];
  readonly waiters: { resolve(value: unknown): void; reject(error: unknown): void }[];
}

/** The state of one operation that resolvers share through graphql-js's context value. */
interface OperationState {
  /** The open batches by plan, then by the JSON of their arguments. */
  readonly batches: Map<HandlerPlan, Map<string, Batch>>;
  /** The values of the transport for every handler context (`execute`'s `locals`). */
  readonly locals: readonly GraphqlLocal[];
}

/** The parent objects of the calls, kept per handler context (never in the shared context). */
interface Parents {
  readonly one: WeakMap<HandlerContext, unknown>;
  readonly many: WeakMap<HandlerContext, readonly unknown[]>;
}

const CONTEXT = 'graphql';

/** An endpoint read from its class. */
type ClassEndpoint = GraphqlEndpoint & { readonly host: AnyClass };

/** The resolve functions of a loaded `@Lazy()` resolver, by member. */
type LazyFields = ReadonlyMap<string, GraphQLFieldResolver<unknown, unknown>>;

/** The root type of the fields of an operation kind; a field resolver's is its parent's. */
const ROOT_TYPES: Readonly<Record<string, string>> = {
  query: 'Query',
  mutation: 'Mutation',
  subscription: 'Subscription',
};

/** Whether the result of an operation comes in parts (a subscription, `@defer`, `@stream`). */
function isAsyncIterable(value: unknown): value is AsyncIterable<GraphqlPayload> {
  return typeof value === 'object' && value !== null && Symbol.asyncIterator in value;
}

/**
 * The first result of an operation with `@defer` or `@stream`, then its later parts.
 * @yields {GraphqlPayload} Each payload.
 */
async function* payloadsOf(
  first: ExecutionResult,
  later: AsyncGenerator<SubsequentIncrementalExecutionResult, void, void>,
): AsyncGenerator<GraphqlPayload> {
  yield first;
  yield* later;
}

/**
 * The payloads of a subscription; an error its source throws after the first event becomes the
 * last payload, `refuse(e)`, as the error of any operation is answered (a public error's text, a
 * 5xx's hidden one), never the raw message the transport would send.
 * @yields {GraphqlPayload} Each payload, and the error's one at the end.
 */
async function* endedOnError(
  source: AsyncIterable<GraphqlPayload>,
  refuse: (e: unknown) => ExecutionResult,
): AsyncGenerator<GraphqlPayload> {
  try {
    yield* source;
  } catch (e) {
    yield refuse(e);
  }
}

/**
 * How long `return()` of a subscription waits for its source to stop: a source stopped inside an
 * `await` (not at a `yield`) finishes its `return()` only when that await settles, which may be
 * never for an event that does not come.
 */
const RETURN_GRACE_MS = 1_000;

/**
 * The payloads of a subscription that end when the client leaves, even when its source waits for
 * an event that never comes: `return()` aborts `stop` (the operation's `GRAPHQL_SIGNAL`), ends a
 * pending `next()` at once and waits for the source's own `return()` at most `RETURN_GRACE_MS`.
 * The end of the source aborts `stop` too.
 */
function stoppable(
  source: AsyncIterable<GraphqlPayload>,
  stop: AbortController,
): AsyncIterableIterator<GraphqlPayload> {
  const iterator = source[Symbol.asyncIterator]();
  const done: IteratorReturnResult<undefined> = { done: true, value: undefined };
  let ended: () => void = () => undefined;
  const stopped = new Promise<IteratorReturnResult<undefined>>((resolve) => {
    ended = () => {
      resolve(done);
    };
  });
  const finish = (): void => {
    stop.abort();
    ended();
  };
  return {
    [Symbol.asyncIterator]() {
      return this;
    },
    async next() {
      if (stop.signal.aborted) {
        return done;
      }
      try {
        const step = await Promise.race([iterator.next(), stopped]);
        if (step.done === true) {
          finish();
        }
        return step;
      } catch (e) {
        finish();
        throw e;
      }
    },
    async return() {
      finish();
      const returned = Promise.resolve(iterator.return?.()).then(
        () => undefined,
        () => undefined,
      );
      let timer: ReturnType<typeof setTimeout> | undefined;
      const grace = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, RETURN_GRACE_MS);
        timer.unref();
      });
      await Promise.race([returned, grace]);
      clearTimeout(timer);
      return done;
    },
  };
}

/**
 * An iterable whose `next()` runs as `wrap` makes it (bound to a context, in a call of its own);
 * its `return()` runs bound to the context it was made in, so the source's `finally` sees it too.
 */
function boundTo(
  source: AsyncIterable<GraphqlPayload>,
  wrap: (
    next: () => Promise<IteratorResult<GraphqlPayload>>,
  ) => () => Promise<IteratorResult<GraphqlPayload>>,
): AsyncIterable<GraphqlPayload> {
  const iterator = source[Symbol.asyncIterator]();
  const next = wrap(() => iterator.next());
  const back = iterator.return?.bind(iterator);
  const stepped: AsyncIterator<GraphqlPayload> = {
    next,
    ...(back === undefined ? {} : { return: asl.bind(() => back()) }),
  };
  return {
    [Symbol.asyncIterator]() {
      return stepped;
    },
  };
}

/**
 * The payloads of an operation whose call stays open until they end: the end of the source (its
 * last `next()`, an error) or `return()` calls `end` and waits for `closed()`, the call's
 * `complete`/`release`, before it settles.
 */
function lasting(
  source: AsyncIterable<GraphqlPayload>,
  end: () => void,
  closed: () => Promise<unknown>,
): AsyncIterableIterator<GraphqlPayload> {
  const iterator = source[Symbol.asyncIterator]();
  const done: IteratorReturnResult<undefined> = { done: true, value: undefined };
  const close = async (): Promise<void> => {
    end();
    await closed();
  };
  return {
    [Symbol.asyncIterator]() {
      return this;
    },
    async next() {
      let step: IteratorResult<GraphqlPayload>;
      try {
        step = await iterator.next();
      } catch (e) {
        await close();
        throw e;
      }
      if (step.done === true) {
        await close();
      }
      return step;
    },
    async return() {
      try {
        await iterator.return?.();
      } finally {
        await close();
      }
      return done;
    },
  };
}

/** The error a resolver threw, out of the `GraphQLError`s GraphQL wraps around it. */
function causeOf(e: unknown): unknown {
  let error = e;
  while (error instanceof GraphQLError && error.cause !== undefined) {
    error = error.cause;
  }
  return error;
}

class GraphqlRuntimeImpl implements GraphqlRuntime {
  readonly schema: GraphQLSchema;
  private readonly _settings: PipelineSettings;
  /**
   * Whether the resolver behind a field of the schema (its `resolve`, or `subscribe` of a
   * subscription) is `@Public`, on its method or its class.
   */
  private readonly _public = new Map<GraphQLFieldResolver<unknown, unknown>, boolean>();

  constructor(
    options: GraphqlEngineOptions,
    private readonly _parents: Parents,
    extensions: readonly GraphqlSchemaExtension[],
  ) {
    this._settings = options.pipeline ?? globalPipeline;
    const app = this._appMiddleware(false);
    const inputCheck = app.find((m) => m.def.middlewareKind === 'check' && m.def.stage === 'input');
    if (inputCheck !== undefined) {
      throw new DeveloperError(
        'leyyo.graphql.app-input-check',
        `@${inputCheck.def.fqn} checks the input, but a GraphQL operation has no single input; put it on the resolvers`,
        {
          middleware: inputCheck.def.fqn,
          hint: 'The middleware of the application runs once per GraphQL operation, which has many fields with inputs of their own; an input check needs one input.',
          fix: `Put @${inputCheck.def.fqn} on the resolver classes or methods whose input it checks, not on the application.`,
        },
      );
    }
    // Resolvers run only their own middleware: the app's runs once per operation.
    const resolverSettings = new PipelineSettings().configure({
      durationLimits: this._settings.durationLimits,
      ...(this._settings.onDuration === undefined ? {} : { onDuration: this._settings.onDuration }),
    });
    const compile = (endpoint: ClassEndpoint): HandlerPlan =>
      compileHandler(endpoint.host, endpoint.member, {
        pipeline: resolverSettings,
        joinScope: true,
        ...(options.container === undefined ? {} : { container: options.container }),
      });
    const resolvers = options.resolvers ?? resolverClasses(options.container);
    // The `@Lazy()` resolvers join the resolvers of the application, never a list given by hand.
    const lazy = options.resolvers === undefined ? graphqlLazy.of(resolvers) : [];
    // The app's middleware runs once per operation; a resolver is secured by it or by its own.
    const appMiddleware = this._appMiddleware(false);
    const fieldResolver = (endpoint: ClassEndpoint): GraphQLFieldResolver<unknown, unknown> => {
      const plan = compile(endpoint);
      const field = `${ROOT_TYPES[endpoint.kind] ?? endpoint.parent?.name ?? endpoint.host.name}.${endpoint.name}`;
      const closed = unsecuredResolvers.check({
        cls: endpoint.host,
        member: endpoint.member,
        field,
        middleware: [...appMiddleware, ...plan.middleware],
      });
      const own =
        closed !== undefined
          ? this._closed(closed, field)
          : endpoint.kind === 'subscription'
            ? this._subscriber(plan)
            : endpoint.isBatch
              ? this._batchResolver(plan, endpoint.parent)
              : this._resolver(plan, endpoint.parent);
      const fn =
        endpoint.parent !== undefined && fieldGuard.mayHide(endpoint.parent, endpoint.name)
          ? this._guarded(endpoint.parent, endpoint.name, own)
          : own;
      this._public.set(fn, this._isPublicMethod(endpoint.host, endpoint.member));
      return fn;
    };
    const hosts = new Map(lazy.map((l) => [l.fqn, this._lazyHost(l, fieldResolver)] as const));
    for (const host of hosts.values()) {
      host.check();
    }
    const load = options.container === undefined ? {} : { container: options.container };
    const built = schemaBuilder.build(resolvers, {
      lazy,
      resolve: (endpoint) => {
        const host = endpoint.lazy === undefined ? undefined : hosts.get(endpoint.lazy);
        if (endpoint.host !== undefined) {
          return fieldResolver({ ...endpoint, host: endpoint.host });
        }
        if (host === undefined) {
          // Only the records of `graphqlLazy.of` give endpoints without a class.
          throw new DeveloperError(
            'leyyo.graphql.lazy-unknown',
            `The field ${endpoint.name} has neither a resolver class nor a lazy resolver`,
            {
              member: endpoint.member,
              hint: 'Only the records of @Lazy() resolvers give fields without a class, and the engine loads each of them.',
              fix: 'Build the schema through graphqlEngine.create(); never pass endpoints without a class by hand.',
            },
          );
        }
        // Its class is not loaded, so `@Public` is not known: the app's security runs for it.
        const fn = this._lazyResolver(endpoint, host, load);
        this._public.set(fn, false);
        return fn;
      },
    });
    const tools: GraphqlExtensionTools = {
      resolvers,
      resolverOf: (host, member) => {
        const plan = compileHandler(host, member, {
          pipeline: resolverSettings,
          joinScope: true,
          ...(options.container === undefined ? {} : { container: options.container }),
        });
        const field = `${host.name}.${member}`;
        const closed = unsecuredResolvers.check({
          cls: host,
          member,
          field,
          middleware: [...appMiddleware, ...plan.middleware],
        });
        const fn = closed === undefined ? this._resolver(plan) : this._closed(closed, field);
        this._public.set(fn, this._isPublicMethod(host, member));
        return fn;
      },
      mark: (fn, isPublic) => {
        this._public.set(fn, isPublic);
      },
    };
    this.schema = extensions.reduce((schema, e) => e.extend(schema, tools), built);
  }

  /** Whether a method is `@Public` (a security package's mark, the tag `opens-security`). */
  private _isPublicMethod(host: AnyClass, member: string): boolean {
    const marks = registry.decoratorsOf(host, { tags: ['opens-security'] });
    return marks.some((m) => m.member === undefined || m.member === member);
  }

  /**
   * The load of a `@Lazy()` resolver through `lazyHost` of `@leyyo/core`: once its class is
   * imported, the resolve functions of its recorded fields, made as those of a loaded class.
   * @throws {DeveloperError} `leyyo.graphql.lazy-not-a-resolver`, `leyyo.graphql.lazy-public`
   * and the errors of `resolversOf` and `compileHandler`, from its load.
   */
  private _lazyHost(
    lazy: GraphqlLazyResolver,
    fieldResolver: (endpoint: ClassEndpoint) => GraphQLFieldResolver<unknown, unknown>,
  ): LazyHost<LazyFields> {
    return lazyHost<LazyFields>(lazy.fqn, {
      errors: {
        invalid: (resolver) =>
          new DeveloperError(
            'leyyo.graphql.invalid-resolver',
            `Invalid FQN of a lazy GraphQL resolver: ${resolver}`,
            {
              resolver,
              hint: 'A @Lazy() resolver is known by the FQN of its class, the entry of the unit its record defines; the FQN is a dotted name.',
              fix: 'Give the class its FQN (@Fqn(FQN)) and run leyyo extract; never edit src/leyyo/gen/lazy.ts by hand.',
            },
          ),
        unlisted: (resolver) =>
          setupError(
            'leyyo.graphql.lazy-without-unit',
            `The lazy GraphQL resolver ${resolver} is the entry of no unit`,
            {
              resolver,
              hint: 'A @Lazy() resolver is imported through the catalog of @leyyo/core, which finds its file by the entry of the unit its record defines; no defined unit lists the FQN.',
              fix: 'Import src/leyyo/gen/lazy.ts in the entry of the application, and run leyyo extract.',
            },
          ),
        loadFailed: (e, resolver) =>
          DeveloperError.from(e, `The lazy GraphQL resolver ${resolver} could not be loaded`, {
            $code: 'leyyo.graphql.lazy-load-failed',
            resolver,
            hint: 'A @Lazy() resolver is imported when the first call of one of its fields comes; the import failed (a missing module, an error at its top level, a dependency of the unit). The field is answered with a hidden error and the next call loads again.',
            fix: `Check that the file of ${resolver} loads on its own, and run leyyo extract.`,
          }),
      },
      prepare: (target, fqn) => this._prepareLazy(target, fqn, lazy, fieldResolver),
      onLoaded: (_loaded, loadMs) => {
        log.info('lazy GraphQL resolver loaded', { resolver: lazy.fqn, loadMs });
      },
    });
  }

  /**
   * The resolve functions of a loaded `@Lazy()` resolver class, for the fields of its record that
   * it still has with the same kind and name; its record is compared with it (a stale one warns).
   * @throws {DeveloperError} `leyyo.graphql.lazy-not-a-resolver`, `leyyo.graphql.lazy-public`.
   */
  private _prepareLazy(
    target: object,
    fqn: string,
    lazy: GraphqlLazyResolver,
    fieldResolver: (endpoint: ClassEndpoint) => GraphQLFieldResolver<unknown, unknown>,
  ): LazyFields {
    const cls = target as AnyClass;
    if (typeof target !== 'function' || !resolverClasses().includes(cls)) {
      throw new DeveloperError(
        'leyyo.graphql.lazy-not-a-resolver',
        `The lazy GraphQL resolver ${fqn} is not a class of @GraphqlResolver`,
        {
          resolver: fqn,
          hint: 'The record of a @Lazy() resolver names its resolver class; the catalog gave a target with that FQN which is no resolver.',
          fix: `@Fqn('${fqn}')\n@Lazy()\n@GraphqlResolver()\nexport class OrderResolver { @GraphqlQuery() orders() { ... } }`,
        },
      );
    }
    const opened = lazy.endpoints
      .filter((e) => this._isPublicMethod(cls, e.member))
      .map((e) => e.member);
    if (opened.length > 0) {
      throw new DeveloperError(
        'leyyo.graphql.lazy-public',
        `The lazy GraphQL resolver ${fqn} is @Public: ${opened.join(', ')}`,
        {
          resolver: fqn,
          members: opened,
          hint: 'Whether an operation skips the security middleware of the application is decided before it runs, from the schema built at start; the @Public of a @Lazy() resolver is known only once its class loads.',
          fix: `Leave @Lazy() off ${fqn}, or @Public off it.`,
        },
      );
    }
    graphqlLazy.verify(cls);
    const endpoints = resolversOf(cls);
    const fields = new Map<string, GraphQLFieldResolver<unknown, unknown>>();
    for (const recorded of lazy.endpoints) {
      const endpoint = endpoints.find(
        (e) => e.member === recorded.member && e.kind === recorded.kind && e.name === recorded.name,
      );
      if (endpoint !== undefined) {
        fields.set(recorded.member, fieldResolver({ ...endpoint, host: cls }));
      }
    }
    return fields;
  }

  /**
   * The resolve (or subscribe) function of a field of a `@Lazy()` resolver: the first call loads
   * its class (the calls meanwhile share the load), then every call runs the resolver of the loaded
   * class. A class that did not load, or no longer has the field (a stale record), fails the call
   * with a hidden error and the log names the problem; the next call loads again.
   */
  private _lazyResolver(
    endpoint: GraphqlEndpoint,
    host: LazyHost<LazyFields>,
    load: UnitLoadOptions,
  ): GraphQLFieldResolver<unknown, unknown> {
    return async (source, args, context, info) => {
      let fields: LazyFields;
      try {
        fields = await host.load(load);
      } catch (e) {
        log.error('a lazy GraphQL resolver could not be loaded', e, {
          resolver: host.fqn,
          field: this._fieldOf(info),
        });
        throw graphqlErrors.from(e);
      }
      const resolve = fields.get(endpoint.member);
      if (resolve === undefined) {
        const stale = new DeveloperError(
          'leyyo.graphql.lazy-field-missing',
          `The lazy GraphQL resolver ${host.fqn} no longer resolves ${this._fieldOf(info)}`,
          {
            resolver: host.fqn,
            member: endpoint.member,
            hint: 'The schema was built at start from the record of the @Lazy() resolver; its class has no such method of the same kind and name any more (a stale record).',
            fix: 'Run leyyo extract (npm run dev runs it on every change) and start again.',
          },
        );
        log.error('a lazy GraphQL resolver could not be loaded', stale, {
          resolver: host.fqn,
          field: this._fieldOf(info),
        });
        throw graphqlErrors.from(stale);
      }
      return resolve(source, args, context, info);
    };
  }

  execute(
    request: GraphqlRequest,
    prepare?: (ctx: HandlerContext) => void,
    locals: readonly GraphqlLocal[] = [],
  ): Promise<ExecutionResult> {
    // One call per operation: its resolvers share the call-scoped instances, and an operation that
    // answers errors fails them instead of completing them.
    return callRunner.run(
      CONTEXT,
      async () => (await this._operation(request, prepare, locals, false)) as ExecutionResult,
      { failureOf: (result) => this._failureOf(result) },
    );
  }

  subscribe(
    request: GraphqlRequest,
    prepare?: (ctx: HandlerContext) => void,
    locals: readonly GraphqlLocal[] = [],
  ): Promise<AsyncIterable<GraphqlPayload> | ExecutionResult> {
    // An answer in parts keeps the operation's call open until its last part: the call-scoped
    // instances of the subscription body (its resolver, what it injected) live as long as the
    // stream, and their `complete`/`release` run before its last `next()` or `return()` settles.
    return new Promise((resolve, reject) => {
      let end: () => void = () => undefined;
      const ended = new Promise<void>((done) => {
        end = done;
      });
      let closed: Promise<unknown> = Promise.resolve();
      const call = callRunner.run(
        CONTEXT,
        async () => {
          const result = await this._operation(request, prepare, locals, true);
          if (isAsyncIterable(result)) {
            resolve(lasting(result, end, () => closed));
            await ended;
          }
          return result;
        },
        { failureOf: (result) => (isAsyncIterable(result) ? undefined : this._failureOf(result)) },
      );
      closed = call.then(
        () => undefined,
        () => undefined,
      );
      call.then((result) => {
        if (!isAsyncIterable(result)) {
          resolve(result);
        }
      }, reject);
    });
  }

  private async _operation(
    request: GraphqlRequest,
    prepare: ((ctx: HandlerContext) => void) | undefined,
    locals: readonly GraphqlLocal[],
    isSubscribing: boolean,
  ): Promise<ExecutionResult | AsyncIterable<GraphqlPayload>> {
    let document: DocumentNode;
    const { maxTokens } = config.get(GraphqlConfig);
    try {
      document = parse(request.query, { maxTokens });
    } catch (e) {
      if (e instanceof GraphQLError && this._isTooLong(request.query, maxTokens, e)) {
        return this._limitRefused(new QueryTooLongError({ maxTokens }));
      }
      return { errors: [e instanceof GraphQLError ? e : new GraphQLError(String(e))] };
    }
    const problems = validate(this.schema, document);
    if (problems.length > 0) {
      return { errors: problems };
    }
    const operation = getOperationAST(document, request.operationName);
    if (operation === null || operation === undefined) {
      return { errors: [new GraphQLError('The request has no operation to run')] };
    }
    try {
      this._checkLimits(document, operation);
      const { maxCost } = config.get(GraphqlConfig);
      const cost = queryCost.of(this.schema, document, operation, request.variables);
      if (cost > maxCost) {
        throw new QueryTooCostlyError({ cost, maxCost });
      }
    } catch (e) {
      return this._limitRefused(e);
    }
    if (request.persistedHash !== undefined) {
      persistedQueries.keep(request.persistedHash, request.query);
    }
    const kind = operation.operation;
    if (kind === 'subscription' && !isSubscribing) {
      return {
        errors: [
          new GraphQLError(
            'A subscription runs over WebSocket (graphql-transport-ws), not over HTTP',
          ),
        ],
      };
    }
    graphqlCall.setAll({
      operationType: kind,
      ...(operation.name === undefined ? {} : { operationName: operation.name.value }),
    });
    const isPublic = this._isPublic(document, operation);
    // The operation's own end, with the transport's signal (a connection that closed) when given.
    const stop = new AbortController();
    const given = locals.find(([key]) => key === GRAPHQL_SIGNAL)?.[1] as AbortSignal | undefined;
    const signal = given === undefined ? stop.signal : AbortSignal.any([given, stop.signal]);
    const operationLocals: readonly GraphqlLocal[] = [
      ...locals.filter(([key]) => key !== GRAPHQL_SIGNAL),
      [GRAPHQL_SIGNAL, signal],
    ];
    const ctx = new HandlerContext({
      context: CONTEXT,
      host: GraphqlRuntimeImpl,
      member: operation.name?.value ?? kind,
      raw: request,
    });
    const args = {
      schema: this.schema,
      document,
      contextValue: { batches: new Map(), locals: operationLocals } satisfies OperationState,
      ...(request.variables === undefined ? {} : { variableValues: request.variables }),
      ...(request.operationName === undefined ? {} : { operationName: request.operationName }),
    };
    const run = async (): Promise<ExecutionResult | AsyncIterable<GraphqlPayload>> => {
      if (kind === 'subscription') {
        const subscribed = await subscribe(args);
        if (!isAsyncIterable(subscribed)) {
          return subscribed;
        }
        // Bound now: the transport reads the events later, outside the operation's context.
        return stoppable(
          endedOnError(
            this._eventsInForks(subscribed),
            asl.bind((e: unknown) => this._refused(causeOf(e), ctx)),
          ),
          stop,
        );
      }
      // The schema has @defer and @stream, which the plain `execute` of graphql refuses.
      const result = await experimentalExecuteIncrementally(args);
      if (!('initialResult' in result)) {
        return result;
      }
      if (isSubscribing) {
        // The later parts run their deferred fields in the operation's context and call.
        return stoppable(
          boundTo(payloadsOf(result.initialResult, result.subsequentResults), (next) =>
            asl.bind(next),
          ),
          stop,
        );
      }
      // Transport that answers once cannot send the later parts: they are stopped.
      await result.subsequentResults.return();
      return {
        errors: [
          new GraphQLError(
            'The operation answers in parts (@defer, @stream); ask for multipart/mixed or use WebSocket',
          ),
        ],
      };
    };
    const withApp = async (): Promise<ExecutionResult | AsyncIterable<GraphqlPayload>> => {
      const app = this._appMiddleware(isPublic);
      for (const m of app.filter((i) => i.def.middlewareKind === 'enricher')) {
        await m.def.invoke(ctx, m.options);
      }
      for (const m of app.filter((i) => i.def.middlewareKind === 'check')) {
        await m.def.$leyyo.enforce(ctx, m.options);
      }
      const call = app
        .filter((i) => i.def.middlewareKind === 'interceptor')
        .reduceRight<() => Promise<unknown>>(
          (next, m) => () => m.def.invoke(ctx, m.options, next),
          run,
        );
      return (await call()) as ExecutionResult | AsyncIterable<GraphqlPayload>;
    };
    let span: TraceSpan | undefined;
    let failure: BaseError | undefined;
    let isStreaming = false;
    try {
      for (const [key, value] of operationLocals) {
        ctx.setLocal(key, value);
      }
      prepare?.(ctx);
      // The operation's span, after `prepare` read the caller's trace context; the spans of its
      // resolvers are its children.
      span = tracing.start(operation.name === undefined ? kind : `${kind} ${operation.name.value}`);
      const result = await (span === undefined ? withApp() : span.within(withApp));
      isStreaming = isAsyncIterable(result);
      failure = isStreaming ? undefined : this._failureOf(result as ExecutionResult);
      return result;
    } catch (e) {
      failure = BaseError.cast(e);
      return this._refused(e, ctx);
    } finally {
      // An answer in parts ends with its payloads (`stoppable`); any other with the operation.
      if (!isStreaming) {
        stop.abort();
      }
      this._measure(ctx);
      tracing.end(span, failure);
    }
  }

  /**
   * The events of a subscription, each in a fork of the operation's context (bound now, read
   * later by the transport): its caller, tenant and language hold for the event's resolvers and
   * its output, and each event is a call with call-scoped instances of its own (`isForked`), so
   * two events, and two subscribers, never share one.
   */
  private _eventsInForks(source: AsyncIterable<GraphqlPayload>): AsyncIterable<GraphqlPayload> {
    return boundTo(source, (next) =>
      asl.bind(() =>
        callRunner.run(CONTEXT, next, {
          isForked: true,
          failureOf: (step) =>
            step.done === true ? undefined : this._failureOf(step.value as ExecutionResult),
        }),
      ),
    );
  }

  /** The answer of an operation refused by a limit before anything ran: its error, no `data`. */
  private _limitRefused(e: unknown): ExecutionResult {
    const refused = toErrorResult(e, asl.correlationId);
    return {
      errors: [refused.ok ? new GraphQLError('Internal error') : graphqlErrors.of(refused)],
    };
  }

  /**
   * Whether `parse` stopped at the token limit, not at a syntax error: graphql-js aborts when it
   * reads token `maxTokens + 1` and names it only in its message, so the text is lexed again up
   * to that token (at most `maxTokens + 1` tokens, only on this failing path) and the error must
   * stand at its start.
   */
  private _isTooLong(query: string, maxTokens: number, error: GraphQLError): boolean {
    const at = error.positions?.[0];
    if (at === undefined) {
      return false;
    }
    try {
      const lexer = new Lexer(new Source(query));
      for (let count = 1; count <= maxTokens + 1; count++) {
        const token = lexer.advance();
        if (token.kind === TokenKind.EOF) {
          return false;
        }
        if (count === maxTokens + 1) {
          return token.start === at;
        }
      }
    } catch {
      // A text the lexer refuses before the limit is a syntax error.
    }
    return false;
  }

  /**
   * The first error of a result as the error the resolver threw: GraphQL wraps it (with the path
   * of the field) around the error `toGraphqlError` made, which keeps it as its `cause`.
   */
  private _failureOf(result: ExecutionResult): BaseError | undefined {
    let error: unknown = result.errors?.[0];
    while (error instanceof GraphQLError && error.cause !== undefined) {
      error = error.cause;
    }
    return error === undefined ? undefined : BaseError.cast(error);
  }

  /** The answer of an operation the app's middleware refused or that failed around `execute`. */
  private _refused(e: unknown, ctx: HandlerContext): ExecutionResult {
    const result = toErrorResult(e, asl.correlationId);
    if (result.ok) {
      return { errors: [new GraphQLError('Internal error')] };
    }
    const fields = { context: CONTEXT, target: ctx.member, status: result.status };
    if (result.status >= 500) {
      log.error('operation failed', result.error, fields);
    } else {
      log.debug('operation refused', result.error, fields);
    }
    return { errors: [graphqlErrors.of(result)] };
  }

  /**
   * Reports how long the whole operation took, from before the app's middleware to the answer,
   * classified by the app's duration limits: to `onDuration`, else as a log entry. Each resolver
   * reports its own call as well.
   */
  private _measure(ctx: HandlerContext): void {
    const durationMs = ctx.elapsedMs;
    const limits = this._settings.durationLimits;
    const kind = durationLimits.classify(durationMs, limits);
    const target = `graphql.${ctx.member}`;
    if (this._settings.onDuration === undefined) {
      log.duration('operation finished', durationMs, kind, { context: CONTEXT, target });
    } else {
      this._settings.onDuration({ context: CONTEXT, target, durationMs, kind, limits });
    }
  }

  /**
   * Whether every resolver the operation selects is `@Public`: its root fields and the field
   * resolvers below them, fragments included. A field without a resolver of its own (a property of
   * the parent, `__typename`, the schema's fields) decides nothing. The fragments of the document
   * are all looked at, also those of another operation, so a doubt keeps the security middleware.
   */
  private _isPublic(document: DocumentNode, operation: OperationDefinitionNode): boolean {
    const typeInfo = new TypeInfo(this.schema);
    const found = { isPrivate: false };
    const visitor = visitWithTypeInfo(typeInfo, {
      Field: () => {
        const def = typeInfo.getFieldDef();
        const fn = def?.subscribe ?? def?.resolve;
        if (fn !== undefined && this._public.get(fn) === false) {
          found.isPrivate = true;
          return BREAK;
        }
        return undefined;
      },
    });
    const definitions = document.definitions.filter(
      (d) => d === operation || d.kind === 'FragmentDefinition',
    );
    for (const definition of definitions) {
      visit(definition, visitor);
      if (found.isPrivate) {
        return false;
      }
    }
    return true;
  }

  /**
   * Refuses an operation beyond the limits of `GraphqlConfig`, before anything runs: deeper
   * than `maxDepth`, more fields than `maxFields` (fragments expanded, aliases counted), or asking
   * for the schema while introspection is off. The schema's own fields (`__schema`, `__type`) and
   * their subtrees count against `maxFields`, not against `maxDepth`, so a client's introspection
   * query fits its depth. Each fragment is measured once, and the walk stops at the first limit
   * passed, so a document of many spreads costs no more than its size.
   * The cost (`GRAPHQL_MAX_COST`, `queryCost`) is measured after these pass.
   * @throws {QueryTooDeepError} {QueryTooLargeError} {IntrospectionOffError}
   */
  private _checkLimits(document: DocumentNode, operation: OperationDefinitionNode): void {
    const { maxDepth, maxFields, introspection } = config.get(GraphqlConfig);
    // A stated development environment only: an unstated one is production (deployment of core).
    const isIntrospectionOn =
      introspection ??
      (config.get(CommonConfig).isLocal || deployment.environment === 'development');
    const fragments = new Map(
      document.definitions.flatMap((d) =>
        d.kind === 'FragmentDefinition' ? [[d.name.value, d.selectionSet] as const] : [],
      ),
    );
    /** The fields and the depth below its spread of each fragment walked, by name and schema part. */
    const measured = new Map<string, { readonly fields: number; readonly depth: number }>();
    let fields = 0;
    const count = (added: number): void => {
      fields += added;
      if (fields > maxFields) {
        throw new QueryTooLargeError({ fields, maxFields });
      }
    };
    const reach = (depth: number): void => {
      if (depth > maxDepth) {
        throw new QueryTooDeepError({ depth, maxDepth });
      }
    };
    /** Walks a set whose fields are at `level`; gives the deepest level of its counted fields. */
    const walk = (set: SelectionSetNode, level: number, isSchemaPart: boolean): number => {
      let deepest = level - 1;
      for (const selection of set.selections) {
        if (selection.kind === 'InlineFragment') {
          deepest = Math.max(deepest, walk(selection.selectionSet, level, isSchemaPart));
        } else if (selection.kind === 'FragmentSpread') {
          // Validation refused fragment cycles before.
          const fragment = fragments.get(selection.name.value);
          if (fragment === undefined) {
            continue;
          }
          const key = `${selection.name.value}:${String(isSchemaPart)}`;
          let size = measured.get(key);
          if (size === undefined) {
            const before = fields;
            const depth = walk(fragment, level, isSchemaPart) - (level - 1);
            size = { fields: fields - before, depth };
            measured.set(key, size);
          } else {
            count(size.fields);
            reach(level - 1 + size.depth);
          }
          deepest = Math.max(deepest, level - 1 + size.depth);
        } else {
          const name = selection.name.value;
          const isSchema = isSchemaPart || name === '__schema' || name === '__type';
          if (!isSchemaPart && isSchema && !isIntrospectionOn) {
            throw new IntrospectionOffError();
          }
          count(1);
          if (!isSchema) {
            reach(level);
            deepest = Math.max(deepest, level);
          }
          if (selection.selectionSet !== undefined) {
            const below = walk(selection.selectionSet, level + 1, isSchema);
            if (!isSchema) {
              deepest = Math.max(deepest, below);
            }
          }
        }
      }
      return deepest;
    };
    walk(operation.selectionSet, 1, false);
  }

  /** The app's middleware of the `graphql` context, without its security middleware when public. */
  private _appMiddleware(isPublic: boolean): PipelineSettings['middleware'] {
    return this._settings.middleware.filter(
      (m) =>
        (m.def.contexts ?? []).includes(CONTEXT) && !(isPublic && m.def.tags.includes('security')),
    );
  }

  /**
   * The resolve (or subscribe) function of a resolver closed for want of security
   * (`unsecuredResolvers`): every call of its field fails with the developer error the warning
   * at start named; the client sees a hidden 500, the log names the problem.
   */
  private _closed(error: DeveloperError, field: string): GraphQLFieldResolver<unknown, unknown> {
    return () => {
      log.error('a closed resolver was called', error, { field });
      throw graphqlErrors.from(error);
    };
  }

  /**
   * The subscribe function of a subscription method: its plan, in a fork of the operation's
   * context, gives the iterable of its events, each through `@Output`.
   */
  private _subscriber(plan: HandlerPlan): GraphQLFieldResolver<unknown, unknown> {
    return (source, args, context, info) =>
      asl.fork(CONTEXT, async () => {
        const field = this._fieldOf(info);
        graphqlCall.set('field', field);
        callHandler.set('source', field);
        const result = await plan.invoke(args, (ctx) => {
          for (const [key, value] of (context as OperationState).locals) {
            ctx.setLocal(key, value);
          }
          this._parents.one.set(ctx, source);
        });
        if (!result.ok) {
          throw graphqlErrors.of(result);
        }
        if (result.stream === undefined) {
          throw new DeveloperError(
            'leyyo.graphql.subscription-not-iterable',
            `The subscription ${field} must return an async iterable`,
            {
              field,
              hint: 'A @GraphqlSubscription method gives the events of the subscription, one per item of an async iterable.',
              fix: 'Return an async iterable (an async * method), or make it a @GraphqlQuery to answer once.',
            },
          );
        }
        return result.stream;
      });
  }

  /**
   * The resolve function of a resolver method: its plan, in a fork of the operation's context
   * (`ctx.9.5`) that writes its field, with the parent object for fields.
   */
  private _resolver(plan: HandlerPlan, parent?: AnyClass): GraphQLFieldResolver<unknown, unknown> {
    return (source, args, context, info) =>
      asl.fork(CONTEXT, async () => {
        const field = this._fieldOf(info);
        graphqlCall.set('field', field);
        callHandler.set('source', field);
        const result = await plan.invoke(args, (ctx) => {
          for (const [key, value] of (context as OperationState).locals) {
            ctx.setLocal(key, value);
          }
          this._parents.one.set(ctx, parentView.of(parent, plan, source));
        });
        if (!result.ok) {
          throw graphqlErrors.of(result);
        }
        return result.body;
      });
  }

  /**
   * A field resolver of a field the caller may not see (`@CanView`, `@DenyView` on the field of the
   * parent's DTO): it never runs for such a caller and the field is `null`, as the output pipeline
   * leaves the same field out of the parent (`docs/design.md`, "Schema" 5).
   */
  private _guarded(
    parent: AnyClass,
    field: string,
    resolve: GraphQLFieldResolver<unknown, unknown>,
  ): GraphQLFieldResolver<unknown, unknown> {
    return (source, args, context, info) =>
      fieldGuard.viewerOf(parent)(field) ? resolve(source, args, context, info) : null;
  }

  /** The field a resolver call resolves, with its type: `Query.orders`, `Order.customer`. */
  private _fieldOf(info: GraphQLResolveInfo): string {
    return `${info.parentType.name}.${info.fieldName}`;
  }

  /**
   * The resolve function of a batch field: the calls of one pass with the same arguments wait,
   * then the plan runs once with all their parents and each call gets its item of the result.
   */
  private _batchResolver(
    plan: HandlerPlan,
    parent?: AnyClass,
  ): GraphQLFieldResolver<unknown, unknown> {
    return (source, args, context, info) => {
      const { batches, locals } = context as OperationState;
      const key = JSON.stringify(args);
      const byArgs = batches.get(plan) ?? new Map<string, Batch>();
      batches.set(plan, byArgs);
      let batch = byArgs.get(key);
      if (batch === undefined) {
        const open: Batch = {
          field: this._fieldOf(info),
          args,
          locals,
          parents: [],
          waiters: [],
        };
        batch = open;
        byArgs.set(key, open);
        afterPass(() => {
          byArgs.delete(key);
          this._runBatch(plan, open).catch((e: unknown) => {
            this._failBatch(open, e);
          });
        });
      }
      const waiting = batch;
      return new Promise((resolve, reject) => {
        waiting.parents.push(parentView.of(parent, plan, source));
        waiting.waiters.push({ resolve, reject });
      });
    };
  }

  /** Runs a batch in a fork of the operation's context that writes its field (`ctx.9.5`). */
  private async _runBatch(plan: HandlerPlan, batch: Batch): Promise<void> {
    return asl.fork(CONTEXT, () => {
      graphqlCall.set('field', batch.field);
      callHandler.set('source', batch.field);
      return this._runBatchIn(plan, batch);
    });
  }

  /**
   * A batch that failed outside its handler (its answer could not be made): every call of it gets
   * an internal error, so none waits forever and nothing is left unhandled.
   */
  private _failBatch(batch: Batch, e: unknown): void {
    log.error('batch field failed', e, { context: CONTEXT });
    const error = new GraphQLError('Internal error');
    batch.waiters.forEach((w) => {
      w.reject(error);
    });
  }

  private async _runBatchIn(plan: HandlerPlan, batch: Batch): Promise<void> {
    const result = await plan.invoke(batch.args, (ctx) => {
      for (const [key, value] of batch.locals) {
        ctx.setLocal(key, value);
      }
      this._parents.many.set(ctx, batch.parents);
    });
    if (!result.ok) {
      const error = graphqlErrors.of(result);
      batch.waiters.forEach((w) => {
        w.reject(error);
      });
      return;
    }
    const items = result.body;
    if (!Array.isArray(items) || items.length !== batch.parents.length) {
      const mistake = new DeveloperError(
        'leyyo.graphql.batch-length',
        `${plan.host.name}.${plan.member} must return one result per parent`,
        {
          target: `${plan.host.name}.${plan.member}`,
          parents: batch.parents.length,
          results: Array.isArray(items) ? items.length : -1,
          hint: 'The results of a batch field are matched to its parents by position, so the list has one item per parent, in the order of graphqlEngine.parentsOf(ctx).',
          fix: 'Return a list as long as the parents, with null or undefined for a parent without a result:\nconst byId = new Map(found.map((c) => [c.id, c]));\nreturn parents.map((p) => byId.get(p.customerId));',
        },
      );
      log.error('batch field failed', mistake, { context: CONTEXT });
      const failed = toErrorResult(mistake, asl.correlationId);
      const error = failed.ok ? new GraphQLError('Internal error') : graphqlErrors.of(failed);
      batch.waiters.forEach((w) => {
        w.reject(error);
      });
      return;
    }
    batch.waiters.forEach((w, index) => {
      w.resolve(items[index]);
    });
  }
}

/** Runs `fn` after the calls of the current pass have been made, as DataLoader does. */
function afterPass(fn: () => void): void {
  void Promise.resolve().then(() => {
    process.nextTick(fn);
  });
}

class GraphqlEngineImpl implements GraphqlEngine {
  private readonly _parents: Parents = { one: new WeakMap(), many: new WeakMap() };
  private readonly _extensions: GraphqlSchemaExtension[] = [];

  create(options: GraphqlEngineOptions = {}): GraphqlRuntime {
    return new GraphqlRuntimeImpl(options, this._parents, [...this._extensions]);
  }

  extend(extension: GraphqlSchemaExtension): () => void {
    this._extensions.push(extension);
    return () => {
      const index = this._extensions.indexOf(extension);
      if (index >= 0) {
        this._extensions.splice(index, 1);
      }
    };
  }

  parentOf(ctx: HandlerContext): unknown {
    return this._parents.one.get(ctx);
  }

  parentsOf(ctx: HandlerContext): readonly unknown[] | undefined {
    return this._parents.many.get(ctx);
  }
}

/** Makes the GraphQL runtime of a service and gives field resolvers their parent object. */
export const graphqlEngine: GraphqlEngine = new GraphqlEngineImpl();
