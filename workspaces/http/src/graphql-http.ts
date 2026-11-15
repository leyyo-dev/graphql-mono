import {
  asl,
  CALL_REQUEST,
  callLanguage,
  config,
  correlation,
  errorTexts,
  propagation,
  provider,
  setupError,
  tracing,
  UnsupportedMediaTypeError,
} from '@leyyo/core';
import { joinPath } from '@leyyo/common-http';
import {
  GraphqlConfig,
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
import { getOperationAST, parse, type ExecutionResult } from 'graphql';

/** Options of `graphqlHttp.mount`. */
export interface GraphqlHttpOptions {
  /** The path below the context path; `/graphql` by default. */
  readonly path?: string;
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
   * the operation only when the HTTP server trusts it (`isBaggageTrusted` of `.http(...)`, else
   * `SERVER_IS_BAGGAGE_TRUSTED`, off by default); the trace context is read either way.
   * @throws {DeveloperError} `leyyo.graphql.no-server` when no HTTP server is attached.
   */
  mount(runtime: GraphqlRuntime, options?: GraphqlHttpOptions): readonly HttpProviderRoute[];
}

const GRAPHQL_MEDIA = 'application/graphql-response+json; charset=utf-8';
const MULTIPART_MEDIA = 'multipart/mixed; boundary="-"; deferSpec=20220824';
const JSON_MEDIA = 'application/json; charset=utf-8';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A request GraphQL cannot run, before any operation starts. */
interface Refusal {
  readonly status: number;
  readonly message: string;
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
    const routes: HttpProviderRoute[] = (['POST', 'GET'] as const).map((method) => ({
      method,
      path,
      handle: (request) => this._handle(runtime, server, request),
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
  ): Promise<HttpReply> {
    const isLegacy = this._isLegacy(request.headers['accept']);
    const read = this._read(request);
    if ('status' in read) {
      return this._reply(
        read.status,
        { errors: [{ message: read.message }] },
        isLegacy,
        read.headers ?? {},
      );
    }
    const headers: Record<string, string> = {};
    // Read after the operation, in its context, where the middleware set the language: the locale
    // the language policy of leyyo/core accepted (`pt-BR` with @leyyo/i18n-locale, else `pt`).
    let languageOf = (): string | undefined => undefined;
    // A client that accepts multipart/mixed takes an answer in parts (@defer, @stream).
    const isMultipart = /multipart\/mixed/i.test(request.headers['accept'] ?? '');
    const run = isMultipart ? runtime.subscribe.bind(runtime) : runtime.execute.bind(runtime);
    const result = await run(read, () => {
      languageOf = asl.bind(() => callLanguage.locale);
      const given = correlation.fromHeaders(request.headers);
      if (given !== undefined) {
        asl.setCorrelationId(given);
      }
      correlation.toHeaders(headers);
      // The fields another service propagated (W3C baggage), through their rules, only from a
      // trusted caller (`isBaggageTrusted` of the HTTP server, as its own routes); the caller's
      // trace context is read either way.
      if (server.isBaggageTrusted) {
        propagation.fromHeaders(request.headers);
      } else {
        tracing.extract(request.headers);
      }
    }, [
      [HTTP_REQUEST, request],
      [CALL_REQUEST, request],
    ]);
    if (Symbol.asyncIterator in result) {
      return {
        status: 200,
        headers: { ...headers, 'Cache-Control': 'no-cache' },
        body: undefined,
        stream: {
          format: 'multipart',
          contentType: MULTIPART_MEDIA,
          chunks: this._parts(result),
        },
      };
    }
    const language = languageOf();
    if (result.errors !== undefined && errorTexts.source !== undefined && language !== undefined) {
      headers['Content-Language'] = language;
    }
    // A client of application/json reads the errors of an operation from the body, never from
    // the status.
    return this._reply(isLegacy ? 200 : this._statusOf(result), result, isLegacy, headers);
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
    const { query, variables, operationName } = fields;
    if (typeof query !== 'string' || query === '') {
      return { status: 400, message: 'The request needs a query' };
    }
    if (variables !== undefined && variables !== null && !isRecord(variables)) {
      return { status: 400, message: 'The variables must be an object' };
    }
    if (
      operationName !== undefined &&
      operationName !== null &&
      typeof operationName !== 'string'
    ) {
      return { status: 400, message: 'The operation name must be a string' };
    }
    const operation = {
      query,
      ...(isRecord(variables) ? { variables } : {}),
      ...(typeof operationName === 'string' ? { operationName } : {}),
    };
    if (request.method === 'GET' && this._isMutation(operation)) {
      return {
        status: 405,
        message: 'A mutation is sent with POST',
        headers: { Allow: 'POST' },
      };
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
    const error = new UnsupportedMediaTypeError('A POST sends its operation as application/json', {
      contentType: media ?? '',
    });
    return {
      status: typeof error.params['$status'] === 'number' ? error.params['$status'] : 415,
      message: error.message,
    };
  }

  /** The fields of a `GET`: `query`, `operationName` and `variables` (JSON text). */
  private _fromQuery(
    query: Readonly<Record<string, string | readonly string[]>>,
  ): Record<string, unknown> {
    const one = (name: string): string | undefined => {
      const value = query[name];
      return typeof value === 'string' ? value : value?.[0];
    };
    const variables = one('variables');
    let parsed: unknown = undefined;
    if (variables !== undefined) {
      try {
        parsed = JSON.parse(variables) as unknown;
      } catch {
        // Not JSON: refused as variables that are not an object.
        parsed = variables;
      }
    }
    return { query: one('query'), operationName: one('operationName'), variables: parsed };
  }

  /** Whether a `GET` asks for a mutation; a query that does not parse is left to the runtime. */
  private _isMutation(request: GraphqlRequest): boolean {
    try {
      // Within the token limit of the runtime, so a long query is not parsed through twice.
      const document = parse(request.query, { maxTokens: config.get(GraphqlConfig).maxTokens });
      const operation = getOperationAST(document, request.operationName);
      return operation?.operation === 'mutation';
    } catch {
      return false;
    }
  }

  /** Whether the client asks only for `application/json`, the media type before GraphQL over HTTP. */
  private _isLegacy(accept: string | undefined): boolean {
    if (accept === undefined || accept.includes('application/graphql-response+json')) {
      return false;
    }
    return accept.includes('application/json') && !accept.includes('*/*');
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
   * `deferSpec=20220824`): each payload a JSON part, then the closing boundary.
   * @yields {string} Each part as it comes.
   */
  private async *_parts(payloads: AsyncIterable<GraphqlPayload>): AsyncGenerator<string> {
    for await (const payload of payloads) {
      yield `\r\n---\r\nContent-Type: application/json; charset=utf-8\r\n\r\n${JSON.stringify(payload)}`;
    }
    yield '\r\n-----\r\n';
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
