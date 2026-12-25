import { createHash } from 'node:crypto';
import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { persistedQueries } from '@leyyo/graphql';

const extensionsOf = (query: string): unknown => ({
  persistedQuery: { version: 1, sha256Hash: createHash('sha256').update(query).digest('hex') },
});

/** Sends a text with its hash and keeps it, as the runtime does for one that can run. */
const send = (query: string): void => {
  const found = persistedQueries.resolve(query, extensionsOf(query));
  assert.ok(found !== undefined && 'query' in found && found.persistedHash !== undefined);
  persistedQueries.keep(found.persistedHash, found.query);
};

afterEach(() => {
  persistedQueries.$testReset();
  config.$testReset();
});

describe('persistedQueries', () => {
  test('[graphql-t260] keeps at most GRAPHQL_PERSISTED_MAX_QUERIES, the least used forgotten first', () => {
    config.load({ sources: [testTool.source({ GRAPHQL_PERSISTED_MAX_QUERIES: '2' })] });
    assert.equal(persistedQueries.resolve('{ a }', { other: true }), undefined);
    for (const query of ['{ a }', '{ b }']) {
      send(query);
    }
    // Using { a } makes { b } the least used; { c } pushes it out.
    persistedQueries.resolve(undefined, extensionsOf('{ a }'));
    send('{ c }');
    testMatch.same(persistedQueries.resolve(undefined, extensionsOf('{ a }')), { query: '{ a }' });
    const gone = persistedQueries.resolve(undefined, extensionsOf('{ b }'));
    assert.ok(gone !== undefined && 'error' in gone);
    assert.equal(gone.error.constructor.name, 'PersistedQueryNotFoundError');
  });

  test('[graphql-t267] keeps at most GRAPHQL_PERSISTED_MAX_BYTES in all, and no text of more than a tenth of them', () => {
    config.load({ sources: [testTool.source({ GRAPHQL_PERSISTED_MAX_BYTES: '2000' })] });
    const isKept = (query: string): boolean => {
      const found = persistedQueries.resolve(undefined, extensionsOf(query));
      return found !== undefined && 'query' in found;
    };
    // 100 characters are 200 bytes: ten of them fit.
    const texts = Array.from({ length: 12 }, (_, i) => `{ f${String(i)} }`.padEnd(100));
    texts.forEach(send);
    testMatch.same(
      texts.map(isKept),
      texts.map((_, i) => i >= 2),
    );
    const long = '{ a }'.padEnd(101);
    send(long);
    assert.equal(isKept(long), false);
    assert.equal(isKept(texts[11] ?? ''), true);
  });
});
