import { DeveloperError } from '@leyyo/core';
import { UnknownEnumNameError } from './unknown-enum-name.error.ts';

/**
 * Converts the values of literals and string enums to GraphQL enum names and back. GraphQL enum
 * values must be names (`[_A-Za-z][_0-9A-Za-z]*`), so the kebab-case `'in-progress'` is published
 * as `IN_PROGRESS`. Values fixed outside the org (the leyyo literal rule: country codes, health
 * states, OpenTelemetry values, the ORMs' referential actions) keep their form: an uppercase or
 * snake value is its own name (`'TR'` → `TR`, `'UP'` → `UP`, `'always_on'` → `always_on`), and an
 * uppercase value of words joined by single spaces gets `_` for each space (`'SET NULL'` →
 * `SET_NULL`). The conversion is one to one; front ends follow the same rule.
 */
export interface GraphqlEnum {
  /**
   * The GraphQL names of the values:
   * - kebab-case: upper case, `-` → `_`: `'in-progress'` → `'IN_PROGRESS'`;
   * - uppercase words joined by `_` or single spaces: as they are, a space → `_`: `'TR'` → `'TR'`,
   *   `'SET NULL'` → `'SET_NULL'`;
   * - lowercase snake (at least one `_`): as it is: `'always_on'` → `'always_on'`;
   *
   * and a leading `_` when the name would start with a digit (`'2fa'` → `'_2FA'`). Any other value
   * is a `DeveloperError` (`leyyo.graphql.enum.invalid-value`); two values of one call that give
   * the same name are a `DeveloperError` too (`leyyo.graphql.enum.name-clash`).
   */
  from(...values: string[]): string[];
  /**
   * The values of the names, checked against `items` (the `{Domain}Items` of a literal):
   * `'IN_PROGRESS'` → `'in-progress'`, `'SET_NULL'` → `'SET NULL'`. A name of no value is an
   * `UnknownEnumNameError` (400).
   */
  to<L extends string>(items: readonly L[], ...names: string[]): L[];
}

const KEBAB_CASE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
// Values fixed outside the org (lit.2.1): uppercase words joined by `_` or a single space
// (`UP`, `TR`, `SET NULL`, `NO_ACTION`), or lowercase snake with at least one `_` (`always_on`).
const UPPER_CASE = /^[A-Z0-9]+([ _][A-Z0-9]+)*$/;
const SNAKE_CASE = /^[a-z0-9]+(_[a-z0-9]+)+$/;

class GraphqlEnumImpl implements GraphqlEnum {
  from(...values: string[]): string[] {
    const names = values.map((v) => this._name(v));
    const seen = new Map<string, string>();
    names.forEach((name, index) => {
      const value = values[index] ?? '';
      const other = seen.get(name);
      if (other !== undefined && other !== value) {
        throw new DeveloperError(
          'leyyo.graphql.enum.name-clash',
          `'${other}' and '${value}' both have the GraphQL enum name ${name}`,
          {
            name,
            values: [other, value],
            hint: 'Every value of a literal or enum needs a GraphQL enum name of its own, or the name would not convert back.',
            fix: 'Keep one form of the value in the list (kebab-case or the form fixed outside the org), not both.',
          },
        );
      }
      seen.set(name, value);
    });
    return names;
  }

  to<L extends string>(items: readonly L[], ...names: string[]): L[] {
    const itemNames = this.from(...items);
    const byName = new Map(items.map((i, index) => [itemNames[index], i]));
    return names.map((name) => {
      const value = byName.get(name);
      if (value === undefined) {
        throw new UnknownEnumNameError({ name });
      }
      return value;
    });
  }

  /** The GraphQL name of one value; neither form starts with `_` or `-`, so a leading `_` comes only from the digit prefix. */
  private _name(value: string): string {
    let name: string;
    if (KEBAB_CASE.test(value)) {
      name = value.toUpperCase().replaceAll('-', '_');
    } else if (UPPER_CASE.test(value)) {
      name = value.replaceAll(' ', '_');
    } else if (SNAKE_CASE.test(value)) {
      name = value;
    } else {
      throw new DeveloperError(
        'leyyo.graphql.enum.invalid-value',
        `'${value}' is neither kebab-case nor an uppercase or snake value, so it has no GraphQL enum name`,
        {
          value,
          hint: 'A GraphQL enum name is the kebab-case value in upper case with _ for -, or an uppercase or snake value as it is (a space between uppercase words becomes _); a value of another form has no such name and would not convert back.',
          fix: "Write the literal or enum values in kebab-case ('in-progress'), or keep a value fixed outside the org in its own uppercase or snake form ('UP', 'SET NULL', 'always_on'), as the leyyo literal rule asks.",
        },
      );
    }
    return /^[0-9]/.test(name) ? `_${name}` : name;
  }
}

/** Converts literal and enum values to GraphQL enum names and back. */
export const graphqlEnum: GraphqlEnum = new GraphqlEnumImpl();
