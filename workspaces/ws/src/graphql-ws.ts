import type { IncomingMessage } from 'node:http';
import {
  CALL_REQUEST,
  asl,
  config,
  correlation,
  logger,
  propagation,
  provider,
  setupError,
  type CallRequest,
  type HandlerContext,
} from '@leyyo/core';
import { joinPath } from '@leyyo/common-http';
import {
  GRAPHQL_SIGNAL,
  GraphqlConfig,
  graphqlLanguage,
  type GraphqlCallLanguage,
  type GraphqlLocal,
  type GraphqlPayload,
  type GraphqlRequest,
  type GraphqlRuntime,
} from '@leyyo/graphql';
import { HttpServerProvider, originCheck } from '@leyyo/server';
import { GraphQLError, parse, type ExecutionArgs } from 'graphql';
import { CloseCode, handleProtocols, makeServer, type ServerOptions } from 'graphql-ws';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import { FQN } from './leyyo/namespace.ts';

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
   * mutations not answered yet, also those the client completed whose work goes on); 100 by
   * default. One more is answered with an error.
   */
  readonly maxOperations?: number;
  /** A client must send `connection_init` within this long; 3 000 by default. */
  readonly connectionInitWaitTimeoutMs?: number;
  /** The largest message; 1 MB by default. */
  readonly maxPayloadBytes?: number;
  /**
   * How long `close()` waits for a client to answer the close of its connection before the
   * connection is cut; 5 000 by default, `0` waits as long as ws does (30 seconds). It bounds the
   * drain of the application.
   */
  readonly closeTimeoutMs?: number;
  /**
   * The bytes one connection may have waiting to go out (`bufferedAmount` of the socket); 4 MB by
   * default, `0` for no limit. A message beyond it closes the connection (1013, try again later)
   * instead of buffering without end for a client that reads slower than it is sent to.
   */
  readonly maxBufferedBytes?: number;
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
   * read into the operation only when the HTTP server trusts it: its own setting wins
   * (`isBaggageTrusted` of `.http(...)`, else `SERVER_IS_BAGGAGE_TRUSTED`); without one
   * `PROPAGATION_TRUSTED_KINDS` of `@leyyo/core` decides (none by default). The trace context is
   * read either way.
   * @throws {DeveloperError} `leyyo.graphql.no-server` when no HTTP server is attached,
   * `leyyo.http.upgrade-unsupported` for a server that cannot upgrade.
   */
  mount(runtime: GraphqlRuntime, options?: GraphqlWsOptions): GraphqlWsEndpoint;
}

/**
 * The upgrade request a connection came with, in a form no runtime owns: Node's `IncomingMessage`
 * is read into it once, where the connection is taken, and a fetch runtime's upgrade (a `Request`
 * with a `WebSocketPair`) can fill it the same way (`docs/edge.md` E8 of leyyo/common-mono).
 */
interface UpgradeInput {
  /** The target of the request: the path with its query, `/orders-api/graphql?v=2`. */
  readonly url: string;
  /** Header names in lower case; a repeated header joined with `, `. */
  readonly headers: Readonly<Record<string, string>>;
  /** The address of the connection, when the runtime knows it; for logs only. */
  readonly ip?: string;
  /**
   * The address of the connection that no header can change (`CallRequest.peer` of
   * `@leyyo/core`): the socket's `remoteAddress` on Node, the address the platform's front end saw
   * on a fetch runtime. What the rate limit, the address lists and the trusted gateways read.
   */
  readonly peer?: string;
}

/** What graphql-ws keeps of a connection (`ctx.extra`). */
interface SocketExtra {
  /** The socket of the connection. */
  readonly socket: WebSocket;
  /** The upgrade request the connection came with. */
  readonly request: UpgradeInput;
  /** Aborted when the connection closes: `GRAPHQL_SIGNAL` of its operations. */
  readonly signal: AbortSignal;
  /** The operations that run, those the client completed and that still end included. */
  readonly running: { count: number };
}

/** Disposes what `_serve` started. */
interface Served {
  dispose(): Promise<void>;
}

/** The ping of every connection, so a broken link is noticed: as graphql-ws does, 12 s. */
const KEEP_ALIVE_MS = 12_000;
/** The close reason of an internal failure; its message never goes to the client (`err.7.5`). */
const INTERNAL_REASON = 'Internal server error';

/** What an operation carries from its connection to the runtime. */
interface OperationValues {
  readonly request: GraphqlRequest;
  readonly callRequest: CallRequest;
  /** Aborted when the connection closes. */
  readonly signal: AbortSignal;
  /** The running operations of the connection. */
  readonly running: { count: number };
  /** Reads the call's language, bound to the operation's context once it opened. */
  language: () => GraphqlCallLanguage;
}

/** The close of a connection whose client reads slower than it is sent to (RFC 6455, 1013). */
const TRY_AGAIN_LATER = 1013;
const BUFFERED_REASON = 'too much buffered';

/** How long `close()` waits for a client to answer the close by default. */
const CLOSE_TIMEOUT_MS = 5_000;
/** The bytes a connection may have waiting to go out by default, 4 MB. */
const MAX_BUFFERED_BYTES = 4_194_304;

class GraphqlWsImpl implements GraphqlWs {
  private readonly _log = logger.named(FQN.of('GraphqlWs'));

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
    const closeTimeoutMs = options.closeTimeoutMs ?? CLOSE_TIMEOUT_MS;
    const maxBufferedBytes = options.maxBufferedBytes ?? MAX_BUFFERED_BYTES;
    const server = new WebSocketServer({
      noServer: true,
      maxPayload: options.maxPayloadBytes ?? 1_048_576,
    });
    const cleanup = this._serve(
      {
        schema: runtime.schema,
        connectionInitWaitTimeout: options.connectionInitWaitTimeoutMs ?? 3_000,
        onSubscribe: (ctx, _id, payload) => {
          // The operation itself is in `subscriptions` already, until it ends. One the client
          // completed is not, but it counts as long as its work goes on (`running`).
          const { running } = ctx.extra;
          if (
            Object.keys(ctx.subscriptions).length > maxOperations ||
            running.count >= maxOperations
          ) {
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
            // Within the token limit of the runtime, before anything else reads the query.
            document = parse(payload.query, { maxTokens: config.get(GraphqlConfig).maxTokens });
          } catch (e) {
            return [e instanceof GraphQLError ? e : new GraphQLError('The query cannot be read')];
          }
          const values: OperationValues = {
            request,
            callRequest: this._callRequestOf(ctx.extra.request, ctx.connectionParams, credentials),
            signal: ctx.extra.signal,
            running,
            language: () => graphqlLanguage.read(),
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
        execute: (args) => this._run(runtime, http, args.contextValue as OperationValues),
        subscribe: (args) => this._run(runtime, http, args.contextValue as OperationValues),
      },
      server,
      closeTimeoutMs,
      maxBufferedBytes,
    );
    http.addUpgrade({
      path,
      handle: (request, socket, head) => {
        // A client that resets the connection while it is refused: without a listener its
        // ECONNRESET would end the process. ws adds listeners of its own in `handleUpgrade`.
        socket.on('error', () => {
          socket.destroy();
        });
        if (!originCheck.isAllowed(request.headers.origin, request.headers.host, origins)) {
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
   * Binds graphql-ws to the WebSocket server, as its `useServer` of `graphql-ws/use/ws` does (it
   * asks to copy it), but failures of the server, a socket or a message go to the leyyo logger,
   * never to `console`, and the client gets only `Internal server error` as the close reason,
   * never the message of the failure.
   */
  private _serve(
    options: ServerOptions<Record<string, unknown> | undefined, SocketExtra>,
    ws: WebSocketServer,
    closeTimeoutMs: number,
    maxBufferedBytes: number,
  ): Served {
    const server = makeServer(options);
    ws.options.handleProtocols = handleProtocols;
    ws.on('error', (e) => {
      this._log.error('websocket server failed', e);
      for (const client of ws.clients) {
        client.close(CloseCode.InternalServerError, INTERNAL_REASON);
      }
    });
    ws.on('connection', (socket: WebSocket, request: IncomingMessage) => {
      socket.once('error', (e) => {
        this._log.error('websocket connection failed', e);
        socket.close(CloseCode.InternalServerError, INTERNAL_REASON);
      });
      const connection = new AbortController();
      let pongWait: ReturnType<typeof setTimeout> | undefined;
      const ping = setInterval(() => {
        if (socket.readyState !== socket.OPEN) {
          return;
        }
        pongWait = setTimeout(() => {
          socket.terminate();
        }, KEEP_ALIVE_MS);
        socket.once('pong', () => {
          clearTimeout(pongWait);
          pongWait = undefined;
        });
        socket.ping();
      }, KEEP_ALIVE_MS);
      const closed = server.opened(
        {
          protocol: socket.protocol,
          send: (data) =>
            new Promise<void>((resolve, reject) => {
              if (socket.readyState !== socket.OPEN) {
                resolve();
                return;
              }
              if (
                maxBufferedBytes > 0 &&
                socket.bufferedAmount + Buffer.byteLength(data) > maxBufferedBytes
              ) {
                socket.close(TRY_AGAIN_LATER, BUFFERED_REASON);
                resolve();
                return;
              }
              socket.send(data, (e) => {
                // ws passes null, not undefined, when the frame was sent.
                if (e instanceof Error) {
                  reject(e);
                } else {
                  resolve();
                }
              });
            }),
          close: (code, reason) => {
            socket.close(code, reason);
          },
          onMessage: (cb) => {
            socket.on('message', (data) => {
              cb(this._textOf(data)).catch((e: unknown) => {
                this._log.error('websocket message failed', e);
                socket.close(CloseCode.InternalServerError, INTERNAL_REASON);
              });
            });
          },
        },
        {
          socket,
          request: this._upgradeOf(request),
          signal: connection.signal,
          running: { count: 0 },
        },
      );
      socket.once('close', (code, reason) => {
        clearTimeout(pongWait);
        clearInterval(ping);
        connection.abort();
        closed(code, String(reason)).catch((e: unknown) => {
          this._log.error('websocket close failed', e);
        });
      });
    });
    return {
      dispose: async () => {
        for (const client of ws.clients) {
          client.close(1001, 'Going away');
        }
        // A client that never answers the close is cut, so the drain is not held up by it.
        const cut =
          closeTimeoutMs > 0
            ? setTimeout(() => {
                for (const client of ws.clients) {
                  client.terminate();
                }
              }, closeTimeoutMs)
            : undefined;
        cut?.unref();
        ws.removeAllListeners();
        try {
          await new Promise<void>((resolve, reject) => {
            ws.close((e) => {
              if (e instanceof Error) {
                reject(e);
              } else {
                resolve();
              }
            });
          });
        } finally {
          clearTimeout(cut);
        }
      },
    };
  }

  /** The text of a message as ws gives it: one buffer, its fragments, or an `ArrayBuffer`. */
  private _textOf(data: RawData): string {
    if (Array.isArray(data)) {
      return Buffer.concat(data).toString('utf8');
    }
    return (Buffer.isBuffer(data) ? data : Buffer.from(data)).toString('utf8');
  }

  /** Reads Node's upgrade request into the neutral input of the connection. */
  private _upgradeOf(request: IncomingMessage): UpgradeInput {
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(request.headers)) {
      if (value !== undefined) {
        headers[name] = typeof value === 'string' ? value : value.join(', ');
      }
    }
    return {
      url: request.url ?? '/',
      headers,
      // The socket's address, never a header's (`X-Forwarded-For` is the client's to choose).
      ...(request.socket.remoteAddress === undefined
        ? {}
        : { ip: request.socket.remoteAddress, peer: request.socket.remoteAddress }),
    };
  }

  /**
   * The caller's request of an operation: the upgrade request, with the text values of the
   * client's `connection_init` payload for the headers of `credentials` that the upgrade request
   * does not have.
   */
  private _callRequestOf(
    request: UpgradeInput,
    params: Readonly<Record<string, unknown>> | undefined,
    credentials: readonly string[],
  ): CallRequest {
    const headers: Record<string, string> = { ...request.headers };
    for (const [given, value] of Object.entries(params ?? {})) {
      const name = given.toLowerCase();
      if (typeof value === 'string' && credentials.includes(name) && !(name in headers)) {
        headers[name] = value;
      }
    }
    const url = new URL(request.url, 'http://localhost');
    return {
      headers,
      query: Object.fromEntries(url.searchParams),
      ...(request.ip === undefined ? {} : { ip: request.ip }),
      ...(request.peer === undefined ? {} : { peer: request.peer }),
    };
  }

  /**
   * Runs an operation and names the language of each payload in its `extensions.language` (the
   * rule of every Leyyo transport for `Content-Language`, see `graphqlLanguage.of`): WebSocket
   * has no headers.
   */
  private async _run(
    runtime: GraphqlRuntime,
    http: HttpServerProvider,
    values: OperationValues,
  ): Promise<AsyncIterable<GraphqlPayload> | GraphqlPayload> {
    const { running } = values;
    running.count++;
    let isRunning = true;
    const ended = (): void => {
      if (isRunning) {
        isRunning = false;
        running.count--;
      }
    };
    let result: Awaited<ReturnType<GraphqlRuntime['subscribe']>>;
    try {
      result = await runtime.subscribe(
        values.request,
        this._prepare(http, values),
        this._locals(values),
      );
    } catch (e) {
      ended();
      throw e;
    }
    if (Symbol.asyncIterator in result) {
      return this._named(result, values, ended);
    }
    ended();
    return this._namedOne(result, values);
  }

  /**
   * The payloads of an operation, each with its language. Written by hand, not as a generator: the
   * `return()` of a generator waits for its pending `next()`, so a subscription the client
   * completed would hold its source until the next event. `ended` runs once the payloads ended,
   * failed or were stopped.
   */
  private _named(
    payloads: AsyncIterable<GraphqlPayload>,
    values: OperationValues,
    ended: () => void,
  ): AsyncIterableIterator<GraphqlPayload> {
    const iterator = payloads[Symbol.asyncIterator]();
    return {
      [Symbol.asyncIterator]() {
        return this;
      },
      next: async () => {
        try {
          const step = await iterator.next();
          if (step.done !== true) {
            return { done: false, value: this._namedOne(step.value, values) };
          }
          ended();
          return step;
        } catch (e) {
          ended();
          throw e;
        }
      },
      return: async () => {
        try {
          await iterator.return?.();
        } finally {
          ended();
        }
        return { done: true, value: undefined };
      },
    };
  }

  /** A payload with `extensions.language` when it carries texts of the call's language. */
  private _namedOne<P extends GraphqlPayload>(payload: P, values: OperationValues): P {
    const language = graphqlLanguage.of(payload, values.language());
    return language === undefined
      ? payload
      : { ...payload, extensions: { ...payload.extensions, language } };
  }

  /**
   * The correlation id and the trace context of the caller, in the operation's context; its
   * propagated fields (W3C baggage) only from a trusted caller (`propagation.fromInbound`): the
   * HTTP server's setting when it has one, as its routes, else `PROPAGATION_TRUSTED_KINDS`.
   */
  private _prepare(
    http: HttpServerProvider,
    values: OperationValues,
  ): (ctx: HandlerContext) => void {
    return () => {
      values.language = asl.bind(() => graphqlLanguage.read());
      const given = correlation.fromHeaders(values.callRequest.headers);
      if (given !== undefined) {
        asl.setCorrelationId(given);
      }
      propagation.fromInbound(values.callRequest.headers, { trusted: http.isBaggageTrusted });
    };
  }

  private _locals(values: OperationValues): readonly GraphqlLocal[] {
    return [
      [CALL_REQUEST, values.callRequest],
      [GRAPHQL_SIGNAL, values.signal],
    ];
  }
}

/** The GraphQL subscriptions endpoint: `graphqlWs.mount(runtime)`. */
export const graphqlWs: GraphqlWs = new GraphqlWsImpl();
