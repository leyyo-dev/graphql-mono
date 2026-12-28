import { token } from '@leyyo/core';
import { FQN } from './leyyo/namespace.ts';

/**
 * The abort signal of the running GraphQL operation, in the handler context of the operation and
 * of every resolver: `ctx.get(GRAPHQL_SIGNAL)`. It is aborted when the operation ends: when a
 * subscription is completed or its connection closes (graphql-ws calls `return()`), when the
 * signal the transport gave aborts (the WebSocket connection closed), and when a query or a
 * mutation has answered. A subscription source that waits for events stops on it, so a client
 * that left never keeps it waiting:
 * `for (;;) { yield await bus.next({ signal: ctx.get(GRAPHQL_SIGNAL) }); }`.
 */
export const GRAPHQL_SIGNAL = token<AbortSignal>(FQN.of('Signal'));
