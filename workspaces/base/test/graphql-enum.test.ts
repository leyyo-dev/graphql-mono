import { describe, expect, it } from 'vitest';
import { DeveloperError } from '@leyyo/core';
import { graphqlEnum, UnknownEnumNameError } from '@leyyo/graphql';

// samet-define:literal
const ITEMS = ['pending', 'in-progress', 'done', '2fa', 'x-2fa', 'true'] as const;
type Sample = (typeof ITEMS)[number];
const SampleItems: readonly [Sample, ...Sample[]] = ITEMS;

describe('[2.1] from', () => {
  it('[2.1.1] upper-cases the value and turns dashes into underscores', () => {
    expect(graphqlEnum.from('pending', 'in-progress', 'key-1')).toEqual([
      'PENDING',
      'IN_PROGRESS',
      'KEY_1',
    ]);
  });

  it('[2.1.2] prefixes a value that starts with a digit with an underscore', () => {
    expect(graphqlEnum.from('2fa', 'x-2fa')).toEqual(['_2FA', 'X_2FA']);
  });

  it('[2.1.3] keeps true, false and null valid as names', () => {
    expect(graphqlEnum.from('true', 'false', 'null')).toEqual(['TRUE', 'FALSE', 'NULL']);
  });

  it('[2.1.4] refuses a value that is not kebab-case nor uppercase or snake', () => {
    for (const value of ['', 'In-progress', '-x', 'x-', 'a--b', 'a.b']) {
      const error = (() => {
        try {
          graphqlEnum.from(value);
          return undefined;
        } catch (e) {
          return e;
        }
      })();
      expect(error, value).toBeInstanceOf(DeveloperError);
      expect((error as DeveloperError).code, value).toBe('leyyo.graphql.enum.invalid-value');
      expect((error as DeveloperError).params['value'], value).toBe(value);
    }
  });

  it('[2.1.5] answers an empty list for no values', () => {
    expect(graphqlEnum.from()).toEqual([]);
  });

  it('[2.1.6] keeps uppercase country codes as they are; mixed-case values are refused', () => {
    expect(graphqlEnum.from('TR', 'US')).toEqual(['TR', 'US']);
    expect(graphqlEnum.to(['TR', 'US'] as const, 'US', 'TR')).toEqual(['US', 'TR']);
    for (const value of ['Tr', 'IN-PROGRESS']) {
      expect(() => graphqlEnum.from(value), value).toThrow(DeveloperError);
    }
  });

  it('[2.1.7] keeps values fixed outside the org: uppercase and snake as they are, a space as _', () => {
    expect(graphqlEnum.from('UP', 'DOWN', 'DEGRADED')).toEqual(['UP', 'DOWN', 'DEGRADED']);
    expect(graphqlEnum.from('always_on', 'parentbased_traceidratio')).toEqual([
      'always_on',
      'parentbased_traceidratio',
    ]);
    expect(graphqlEnum.from('CASCADE', 'SET NULL', 'NO ACTION', 'SET_DEFAULT')).toEqual([
      'CASCADE',
      'SET_NULL',
      'NO_ACTION',
      'SET_DEFAULT',
    ]);
    expect(graphqlEnum.from('TUR', 'T', '2XX')).toEqual(['TUR', 'T', '_2XX']);
  });

  it('[2.1.8] refuses any other value that is not kebab-case', () => {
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
      const error = (() => {
        try {
          graphqlEnum.from(value);
          return undefined;
        } catch (e) {
          return e;
        }
      })();
      expect(error, value).toBeInstanceOf(DeveloperError);
      expect((error as DeveloperError).code, value).toBe('leyyo.graphql.enum.invalid-value');
    }
  });

  it('[2.1.9] refuses two values of one call that give the same name', () => {
    for (const values of [
      ['SET NULL', 'SET_NULL'],
      ['set-null', 'SET NULL'],
      ['up', 'UP'],
    ]) {
      const error = (() => {
        try {
          graphqlEnum.from(...values);
          return undefined;
        } catch (e) {
          return e;
        }
      })();
      expect(error, values.join()).toBeInstanceOf(DeveloperError);
      expect((error as DeveloperError).code).toBe('leyyo.graphql.enum.name-clash');
    }
    expect(graphqlEnum.from('UP', 'UP')).toEqual(['UP', 'UP']);
  });
});

describe('[2.2] to', () => {
  it('[2.2.1] turns names back into the values of the list', () => {
    const values: Sample[] = graphqlEnum.to(SampleItems, 'IN_PROGRESS', '_2FA', 'X_2FA', 'TRUE');
    expect(values).toEqual(['in-progress', '2fa', 'x-2fa', 'true']);
  });

  it('[2.2.2] is the inverse of from for every value', () => {
    expect(graphqlEnum.to(SampleItems, ...graphqlEnum.from(...SampleItems))).toEqual([
      ...SampleItems,
    ]);
  });

  it('[2.2.3] refuses a name of no value with UnknownEnumNameError (400)', () => {
    for (const name of ['UNKNOWN', 'in-progress', 'In_Progress', '2FA']) {
      expect(() => graphqlEnum.to(SampleItems, name), name).toThrow(UnknownEnumNameError);
    }
    const error = (() => {
      try {
        graphqlEnum.to(SampleItems, 'UNKNOWN');
        return undefined;
      } catch (e) {
        return e;
      }
    })() as UnknownEnumNameError;
    expect(error.params['name']).toBe('UNKNOWN');
    expect(error.params['$status']).toBe(400);
  });
  it('[2.2.4] turns the names of values fixed outside the org back, SET_NULL to SET NULL', () => {
    // samet-define:literal
    const ActionItems = ['CASCADE', 'SET NULL', 'NO ACTION', 'always_on'] as const;
    expect(graphqlEnum.to(ActionItems, 'SET_NULL', 'CASCADE', 'NO_ACTION', 'always_on')).toEqual([
      'SET NULL',
      'CASCADE',
      'NO ACTION',
      'always_on',
    ]);
    expect(() => graphqlEnum.to(ActionItems, 'SET NULL')).toThrow(UnknownEnumNameError);
  });
});
