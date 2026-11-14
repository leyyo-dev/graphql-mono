import { DeveloperError } from '@leyyo/core';
import { UnknownEnumNameError } from './unknown-enum-name.error.ts';

/**
 * Converts the kebab-case values of literals and string enums to GraphQL enum names and back.
 * GraphQL enum values must be names (`[_A-Za-z][_0-9A-Za-z]*`), so `'in-progress'` is published
 * as `IN_PROGRESS`. Country codes (ISO 3166-1 alpha-2, the uppercase exception of the leyyo
 * literal rule) are names already and stay as they are: `'TR'` → `TR`. The conversion is one to
 * one; front ends follow the same rule.
 */
export interface GraphqlEnum {
  /**
   * The GraphQL names of the values: upper case, `-` → `_`, and a leading `_` when the value
   * starts with a digit: `'in-progress'` → `'IN_PROGRESS'`, `'2fa'` → `'_2FA'`; a country code as
   * it is: `'TR'` → `'TR'`. Any other value that is not kebab-case is a `DeveloperError`
   * (`leyyo.graphql.enum.invalid-value`).
   */
  from(...values: string[]): string[];
  /**
   * The values of the names, checked against `items` (the `{Domain}Items` of a literal):
   * `'IN_PROGRESS'` → `'in-progress'`. A name of no value is an `UnknownEnumNameError` (400).
   */
  to<L extends string>(items: readonly L[], ...names: string[]): L[];
}

const KEBAB_CASE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
// An ISO 3166-1 alpha-2 country code, the only uppercase literal value the leyyo rules allow.
const COUNTRY_CODE = /^[A-Z]{2}$/;

class GraphqlEnumImpl implements GraphqlEnum {
  from(...values: string[]): string[] {
    return values.map((v) => this._name(v));
  }

  to<L extends string>(items: readonly L[], ...names: string[]): L[] {
    const byName = new Map(items.map((i) => [this._name(i), i]));
    return names.map((name) => {
      const value = byName.get(name);
      if (value === undefined) {
        throw new UnknownEnumNameError({ name });
      }
      return value;
    });
  }

  /** The GraphQL name of one value; a kebab-case value never starts with `-`, so a leading `_` comes only from the digit prefix. */
  private _name(value: string): string {
    if (COUNTRY_CODE.test(value)) {
      return value;
    }
    if (!KEBAB_CASE.test(value)) {
      throw new DeveloperError(
        'leyyo.graphql.enum.invalid-value',
        `'${value}' is not kebab-case, so it has no GraphQL enum name`,
        {
          value,
          hint: 'A GraphQL enum name is the kebab-case value in upper case with _ for -, or a two-letter country code as it is; a value of another form has no such name and would not convert back.',
          fix: "Write the literal or enum values in kebab-case ('in-progress'), or as uppercase ISO 3166-1 alpha-2 country codes ('TR'), as the leyyo literal rule asks.",
        },
      );
    }
    const name = value.toUpperCase().replaceAll('-', '_');
    return /^[0-9]/.test(name) ? `_${name}` : name;
  }
}

/** Converts literal and enum values to GraphQL enum names and back. */
export const graphqlEnum: GraphqlEnum = new GraphqlEnumImpl();
