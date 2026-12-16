import {
  getNamedType,
  isInterfaceType,
  isLeafType,
  isObjectType,
  Kind,
  valueFromASTUntyped,
  type DocumentNode,
  type FieldNode,
  type GraphQLField,
  type GraphQLNamedType,
  type GraphQLSchema,
  type OperationDefinitionNode,
  type SelectionSetNode,
} from 'graphql';
import { originOf } from './schema-builder.ts';

/** The arguments whose value multiplies the cost of what a field asks below it, the first given. */
const SIZE_ARGS: readonly string[] = ['first', 'last', 'limit'];

/**
 * The cost of a GraphQL operation (`GRAPHQL_MAX_COST`), before it runs: each field that is not a
 * scalar or an enum weighs 1, or the `cost` its resolver's decorator gives; a field's `first`,
 * `last` or `limit` (a literal or a variable) multiplies the cost of what is asked below it. The
 * schema's own fields (`__schema`, `__type`, `__typename`) cost nothing.
 * @internal
 */
export interface QueryCost {
  /**
   * The cost of `operation`, measured within the depth and field limits checked before; each
   * fragment is measured once.
   * @param schema - The schema the operation runs on.
   * @param document - The parsed request, for its fragments.
   * @param operation - The operation to measure.
   * @param variables - The variables of the request, for a size given by a variable.
   */
  of(
    schema: GraphQLSchema,
    document: DocumentNode,
    operation: OperationDefinitionNode,
    variables: Readonly<Record<string, unknown>> | undefined,
  ): number;
}

/** What one measure needs: the schema, the fragments and the variables of its request. */
interface Measure {
  readonly schema: GraphQLSchema;
  readonly fragments: ReadonlyMap<string, { readonly on: string; readonly set: SelectionSetNode }>;
  readonly variables: Readonly<Record<string, unknown>>;
  /** The cost of each fragment measured, by name. */
  readonly measured: Map<string, number>;
}

class QueryCostImpl implements QueryCost {
  of(
    schema: GraphQLSchema,
    document: DocumentNode,
    operation: OperationDefinitionNode,
    variables: Readonly<Record<string, unknown>> | undefined,
  ): number {
    const root = schema.getRootType(operation.operation);
    if (root === undefined || root === null) {
      return 0;
    }
    const fragments = new Map(
      document.definitions.flatMap((d) =>
        d.kind === Kind.FRAGMENT_DEFINITION
          ? [[d.name.value, { on: d.typeCondition.name.value, set: d.selectionSet }] as const]
          : [],
      ),
    );
    const defaults = Object.fromEntries(
      (operation.variableDefinitions ?? []).flatMap((d) =>
        d.defaultValue === undefined
          ? []
          : [[d.variable.name.value, valueFromASTUntyped(d.defaultValue)]],
      ),
    );
    return this._set(
      { schema, fragments, variables: { ...defaults, ...variables }, measured: new Map() },
      operation.selectionSet,
      root,
    );
  }

  /** The cost of a selection set on `type`. */
  private _set(
    measure: Measure,
    set: SelectionSetNode,
    type: GraphQLNamedType | undefined,
  ): number {
    let cost = 0;
    for (const selection of set.selections) {
      if (selection.kind === Kind.FIELD) {
        cost += this._field(measure, selection, type);
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        const on = selection.typeCondition?.name.value;
        cost += this._set(
          measure,
          selection.selectionSet,
          on === undefined ? type : measure.schema.getType(on),
        );
      } else {
        cost += this._fragment(measure, selection.name.value);
      }
    }
    return cost;
  }

  /** The cost of a named fragment, measured once; validation refused cycles before. */
  private _fragment(measure: Measure, name: string): number {
    const known = measure.measured.get(name);
    if (known !== undefined) {
      return known;
    }
    const fragment = measure.fragments.get(name);
    const cost =
      fragment === undefined
        ? 0
        : this._set(measure, fragment.set, measure.schema.getType(fragment.on));
    measure.measured.set(name, cost);
    return cost;
  }

  /** The weight of a field and the cost of what it asks below it, times its size. */
  private _field(measure: Measure, node: FieldNode, parent: GraphQLNamedType | undefined): number {
    if (node.name.value.startsWith('__')) {
      return 0;
    }
    const field = this._fieldOf(parent, node.name.value);
    if (field === undefined) {
      return 0;
    }
    const type = getNamedType(field.type);
    const weight = originOf(field)?.cost ?? (isLeafType(type) ? 0 : 1);
    const below = node.selectionSet === undefined ? 0 : this._set(measure, node.selectionSet, type);
    return weight + this._sizeOf(measure, node) * below;
  }

  private _fieldOf(
    parent: GraphQLNamedType | undefined,
    name: string,
  ): GraphQLField<unknown, unknown> | undefined {
    return isObjectType(parent) || isInterfaceType(parent) ? parent.getFields()[name] : undefined;
  }

  /** The value of the first of `first`, `last` and `limit` the field gives, a whole number; else 1. */
  private _sizeOf(measure: Measure, node: FieldNode): number {
    for (const name of SIZE_ARGS) {
      const arg = node.arguments?.find((a) => a.name.value === name);
      if (arg === undefined) {
        continue;
      }
      // Untyped: a size may be published as `Int` or as `Float`.
      const value = valueFromASTUntyped(arg.value, measure.variables);
      return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 1;
    }
    return 1;
  }
}

/** The cost of an operation (`GRAPHQL_MAX_COST`). */
export const queryCost: QueryCost = new QueryCostImpl();
