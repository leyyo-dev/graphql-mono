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

  it('[2.1.4] refuses a value that is not kebab-case', () => {
    for (const value of ['', 'In-progress', 'in_progress', '-x', 'x-', 'a--b', 'a.b']) {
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

  it('[2.1.6] keeps uppercase country codes as they are; other uppercase values are refused', () => {
    expect(graphqlEnum.from('TR', 'US')).toEqual(['TR', 'US']);
    expect(graphqlEnum.to(['TR', 'US'] as const, 'US', 'TR')).toEqual(['US', 'TR']);
    for (const value of ['TUR', 'T', 'Tr', 'IN-PROGRESS']) {
      expect(() => graphqlEnum.from(value), value).toThrow(DeveloperError);
    }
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
});
