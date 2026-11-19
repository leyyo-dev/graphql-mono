import {
  BreakingChangeType,
  buildASTSchema,
  findSchemaChanges,
  isNonNullType,
  Kind,
  parse,
  type BreakingChange,
  type DefinitionNode,
  type GraphQLSchema,
} from 'graphql';

/**
 * Types and directives an SDL of Apollo Federation declares for itself (`@link`, the field sets);
 * the subgraph's printer adds them, so the schema of the code never holds them.
 */
const FEDERATION_TYPE = /^(_Any|_FieldSet|FieldSet|_Service|_Entity|link__\w+|federation__\w+)$/;

/** The kinds of a change of a directive's definition. */
const DIRECTIVE_CHANGES = new Set<string>([
  'DIRECTIVE_REMOVED',
  'DIRECTIVE_ARG_REMOVED',
  'REQUIRED_DIRECTIVE_ARG_ADDED',
  'DIRECTIVE_REPEATABLE_REMOVED',
  'DIRECTIVE_LOCATION_REMOVED',
]);

/** The extensions of type definitions, as the matching definitions. */
const DEFINITION_OF: Readonly<Record<string, Kind>> = {
  [Kind.OBJECT_TYPE_EXTENSION]: Kind.OBJECT_TYPE_DEFINITION,
  [Kind.INTERFACE_TYPE_EXTENSION]: Kind.INTERFACE_TYPE_DEFINITION,
  [Kind.INPUT_OBJECT_TYPE_EXTENSION]: Kind.INPUT_OBJECT_TYPE_DEFINITION,
  [Kind.ENUM_TYPE_EXTENSION]: Kind.ENUM_TYPE_DEFINITION,
  [Kind.UNION_TYPE_EXTENSION]: Kind.UNION_TYPE_DEFINITION,
  [Kind.SCALAR_TYPE_EXTENSION]: Kind.SCALAR_TYPE_DEFINITION,
};

/**
 * An SDL compared with the schema of the code, for code made from it (`leyyo generate graphql
 * --from`): the schema of the code must keep everything the SDL promises its clients.
 */
export interface GraphqlSdl {
  /**
   * The schema an SDL describes, without checking it: an extension of a type the SDL does not
   * define (`extend type Query` of a subgraph) is taken as its definition, the schema extensions
   * (`extend schema @link(...)`) are left out, and directives it does not define are kept unread.
   */
  schemaOf(sdl: string): GraphQLSchema;
  /**
   * The changes from the SDL to `schema` that break a client of the SDL (`findSchemaChanges` of
   * graphql-js), but those the schema builder makes on purpose: a resolver field that is nullable
   * at its top (an error nulls only that field, so the rest of the answer stays), and the
   * definitions of Apollo Federation (its directives and `_FieldSet`, `link__Import`, ...).
   */
  breakingChanges(sdl: string, schema: GraphQLSchema): readonly BreakingChange[];
}

class GraphqlSdlImpl implements GraphqlSdl {
  schemaOf(sdl: string): GraphQLSchema {
    const document = parse(sdl);
    const defined = new Set(
      document.definitions.flatMap((d) =>
        'name' in d && d.name !== undefined && !(d.kind in DEFINITION_OF) ? [d.name.value] : [],
      ),
    );
    const definitions: DefinitionNode[] = [];
    for (const d of document.definitions) {
      if (d.kind === Kind.SCHEMA_EXTENSION) {
        continue;
      }
      const kind = DEFINITION_OF[d.kind];
      if (kind !== undefined && 'name' in d && d.name !== undefined && !defined.has(d.name.value)) {
        // The first extension of a type defined nowhere defines it; the next ones extend it.
        defined.add(d.name.value);
        definitions.push({ ...d, kind } as DefinitionNode);
        continue;
      }
      definitions.push(d);
    }
    return buildASTSchema({ ...document, definitions }, { assumeValidSDL: true });
  }

  breakingChanges(sdl: string, schema: GraphQLSchema): readonly BreakingChange[] {
    const source = this.schemaOf(sdl);
    const breaking = new Set<string>(Object.values(BreakingChangeType));
    return findSchemaChanges(source, schema)
      .filter((c): c is BreakingChange => breaking.has(c.type))
      .filter(
        (c) =>
          !DIRECTIVE_CHANGES.has(c.type) &&
          !(c.type === 'TYPE_REMOVED' && FEDERATION_TYPE.test(c.description.split(' ')[0] ?? '')) &&
          !this._isResolverNullability(c, source, schema),
      );
  }

  /** Whether a change is only a resolver field made nullable at its top. */
  private _isResolverNullability(
    change: BreakingChange,
    source: GraphQLSchema,
    schema: GraphQLSchema,
  ): boolean {
    if (change.type !== 'FIELD_CHANGED_KIND') {
      return false;
    }
    // "Field Query.order changed type from Order! to Order."
    const at = /(\w+)\.(\w+) changed type/.exec(change.description);
    if (at === null) {
      return false;
    }
    const [, typeName = '', fieldName = ''] = at;
    const before = (
      source.getType(typeName) as { getFields?: () => Record<string, unknown> } | undefined
    )?.getFields?.()[fieldName] as { type: unknown } | undefined;
    const after = (
      schema.getType(typeName) as { getFields?: () => Record<string, unknown> } | undefined
    )?.getFields?.()[fieldName] as
      { type: unknown; extensions?: { leyyo?: { host?: unknown } } } | undefined;
    return (
      before !== undefined &&
      after?.extensions?.leyyo?.host !== undefined &&
      isNonNullType(before.type) &&
      String(before.type.ofType) === String(after.type)
    );
  }
}

/** An SDL compared with the schema of the code made from it. */
export const graphqlSdl: GraphqlSdl = new GraphqlSdlImpl();
