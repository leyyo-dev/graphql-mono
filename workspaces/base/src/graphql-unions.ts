import { DeveloperError, type AnyClass } from '@leyyo/core';

/** A GraphQL name: a letter or `_` first, then letters, digits or `_`. */
const GRAPHQL_NAME = /^[_A-Za-z][_0-9A-Za-z]*$/;

/**
 * The names of GraphQL unions. A union of object types (told apart by `variants` of
 * `@leyyo/core`) is named after its members (`BikeOrPart`) unless it is named here, by its
 * members: a union has no class of its own to carry a decorator, and wherever the same members
 * meet it is the same union.
 */
export interface GraphqlUnions {
  /**
   * Names the union of these member classes, in any order: `graphqlUnions.name('SearchResult',
   * [BikeDto, PartDto])`. Written once, next to the `variants` of the members, before the schema
   * is built.
   * @throws {DeveloperError} `leyyo.graphql.invalid-name` for a name GraphQL does not take,
   * `leyyo.graphql.union-name-conflict` for a name of other members or other names of the same
   * members.
   */
  name(name: string, members: readonly AnyClass[]): void;
  /** The name given to the union of exactly these members; `undefined` without one. */
  nameOf(members: readonly AnyClass[]): string | undefined;
}

class GraphqlUnionsImpl implements GraphqlUnions {
  private readonly _names: { readonly name: string; readonly members: ReadonlySet<AnyClass> }[] =
    [];

  name(name: string, members: readonly AnyClass[]): void {
    if (!GRAPHQL_NAME.test(name) || name.startsWith('__')) {
      throw new DeveloperError('leyyo.graphql.invalid-name', `${name} is no GraphQL name`, {
        name,
        hint: 'A GraphQL name is a letter or _ followed by letters, digits or _, and never starts with __.',
        fix: "Give a name such as graphqlUnions.name('SearchResult', [BikeDto, PartDto]).",
      });
    }
    const set = new Set(members);
    const same = this._names.find((n) => n.name === name || this._isSame(n.members, set));
    if (same !== undefined) {
      if (same.name === name && this._isSame(same.members, set)) {
        return;
      }
      throw new DeveloperError(
        'leyyo.graphql.union-name-conflict',
        `The union ${name} clashes with the union ${same.name}`,
        {
          name,
          other: same.name,
          hint: 'One set of members is one union, with one name; one name is one set of members.',
          fix: 'Keep one graphqlUnions.name(...) call per union.',
        },
      );
    }
    this._names.push({ name, members: set });
  }

  nameOf(members: readonly AnyClass[]): string | undefined {
    const set = new Set(members);
    return this._names.find((n) => this._isSame(n.members, set))?.name;
  }

  /** Whether two sets hold the same classes. */
  private _isSame(a: ReadonlySet<AnyClass>, b: ReadonlySet<AnyClass>): boolean {
    return a.size === b.size && [...a].every((c) => b.has(c));
  }
}

/** The names of GraphQL unions, by their members. */
export const graphqlUnions: GraphqlUnions = new GraphqlUnionsImpl();
