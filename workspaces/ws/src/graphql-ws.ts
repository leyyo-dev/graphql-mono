import type { IncomingMessage } from 'node:http';
import {
  CALL_REQUEST,
  asl,
  correlation,
  propagation,
  provider,
  setupError,
  tracing,
  type CallRequest,
  type HandlerContext,
} from '@leyyo/core';
import { joinPath } from '@leyyo/common-http';
import type { GraphqlLocal, GraphqlRequest, GraphqlRuntime } from '@leyyo/graphql';
import { HttpServerProvider } from '@leyyo/server';
import { GraphQLError, parse, type ExecutionArgs } from 'graphql';
import { useServer } from 'graphql-ws/use/ws';
import { WebSocketServer } from 'ws';

/** Options of `graphqlWs.mount`. */
export interface GraphqlWsOptions {
  /** The path below the context path; `/graphql` by default, next to the HTTP endpoint. */
  readonly path?: string;
  /**
   * The `Origin` values a browser may connect from. Without a list only a browser of the same
   * origin connects (its `Origin` names the host of the upgrade's `Host` header); a client without
   * `Origin` (not a browser) connects either way.
   * @see RFC 6454
   */
  readonly allowedOrigins?: readonly string[];
  /**
   * The headers the client's `connection_init` payload may set (a browser cannot set headers on a
   * WebSocket); `['authorization']` by default, names in any case. Only text values, and never a
   * header the upgrade request has: what a gateway set stays.
   */
  readonly credentialHeaders?: readonly string[];
  /**
   * The operations of one connection that run at the same time (subscriptions, and queries and
   * mutations not answered yet); 100 by default. One more is answered with an error.
   */
  readonly maxOperations?: number;
  /** A client must send `connection_init` within this long; 3 000 by default. */
  readonly connectionInitWaitTimeoutMs?: number;
  /** The largest message; 1 MB by default. */
  readonly maxPayloadBytes?: number;
}

/** The subscriptions endpoint as it runs. */
export interface GraphqlWsEndpoint {
  /** The full path, context path included: `/orders-api/graphql`. */
  readonly path: string;
  /** Closes the open connections (1001) and takes no new ones. */
  close(): Promise<void>;
}

/**
 * Serves a GraphQL runtime over WebSocket with the graphql-transport-ws protocol (npm
 * `graphql-ws`, which Apollo, urql and Relay speak): subscriptions, and queries and mutations
 * too, on the port of the HTTP server.
 * @see GraphQL over WebSocket
 * @see RFC 6455
 */
export interface GraphqlWs {
  /**
   * Takes the upgrades of `path` (`/graphql` by default) of the attached HTTP server, before it
   * listens. Every operation runs through `runtime.subscribe` with the caller's request as
   * `CALL_REQUEST`: the headers of the upgrade request, and of the client's `connection_init`
   * payload (`{ authorization: 'Bearer ...' }`) only the `credentialHeaders` the upgrade request
   * lacks, so `@Authenticate` and the caller middleware read them. The caller's W3C `baggage` is
   * read into the operation only when the HTTP server trusts it (`isBaggageTrusted` of
   * `.http(...)`, else `SERVER_IS_BAGGAGE_TRUSTED`, off by default); the trace context either way.
   * @throws {DeveloperError} `leyyo.graphql.no-server` when no HTTP server is attached,
   * `leyyo.http.upgrade-unsupported` for a server that cannot upgrade.
   */
  mount(runtime: GraphqlRuntime, options?: GraphqlWsOptions): GraphqlWsEndpoint;
}

/** What an operation carries from its connection to the runtime. */
interface OperationValues {
  readonly request: GraphqlRequest;
  readonly callRequest: CallRequest;
}

class GraphqlWsImpl implements GraphqlWs {
  mount(runtime: GraphqlRuntime, options: GraphqlWsOptions = {}): GraphqlWsEndpoint {
    const http = provider.find(HttpServerProvider);
    if (http === undefined) {
      throw setupError(
        'leyyo.graphql.no-server',
        'GraphQL subscriptions need an HTTP server; attach one first, e.g. NodeHttpProvider.create().attach()',
        {
          hint: 'graphqlWs.mount takes the WebSocket upgrades of the HTTP server provider, which must exist when it mounts.',
          fix: "NodeHttpProvider.create().http({ contextPath: 'orders-api' }).attach();\ngraphqlWs.mount(graphqlEngine.create({ resolvers: [OrderResolver] }));",
        },
      );
    }
    const path = joinPath(http.contextPath, options.path ?? '/graphql');
    const origins =
      options.allowedOrigins === undefined ? undefined : new Set(options.allowedOrigins);
    const credentials = (options.credentialHeaders ?? ['authorization']).map((h) =>
      h.toLowerCase(),
    );
    const maxOperations = options.maxOperations ?? 100;
    const server = new WebSocketServer({
      noServer: true,
      maxPayload: options.maxPayloadBytes ?? 1_048_576,
    });
    const cleanup = useServer(
      {
        schema: runtime.schema,
        connectionInitWaitTimeout: options.connectionInitWaitTimeoutMs ?? 3_000,
        onSubscribe: (ctx, _id, payload) => {
          // The operation itself is in `subscriptions` already, until it ends.
          if (Object.keys(ctx.subscriptions).length > maxOperations) {
            return [
              new GraphQLError(
                `The connection runs ${String(maxOperations)} operations already; end one first`,
              ),
            ];
          }
          const request: GraphqlRequest = {
            query: payload.query,
            ...(payload.variables === undefined || payload.variables === null
              ? {}
              : { variables: payload.variables }),
            ...(payload.operationName === undefined || payload.operationName === null
              ? {}
              : { operationName: payload.operationName }),
          };
          let document;
          try {
            document = parse(payload.query);
          } catch (e) {
            return [e instanceof GraphQLError ? e : new GraphQLError('The query cannot be read')];
          }
          const values: OperationValues = {
            request,
            callRequest: this._callRequestOf(ctx.extra.request, ctx.connectionParams, credentials),
          };
          return {
            schema: runtime.schema,
            document,
            contextValue: values,
            ...(request.variables === undefined ? {} : { variableValues: request.variables }),
            ...(request.operationName === undefined
              ? {}
              : { operationName: request.operationName }),
          } satisfies ExecutionArgs;
        },
        // WebSocket sends parts: a query with @defer or @stream gives each as a `next`.
        execute: (args) => {
          const values = args.contextValue as OperationValues;
          return runtime.subscribe(
            values.request,
            this._prepare(http, values),
            this._locals(values),
          );
        },
        subscribe: (args) => {
          const values = args.contextValue as OperationValues;
          return runtime.subscribe(
            values.request,
            this._prepare(http, values),
            this._locals(values),
          );
        },
      },
      server,
    );
    http.addUpgrade({
      path,
      handle: (request, socket, head) => {
        // A client that resets the connection while it is refused: without a listener its
        // ECONNRESET would end the process. ws adds listeners of its own in `handleUpgrade`.
        socket.on('error', () => {
          socket.destroy();
        });
        if (!this._isOriginAllowed(request, origins)) {
          socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
          return;
        }
        server.handleUpgrade(request, socket, head, (client) => {
          server.emit('connection', client, request);
        });
      },
    });
    return {
      path,
      close: async () => {
        await cleanup.dispose();
        await new Promise<void>((resolve) => {
          server.close(() => {
            resolve();
          });
        });
      },
    };
  }

  /**
   * Whether a browser may connect: its `Origin` is one of `origins`, or without a list the origin
   * of the upgrade itself (its `Host`). A client without `Origin` (not a browser) may.
   */
  private _isOriginAllowed(
    request: IncomingMessage,
    origins: ReadonlySet<string> | undefined,
  ): boolean {
    const { origin, host } = request.headers;
    if (origin === undefined) {
      return true;
    }
    if (origins !== undefined) {
      return origins.has(origin);
    }
    if (host === undefined) {
      return false;
    }
    try {
      // The Host header read with the origin's scheme, so a default port written out matches.
      const given = new URL(origin);
      return given.host === new URL(`${given.protocol}//${host}`).host;
    } catch {
      return false;
    }
  }

  /**
   * The caller's request of an operation: the upgrade request, with the text values of the
   * client's `connection_init` payload for the headers of `credentials` that the upgrade request
   * does not have.
   */
  private _callRequestOf(
    request: IncomingMessage,
    params: Readonly<Record<string, unknown>> | undefined,
    credentials: readonly string[],
  ): CallRequest {
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(request.headers)) {
      if (value !== undefined) {
        headers[name] = typeof value === 'string' ? value : value.join(', ');
      }
    }
    for (const [given, value] of Object.entries(params ?? {})) {
      const name = given.toLowerCase();
      if (typeof value === 'string' && credentials.includes(name) && !(name in headers)) {
        headers[name] = value;
      }
    }
    const url = new URL(request.url ?? '/', 'http://localhost');
    return {
      headers,
      query: Object.fromEntries(url.searchParams),
      ...(request.socket.remoteAddress === undefined ? {} : { ip: request.socket.remoteAddress }),
    };
  }

  /**
   * The correlation id and the trace context of the caller, in the operation's context; its
   * propagated fields (W3C baggage) only when the HTTP server trusts its callers, as its routes.
   */
  private _prepare(
    http: HttpServerProvider,
    values: OperationValues,
  ): (ctx: HandlerContext) => void {
    return () => {
      const given = correlation.fromHeaders(values.callRequest.headers);
      if (given !== undefined) {
        asl.setCorrelationId(given);
      }
      if (http.isBaggageTrusted) {
        propagation.fromHeaders(values.callRequest.headers);
      } else {
        tracing.extract(values.callRequest.headers);
      }
    };
  }

  private _locals(values: OperationValues): readonly GraphqlLocal[] {
    return [[CALL_REQUEST, values.callRequest]];
  }
}

/** The GraphQL subscriptions endpoint: `graphqlWs.mount(runtime)`. */
export const graphqlWs: GraphqlWs = new GraphqlWsImpl();
