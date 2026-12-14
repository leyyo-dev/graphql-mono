import {
  BadRequestError,
  DeveloperError,
  registry,
  type AnyClass,
  type DecoratorEntry,
} from '@leyyo/core';
import {
  graphqlEngine,
  graphqlErrors,
  isGraphqlValueType,
  originOf,
  graphqlLazy,
  resolverClasses,
  resolverTypeOf,
  schemaBuilder,
  type GraphqlExtensionTools,
  type GraphqlSchemaExtension,
} from '@leyyo/graphql';
import {
  GraphQLList,
  GraphQLNonNull,
  GraphQLObjectType,
  GraphQLScalarType,
  GraphQLSchema,
  GraphQLString,
  GraphQLUnionType,
  isObjectType,
  Kind,
  parse,
  print,
  printSchema,
  valueFromASTUntyped,
  type ConstDirectiveNode,
  type DefinitionNode,
  type GraphQLField,
  type GraphQLFieldConfig,
  type GraphQLFieldResolver,
  type SelectionSetNode,
} from 'graphql';
import { federationDefs, type GraphqlReferenceOptions } from './decorators.ts';

/**
 * The version of the federation spec the subgraph links; its directives are imported by name.
 * @see Apollo Federation 2
 */
const FEDERATION_URL = 'https://specs.apollo.dev/federation/v2.5';
const IMPORTS = [
  '@key',
  '@shareable',
  '@external',
  '@requires',
  '@provides',
  '@inaccessible',
  '@tag',
];

/** Directives of the base schema a subgraph leaves to the router (`@defer`, `@stream`). */
const ROUTER_DIRECTIVES = new Set(['defer', 'stream']);

/** Makes a Leyyo GraphQL service a subgraph of Apollo Federation 2. */
export interface GraphqlFederation {
  /**
   * Makes every GraphQL runtime created afterwards a subgraph: `_service { sdl }` and, when it has
   * entities, `_entities(representations:)` on `Query`. Call it before the application starts
   * (the HTTP host creates the runtime at bootstrap). Returns the function that turns it off again.
   * Calling it twice adds nothing.
   * @throws {DeveloperError} when the runtime is created: the errors of `sdl`.
   */
  enable(): () => void;
  /**
   * The subgraph's SDL, as `_service { sdl }` answers it: the schema of the resolvers (every
   * loaded `@GraphqlResolver` by default, and the root fields of the `@Lazy()` ones not loaded,
   * from their records) with `extend schema @link(...)` and the federation
   * directives of their types and fields. Needs no running application, so a build step writes it
   * to a file (`leyyo-build schema`).
   * @throws {DeveloperError} `leyyo.graphql.federation.reference-without-type` for a
   * `@GraphqlReference` in a resolver without a type, `leyyo.graphql.federation.reference-repeated`
   * for a second one of a type, `leyyo.graphql.federation.unknown-key-field` for a key naming a
   * field the type does not have, and the errors of `schemaBuilder.build`.
   */
  sdl(resolvers?: readonly AnyClass[]): string;
}

/** An entity of the subgraph: its type, its keys and its reference resolver. */
interface Entity {
  readonly type: GraphQLObjectType;
  readonly host: AnyClass;
  readonly member: string;
}

/** What federation reads of a built schema. */
interface Subgraph {
  readonly sdl: string;
  readonly entities: readonly Entity[];
}

/** A directive node of the SDL: `@key(fields: "id")`. */
function directive(
  name: string,
  args: Readonly<Record<string, string | boolean>> = {},
): ConstDirectiveNode {
  return {
    kind: Kind.DIRECTIVE,
    name: { kind: Kind.NAME, value: name },
    arguments: Object.entries(args).map(([key, value]) => ({
      kind: Kind.ARGUMENT,
      name: { kind: Kind.NAME, value: key },
      value:
        typeof value === 'boolean' ? { kind: Kind.BOOLEAN, value } : { kind: Kind.STRING, value },
    })),
  };
}

/** The top-level field names of a field set (`'sku region { code }'` → `sku`, `region`). */
function topFieldsOf(fields: string): readonly string[] {
  const set = (parse(`{ ${fields} }`).definitions[0] as { selectionSet: SelectionSetNode })
    .selectionSet;
  return set.selections.flatMap((s) => (s.kind === Kind.FIELD ? [s.name.value] : []));
}

/** Whether a value is a plain object, whose fields may be joined with the representation's. */
function isPlain(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * A representation the router sends: any object, `__typename` and the key fields.
 * @see Apollo Federation 2
 */
const ANY = new GraphQLScalarType({
  name: '_Any',
  coerceOutputValue: (value) => value,
  coerceInputValue: (value) => value,
  coerceInputLiteral: (node) => valueFromASTUntyped(node),
});

const SERVICE = new GraphQLObjectType({
  name: '_Service',
  fields: { sdl: { type: new GraphQLNonNull(GraphQLString) } },
});

class GraphqlFederationImpl implements GraphqlFederation, GraphqlSchemaExtension {
  readonly name = 'leyyo.graphql.federation';
  private _off: (() => void) | undefined;

  enable(): () => void {
    this._off ??= graphqlEngine.extend(this);
    return () => {
      this._off?.();
      this._off = undefined;
    };
  }

  sdl(resolvers?: readonly AnyClass[]): string {
    const classes = resolvers ?? resolverClasses();
    // As the runtime does: the default takes the `@Lazy()` resolvers not loaded from their records.
    const lazy = resolvers === undefined ? graphqlLazy.of(classes) : [];
    return this._subgraph(schemaBuilder.build(classes, { lazy }), classes).sdl;
  }

  extend(schema: GraphQLSchema, tools: GraphqlExtensionTools): GraphQLSchema {
    const { sdl, entities } = this._subgraph(schema, tools.resolvers);
    const query = schema.getQueryType();
    if (query === undefined || query === null) {
      return schema;
    }
    const service: GraphQLFieldConfig<unknown, unknown> = {
      type: new GraphQLNonNull(SERVICE),
      resolve: () => ({ sdl }),
    };
    // The router is a caller like any other: the app's security checks it.
    tools.mark(service.resolve as GraphQLFieldResolver<unknown, unknown>, false);
    const added: Record<string, GraphQLFieldConfig<unknown, unknown>> = { _service: service };
    const types = [SERVICE];
    if (entities.length > 0) {
      const union = this._entityUnion(entities);
      added['_entities'] = this._entitiesField(entities, union.typenames, union.type, tools);
      types.push(ANY as never, union.type as never);
    }
    const config = query.toConfig();
    const root = new GraphQLObjectType({ ...config, fields: { ...config.fields, ...added } });
    const schemaConfig = schema.toConfig();
    return new GraphQLSchema({
      ...schemaConfig,
      query: root,
      types: [...schemaConfig.types.filter((t) => t !== query), ...types],
    });
  }

  /** The `_Entity` union of the entities and the type of each value `_entities` answered. */
  private _entityUnion(entities: readonly Entity[]): {
    readonly type: GraphQLUnionType;
    readonly typenames: WeakMap<object, string>;
  } {
    const typenames = new WeakMap<object, string>();
    const type = new GraphQLUnionType({
      name: '_Entity',
      types: entities.map((e) => e.type),
      resolveType: (value: unknown) =>
        typeof value === 'object' && value !== null ? typenames.get(value) : undefined,
    });
    return { type, typenames };
  }

  /**
   * `_entities(representations:)`: each representation through the reference resolver of its
   * type, with its key fields as the input; a plain answer keeps the representation's other fields
   * (the `@external` ones a `@requires` asked for). A representation that fails is `null` with its
   * error, the others stay.
   */
  private _entitiesField(
    entities: readonly Entity[],
    typenames: WeakMap<object, string>,
    union: GraphQLUnionType,
    tools: GraphqlExtensionTools,
  ): GraphQLFieldConfig<unknown, unknown> {
    const byName = new Map(
      entities.map((e) => [e.type.name, tools.resolverOf(e.host, e.member)] as const),
    );
    const resolve: GraphQLFieldResolver<unknown, unknown> = (_source, args, context, info) => {
      const { representations } = args as { readonly representations: readonly unknown[] };
      return representations.map(async (representation) => {
        const { __typename: typename, ...key } = isPlain(representation)
          ? representation
          : { __typename: undefined };
        const reference = typeof typename === 'string' ? byName.get(typename) : undefined;
        if (reference === undefined) {
          return graphqlErrors.from(
            new BadRequestError('The subgraph has no entity of this type', {
              typename: String(typename),
            }),
          );
        }
        try {
          const value = await reference(undefined, key, context, info);
          if (typeof value !== 'object' || value === null) {
            return null;
          }
          const entity = isPlain(value) ? { ...key, ...value } : value;
          typenames.set(entity, typename as string);
          return entity;
        } catch (e) {
          return e instanceof Error ? e : graphqlErrors.from(e);
        }
      });
    };
    // The router is a caller like any other: the app's security checks it, also when a reference
    // resolver is `@Public` (that one then skips only its own checks).
    tools.mark(resolve, false);
    return {
      type: new GraphQLNonNull(new GraphQLList(union)),
      args: {
        representations: {
          type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(ANY))),
        },
      },
      resolve,
    };
  }

  /** The SDL and the entities of a built schema. */
  private _subgraph(schema: GraphQLSchema, resolvers: readonly AnyClass[]): Subgraph {
    const objects = Object.values(schema.getTypeMap()).filter(isObjectType);
    const typeOf = (cls: AnyClass): GraphQLObjectType | undefined =>
      objects.find((t) => {
        const origin = originOf(t);
        return origin?.class === cls && origin.isGeneric !== true;
      });
    const keys = new Map<GraphQLObjectType, { fields: string; resolvable?: boolean }[]>();
    const entities: Entity[] = [];
    for (const host of resolvers) {
      for (const entry of registry.decoratorsOf(host, { def: federationDefs.reference })) {
        const member = entry.member ?? '';
        const cls = resolverTypeOf(host);
        const type = cls === undefined ? undefined : typeOf(cls);
        if (type === undefined) {
          throw new DeveloperError(
            'leyyo.graphql.federation.reference-without-type',
            `${host.name}.${member} is a @GraphqlReference, so ${host.name} needs its entity: @GraphqlResolver(Type)`,
            {
              target: host.name,
              member,
              hint: 'A reference resolver answers an entity of the subgraph by its key; the entity is the type of its @GraphqlResolver(Type).',
              fix: `Name the entity on the class: @GraphqlResolver(BikeDto) class ${host.name} { ... }.`,
            },
          );
        }
        if (entities.some((e) => e.type === type)) {
          throw new DeveloperError(
            'leyyo.graphql.federation.reference-repeated',
            `${type.name} has a second @GraphqlReference in ${host.name}.${member}`,
            {
              type: type.name,
              target: host.name,
              member,
              hint: 'The router asks one reference resolver per entity; several keys go into one @GraphqlReference.',
              fix: `Keep one reference resolver with every key: @GraphqlReference(['id', 'sku']).`,
            },
          );
        }
        entities.push({ type, host, member });
        const options = entry.options as GraphqlReferenceOptions;
        keys.set(type, [...(keys.get(type) ?? []), ...options.keys.map((fields) => ({ fields }))]);
      }
    }
    for (const type of objects) {
      const cls = originOf(type)?.class;
      if (cls === undefined || originOf(type)?.isGeneric === true) {
        continue;
      }
      for (const entry of this._own(cls, undefined, federationDefs.key)) {
        const { fields, resolvable } = entry.options as { fields: string; resolvable?: boolean };
        const known = keys.get(type) ?? [];
        if (!known.some((k) => k.fields === fields)) {
          keys.set(type, [
            ...known,
            { fields, ...(resolvable === undefined ? {} : { resolvable }) },
          ]);
        }
      }
    }
    for (const [type, list] of keys) {
      const names = Object.keys(type.getFields());
      for (const { fields } of list) {
        const missing = topFieldsOf(fields).filter((f) => !names.includes(f));
        if (missing.length > 0) {
          throw new DeveloperError(
            'leyyo.graphql.federation.unknown-key-field',
            `The key "${fields}" of ${type.name} names fields it does not have: ${missing.join(', ')}`,
            {
              type: type.name,
              key: fields,
              missing,
              hint: 'A key is a set of fields of the entity; the router sends their values to find it.',
              fix: `Name fields of ${type.name} (${names.join(', ')}), e.g. @GraphqlReference('${names[0] ?? 'id'}').`,
            },
          );
        }
      }
    }
    return { sdl: this._print(schema, objects, keys), entities };
  }

  /** The entries of a federation decorator on a class (`member` undefined) or one of its members. */
  private _own(
    cls: AnyClass,
    member: string | undefined,
    def: (typeof federationDefs)[keyof typeof federationDefs],
  ): readonly DecoratorEntry[] {
    return registry.decoratorsOf(cls, { def }).filter((e) => e.member === member);
  }

  /** The directives of a class or a member: `@shareable`, `@inaccessible`, `@tag`, and on members `@external`, `@requires`, `@provides`. */
  private _directivesOf(cls: AnyClass, member: string | undefined): ConstDirectiveNode[] {
    const out: ConstDirectiveNode[] = [];
    if (member !== undefined && this._own(cls, member, federationDefs.external).length > 0) {
      out.push(directive('external'));
    }
    if (member !== undefined) {
      for (const [name, def] of [
        ['requires', federationDefs.requires],
        ['provides', federationDefs.provides],
      ] as const) {
        for (const entry of this._own(cls, member, def)) {
          out.push(directive(name, { fields: (entry.options as { fields: string }).fields }));
        }
      }
    }
    if (this._own(cls, member, federationDefs.shareable).length > 0) {
      out.push(directive('shareable'));
    }
    if (this._own(cls, member, federationDefs.inaccessible).length > 0) {
      out.push(directive('inaccessible'));
    }
    for (const entry of this._own(cls, member, federationDefs.tag)) {
      out.push(directive('tag', { name: (entry.options as { name: string }).name }));
    }
    return out;
  }

  /** The directives of a field: of its DTO field, or of the resolver method behind it. */
  private _fieldDirectives(
    type: GraphQLObjectType,
    field: GraphQLField<unknown, unknown> | undefined,
  ): ConstDirectiveNode[] {
    const origin = field === undefined ? undefined : originOf(field);
    if (origin?.host !== undefined && origin.member !== undefined) {
      return this._directivesOf(origin.host, origin.member);
    }
    const cls = originOf(type)?.class;
    return cls === undefined || origin?.field === undefined
      ? []
      : this._directivesOf(cls, origin.field);
  }

  /**
   * The SDL: the printed schema with `extend schema @link(...)` and the directives, without the
   * directives the router keeps for itself (`@defer`, `@stream`).
   * @see Apollo Federation 2
   */
  private _print(
    schema: GraphQLSchema,
    objects: readonly GraphQLObjectType[],
    keys: ReadonlyMap<GraphQLObjectType, readonly { fields: string; resolvable?: boolean }[]>,
  ): string {
    const byName = new Map(objects.map((t) => [t.name, t] as const));
    const definitions = parse(printSchema(schema)).definitions.flatMap((d): DefinitionNode[] => {
      if (d.kind === Kind.DIRECTIVE_DEFINITION && ROUTER_DIRECTIVES.has(d.name.value)) {
        return [];
      }
      const type = d.kind === Kind.OBJECT_TYPE_DEFINITION ? byName.get(d.name.value) : undefined;
      if (d.kind !== Kind.OBJECT_TYPE_DEFINITION || type === undefined) {
        return [d];
      }
      const cls = originOf(type)?.class;
      const own = [
        ...(keys.get(type) ?? []).map((k) =>
          directive('key', {
            fields: k.fields,
            ...(k.resolvable === undefined ? {} : { resolvable: k.resolvable }),
          }),
        ),
        ...(cls === undefined ? [] : this._directivesOf(cls, undefined)),
      ];
      // A value type (`@GraphqlValueType`, the paging DTOs) is shareable on its own: every
      // subgraph that serves it may resolve its fields. Only object types; `@shareable` is not
      // allowed on an interface, whose fields no subgraph resolves.
      if (
        cls !== undefined &&
        isGraphqlValueType(cls) &&
        !own.some((o) => o.name.value === 'shareable')
      ) {
        own.push(directive('shareable'));
      }
      return [
        {
          ...d,
          directives: [...(d.directives ?? []), ...own],
          fields: d.fields?.map((f) => ({
            ...f,
            directives: [
              ...(f.directives ?? []),
              ...this._fieldDirectives(type, type.getFields()[f.name.value]),
            ],
          })),
        },
      ];
    });
    const link = parse(
      `extend schema @link(url: "${FEDERATION_URL}", import: [${IMPORTS.map((i) => `"${i}"`).join(', ')}])`,
    ).definitions;
    return print({ kind: Kind.DOCUMENT, definitions: [...link, ...definitions] });
  }
}

/** Makes a Leyyo GraphQL service a subgraph of Apollo Federation 2. */
export const graphqlFederation: GraphqlFederation = new GraphqlFederationImpl();
