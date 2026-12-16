import {
  classOfNode,
  contractNames,
  deprecations,
  DeveloperError,
  fieldGuard,
  fieldsOf,
  findByFqn,
  formatOf,
  formatType,
  genericsOf,
  resolveType,
  substituteType,
  toNode,
  unionType,
  variants,
  type VariantDiscriminator,
  type VariantValue,
  type AnyClass,
  type ContractNameScope,
  type ContractOwner,
  type FieldSpec,
  type FormatPrimitive,
  type FormatScalar,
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
  GraphQLInterfaceType,
  GraphQLList,
  GraphQLNonNull,
  GraphQLObjectType,
  GraphQLScalarType,
  GraphQLSchema,
  GraphQLStreamDirective,
  GraphQLString,
  GraphQLUnionType,
  Kind,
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
import {
  graphqlNameOf,
  isGraphqlInterface,
  resolversOf,
  resolverTypeOf,
  type GraphqlEndpoint,
} from './resolver.ts';
import { graphqlUnions } from './graphql-unions.ts';
import type { GraphqlLazyResolver } from './graphql-lazy.ts';

/** Options of `schemaBuilder.build`. */
export interface SchemaBuildOptions {
  /**
   * The resolve function of a resolver method's field; without it the fields have none (a schema
   * for documents and tests). The executor gives one that runs the method's handler plan.
   */
  readonly resolve?: (endpoint: GraphqlEndpoint) => GraphQLFieldResolver<unknown, unknown>;
  /**
   * The `@Lazy()` resolvers whose classes are not loaded (`graphqlLazy.of`): their root fields
   * come from their records, without a description or a deprecation (those are read from the
   * class).
   */
  readonly lazy?: readonly GraphqlLazyResolver[];
}

/** Builds the GraphQL schema of a service from its resolver classes. */
export interface SchemaBuilder {
  /**
   * The schema of the resolvers: `Query`, `Mutation` and `Subscription` from their
   * `@GraphqlQuery`, `@GraphqlMutation` and `@GraphqlSubscription` methods, the types of their `@Input` and `@Output` DTOs, and the fields of
   * `@GraphqlField` on the types of their resolvers. Names follow `docs/design.md` ("Schema
   * names"), through `contractNames` of `@leyyo/core`; a name is never numbered.
   * @throws {DeveloperError} `leyyo.graphql.no-query` when no resolver has a `@GraphqlQuery`
   * (GraphQL needs one), `leyyo.core.contract.name-clash` when two types get one name, and the
   * errors of `resolversOf`.
   */
  build(resolvers: readonly AnyClass[], options?: SchemaBuildOptions): GraphQLSchema;
}

/**
 * Where a type or a field of a built schema comes from, kept under `extensions.leyyo` for the
 * packages that read the schema (`@leyyo/graphql-federation`).
 */
export interface GraphqlOrigin {
  /** The DTO class of an object or input type. */
  readonly class?: AnyClass;
  /** Whether the type is a generic class bound to arguments (`OrderPage`). */
  readonly isGeneric?: boolean;
  /** The DTO field a field reads. */
  readonly field?: string;
  /** The resolver method a field calls: its class and its member. */
  readonly host?: AnyClass;
  readonly member?: string;
  /** The weight of the field in the cost of an operation, when its decorator gives one. */
  readonly cost?: number;
}

/** The origin of a type or field of a schema built by `schemaBuilder`, if it has one. */
export function originOf(element: {
  readonly extensions: Readonly<Record<string, unknown>>;
}): GraphqlOrigin | undefined {
  const origin = element.extensions['leyyo'];
  return typeof origin === 'object' && origin !== null ? origin : undefined;
}

/** The FQN of `@Secret` of `@leyyo/core`; its pipe is known by name, as the output pipeline knows it. */
const SECRET = 'leyyo.core.Secret';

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

/**
 * An integer beyond the 32 bits of GraphQL's `Int` (an amount, a counter, a Snowflake id), sent as
 * its decimal text so no client rounds it; read from a text or an integer, the input pipeline casts
 * it to the field's primitive (`bigint`, or a `number`).
 * @see GraphQL (October 2021) 3.5.1
 */
const LONG = new GraphQLScalarType({
  name: 'Long',
  description: 'An integer beyond 32 bits, sent as its decimal text, e.g. "9007199254740993"',
  coerceOutputValue: (value) =>
    typeof value === 'bigint' || typeof value === 'number' ? String(value) : value,
  coerceInputValue: (value) => value,
  coerceInputLiteral: (node) =>
    node.kind === Kind.STRING || node.kind === Kind.INT ? node.value : undefined,
});

/** The scalar of each primitive of leyyo/core; a `number` is an integer only by its format. */
const PRIMITIVE_SCALARS: Readonly<Record<FormatPrimitive, GraphQLScalarType>> = {
  string: GraphQLString,
  number: GraphQLFloat,
  boolean: GraphQLBoolean,
  date: DATE_TIME,
  bigint: LONG,
};

/** Scalars of other registered types, by the `type` of their JSON Schema. */
const JSON_SCHEMA_SCALARS: Readonly<Record<string, GraphQLScalarType>> = {
  string: GraphQLString,
  number: GraphQLFloat,
  boolean: GraphQLBoolean,
};

/**
 * The limits of GraphQL's `Int`: a signed 32-bit integer.
 * @see GraphQL (October 2021) 3.5.1
 */
const INT_MIN = -(2 ** 31);
const INT_MAX = 2 ** 31 - 1;

/**
 * The format and the rule of a safe integer (`Number.isSafeInteger`): its values fit a `Float`
 * exactly, as a field typed `leyyo.core.Integer` or one with `@Integer(...)` has them.
 */
const SAFE_INTEGER = 'leyyo.core.Integer';

const JSON_TYPES = new Set(['unknown', 'any', 'object', 'Map', 'Record']);
const COLLECTIONS = new Set(['Array', 'List', 'Set']);

/** Names a schema always has, claimed first; a type with one of them is refused (`leyyo.core.contract.name-clash`). */
const RESERVED = ['Query', 'Mutation', 'Subscription', 'String', 'Int', 'Float', 'Boolean', 'ID'];

/**
 * The integer scalar of a field by its limits (`docs/design.md`, "Schema names" 8), one rule for
 * every integer: `Int` when both limits fit 32 bits; `Float` for a safe integer (its type or its
 * `@Integer` rule says so) or limits within 2^53; `Long` for limits beyond 2^53, or unknown ones
 * of an integer no rule keeps safe.
 */
function integerScalarOf(json: JsonSchema | undefined, isSafe: boolean): GraphQLScalarType {
  const bound = (a: unknown, b: unknown): number | undefined =>
    typeof a === 'number' ? a : typeof b === 'number' ? b : undefined;
  const min = bound(json?.['minimum'], json?.['exclusiveMinimum']);
  const max = bound(json?.['maximum'], json?.['exclusiveMaximum']);
  if (min !== undefined && max !== undefined && min >= INT_MIN && max <= INT_MAX) {
    return GraphQLInt;
  }
  const isWithin53 =
    min !== undefined &&
    max !== undefined &&
    min >= Number.MIN_SAFE_INTEGER &&
    max <= Number.MAX_SAFE_INTEGER;
  return isSafe || isWithin53 ? GraphQLFloat : LONG;
}

/** The member of `T | undefined` that is not `undefined`, else the node itself. */
function presentOf(node: TypeNode): TypeNode {
  if (node.kind !== 'union') {
    return node;
  }
  const present = node.items.filter((i) => !(i.kind === 'ref' && i.name === 'undefined'));
  return present.length === 1 && present[0] !== undefined ? present[0] : node;
}

const isUndefined = (node: TypeNode): boolean => node.kind === 'ref' && node.name === 'undefined';

/** The state of one build: the types made so far, the names taken and the counters. */
class SchemaBuild {
  private readonly _types = new Map<string, GraphQLNamedType>();
  /** The names of the schema: one type per name, the roots and built-in scalars taken first. */
  private readonly _names: ContractNameScope = contractNames.scope('GraphQL schema');
  /** The scalars formats name for themselves (`Email`), by name. */
  private readonly _formatScalars = new Map<string, GraphQLScalarType>();
  private readonly _fields = new Map<AnyClass, GraphqlEndpoint[]>();
  private readonly _defaults = new Map<AnyClass, Readonly<Record<string, unknown>>>();
  /** The JSON Schema of DTO fields, by side; pipes change a shape only on their own side. */
  private readonly _json: Readonly<Record<Direction, JsonSchemaBuilder>> = {
    input: new JsonSchemaBuilder({ direction: 'input' }),
    output: new JsonSchemaBuilder({ direction: 'output' }),
  };
  private readonly _jsonFields = new Map<string, ReadonlyMap<string, JsonSchema>>();
  /** The output types that implement each interface class, with their classes. */
  private readonly _implementors = new Map<
    AnyClass,
    { readonly cls: AnyClass; readonly name: string }[]
  >();

  constructor(
    private readonly _resolvers: readonly AnyClass[],
    private readonly _options: SchemaBuildOptions,
  ) {
    for (const name of [...RESERVED, DATE_TIME.name, JSON_SCALAR.name, LONG.name]) {
      this._names.claim(name, { key: `scalar:${name}`, label: `the built-in type ${name}` });
    }
  }

  schema(): GraphQLSchema {
    const endpoints = [
      ...this._resolvers.flatMap((cls) => resolversOf(cls)),
      ...(this._options.lazy ?? []).flatMap((l) => l.endpoints),
    ];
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
    // The types of resolvers are in the schema also when no result refers to them (a type only
    // reached through federation's `_entities`).
    const owned = this._resolvers.flatMap((cls) => resolverTypeOf(cls) ?? []);
    const types = [...new Set([...this._fields.keys(), ...owned])].map((cls) =>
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
      ...(endpoint.host === undefined
        ? {}
        : this._docs(undefined, this._deprecatedOf(endpoint.host, endpoint.member), {
            description: docOf(endpoint.host, endpoint.member).description,
          })),
      extensions: {
        leyyo: {
          ...(endpoint.host === undefined ? {} : { host: endpoint.host }),
          member: endpoint.member,
          ...(endpoint.cost === undefined ? {} : { cost: endpoint.cost }),
        },
      },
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
    const type = this._wireType(this._type(node, 'input'), json, node, spec) as GraphQLInputType;
    const docs = this._docs(json, this._deprecatedOf(cls, spec.name), {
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
   * The deprecation of a member: the reason of `@Deprecated` of `@leyyo/doc` when it gives one,
   * else `Use <use>` of `@Deprecated({ use })` of `@leyyo/core`, else `true` when either marks it.
   */
  private _deprecatedOf(cls: AnyClass, member: string): string | true | undefined {
    const marked = docOf(cls, member).deprecated;
    if (typeof marked === 'string') {
      return marked;
    }
    const use = deprecations.of(cls, member)?.use;
    return use === undefined ? marked : `Use ${use}`;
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
   * stays as it is. An integer field takes the integer scalar of the limits its rules give
   * (`@Max(100)`, `Integer<{ max: 100 }>`).
   */
  private _wireType(
    type: GraphQLType,
    json: JsonSchema | undefined,
    node: TypeNode,
    spec: FieldSpec,
  ): GraphQLType {
    const wire = json?.['type'];
    const isNonNull = type instanceof GraphQLNonNull;
    const named = isNonNull ? (type.ofType as GraphQLType) : type;
    const kind = this._kindOf(named);
    let scalar: GraphQLScalarType | undefined;
    if (wire === 'integer' && (kind === 'integer' || kind === 'number')) {
      const present = presentOf(node);
      // `@Integer({ min: 18 })` on a `number` keeps it safe as the type `leyyo.core.Integer` does.
      const isSafe =
        (present.kind === 'ref' && present.name === SAFE_INTEGER) ||
        spec.validators.some((v) => v.scope === 'self' && v.spec.fqn === SAFE_INTEGER);
      scalar = integerScalarOf(json, isSafe);
    } else if (
      typeof wire === 'string' &&
      kind !== wire &&
      !(wire === 'integer' && kind === 'number')
    ) {
      scalar =
        JSON_SCHEMA_SCALARS[wire] ??
        (wire === 'integer' ? integerScalarOf(json, false) : undefined);
    }
    if (scalar === undefined || scalar === named) {
      return type;
    }
    return isNonNull ? new GraphQLNonNull(scalar) : scalar;
  }

  /** The JSON Schema type of a GraphQL type's values, as far as `_wireType` compares them. */
  private _kindOf(type: GraphQLType): string | undefined {
    if (
      type === GraphQLString ||
      type === DATE_TIME ||
      // A Long is sent as its text.
      type === LONG ||
      type instanceof GraphQLEnumType ||
      [...this._formatScalars.values()].includes(type as GraphQLScalarType)
    ) {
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
          ? discriminator.members.get(record[discriminator.field] as VariantValue)
          : [...discriminator.keys].find(([k]) => k in record)?.[1];
      return types[members.findIndex((m) => m.node === member)]?.name;
    };
    const type = new GraphQLUnionType({
      name: this._name(
        graphqlUnions.nameOf(members.map((m) => m.cls)) ?? types.map((t) => t.name).join('Or'),
        { key, label: `the union ${types.map((t) => t.name).join(' | ')}` },
      ),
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
    const scalar = this._scalarOf(node, direction);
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

  /**
   * The scalar of a primitive or a format (`docs/design.md`, "Schema names" 8): the format's own
   * (`Email`), else its primitive's; a `number` that is an integer by its JSON Schema gets the
   * integer scalar of its limits. `undefined` for anything else.
   * @throws {DeveloperError} `leyyo.core.format.no-primitive` for a validator named as a type
   * without a primitive.
   */
  private _scalarOf(
    node: TypeNode & { readonly kind: 'ref' },
    direction: Direction,
  ): GraphQLScalarType | undefined {
    if (node.name in PRIMITIVE_SCALARS) {
      return PRIMITIVE_SCALARS[node.name as FormatPrimitive];
    }
    const format = formatOf(node.name);
    if (format === undefined) {
      return undefined;
    }
    if (format.scalar !== undefined) {
      return this._formatScalar(format.fqn, format.scalar);
    }
    if (format.primitive !== 'number') {
      return PRIMITIVE_SCALARS[format.primitive];
    }
    const json = this._json[direction].of(node);
    return json['type'] === 'integer'
      ? integerScalarOf(json, node.name === SAFE_INTEGER)
      : GraphQLFloat;
  }

  /**
   * The scalar a format names for itself, with its `@specifiedBy`; one per name in a schema.
   * @throws {DeveloperError} `leyyo.graphql.scalar-name-taken` when a type of the schema or
   * another format has the name.
   * @see GraphQL (October 2021) 3.13.4
   */
  private _formatScalar(fqn: string, own: FormatScalar): GraphQLScalarType {
    const { name, specifiedBy, description } = own;
    const known = this._formatScalars.get(name);
    if (known?.extensions['format'] === fqn) {
      return known;
    }
    if (known !== undefined || this._names.isTaken(name)) {
      throw new DeveloperError(
        'leyyo.graphql.scalar-name-taken',
        `The scalar ${name} of ${fqn} has the name of another type of the schema`,
        {
          format: fqn,
          scalar: name,
          hint: 'A format names its GraphQL scalar exactly, so it cannot get a number like a clashing class; another format or type already has the name.',
          fix: `Give ${fqn} another scalar name, or rename the class or format that has ${name}.`,
        },
      );
    }
    this._names.claim(name, { key: `format:${fqn}`, label: `the scalar of ${fqn}` });
    const scalar = new GraphQLScalarType({
      name,
      description: description ?? null,
      specifiedByURL: specifiedBy ?? null,
      coerceOutputValue: (value) => value,
      coerceInputValue: (value) => value,
      extensions: { format: fqn },
    });
    this._formatScalars.set(name, scalar);
    return scalar;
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
    let json: Readonly<Record<string, unknown>> | undefined;
    try {
      json = resolveType(node.name).properties?.['json-schema']?.(node.args, {
        direction: 'output',
      });
    } catch {
      // An unknown name (an unbound type parameter) says nothing about its values.
      return JSON_SCALAR;
    }
    const type = json?.['type'];
    if (type === 'integer') {
      return integerScalarOf(json, false);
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
      name: this._name(this._short(fqn), { key, label: fqn }),
      values: Object.fromEntries(values.map((value, index) => [names[index] ?? '', { value }])),
    });
    this._types.set(key, type);
    return type;
  }

  private _class(
    cls: AnyClass,
    node: TypeNode & { readonly kind: 'ref' },
    direction: Direction,
  ): GraphQLObjectType | GraphQLInterfaceType | GraphQLInputObjectType {
    const key = `${direction}:${contractNames.keyOf(node)}`;
    const known = this._types.get(key);
    if (known !== undefined) {
      return known as GraphQLObjectType | GraphQLInterfaceType | GraphQLInputObjectType;
    }
    // A name given with `@GraphqlName` is taken as it is, in both directions; a generic type is
    // always named after its arguments.
    const own = node.args.length === 0 ? graphqlNameOf(cls) : undefined;
    const base = own ?? this._className(node);
    const name = this._name(own ?? (direction === 'input' ? `${base}Input` : base), {
      key,
      label: `${contractNames.labelOf(node)}${direction === 'input' ? ' as an input' : ''}`,
    });
    const common = {
      name,
      ...this._typeDescription(cls),
      extensions: { leyyo: { class: cls, isGeneric: node.args.length > 0 } },
    };
    let type: GraphQLObjectType | GraphQLInterfaceType | GraphQLInputObjectType;
    if (direction === 'input') {
      type = new GraphQLInputObjectType({
        ...common,
        fields: () =>
          Object.fromEntries(
            this._specsOf(cls, node.args).map(({ spec, node: field }) => [
              spec.name,
              this._inputField(cls, node, spec, field),
            ]),
          ),
      });
    } else {
      // Every interface among its parents, the parents of the parents too, as GraphQL wants them.
      const interfaces = this._interfaceClassesOf(cls);
      const shared = {
        ...common,
        interfaces: () =>
          interfaces.map((i) =>
            this._class(i, toNode(i) as TypeNode & { kind: 'ref' }, 'output'),
          ) as GraphQLInterfaceType[],
        fields: () => this._outputFields(cls, node, interfaces),
      };
      if (isGraphqlInterface(cls)) {
        type = new GraphQLInterfaceType({
          ...shared,
          resolveType: (value) => this._implementorOf(cls, value),
        });
      } else {
        type = new GraphQLObjectType(shared);
        for (const i of interfaces) {
          this._implementors.set(i, [...(this._implementors.get(i) ?? []), { cls, name }]);
        }
      }
    }
    this._types.set(key, type);
    return type;
  }

  /**
   * The fields of an output type: its DTO fields, then the resolver fields of its interfaces and its
   * own (`@GraphqlField`); a resolver field with the name of a DTO field replaces it.
   */
  private _outputFields(
    cls: AnyClass,
    node: TypeNode & { readonly kind: 'ref' },
    interfaces: readonly AnyClass[],
  ): Record<string, GraphQLFieldConfig<unknown, unknown>> {
    const own =
      node.args.length === 0 ? [...interfaces, cls].flatMap((c) => this._fields.get(c) ?? []) : [];
    return {
      ...Object.fromEntries(
        this._specsOf(cls, node.args)
          // Never sent out (`@Exclude`, `@Secret`), so never in an output type.
          .filter(({ spec }) => this._isSent(spec))
          .map(({ spec, node: field }) => {
            const json = this._jsonOf(cls, node, 'output', spec.name);
            const type = this._wireType(this._type(field, 'output'), json, field, spec);
            const docs = this._docs(json, this._deprecatedOf(cls, spec.name), {
              base: this._json.output.of(field),
            });
            return [
              spec.name,
              {
                type: (this._isDroppable(cls, spec)
                  ? this._nullable(type)
                  : type) as GraphQLOutputType,
                ...docs,
                extensions: { ...docs.extensions, leyyo: { field: spec.name } },
              },
            ];
          }),
      ),
      ...Object.fromEntries(own.map((e) => [e.name, this._endpointField(e)])),
    };
  }

  /** The `@GraphqlInterface` classes among the parents of a class, the nearest first. */
  private _interfaceClassesOf(cls: AnyClass): AnyClass[] {
    const found: AnyClass[] = [];
    let parent = Object.getPrototypeOf(cls) as AnyClass | null;
    while (typeof parent === 'function' && parent !== Function.prototype) {
      if (isGraphqlInterface(parent)) {
        found.push(parent);
      }
      parent = Object.getPrototypeOf(parent) as AnyClass | null;
    }
    return found;
  }

  /**
   * The type of a value of an interface: the most specific implementing type whose class the value
   * is an instance of, else the value's `__typename`.
   */
  private _implementorOf(cls: AnyClass, value: unknown): string | undefined {
    // The longest chain of parents is the most specific class.
    const depth = (c: AnyClass): number => {
      let count = 0;
      for (let p: unknown = c; typeof p === 'function'; p = Object.getPrototypeOf(p)) {
        count++;
      }
      return count;
    };
    const [match] = (this._implementors.get(cls) ?? [])
      .filter((i) => value instanceof i.cls)
      .sort((a, b) => depth(b.cls) - depth(a.cls));
    if (match !== undefined) {
      return match.name;
    }
    const named =
      typeof value === 'object' && value !== null
        ? (value as Record<string, unknown>)['__typename']
        : undefined;
    return typeof named === 'string' ? named : undefined;
  }

  /**
   * Whether a field ever leaves in an answer: the output pipeline of `@leyyo/core` drops an
   * `@Exclude` field and an `@Secret` one (read from input only, `writeOnly` in the OpenAPI
   * document) for every caller, so neither is a field of an output type; selecting it is a
   * validation error, not a `null` (or an error for a non-null field) at run time.
   */
  private _isSent(spec: FieldSpec): boolean {
    return (
      !spec.exclude && spec.pipes.get('log')?.some((pipe) => pipe.spec.fqn === SECRET) !== true
    );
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

  /**
   * The base name of a class type: its short name, after the names of its generic arguments
   * (`HttpList<OrderDto>` → `OrderHttpList`, `Page<string | boolean>` → `StringOrBooleanPage`).
   */
  private _className(node: TypeNode & { readonly kind: 'ref' }): string {
    return `${node.args.map((a) => this._argName(a)).join('')}${this._short(contractNames.nameOfNode(node))}`;
  }

  /**
   * The name of a generic argument: a scalar, a class, a literal or an enum by its name; a list,
   * a union, an intersection or a tuple from the names of its items. Never a counter.
   */
  private _argName(node: TypeNode): string {
    switch (node.kind) {
      case 'ref': {
        const scalar = this._scalarOf(node, 'output');
        if (scalar !== undefined) {
          return scalar.name;
        }
        return classOfNode(node) === undefined
          ? pascalOf(this._short(node.name))
          : this._className(node);
      }
      case 'array':
        return `${this._argName(node.item)}List`;
      case 'tuple':
        return `${node.items.map((i) => this._argName(i)).join('')}Tuple`;
      case 'union':
        return node.items
          .filter((i) => !isUndefined(i))
          .map((i) => this._argName(i))
          .join('Or');
      case 'intersection':
        return node.items.map((i) => this._argName(i)).join('And');
      case 'literal':
        return node.value === null ? 'Null' : pascalOf(String(node.value));
    }
  }

  /** The last segment of an FQN, without a trailing `Dto`: `shop.order.OrderDto` → `Order`. */
  private _short(fqn: string): string {
    const last = fqn.slice(fqn.lastIndexOf('.') + 1);
    return last.length > 3 && last.endsWith('Dto') ? last.slice(0, -3) : last;
  }

  /**
   * Takes the name for the type of `owner`.
   * @throws {DeveloperError} `leyyo.core.contract.name-clash` when another type of the schema
   * has it: names are never numbered, so they stay the same on every run.
   */
  private _name(name: string, owner: ContractOwner): string {
    return this._names.claim(
      name,
      owner,
      `GraphQL names a type by the last segment of its FQN (without Dto), so two classes of one short name clash even in two namespaces.\nGive one of them its own GraphQL name: @GraphqlName('${name}Of...') class ...\nor rename one of the classes.`,
    );
  }
}

/** A text as a part of a GraphQL name: `'sedan-car'` → `SedanCar`, `'1'` → `V1`. */
function pascalOf(text: string): string {
  const name = text
    .split(/[^A-Za-z0-9]+/)
    .filter((part) => part !== '')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
  return /^[A-Za-z]/.test(name) ? name : `V${name}`;
}

class SchemaBuilderImpl implements SchemaBuilder {
  build(resolvers: readonly AnyClass[], options: SchemaBuildOptions = {}): GraphQLSchema {
    return new SchemaBuild(resolvers, options).schema();
  }
}

/** Builds the GraphQL schema of a service from its resolver classes. */
export const schemaBuilder: SchemaBuilder = new SchemaBuilderImpl();
