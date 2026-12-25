import {
  asl,
  CALL_REQUEST,
  config,
  correlation,
  errorHeaders,
  propagation,
  provider,
  setupError,
  UnsupportedMediaTypeError,
  type BaseError,
} from '@leyyo/core';
import { httpAnswerHeaders, joinPath } from '@leyyo/common-http';
import {
  GRAPHQL_SIGNAL,
  GraphqlConfig,
  graphqlErrors,
  graphqlLanguage,
  MutationOverGetError,
  OperationInvalidError,
  persistedQueries,
  type GraphqlCallLanguage,
  type GraphqlPayload,
  type GraphqlRequest,
  type GraphqlRuntime,
} from '@leyyo/graphql';
import {
  HTTP_REQUEST,
  httpServer,
  HttpServerProvider,
  type HttpProviderRoute,
  type HttpReply,
  type HttpRequest,
} from '@leyyo/server';
import { getOperationAST, parse, type ExecutionResult, type OperationTypeNode } from 'graphql';
import { SubscriptionLimitError } from './subscription-limit.error.ts';

/** Options of `graphqlHttp.mount`. */
export interface GraphqlHttpOptions {
  /** The path below the context path; `/graphql` by default. */
  readonly path?: string;
  /**
   * The most subscriptions the endpoint streams at once in this process, over every client; 1000 by
   * default, `0` for none. One more is answered 429 (`SubscriptionLimitError`) before it runs.
   * Over HTTP each subscription is a request of its own, so there is no limit per connection, as
   * `maxOperations` of `@leyyo/graphql-ws` is.
   */
  readonly maxSubscriptions?: number;
}

/** Serves a GraphQL runtime over HTTP (GraphQL over HTTP: `POST` and `GET` with JSON). */
export interface GraphqlHttp {
  /**
   * Adds the endpoint to the attached HTTP server, before it listens: `POST` for every operation,
   * `GET` for queries only, at the context path and `path` (`/orders-api/graphql`). Answers are
   * `application/graphql-response+json`: 200 with `data`, else the status of the first error
   * (400 for a request GraphQL cannot run); `application/json` with 200 for a client that asks
   * only for that. A `POST` sends its operation as `application/json`; any other body (a form,
   * `multipart/form-data`, `text/plain`: what a browser sends cross-site without a preflight) is
   * answered 415 (`UnsupportedMediaTypeError`), so a page of another site cannot run a mutation
   * with the user's cookies. A request without `Content-Type` passes only with a parsed body, as
   * the service's own bulk dispatches one in the process. The caller's W3C `baggage` is read into
   * the operation only when the HTTP server trusts it: its own setting wins (`isBaggageTrusted` of
   * `.http(...)`, else `SERVER_IS_BAGGAGE_TRUSTED`); without one `PROPAGATION_TRUSTED_KINDS` of
   * `@leyyo/core` decides (none by default). The trace context is read either way.
   * @see GraphQL over HTTP
   * A client that accepts `multipart/mixed` may stream a subscription too, at most
   * `maxSubscriptions` at once; its source ends when the client goes away.
   * @throws {DeveloperError} `leyyo.graphql.no-server` when no HTTP server is attached.
   */
  mount(runtime: GraphqlRuntime, options?: GraphqlHttpOptions): readonly HttpProviderRoute[];
}

const GRAPHQL_MEDIA = 'application/graphql-response+json; charset=utf-8';
const MULTIPART_MEDIA = 'multipart/mixed; boundary="-"; deferSpec=20220824';
const JSON_MEDIA = 'application/json; charset=utf-8';

/** The default of `maxSubscriptions`. */
const MAX_SUBSCRIPTIONS = 1000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The subscriptions an endpoint streams, and the most it may. */
interface Streams {
  open: number;
  readonly max: number;
}

/** A request GraphQL cannot run, before any operation starts. */
interface Refusal {
  readonly status: number;
  readonly error: BaseError;
  readonly headers?: Readonly<Record<string, string>>;
}

class GraphqlHttpImpl implements GraphqlHttp {
  mount(runtime: GraphqlRuntime, options: GraphqlHttpOptions = {}): readonly HttpProviderRoute[] {
    const server = provider.find(HttpServerProvider);
    if (server === undefined) {
      throw setupError(
        'leyyo.graphql.no-server',
        'GraphQL needs an HTTP server; attach one first, e.g. FastifyProvider.create().attach()',
        {
          hint: 'graphqlHttp.mount adds its routes to the HTTP server provider, which must exist when it mounts.',
          fix: "FastifyProvider.create().http({ contextPath: 'orders-api' }).attach();\ngraphqlHttp.mount(graphqlEngine.create({ resolvers: [OrderResolver] }));",
        },
      );
    }
    const path = joinPath(server.contextPath, options.path ?? '/graphql');
    // One count for both methods.
    const streams: Streams = {
      open: 0,
      max: (options.maxSubscriptions ?? MAX_SUBSCRIPTIONS) || Infinity,
    };
    const routes: HttpProviderRoute[] = (['POST', 'GET'] as const).map((method) => ({
      method,
      path,
      handle: (request) => this._handle(runtime, server, request, streams),
    }));
    // Through httpServer, so its dispatch (the service's own bulk) answers them too.
    for (const route of routes) {
      httpServer.addRoute(route);
    }
    return routes;
  }

  private async _handle(
    runtime: GraphqlRuntime,
    server: HttpServerProvider,
    request: HttpRequest,
    streams: Streams,
  ): Promise<HttpReply> {
    const isLegacy = this._isLegacy(request.headers['accept']);
    // A client that accepts multipart/mixed takes an answer in parts (@defer, @stream).
    const isMultipart = /multipart\/mixed/i.test(request.headers['accept'] ?? '');
    let read = this._read(request);
    let release = (): void => undefined;
    const isStreamed = !('status' in read) && isMultipart && this._kindOf(read) === 'subscription';
    if (isStreamed) {
      if (streams.open >= streams.max) {
        read = this._refuse(new SubscriptionLimitError({ maxSubscriptions: streams.max }));
      } else {
        release = this._take(streams);
      }
    }
    if ('status' in read) {
      // The error of a refused request, in the envelope of the operations' errors (its name in
      // `extensions`), in the default language: no caller middleware ran.
      const refused: ExecutionResult = { errors: [graphqlErrors.from(read.error)] };
      return this._reply(
        read.status,
        refused,
        isLegacy,
        this._withLanguage(
          { ...read.headers },
          graphqlLanguage.of(refused, graphqlLanguage.read()),
        ),
      );
    }
    const headers: Record<string, string> = {};
    // Read after the operation, in its context, where the middleware set the language: the locale
    // the language policy of leyyo/core accepted (`pt-BR` with @leyyo/i18n-locale, else `pt`).
    let languageOf = (): GraphqlCallLanguage => graphqlLanguage.read();
    // What the call's packages asked for on the answer (`RateLimit` of @leyyo/caller-limit): its
    // resolvers have no `HTTP_RESPONSE`, so the answer headers of the call stand in for it.
    let answerHeadersOf = (): Readonly<Record<string, string>> => ({});
    const run = isMultipart ? runtime.subscribe.bind(runtime) : runtime.execute.bind(runtime);
    const prepare = (): void => {
      languageOf = asl.bind(() => graphqlLanguage.read());
      httpAnswerHeaders.open();
      answerHeadersOf = asl.bind(() => httpAnswerHeaders.read());
      const given = correlation.fromHeaders(request.headers);
      if (given !== undefined) {
        asl.setCorrelationId(given);
      }
      correlation.toHeaders(headers);
      // The caller's trace context, and the fields another service propagated (W3C baggage) only
      // from a trusted caller: `isBaggageTrusted` of the HTTP server when set, as its own routes,
      // else `PROPAGATION_TRUSTED_KINDS` of @leyyo/core.
      propagation.fromInbound(request.headers, { trusted: server.isBaggageTrusted });
    };
    let result: Awaited<ReturnType<typeof run>>;
    try {
      result = await run(read, prepare, [
        [HTTP_REQUEST, request],
        [CALL_REQUEST, request],
        // A client that leaves while its subscription still opens.
        ...(isStreamed && request.signal !== undefined
          ? ([[GRAPHQL_SIGNAL, request.signal]] as const)
          : []),
      ]);
    } catch (e) {
      release();
      throw e;
    }
    if (Symbol.asyncIterator in result) {
      const parts = this._parts(result, release);
      // The parts are not known yet: only a call with a language of its own names it.
      const call = languageOf();
      return {
        status: 200,
        headers: this._withLanguage(
          { ...headers, 'Cache-Control': 'no-cache' },
          call.given === undefined ? undefined : call.locale,
        ),
        body: undefined,
        stream: {
          format: 'multipart',
          contentType: MULTIPART_MEDIA,
          chunks: parts,
          stop: () => {
            void parts.return();
          },
        },
      };
    }
    release();
    // A client of application/json reads the errors of an operation from the body, never from
    // the status.
    const status = isLegacy ? 200 : this._statusOf(result);
    return this._reply(
      status,
      result,
      isLegacy,
      this._withLanguage(
        status === 200
          ? { ...answerHeadersOf(), ...headers }
          : { ...answerHeadersOf(), ...this._errorHeadersOf(result), ...headers },
        graphqlLanguage.of(result, languageOf()),
      ),
    );
  }

  /** The operation of the request, or why it cannot run. */
  private _read(request: HttpRequest): GraphqlRequest | Refusal {
    const refused = this._checkMediaType(request);
    if (refused !== undefined) {
      return refused;
    }
    const fields: Record<string, unknown> =
      request.method === 'GET'
        ? this._fromQuery(request.query)
        : isRecord(request.body)
          ? request.body
          : {};
    const { variables, operationName } = fields;
    // A hash of a query instead of its text (automatic persisted queries, graphql-7).
    const persisted = persistedQueries.resolve(fields['query'], fields['extensions']);
    if (persisted !== undefined && 'error' in persisted) {
      return this._refuse(persisted.error);
    }
    const query = persisted === undefined ? fields['query'] : persisted.query;
    if (typeof query !== 'string' || query === '') {
      return this._refuse(new OperationInvalidError({ field: 'query', expected: 'a text' }));
    }
    if (variables !== undefined && variables !== null && !isRecord(variables)) {
      return this._refuse(new OperationInvalidError({ field: 'variables', expected: 'an object' }));
    }
    if (
      operationName !== undefined &&
      operationName !== null &&
      typeof operationName !== 'string'
    ) {
      return this._refuse(
        new OperationInvalidError({ field: 'operationName', expected: 'a text' }),
      );
    }
    const operation = {
      query,
      ...(isRecord(variables) ? { variables } : {}),
      ...(typeof operationName === 'string' ? { operationName } : {}),
      // Kept by the runtime, once it found that the query can run.
      ...(persisted?.persistedHash === undefined ? {} : { persistedHash: persisted.persistedHash }),
    };
    if (request.method === 'GET' && this._kindOf(operation) === 'mutation') {
      return this._refuse(new MutationOverGetError(), { Allow: 'POST' });
    }
    return operation;
  }

  /**
   * Why a `POST` body cannot be taken: GraphQL over HTTP sends it as `application/json`. A form or
   * a text body is what a browser sends to another site without a CORS preflight, so taking one
   * would let any page run a mutation with the user's cookies. Without `Content-Type` only a body
   * that is an object already passes: a dispatch in the process (the service's own bulk); a
   * network request without one never has a parsed body.
   */
  private _checkMediaType(request: HttpRequest): Refusal | undefined {
    if (request.method !== 'POST') {
      return undefined;
    }
    const given = request.headers['content-type'];
    const media = given?.split(';', 1)[0]?.trim().toLowerCase();
    if (media === 'application/json' || (given === undefined && isRecord(request.body))) {
      return undefined;
    }
    return this._refuse(
      new UnsupportedMediaTypeError('A POST sends its operation as application/json', {
        contentType: media ?? '',
      }),
    );
  }

  /** A refusal of `error`, with the status it declares. */
  private _refuse(error: BaseError, headers?: Readonly<Record<string, string>>): Refusal {
    const status = error.params['$status'];
    return {
      status: typeof status === 'number' ? status : 400,
      error,
      ...(headers === undefined ? {} : { headers }),
    };
  }

  /**
   * The headers with `Content-Language` of `locale` (the rule of every Leyyo transport, see
   * `graphqlLanguage.of`) and `Vary: Accept-Language`, so a cache keeps an answer per language.
   */
  private _withLanguage(
    headers: Record<string, string>,
    locale: string | undefined,
  ): Record<string, string> {
    if (locale === undefined) {
      return headers;
    }
    return { ...headers, 'Content-Language': locale, Vary: 'Accept-Language' };
  }

  /**
   * The fields of a `GET`: `query`, `operationName`, `variables` and `extensions` (JSON text).
   */
  private _fromQuery(
    query: Readonly<Record<string, string | readonly string[]>>,
  ): Record<string, unknown> {
    const one = (name: string): string | undefined => {
      const value = query[name];
      return typeof value === 'string' ? value : value?.[0];
    };
    const json = (text: string | undefined): unknown => {
      if (text === undefined) {
        return undefined;
      }
      try {
        return JSON.parse(text) as unknown;
      } catch {
        // Not JSON: refused as a value that is not an object.
        return text;
      }
    };
    return {
      query: one('query'),
      operationName: one('operationName'),
      variables: json(one('variables')),
      extensions: json(one('extensions')),
    };
  }

  /** Takes a place among the streamed subscriptions; the function gives it back, once. */
  private _take(streams: Streams): () => void {
    streams.open++;
    let isTaken = true;
    return () => {
      if (isTaken) {
        isTaken = false;
        streams.open--;
      }
    };
  }

  /** What the request asks for; `undefined` for a query that is left to the runtime to refuse. */
  private _kindOf(request: GraphqlRequest): OperationTypeNode | undefined {
    try {
      // Within the token limit of the runtime, so a long query is not parsed through twice.
      const document = parse(request.query, { maxTokens: config.get(GraphqlConfig).maxTokens });
      return getOperationAST(document, request.operationName)?.operation;
    } catch {
      return undefined;
    }
  }

  /**
   * Whether the client asks only for `application/json`, the media type before GraphQL over HTTP.
   * @see GraphQL over HTTP
   */
  private _isLegacy(accept: string | undefined): boolean {
    if (accept === undefined || accept.includes('application/graphql-response+json')) {
      return false;
    }
    return accept.includes('application/json') && !accept.includes('*/*');
  }

  /**
   * The headers the first error asked for (`errorHeaders` of leyyo/core, through its `cause`), sent
   * with the status it gives: `Retry-After` and `RateLimit` of a refused call, as on a route.
   */
  private _errorHeadersOf(result: ExecutionResult): Readonly<Record<string, string>> | undefined {
    const first = result.errors?.[0];
    return first === undefined ? undefined : errorHeaders.of(first);
  }

  /** 200 with `data`; without it the status of the first error, or 400. */
  private _statusOf(result: ExecutionResult): number {
    if (result.data !== undefined && result.data !== null) {
      return 200;
    }
    const status = result.errors?.[0]?.extensions['status'];
    return typeof status === 'number' ? status : 400;
  }

  /**
   * The parts of an answer as `multipart/mixed` (the incremental delivery of GraphQL over HTTP,
   * `deferSpec=20220824`): each payload a JSON part, then the closing boundary. Written by hand, not
   * as a generator: the `return()` of a generator waits for its pending `next()`, so a client that
   * left would hold the source of a silent subscription until its next event. `ended` runs once
   * the payloads ended, failed or were stopped.
   */
  private _parts(
    payloads: AsyncIterable<GraphqlPayload>,
    ended: () => void,
  ): AsyncIterableIterator<string> & { return(): Promise<IteratorResult<string>> } {
    const iterator = payloads[Symbol.asyncIterator]();
    const done: IteratorReturnResult<undefined> = { done: true, value: undefined };
    let isEnded = false;
    let stopping: Promise<void> | undefined;
    const stop = async (): Promise<void> => {
      try {
        await iterator.return?.();
      } catch {
        // The client is gone: nobody waits for what the source failed with.
      } finally {
        ended();
      }
    };
    return {
      [Symbol.asyncIterator]() {
        return this;
      },
      async next() {
        if (isEnded) {
          return done;
        }
        let step: IteratorResult<GraphqlPayload>;
        try {
          step = await iterator.next();
        } catch (e) {
          isEnded = true;
          ended();
          throw e;
        }
        if (step.done !== true) {
          return {
            done: false,
            value: `\r\n---\r\nContent-Type: application/json; charset=utf-8\r\n\r\n${JSON.stringify(step.value)}`,
          };
        }
        isEnded = true;
        ended();
        return { done: false, value: '\r\n-----\r\n' };
      },
      async return() {
        isEnded = true;
        stopping ??= stop();
        await stopping;
        return done;
      },
    };
  }

  private _reply(
    status: number,
    body: unknown,
    isLegacy: boolean,
    headers: Readonly<Record<string, string>>,
  ): HttpReply {
    return {
      status,
      headers,
      body: JSON.stringify(body),
      contentType: isLegacy ? JSON_MEDIA : GRAPHQL_MEDIA,
    };
  }
}

/** Serves a GraphQL runtime over the HTTP server. */
export const graphqlHttp: GraphqlHttp = new GraphqlHttpImpl();
