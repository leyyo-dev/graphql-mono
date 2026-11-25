import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  IntrospectionOffError,
  MutationOverGetError,
  OperationInvalidError,
  QueryTooDeepError,
  QueryTooLargeError,
  QueryTooLongError,
  UnknownEnumNameError,
} from '@leyyo/graphql';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

// Every exported error class has an en text (the leyyo `txt` rule).
const texts = en as Record<string, Record<string, string> | undefined>;

describe('en texts', () => {
  test('[graphql-t141] every error class has a text', () => {
    const errors = texts['leyyo.graphql.error'] ?? {};
    for (const cls of [
      UnknownEnumNameError,
      QueryTooDeepError,
      QueryTooLargeError,
      QueryTooLongError,
      IntrospectionOffError,
      OperationInvalidError,
      MutationOverGetError,
    ]) {
      assert.equal(typeof errors[cls.name], 'string', cls.name);
    }
  });
});
