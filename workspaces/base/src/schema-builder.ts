import {
  classOfNode,
  DeveloperError,
  fieldAccess,
  fieldsOf,
  findByFqn,
  formatType,
  genericsOf,
  getFqn,
  resolveType,
  substituteType,
  toNode,
  unionType,
  type AnyClass,
  type FieldSpec,
  type TypeNode,
} from '@leyyo/core';
import {
  GraphQLBoolean,
  GraphQLEnumType,
  GraphQLFloat,
  GraphQLInputObjectType,
  GraphQLInt,
  GraphQLList,
  GraphQLNonNull,
  GraphQLObjectType,
  GraphQLScalarType,
  GraphQLSchema,
  GraphQLString,
  type GraphQLFieldConfig,
  type GraphQLFieldConfigArgumentMap,
  type GraphQLFieldResolver,
  type GraphQLInputType,
  type GraphQLNamedType,
  type GraphQLOutputType,
  type GraphQLType,
} from 'graphql';
import { graphqlEnum } from './graphql-enum.ts';
import { resolversOf, type GraphqlEndpoint } from './resolver.ts';

/** Options of `schemaBuilder.build`. */
export interface SchemaBuildOptions {
  /**
   * The resolve function of a resolver method's field; without it the fields have none (a schema
   * for documents and tests). The executor gives one that runs the method's handler plan.
   */
  readonly resolve?: (endpoint: GraphqlEndpoint) => GraphQLFieldResolver<unknown, unknown>;
}

/** Builds the GraphQL schema of a service from its resolver classes. */
export interface SchemaBuilder {
  /**
   * The schema of the resolvers: `Query` and `Mutation` from their `@GraphqlQuery` and
   * `@GraphqlMutation` methods, the types of their `@Input` and `@Output` DTOs, and the fields of
   * `@GraphqlField` on the types of their resolvers. Names follow `docs/design.md` ("Schema
   * names"): a clash never fails, it gets a numbered name (`Order001`).
   * @throws {DeveloperError} `leyyo.graphql.no-query` when no resolver has a `@GraphqlQuery`
   * (GraphQL needs one), and the errors of `resolversOf`.
   */
  build(resolvers: readonly AnyClass[], options?: SchemaBuildOptions): GraphQLSchema;
}

/** Which side a type describes: arguments are input types, results output types. */
type Direction = 'input' | 'output';

/** An ISO 8601 time in UTC: dates are sent as text and read as text; the input pipeline casts them. */
const DATE_TIME = new GraphQLScalarType({
  name: 'DateTime',
  description: 'An ISO 8601 time in UTC, e.g. 2026-11-06T09:30:00.000Z',
  coerceOutputValue: (value) => (value instanceof Date ? value.toISOString() : value),
  coerceInputValue: (value) => value,
});

/** Any JSON value: maps, records, unknown values and unions of several types. */
const JSON_SCALAR = new GraphQLScalarType({
  name: 'JSON',
  description: 'Any JSON value',
  coerceOutputValue: (value) => value,
  coerceInputValue: (value) => value,
});

/** The built-in types of leyyo/core that are GraphQL scalars. */
const SCALARS: Readonly<Record<string, GraphQLScalarType>> = {
  string: GraphQLString,
  text: GraphQLString,
  integer: GraphQLInt,
  number: GraphQLFloat,
  boolean: GraphQLBoolean,
  date: DATE_TIME,
};

/** Scalars of other registered types, by the `type` of their JSON Schema. */
const JSON_SCHEMA_SCALARS: Readonly<Record<string, GraphQLScalarType>> = {
  string: GraphQLString,
  integer: GraphQLInt,
  number: GraphQLFloat,
  boolean: GraphQLBoolean,
};

const JSON_TYPES = new Set(['unknown', 'any', 'object', 'Map', 'Record']);
const COLLECTIONS = new Set(['Array', 'List', 'Set']);

/** Names a schema always has; a type with one of them gets a numbered name. */
const RESERVED = ['Query', 'Mutation', 'Subscription', 'String', 'Int', 'Float', 'Boolean', 'ID'];

const isUndefined = (node: TypeNode): boolean => node.kind === 'ref' && node.name === 'undefined';

/** The state of one build: the types made so far, the names taken and the counters. */
class SchemaBuild {
  private readonly _types = new Map<string, GraphQLNamedType>();
  private readonly _names = new Set<string>([...RESERVED, DATE_TIME.name, JSON_SCALAR.name]);
  private readonly _fields = new Map<AnyClass, GraphqlEndpoint[]>();
  private readonly _defaults = new Map<AnyClass, Readonly<Record<string, unknown>>>();
  private _clashes = 0;
  private _generics = 0;

  constructor(
    private readonly _resolvers: readonly AnyClass[],
    private readonly _options: SchemaBuildOptions,
  ) {}

  schema(): GraphQLSchema {
    const endpoints = this._resolvers.flatMap((cls) => resolversOf(cls));
    for (const endpoint of endpoints) {
      if (endpoint.parent !== undefined) {
        const own = this._fields.get(endpoint.parent) ?? [];
        own.push(endpoint);
        this._fields.set(endpoint.parent, own);
      }
    }
    const query = this._root(
      'Query',
      endpoints.filter((e) => e.kind === 'query'),
    );
    if (query === undefined) {
      throw new DeveloperError(
        'leyyo.graphql.no-query',
        'A GraphQL schema needs at least one @GraphqlQuery',
        { resolvers: this._resolvers.map((cls) => cls.name) },
      );
    }
    const mutation = this._root(
      'Mutation',
      endpoints.filter((e) => e.kind === 'mutation'),
    );
    // The types of field resolvers are in the schema also when no result refers to them.
    const types = [...this._fields.keys()].map((cls) =>
      this._class(cls, toNode(cls) as TypeNode & { readonly kind: 'ref' }, 'output'),
    );
    return new GraphQLSchema({ query, ...(mutation === undefined ? {} : { mutation }), types });
  }

  private _root(
    name: string,
    endpoints: readonly GraphqlEndpoint[],
  ): GraphQLObjectType | undefined {
    if (endpoints.length === 0) {
      return undefined;
    }
    return new GraphQLObjectType({
      name,
      fields: () => Object.fromEntries(endpoints.map((e) => [e.name, this._endpointField(e)])),
    });
  }

  private _endpointField(endpoint: GraphqlEndpoint): GraphQLFieldConfig<unknown, unknown> {
    return {
      // A resolver call can fail on its own, so its field is nullable: the error nulls only it,
      // and the other fields of the answer stay (partial results).
      type:
        endpoint.result === undefined
          ? JSON_SCALAR
          : (this._nullable(this._type(endpoint.result, 'output')) as GraphQLOutputType),
      args: this._args(endpoint.input),
      ...(this._options.resolve === undefined ? {} : { resolve: this._options.resolve(endpoint) }),
    };
  }

  /** The arguments of a field: the fields of its `@Input` DTO, or one `input` of another type. */
  private _args(node: TypeNode | undefined): GraphQLFieldConfigArgumentMap {
    if (node === undefined) {
      return {};
    }
    const cls = node.kind === 'ref' ? (classOfNode(node) as AnyClass | undefined) : undefined;
    if (cls === undefined || node.kind !== 'ref') {
      return { input: { type: this._type(node, 'input') as GraphQLInputType } };
    }
    return Object.fromEntries(
      this._specsOf(cls, node.args).map(({ spec, node: field }) => [
        spec.name,
        this._inputField(cls, spec, field),
      ]),
    );
  }

  /**
   * An input field or argument: a field with a default (a class field initializer, e.g.
   * `limit = 20`) may be left out, so it carries the default when GraphQL can write it, and is
   * nullable otherwise; the input pipeline sets it.
   */
  private _inputField(
    cls: AnyClass,
    spec: FieldSpec,
    node: TypeNode,
  ): { readonly type: GraphQLInputType; readonly default?: { readonly value: unknown } } {
    const type = this._type(node, 'input') as GraphQLInputType;
    const value = this._defaultsOf(cls)[spec.name];
    if (value === undefined) {
      return { type };
    }
    return this._isLiteral(value)
      ? { type, default: { value } }
      : { type: this._nullable(type) as GraphQLInputType };
  }

  /** The values a new instance of the class has, by field: its defaults. */
  private _defaultsOf(cls: AnyClass): Readonly<Record<string, unknown>> {
    let known = this._defaults.get(cls);
    if (known === undefined) {
      try {
        known = { ...(new (cls as unknown as new () => object)() as Record<string, unknown>) };
      } catch {
        // A class that needs constructor arguments has no defaults to read.
        known = {};
      }
      this._defaults.set(cls, known);
    }
    return known;
  }

  /** Whether GraphQL can write the value as a default: a text, number, boolean or a list of them. */
  private _isLiteral(value: unknown): boolean {
    if (Array.isArray(value)) {
      return value.every((i) => this._isLiteral(i));
    }
    return ['string', 'number', 'boolean'].includes(typeof value);
  }

  /** The type without its outer non-null. */
  private _nullable(type: GraphQLType): GraphQLType {
    return type instanceof GraphQLNonNull ? (type.ofType as GraphQLType) : type;
  }

  /** A type with its nullability: non-null unless it allows `undefined`. */
  private _type(node: TypeNode, direction: Direction): GraphQLType {
    if (node.kind === 'union' && node.items.some(isUndefined)) {
      const present = node.items.filter((i) => !isUndefined(i));
      return this._bare(unionType(...present), direction);
    }
    return new GraphQLNonNull(this._bare(node, direction));
  }

  private _bare(node: TypeNode, direction: Direction): GraphQLNamedType | GraphQLList<GraphQLType> {
    switch (node.kind) {
      case 'array':
        return new GraphQLList(this._type(node.item, direction));
      case 'ref':
        return this._ref(node, direction);
      case 'literal':
        return this._literalScalar([node.value]);
      case 'union':
        return node.items.every((i) => i.kind === 'literal')
          ? this._literalScalar(node.items.map((i) => i.value))
          : JSON_SCALAR;
      case 'tuple':
      case 'intersection':
        return JSON_SCALAR;
    }
  }

  /** The scalar of inline literal values: their common JavaScript type, `JSON` otherwise. */
  private _literalScalar(values: readonly unknown[]): GraphQLScalarType {
    const kinds = new Set(values.map((v) => typeof v));
    const [kind] = kinds;
    if (kinds.size !== 1) {
      return JSON_SCALAR;
    }
    return kind === 'string'
      ? GraphQLString
      : kind === 'number'
        ? GraphQLFloat
        : kind === 'boolean'
          ? GraphQLBoolean
          : JSON_SCALAR;
  }

  private _ref(
    node: TypeNode & { readonly kind: 'ref' },
    direction: Direction,
  ): GraphQLNamedType | GraphQLList<GraphQLType> {
    const [item] = node.args;
    if (COLLECTIONS.has(node.name) && item !== undefined) {
      return new GraphQLList(this._type(item, direction));
    }
    const scalar = SCALARS[node.name];
    if (scalar !== undefined) {
      return scalar;
    }
    if (JSON_TYPES.has(node.name)) {
      return JSON_SCALAR;
    }
    const cls = classOfNode(node) as AnyClass | undefined;
    if (cls !== undefined) {
      return this._class(cls, node, direction);
    }
    const values = this._choicesOf(node.name);
    if (values !== undefined) {
      return this._enum(node.name, values);
    }
    return this._registered(node);
  }

  /** The values of a literal list or an enum object registered with the FQN, if it is one. */
  private _choicesOf(fqn: string): readonly (string | number)[] | undefined {
    const target = findByFqn(fqn);
    if (Array.isArray(target)) {
      return target as readonly (string | number)[];
    }
    if (typeof target !== 'object') {
      return undefined;
    }
    const entries = target as Readonly<Record<string, string | number>>;
    // TypeScript adds reverse entries (value → key) to numeric enums.
    return Object.entries(entries)
      .filter(([key, value]) => !(typeof value === 'string' && entries[value] === Number(key)))
      .map(([, value]) => value);
  }

  /** A registered type that is neither a class nor a choice: the scalar of its JSON Schema type. */
  private _registered(node: TypeNode & { readonly kind: 'ref' }): GraphQLScalarType {
    let type: unknown;
    try {
      type = resolveType(node.name).properties?.['json-schema']?.(node.args, {
        direction: 'output',
      })?.['type'];
    } catch {
      // An unknown name (an unbound type parameter) says nothing about its values.
      return JSON_SCALAR;
    }
    return (typeof type === 'string' ? JSON_SCHEMA_SCALARS[type] : undefined) ?? JSON_SCALAR;
  }

  private _enum(fqn: string, values: readonly (string | number)[]): GraphQLEnumType {
    const key = `enum:${fqn}`;
    const known = this._types.get(key);
    if (known !== undefined) {
      return known as GraphQLEnumType;
    }
    const type = new GraphQLEnumType({
      name: this._name(this._short(fqn)),
      values: Object.fromEntries(
        values.map((value) => [graphqlEnum.from(String(value))[0] ?? '', { value }]),
      ),
    });
    this._types.set(key, type);
    return type;
  }

  private _class(
    cls: AnyClass,
    node: TypeNode & { readonly kind: 'ref' },
    direction: Direction,
  ): GraphQLObjectType | GraphQLInputObjectType {
    const key = `${direction}:${formatType(node)}`;
    const known = this._types.get(key);
    if (known !== undefined) {
      return known as GraphQLObjectType | GraphQLInputObjectType;
    }
    const base = this._className(cls, node);
    const name = this._name(direction === 'input' ? `${base}Input` : base);
    const specs = (): readonly { spec: FieldSpec; node: TypeNode }[] =>
      this._specsOf(cls, node.args);
    const type =
      direction === 'input'
        ? new GraphQLInputObjectType({
            name,
            fields: () =>
              Object.fromEntries(
                specs().map(({ spec, node: field }) => [
                  spec.name,
                  this._inputField(cls, spec, field),
                ]),
              ),
          })
        : new GraphQLObjectType({
            name,
            fields: () => ({
              ...Object.fromEntries(
                specs()
                  // Never sent out (`@Exclude`), so never in an output type.
                  .filter(({ spec }) => !spec.exclude)
                  .map(({ spec, node: field }) => {
                    const type = this._type(field, 'output');
                    return [
                      spec.name,
                      {
                        type: (this._isDroppable(cls, spec)
                          ? this._nullable(type)
                          : type) as GraphQLOutputType,
                      },
                    ];
                  }),
              ),
              ...(node.args.length === 0
                ? Object.fromEntries(
                    (this._fields.get(cls) ?? []).map((e) => [e.name, this._endpointField(e)]),
                  )
                : {}),
            }),
          });
    this._types.set(key, type);
    return type;
  }

  /**
   * Whether the output pipeline may leave the field out at run time, so it must be nullable: it
   * is sent only in some views (`@Expose`), or only to some callers (`@CanView`, `@DenyView`).
   */
  private _isDroppable(cls: AnyClass, spec: FieldSpec): boolean {
    if (spec.expose !== undefined) {
      return true;
    }
    const rules = fieldAccess.rulesOf(cls).get(spec.name);
    return rules !== undefined && (rules.allow.has('view') || rules.deny.has('view'));
  }

  /** The fields of a DTO class with the generic parameters bound to `args`. */
  private _specsOf(
    cls: AnyClass,
    args: readonly TypeNode[],
  ): readonly { spec: FieldSpec; node: TypeNode }[] {
    const generics = genericsOf(cls);
    const bindings = new Map(generics.bound);
    generics.params.forEach((param, index) => {
      const arg = args[index];
      if (arg !== undefined) {
        bindings.set(param, arg);
      }
    });
    return fieldsOf(cls).map((spec) => ({
      spec,
      node: bindings.size === 0 ? spec.node : substituteType(spec.node, bindings),
    }));
  }

  /** The base name of a class type: its short name, after the names of its generic arguments. */
  private _className(cls: AnyClass, node: TypeNode & { readonly kind: 'ref' }): string {
    const name = this._genericName(cls, node);
    if (name !== undefined) {
      return name;
    }
    this._generics++;
    return `Generics${String(this._generics).padStart(3, '0')}`;
  }

  /** The name of a class type from its arguments' names; `undefined` when one has none. */
  private _genericName(
    cls: AnyClass,
    node: TypeNode & { readonly kind: 'ref' },
  ): string | undefined {
    const names: string[] = [];
    for (const arg of node.args) {
      const name = this._argName(arg);
      if (name === undefined) {
        return undefined;
      }
      names.push(name);
    }
    return `${names.join('')}${this._short(getFqn(cls) ?? cls.name)}`;
  }

  /** The name of a generic argument, if it has one: a scalar, a class, a literal or an enum. */
  private _argName(node: TypeNode): string | undefined {
    if (node.kind !== 'ref') {
      return undefined;
    }
    const scalar = SCALARS[node.name];
    if (scalar !== undefined) {
      return scalar.name;
    }
    const cls = classOfNode(node) as AnyClass | undefined;
    if (cls !== undefined) {
      return this._genericName(cls, node);
    }
    return this._choicesOf(node.name) === undefined ? undefined : this._short(node.name);
  }

  /** The last segment of an FQN, without a trailing `Dto`: `shop.order.OrderDto` → `Order`. */
  private _short(fqn: string): string {
    const last = fqn.slice(fqn.lastIndexOf('.') + 1);
    return last.length > 3 && last.endsWith('Dto') ? last.slice(0, -3) : last;
  }

  /** The name itself when it is free, otherwise the name and the next number of the counter. */
  private _name(base: string): string {
    let name = base;
    while (this._names.has(name)) {
      this._clashes++;
      name = `${base}${String(this._clashes).padStart(3, '0')}`;
    }
    this._names.add(name);
    return name;
  }
}

class SchemaBuilderImpl implements SchemaBuilder {
  build(resolvers: readonly AnyClass[], options: SchemaBuildOptions = {}): GraphQLSchema {
    return new SchemaBuild(resolvers, options).schema();
  }
}

/** Builds the GraphQL schema of a service from its resolver classes. */
export const schemaBuilder: SchemaBuilder = new SchemaBuilderImpl();
