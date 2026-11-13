import type { IncomingMessage } from 'node:http';
import {
  CALL_REQUEST,
  asl,
  correlation,
  propagation,
  provider,
  setupError,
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
  /** The `Origin` values a browser may connect from; any by default. */
  readonly allowedOrigins?: readonly string[];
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
 */
export interface GraphqlWs {
  /**
   * Takes the upgrades of `path` (`/graphql` by default) of the attached HTTP server, before it
   * listens. Every operation runs through `runtime.subscribe` with the caller's request as
   * `CALL_REQUEST`: the headers of the upgrade request with the values of the client's
   * `connection_init` payload over them (`{ authorization: 'Bearer ...' }`, names in lower case),
   * so `@Authenticate` and the caller middleware read them.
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
    const server = new WebSocketServer({
      noServer: true,
      maxPayload: options.maxPayloadBytes ?? 1_048_576,
    });
    const cleanup = useServer(
      {
        schema: runtime.schema,
        connectionInitWaitTimeout: options.connectionInitWaitTimeoutMs ?? 3_000,
        onSubscribe: (ctx, _id, payload) => {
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
            callRequest: this._callRequestOf(ctx.extra.request, ctx.connectionParams),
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
          return runtime.subscribe(values.request, this._prepare(values), this._locals(values));
        },
        subscribe: (args) => {
          const values = args.contextValue as OperationValues;
          return runtime.subscribe(values.request, this._prepare(values), this._locals(values));
        },
      },
      server,
    );
    http.addUpgrade({
      path,
      handle: (request, socket, head) => {
        const origin = request.headers.origin;
        if (origin !== undefined && origins !== undefined && !origins.has(origin)) {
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
   * The caller's request of an operation: the upgrade request, with the text values of the
   * client's `connection_init` payload over its headers.
   */
  private _callRequestOf(
    request: IncomingMessage,
    params: Readonly<Record<string, unknown>> | undefined,
  ): CallRequest {
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(request.headers)) {
      if (value !== undefined) {
        headers[name] = typeof value === 'string' ? value : value.join(', ');
      }
    }
    for (const [name, value] of Object.entries(params ?? {})) {
      if (typeof value === 'string') {
        headers[name.toLowerCase()] = value;
      }
    }
    const url = new URL(request.url ?? '/', 'http://localhost');
    return {
      headers,
      query: Object.fromEntries(url.searchParams),
      ...(request.socket.remoteAddress === undefined ? {} : { ip: request.socket.remoteAddress }),
    };
  }

  /** The correlation id and the propagated fields of the caller, in the operation's context. */
  private _prepare(values: OperationValues): (ctx: HandlerContext) => void {
    return () => {
      const given = correlation.fromHeaders(values.callRequest.headers);
      if (given !== undefined) {
        asl.setCorrelationId(given);
      }
      propagation.fromHeaders(values.callRequest.headers);
    };
  }

  private _locals(values: OperationValues): readonly GraphqlLocal[] {
    return [[CALL_REQUEST, values.callRequest]];
  }
}

/** The GraphQL subscriptions endpoint: `graphqlWs.mount(runtime)`. */
export const graphqlWs: GraphqlWs = new GraphqlWsImpl();
