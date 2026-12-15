import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  defineNamespace,
  ErrorDef,
  MultipleError,
  ServiceUnavailableError,
  toErrorResult,
  type HandlerResult,
} from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { graphqlErrors } from '@leyyo/graphql';
import { GraphQLError } from 'graphql';

const FQN = defineNamespace('test.graphql');

/** A batch of a sync whose 5xx is meant for the caller: which sources failed. */
@ErrorDef(FQN, {
  message: 'Some sources are unavailable',
  isShown: true,
})
class SourcesUnavailableError extends MultipleError {}

/** The failed result of a thrown error, as a transport answers it. */
function failed(thrown: unknown): HandlerResult & { readonly ok: false } {
  const result = toErrorResult(thrown);
  assert.equal(result.ok, false);
  return result;
}

describe('graphql errors', () => {
  afterEach(() => {
    graphqlErrors.$testReset();
  });

  test('[graphql-t252] a shown 5xx keeps its message and its items; a hidden one keeps neither', () => {
    const items = [
      new ServiceUnavailableError({ service: 'weather' }),
      new ServiceUnavailableError({ service: 'traffic' }),
    ];
    const shown = graphqlErrors.of(failed(SourcesUnavailableError.of(items)));
    assert.equal(shown.message, 'Some sources are unavailable');
    testMatch.like(shown.extensions, {
      name: 'test.graphql.SourcesUnavailableError',
      status: 503,
      items: [{ params: { service: 'weather' } }, { params: { service: 'traffic' } }],
    });
    const hidden = graphqlErrors.of(failed(MultipleError.of(items)));
    assert.equal(hidden.extensions['items'], undefined);
  });

  test('[graphql-t253] an error filter answers its own error; one that gives none or throws is skipped', () => {
    graphqlErrors.addFilter(() => {
      throw new GraphQLError('a broken filter');
    });
    graphqlErrors.addFilter(() => undefined);
    graphqlErrors.addFilter(({ error, standard, status }) =>
      status === 503
        ? new GraphQLError('Try again later', {
            cause: error,
            extensions: { ...standard.extensions, retryAfterSeconds: 30 },
          })
        : undefined,
    );
    const answered = graphqlErrors.of(failed(new ServiceUnavailableError({ service: 'weather' })));
    assert.equal(answered.message, 'Try again later');
    testMatch.like(answered.extensions, { status: 503, retryAfterSeconds: 30 });
    graphqlErrors.$testReset();
    const standard = graphqlErrors.of(failed(new ServiceUnavailableError({ service: 'weather' })));
    assert.equal(standard.extensions['retryAfterSeconds'], undefined);
  });
});
