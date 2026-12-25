import { config, type BaseError } from '@leyyo/core';
import { createHash } from 'node:crypto';
import { GraphqlConfig } from './config/graphql.config.ts';
import { OperationInvalidError } from './operation-invalid.error.ts';
import { PersistedQueryMismatchError } from './persisted-query-mismatch.error.ts';
import { PersistedQueryNotFoundError } from './persisted-query-not-found.error.ts';
import { PersistedQueryNotSupportedError } from './persisted-query-not-supported.error.ts';

/**
 * The query of a request with a persisted query: its text, or why it is refused. `persistedHash`
 * comes with a text the client asks to keep: the transport hands it to the runtime with the query
 * (`GraphqlRequest.persistedHash`).
 */
export type PersistedQueryResult =
  { readonly query: string; readonly persistedHash?: string } | { readonly error: BaseError };

/**
 * Automatic persisted queries, as Apollo's clients send them: `extensions.persistedQuery` with
 * `version: 1` and `sha256Hash`, the hex SHA-256 of the query's text (graphql-7). A request with
 * the hash and the text keeps the text for the hash, once the runtime found that it can run; one
 * with the hash only takes the text kept.
 * The transports call it before they read the query (`@leyyo/graphql-http`).
 */
export interface PersistedQueries {
  /**
   * The query of a request: none when it has no persisted query (the transport reads `query`
   * itself), the text given or kept for the hash, or the error to answer with:
   * `PersistedQueryNotFoundError` for a hash this process does not hold (the client sends the
   * text again), `PersistedQueryNotSupportedError` when `GRAPHQL_PERSISTED_QUERIES` is off,
   * `PersistedQueryMismatchError` for a text without the hash sent, `OperationInvalidError` for
   * an extension of another shape.
   */
  resolve(query: unknown, extensions: unknown): PersistedQueryResult | undefined;
  /**
   * Keeps a text for its hash, as `resolve` checked it. The runtime calls it for a query that was
   * parsed, is valid and is within the limits, so no request fills the memory with texts that never
   * run. The least used ones are forgotten first, past `GRAPHQL_PERSISTED_MAX_QUERIES` texts or
   * `GRAPHQL_PERSISTED_MAX_BYTES` in all; a text of more than a tenth of these bytes is not kept.
   */
  keep(hash: string, query: string): void;
  /** Only for tests: forgets the queries kept. */
  $testReset(): void;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** One text takes at most this part of `GRAPHQL_PERSISTED_MAX_BYTES`. */
const MAX_SHARE = 10;

const SHA256_HEX = /^[0-9a-f]{64}$/i;

class PersistedQueriesImpl implements PersistedQueries {
  /** Texts by hash, the least used first (a `Map` keeps the order of insertion). */
  private readonly _queries = new Map<string, string>();
  /** The bytes of the texts kept, as `_bytesOf` counts them. */
  private _bytes = 0;

  resolve(query: unknown, extensions: unknown): PersistedQueryResult | undefined {
    const persisted = isRecord(extensions) ? extensions['persistedQuery'] : undefined;
    if (persisted === undefined) {
      return undefined;
    }
    const hasText = typeof query === 'string' && query !== '';
    const settings = config.get(GraphqlConfig);
    if (!settings.persistedQueries) {
      return hasText ? { query } : { error: new PersistedQueryNotSupportedError() };
    }
    const hash = isRecord(persisted) ? persisted['sha256Hash'] : undefined;
    if (
      !isRecord(persisted) ||
      persisted['version'] !== 1 ||
      typeof hash !== 'string' ||
      !SHA256_HEX.test(hash)
    ) {
      return {
        error: new OperationInvalidError({
          field: 'extensions.persistedQuery',
          expected: 'version 1 with the sha256Hash of the query',
        }),
      };
    }
    const key = hash.toLowerCase();
    if (!hasText) {
      const kept = this._queries.get(key);
      if (kept === undefined) {
        return { error: new PersistedQueryNotFoundError() };
      }
      // The most recently used goes last; the first is forgotten first.
      this._queries.delete(key);
      this._queries.set(key, kept);
      return { query: kept };
    }
    if (createHash('sha256').update(query).digest('hex') !== key) {
      return { error: new PersistedQueryMismatchError() };
    }
    return { query, persistedHash: key };
  }

  keep(hash: string, query: string): void {
    const {
      persistedQueries: isOn,
      persistedMaxQueries,
      persistedMaxBytes,
    } = config.get(GraphqlConfig);
    const bytes = this._bytesOf(query);
    if (!isOn || bytes > persistedMaxBytes / MAX_SHARE) {
      return;
    }
    this._forget(hash);
    this._queries.set(hash, query);
    this._bytes += bytes;
    for (const oldest of this._queries.keys()) {
      if (this._queries.size <= persistedMaxQueries && this._bytes <= persistedMaxBytes) {
        break;
      }
      this._forget(oldest);
    }
  }

  $testReset(): void {
    this._queries.clear();
    this._bytes = 0;
  }

  private _forget(hash: string): void {
    const query = this._queries.get(hash);
    if (query !== undefined) {
      this._queries.delete(hash);
      this._bytes -= this._bytesOf(query);
    }
  }

  /** The most a text takes in memory: two bytes a character. */
  private _bytesOf(query: string): number {
    return query.length * 2;
  }
}

/** The persisted queries of the process. */
export const persistedQueries: PersistedQueries = new PersistedQueriesImpl();
