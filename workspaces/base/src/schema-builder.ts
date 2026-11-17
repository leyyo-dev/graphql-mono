import {
  classOfNode,
  DeveloperError,
  fieldGuard,
  fieldsOf,
  findByFqn,
  formatType,
  genericsOf,
  getFqn,
  resolveType,
  substituteType,
  toNode,
  unionType,
  variants,
  type VariantDiscriminator,
  type AnyClass,
  type FieldSpec,
  type TypeNode,
} from '@leyyo/core';
import {
  GraphQLBoolean,
  GraphQLEnumType,
  GraphQLDeferDirective,
  GraphQLFloat,
  GraphQLID,
  GraphQLInputObjectType,
  GraphQLInt,
  GraphQLList,
  GraphQLNonNull,
  GraphQLObjectType,
  GraphQLScalarType,
  GraphQLSchema,
  GraphQLStreamDirective,
  GraphQLString,
  GraphQLUnionType,
  specifiedDirectives,
  type GraphQLFieldConfig,
  type GraphQLFieldConfigArgumentMap,
  type GraphQLFieldResolver,
  type GraphQLInputFieldConfig,
  type GraphQLInputType,
  type GraphQLNamedType,
  type GraphQLOutputType,
  type GraphQLType,
} from 'graphql';
import { docOf, SchemaBuilder as JsonSchemaBuilder, type JsonSchema } from '@leyyo/doc';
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
   * The schema of the resolvers: `Query`, `Mutation` and `Subscription` from their
   * `@GraphqlQuery`, `@GraphqlMutation` and `@GraphqlSubscription` methods, the types of their `@Input` and `@Output` DTOs, and the fields of
   * `@GraphqlField` on the types of their resolvers. Names follow `docs/design.md` ("Schema
   * names"): a clash never fails, it gets a numbered name (`Order001`).
   * @throws {DeveloperError} `leyyo.graphql.no-query` when no resolver has a `@GraphqlQuery`
   * (GraphQL needs one), and the errors of `resolversOf`.
   */
  build(resolvers: readonly AnyClass[], options?: SchemaBuildOptions): GraphQLSchema;
}

/** Which side a type describes: arguments are input types, results output types. */
type Direction = 'input' | 'output';

/**
 * An ISO 8601 time in UTC: dates are sent as text and read as text; the input pipeline casts them.
 * @see ISO 8601
 */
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
  /** The JSON Schema of DTO fields, by side; pipes change a shape only on their own side. */
  private readonly _json: Readonly<Record<Direction, JsonSchemaBuilder>> = {
    input: new JsonSchemaBuilder({ direction: 'input' }),
    output: new JsonSchemaBuilder({ direction: 'output' }),
  };
  private readonly _jsonFields = new Map<string, ReadonlyMap<string, JsonSchema>>();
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
        {
          resolvers: this._resolvers.map((cls) => cls.name),
          hint: 'GraphQL requires a Query root type with at least one field; the root fields come from the @GraphqlQuery methods of the given resolvers.',
          fix: "Add a query to one of the resolvers:\n@GraphqlQuery()\n@Output('OrderDto[]')\norders(): Promise<OrderDto[]> { ... }\nor pass the resolver that has it: graphqlEngine.create({ resolvers: [OrderResolver] }).",
        },
      );
    }
    const mutation = this._root(
      'Mutation',
      endpoints.filter((e) => e.kind === 'mutation'),
    );
    const subscription = this._root(
      'Subscription',
      endpoints.filter((e) => e.kind === 'subscription'),
    );
    // The types of field resolvers are in the schema also when no result refers to them.
    const types = [...this._fields.keys()].map((cls) =>
      this._class(cls, toNode(cls) as TypeNode & { readonly kind: 'ref' }, 'output'),
    );
    return new GraphQLSchema({
      query,
      ...(mutation === undefined ? {} : { mutation }),
      ...(subscription === undefined ? {} : { subscription }),
      types,
      // `@defer` and `@stream`: a client asks for parts of the answer to come later.
      directives: [...specifiedDirectives, GraphQLDeferDirective, GraphQLStreamDirective],
    });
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
      ...this._docs(undefined, docOf(endpoint.host, endpoint.member).deprecated, {
        description: docOf(endpoint.host, endpoint.member).description,
      }),
      ...(this._options.resolve === undefined
        ? {}
        : endpoint.kind === 'subscription'
          ? // The resolver gives the events; each one is already the answer of its field.
            { subscribe: this._options.resolve(endpoint), resolve: (payload: unknown) => payload }
          : { resolve: this._options.resolve(endpoint) }),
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
        this._inputField(cls, node, spec, field),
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
    owner: TypeNode & { readonly kind: 'ref' },
    spec: FieldSpec,
    node: TypeNode,
  ): GraphQLInputFieldConfig {
    const json = this._jsonOf(cls, owner, 'input', spec.name);
    const type = this._wireType(this._type(node, 'input'), json) as GraphQLInputType;
    const docs = this._docs(json, docOf(cls, spec.name).deprecated, {
      base: this._json.input.of(node),
    });
    // A class field initializer, or the default of a pipe (`Default(...)`).
    const value = this._defaultsOf(cls)[spec.name] ?? json?.['default'];
    if (value === undefined) {
      return { type, ...docs };
    }
    return this._isLiteral(value)
      ? { type, default: { value }, ...docs }
      : { type: this._nullable(type) as GraphQLInputType, ...docs };
  }

  /** The JSON Schema of a field of a DTO type, as `@leyyo/doc` builds it for documents. */
  private _jsonOf(
    cls: AnyClass,
    owner: TypeNode & { readonly kind: 'ref' },
    direction: Direction,
    field: string,
  ): JsonSchema | undefined {
    const key = `${direction}:${formatType(owner)}`;
    let fields = this._jsonFields.get(key);
    if (fields === undefined) {
      fields = new Map(
        this._json[direction].fields(cls, owner.args).map((f) => [f.name, f.schema] as const),
      );
      this._jsonFields.set(key, fields);
    }
    return fields.get(field);
  }

  /**
   * What GraphQL shows of a field's rules: its description with a line of its rules (`Length 3 to
   * 50; format email`), its deprecation, and its JSON Schema under `extensions.jsonSchema` for
   * tools. GraphQL itself checks none of them; the input pipeline does.
   */
  private _docs(
    json: JsonSchema | undefined,
    deprecated: string | true | undefined,
    own: { readonly description?: string | undefined; readonly base?: JsonSchema } = {},
  ): {
    readonly description?: string;
    readonly deprecationReason?: string;
    readonly extensions?: Readonly<Record<string, unknown>>;
  } {
    const text = typeof json?.['description'] === 'string' ? json['description'] : own.description;
    // Only what the rules add: the field's type says its own keywords (`date-time` of a date).
    const base = own.base ?? {};
    const added =
      json === undefined
        ? undefined
        : Object.fromEntries(
            Object.entries(json).filter(([k, v]) => JSON.stringify(base[k]) !== JSON.stringify(v)),
          );
    const rules = added === undefined ? undefined : this._rulesText(added);
    const description = [text, rules].filter((t) => t !== undefined && t !== '').join('\n\n');
    return {
      ...(description === '' ? {} : { description }),
      ...(deprecated === undefined
        ? {}
        : { deprecationReason: deprecated === true ? 'No longer supported' : deprecated }),
      ...(json === undefined ? {} : { extensions: { jsonSchema: json } }),
    };
  }

  /** The rules of a JSON Schema in words: `Length 3 to 50; format email; each item: at most 9`. */
  private _rulesText(json: JsonSchema): string | undefined {
    const parts: string[] = [];
    const range = (label: string, min: unknown, max: unknown): void => {
      if (typeof min === 'number' && typeof max === 'number') {
        parts.push(
          min === max ? `${label} ${String(min)}` : `${label} ${String(min)} to ${String(max)}`,
        );
      } else if (typeof min === 'number') {
        parts.push(`${label} at least ${String(min)}`);
      } else if (typeof max === 'number') {
        parts.push(`${label} at most ${String(max)}`);
      }
    };
    range('Length', json['minLength'], json['maxLength']);
    range('Value', json['minimum'], json['maximum']);
    if (typeof json['exclusiveMinimum'] === 'number') {
      parts.push(`Greater than ${String(json['exclusiveMinimum'])}`);
    }
    if (typeof json['exclusiveMaximum'] === 'number') {
      parts.push(`Less than ${String(json['exclusiveMaximum'])}`);
    }
    if (typeof json['multipleOf'] === 'number') {
      parts.push(`Multiple of ${String(json['multipleOf'])}`);
    }
    range('Items', json['minItems'], json['maxItems']);
    if (json['uniqueItems'] === true) {
      parts.push('Unique items');
    }
    if (typeof json['pattern'] === 'string') {
      parts.push(`Pattern /${json['pattern']}/`);
    }
    const formats = [json, ...(Array.isArray(json['anyOf']) ? (json['anyOf'] as JsonSchema[]) : [])]
      .map((s) => s['format'])
      .filter((f): f is string => typeof f === 'string');
    if (formats.length > 0) {
      parts.push(`Format ${formats.join(' or ')}`);
    }
    const items = json['items'];
    const inner =
      typeof items === 'object' && items !== null
        ? this._rulesText(items as JsonSchema)
        : undefined;
    if (inner !== undefined) {
      parts.push(`each item: ${inner.charAt(0).toLowerCase()}${inner.slice(1)}`);
    }
    return parts.length === 0 ? undefined : parts.join('; ');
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

  /**
   * The type a field has on the wire when a pipe changes it on that side: its JSON Schema says a
   * scalar of another kind than the declared type (`ToJsonString` sends a record as a text), so the
   * field is that scalar, with the same nullability. A date, an enum or `JSON` of the same kind
   * stays as it is.
   */
  private _wireType(type: GraphQLType, json: JsonSchema | undefined): GraphQLType {
    const wire = json?.['type'];
    const scalar = typeof wire === 'string' ? JSON_SCHEMA_SCALARS[wire] : undefined;
    if (scalar === undefined) {
      return type;
    }
    const isNonNull = type instanceof GraphQLNonNull;
    const named = isNonNull ? (type.ofType as GraphQLType) : type;
    if (this._kindOf(named) === wire || (wire === 'integer' && this._kindOf(named) === 'number')) {
      return type;
    }
    return isNonNull ? new GraphQLNonNull(scalar) : scalar;
  }

  /** The JSON Schema type of a GraphQL type's values, as far as `_wireType` compares them. */
  private _kindOf(type: GraphQLType): string | undefined {
    if (type === GraphQLString || type === DATE_TIME || type instanceof GraphQLEnumType) {
      return 'string';
    }
    if (type === GraphQLInt) {
      return 'integer';
    }
    if (type === GraphQLFloat) {
      return 'number';
    }
    if (type === GraphQLBoolean) {
      return 'boolean';
    }
    return undefined;
  }

  /** The type without its outer non-null. */
  private _nullable(type: GraphQLType): GraphQLType {
    return type instanceof GraphQLNonNull ? (type.ofType as GraphQLType) : type;
  }

  /** A type with its nullability: non-null unless it allows `undefined`. */
  private _type(node: TypeNode, direction: Direction): GraphQLType {
    if (node.kind === 'union' && node.items.some(isUndefined)) {
      const present = node.items.filter((i) => !isUndefined(i));
      // The union keeps its own node, so a field's own discriminator is found by it.
      return this._bare(unionType(...present), direction, node);
    }
    return new GraphQLNonNull(this._bare(node, direction));
  }

  private _bare(
    node: TypeNode,
    direction: Direction,
    original: TypeNode = node,
  ): GraphQLNamedType | GraphQLList<GraphQLType> {
    switch (node.kind) {
      case 'array':
        return new GraphQLList(this._type(node.item, direction));
      case 'ref':
        return this._ref(node, direction);
      case 'literal':
        return this._literalScalar([node.value]);
      case 'union': {
        if (this._isId(node.items)) {
          return GraphQLID;
        }
        // A union of object types told apart (`variants` of `@leyyo/core`) is a GraphQL union in
        // answers; input has no unions in GraphQL, so it stays JSON there.
        const discriminator =
          direction === 'output' ? variants.discriminatorOf(original) : undefined;
        if (discriminator !== undefined) {
          return this._union(discriminator);
        }
        return node.items.every((i) => i.kind === 'literal')
          ? this._literalScalar(node.items.map((i) => i.value))
          : JSON_SCALAR;
      }
      case 'tuple':
      case 'intersection':
        return JSON_SCALAR;
    }
  }

  /**
   * The GraphQL union of members told apart: an instance names its type by its class, a plain
   * value by the field or the key of the discriminator.
   */
  private _union(discriminator: VariantDiscriminator): GraphQLUnionType {
    const members = [
      ...new Set(
        discriminator.by === 'field' ? discriminator.members.values() : discriminator.keys.values(),
      ),
    ].flatMap((m) => {
      const cls = m.kind === 'ref' ? (classOfNode(m) as AnyClass | undefined) : undefined;
      return cls === undefined || m.kind !== 'ref' ? [] : [{ node: m, cls }];
    });
    const types = members.map((m) => this._class(m.cls, m.node, 'output') as GraphQLObjectType);
    const key = `union:${types.map((t) => t.name).join('|')}:${discriminator.by === 'field' ? discriminator.field : 'keys'}`;
    const known = this._types.get(key);
    if (known !== undefined) {
      return known as GraphQLUnionType;
    }
    const typeOf = (value: unknown): string | undefined => {
      const index = members.findIndex((m) => value instanceof m.cls);
      if (index >= 0) {
        return types[index]?.name;
      }
      if (typeof value !== 'object' || value === null) {
        return undefined;
      }
      const record = value as Record<string, unknown>;
      const member =
        discriminator.by === 'field'
          ? discriminator.members.get(record[discriminator.field] as string | number)
          : [...discriminator.keys].find(([k]) => k in record)?.[1];
      return types[members.findIndex((m) => m.node === member)]?.name;
    };
    const type = new GraphQLUnionType({
      name: this._name(types.map((t) => t.name).join('Or')),
      types,
      resolveType: typeOf,
    });
    this._types.set(key, type);
    return type;
  }

  /** Whether a union is an id: a text or an integer (`text | integer`, as `EntityId` is sent). */
  private _isId(items: readonly TypeNode[]): boolean {
    const names = new Set(items.map((i) => (i.kind === 'ref' ? i.name : '')));
    const isText = names.has('leyyo.core.PlainText') || names.has('string');
    return (
      isText &&
      names.has('leyyo.core.Integer') &&
      [...names].every((n) => ['leyyo.core.PlainText', 'string', 'leyyo.core.Integer'].includes(n))
    );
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
    // One call for the whole list, so two values of one name are refused (name-clash).
    const names = graphqlEnum.from(...values.map((value) => String(value)));
    const type = new GraphQLEnumType({
      name: this._name(this._short(fqn)),
      values: Object.fromEntries(values.map((value, index) => [names[index] ?? '', { value }])),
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
            ...this._typeDescription(cls),
            fields: () =>
              Object.fromEntries(
                specs().map(({ spec, node: field }) => [
                  spec.name,
                  this._inputField(cls, node, spec, field),
                ]),
              ),
          })
        : new GraphQLObjectType({
            name,
            ...this._typeDescription(cls),
            fields: () => ({
              ...Object.fromEntries(
                specs()
                  // Never sent out (`@Exclude`), so never in an output type.
                  .filter(({ spec }) => !spec.exclude)
                  .map(({ spec, node: field }) => {
                    const json = this._jsonOf(cls, node, 'output', spec.name);
                    const type = this._wireType(this._type(field, 'output'), json);
                    return [
                      spec.name,
                      {
                        type: (this._isDroppable(cls, spec)
                          ? this._nullable(type)
                          : type) as GraphQLOutputType,
                        ...this._docs(json, docOf(cls, spec.name).deprecated, {
                          base: this._json.output.of(field),
                        }),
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
   * is sent only in some views (`@Expose`), or only to some callers (`fieldGuard.mayHide`, filled
   * by a security package).
   */
  private _isDroppable(cls: AnyClass, spec: FieldSpec): boolean {
    if (spec.expose !== undefined) {
      return true;
    }
    return fieldGuard.mayHide(cls, spec.name);
  }

  /** The description of a DTO's type, from `@Description` on its class. */
  private _typeDescription(cls: AnyClass): { readonly description?: string } {
    const { description } = docOf(cls);
    return description === undefined ? {} : { description };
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
