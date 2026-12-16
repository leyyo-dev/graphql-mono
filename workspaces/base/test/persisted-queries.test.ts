import { createHash } from 'node:crypto';
import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { persistedQueries } from '@leyyo/graphql';

const extensionsOf = (query: string): unknown => ({
  persistedQuery: { version: 1, sha256Hash: createHash('sha256').update(query).digest('hex') },
});

afterEach(() => {
  persistedQueries.$testReset();
  config.$testReset();
});

describe('persistedQueries', () => {
  test('[graphql-t260] keeps at most GRAPHQL_PERSISTED_MAX_QUERIES, the least used forgotten first', () => {
    config.load({ sources: [testTool.source({ GRAPHQL_PERSISTED_MAX_QUERIES: '2' })] });
    assert.equal(persistedQueries.resolve('{ a }', { other: true }), undefined);
    for (const query of ['{ a }', '{ b }']) {
      persistedQueries.resolve(query, extensionsOf(query));
    }
    // Using { a } makes { b } the least used; { c } pushes it out.
    persistedQueries.resolve(undefined, extensionsOf('{ a }'));
    persistedQueries.resolve('{ c }', extensionsOf('{ c }'));
    testMatch.same(persistedQueries.resolve(undefined, extensionsOf('{ a }')), { query: '{ a }' });
    const gone = persistedQueries.resolve(undefined, extensionsOf('{ b }'));
    assert.ok(gone !== undefined && 'error' in gone);
    assert.equal(gone.error.constructor.name, 'PersistedQueryNotFoundError');
  });
});
