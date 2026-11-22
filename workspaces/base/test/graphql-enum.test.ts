import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { DeveloperError } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { graphqlEnum, UnknownEnumNameError } from '@leyyo/graphql';

// leyyo-define:literal
const ITEMS = ['pending', 'in-progress', 'done', '2fa', 'x-2fa', 'true'] as const;
type Sample = (typeof ITEMS)[number];
const SampleItems: readonly [Sample, ...Sample[]] = ITEMS;

describe('from', () => {
  test('[graphql-t80] upper-cases the value and turns dashes into underscores', () => {
    testMatch.same(graphqlEnum.from('pending', 'in-progress', 'key-1'), [
      'PENDING',
      'IN_PROGRESS',
      'KEY_1',
    ]);
  });

  test('[graphql-t81] prefixes a value that starts with a digit with an underscore', () => {
    testMatch.same(graphqlEnum.from('2fa', 'x-2fa'), ['_2FA', 'X_2FA']);
  });

  test('[graphql-t82] keeps true, false and null valid as names', () => {
    testMatch.same(graphqlEnum.from('true', 'false', 'null'), ['TRUE', 'FALSE', 'NULL']);
  });

  test('[graphql-t83] refuses a value that is not kebab-case nor uppercase or snake', () => {
    for (const value of ['', 'In-progress', '-x', 'x-', 'a--b', 'a.b']) {
      const error = testTool.errorOf(() => graphqlEnum.from(value));
      assert.ok(error instanceof DeveloperError, value);
      assert.equal(error.code, 'leyyo.graphql.enum.invalid-value', value);
      assert.equal(error.params['value'], value, value);
    }
  });

  test('[graphql-t84] answers an empty list for no values', () => {
    testMatch.same(graphqlEnum.from(), []);
  });

  test('[graphql-t85] keeps uppercase country codes as they are; mixed-case values are refused', () => {
    testMatch.same(graphqlEnum.from('TR', 'US'), ['TR', 'US']);
    testMatch.same(graphqlEnum.to(['TR', 'US'] as const, 'US', 'TR'), ['US', 'TR']);
    for (const value of ['Tr', 'IN-PROGRESS']) {
      assert.throws(() => graphqlEnum.from(value), DeveloperError, value);
    }
  });

  test('[graphql-t86] keeps values fixed outside the org: uppercase and snake as they are, a space as _', () => {
    testMatch.same(graphqlEnum.from('UP', 'DOWN', 'DEGRADED'), ['UP', 'DOWN', 'DEGRADED']);
    testMatch.same(graphqlEnum.from('always_on', 'parentbased_traceidratio'), [
      'always_on',
      'parentbased_traceidratio',
    ]);
    testMatch.same(graphqlEnum.from('CASCADE', 'SET NULL', 'NO ACTION', 'SET_DEFAULT'), [
      'CASCADE',
      'SET_NULL',
      'NO_ACTION',
      'SET_DEFAULT',
    ]);
    testMatch.same(graphqlEnum.from('TUR', 'T', '2XX'), ['TUR', 'T', '_2XX']);
  });

  test('[graphql-t87] refuses any other value that is not kebab-case', () => {
    for (const value of [
      'SET  NULL',
      'SET-NULL',
      ' UP',
      'UP ',
      'Set null',
      'always_On',
      '_x',
      'x_',
    ]) {
      const error = testTool.errorOf(() => graphqlEnum.from(value));
      assert.ok(error instanceof DeveloperError, value);
      assert.equal(error.code, 'leyyo.graphql.enum.invalid-value', value);
    }
  });

  test('[graphql-t88] refuses two values of one call that give the same name', () => {
    for (const values of [
      ['SET NULL', 'SET_NULL'],
      ['set-null', 'SET NULL'],
      ['up', 'UP'],
    ]) {
      const error = testTool.errorOf(() => graphqlEnum.from(...values));
      assert.ok(error instanceof DeveloperError, values.join());
      assert.equal(error.code, 'leyyo.graphql.enum.name-clash');
    }
    testMatch.same(graphqlEnum.from('UP', 'UP'), ['UP', 'UP']);
  });
});

describe('to', () => {
  test('[graphql-t89] turns names back into the values of the list', () => {
    const values: Sample[] = graphqlEnum.to(SampleItems, 'IN_PROGRESS', '_2FA', 'X_2FA', 'TRUE');
    testMatch.same(values, ['in-progress', '2fa', 'x-2fa', 'true']);
  });

  test('[graphql-t90] is the inverse of from for every value', () => {
    testMatch.same(graphqlEnum.to(SampleItems, ...graphqlEnum.from(...SampleItems)), [
      ...SampleItems,
    ]);
  });

  test('[graphql-t91] refuses a name of no value with UnknownEnumNameError (400)', () => {
    for (const name of ['UNKNOWN', 'in-progress', 'In_Progress', '2FA']) {
      assert.throws(() => graphqlEnum.to(SampleItems, name), UnknownEnumNameError, name);
    }
    const error = testTool.errorOf(() =>
      graphqlEnum.to(SampleItems, 'UNKNOWN'),
    ) as UnknownEnumNameError;
    assert.equal(error.params['name'], 'UNKNOWN');
    assert.equal(error.params['$status'], 400);
  });
  test('[graphql-t92] turns the names of values fixed outside the org back, SET_NULL to SET NULL', () => {
    // leyyo-define:literal
    const ActionItems = ['CASCADE', 'SET NULL', 'NO ACTION', 'always_on'] as const;
    testMatch.same(graphqlEnum.to(ActionItems, 'SET_NULL', 'CASCADE', 'NO_ACTION', 'always_on'), [
      'SET NULL',
      'CASCADE',
      'NO ACTION',
      'always_on',
    ]);
    assert.throws(() => graphqlEnum.to(ActionItems, 'SET NULL'), UnknownEnumNameError);
  });
});
