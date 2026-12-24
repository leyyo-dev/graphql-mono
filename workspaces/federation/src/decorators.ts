import { builtin, defineEndpoint, DeveloperError, registry, type DecoratorDef } from '@leyyo/core';

/** Options of `@GraphqlReference` as stored. */
export interface GraphqlReferenceOptions {
  /** The field sets of the entity's `@key` directives (`'id'`, `'sku region'`); `['id']` by default. */
  readonly keys: readonly string[];
}

/** Options of `@GraphqlKey`. */
export interface GraphqlKeyOptions {
  /** The field set of the key: `'id'`, `'sku region'`, `'id owner { id }'`. */
  readonly fields: string;
  /**
   * Whether this subgraph resolves the entity by the key; `false` for a stub of an entity another
   * subgraph owns (`@key(fields: "id", resolvable: false)`).
   */
  readonly resolvable?: boolean;
}

/** A field set of `@requires` or `@provides`: `'weight'`, `'owner { name }'`. */
export interface GraphqlFieldSetOptions {
  readonly fields: string;
}

/** Options of `@GraphqlTag`. */
export interface GraphqlTagOptions {
  readonly name: string;
}

/** A field set is a selection without braces: names, nested selections, never empty. */
function checkFieldSet(fields: string, decorator: string): void {
  if (fields.trim() === '') {
    throw new DeveloperError(
      'leyyo.graphql.federation.empty-field-set',
      `@${decorator} needs the fields it names`,
      {
        decorator,
        hint: 'A field set of Apollo Federation names fields of the type, as a selection without braces.',
        fix: `@${decorator}('id'), or several names and nested selections: @${decorator}('sku region { code }').`,
      },
    );
  }
}

const referenceDef = builtin('leyyo.graphql.federation.GraphqlReference', () =>
  defineEndpoint<GraphqlReferenceOptions>({
    fqn: 'leyyo.graphql.federation.GraphqlReference',
    context: 'graphql',
    validate: (options) => {
      for (const keys of options.keys) {
        checkFieldSet(keys, 'GraphqlReference');
      }
    },
  }),
);

/**
 * The reference resolver of the entity of a `@GraphqlResolver(Type)`: the router sends it a
 * representation (`{ __typename: 'Bike', id: 'bike-7' }`) and it answers the entity. The key
 * fields arrive as its input (`@Input(BikeKeyDto)`), through the input pipeline; the type gets a
 * `@key` per field set, `@key(fields: "id")` by default. It runs like a resolver: its middleware,
 * the output pipeline, the security of the app unless it is `@Public`. On a method of
 * `@GraphqlResolver(BikeDto)`: `@GraphqlReference() @Input(BikeKeyDto) @Output(BikeDto) bike(...)`.
 */
export const GraphqlReference = referenceDef.factory((keys?: string | readonly string[]) =>
  referenceDef.decorate({ keys: keys === undefined ? ['id'] : [keys].flat() }),
);

const keyDef = builtin('leyyo.graphql.federation.GraphqlKey', () =>
  registry.define<GraphqlKeyOptions, 'class'>({
    fqn: 'leyyo.graphql.federation.GraphqlKey',
    targets: ['class'],
    repeat: 'multiple',
    validate: (options) => {
      checkFieldSet(options.fields, 'GraphqlKey');
    },
  }),
);

/**
 * A `@key` of a DTO's type besides the ones of its reference resolver; with
 * `{ resolvable: false }` a stub of an entity another subgraph owns, which this one only refers to.
 */
export const GraphqlKey = keyDef.factory((fields: string, options?: { resolvable?: boolean }) =>
  keyDef.decorate({
    fields,
    ...(options?.resolvable === undefined ? {} : { resolvable: options.resolvable }),
  }),
);

/** A decorator without options, defined once, on the given targets. */
function flag(fqn: string, targets: readonly ('class' | 'field' | 'method')[]): DecoratorDef {
  return builtin(fqn, () => registry.define({ fqn, targets }));
}

const shareableDef = flag('leyyo.graphql.federation.GraphqlShareable', [
  'class',
  'field',
  'method',
]);
/** `@shareable`: other subgraphs resolve the type or the field too. */
export const GraphqlShareable = shareableDef.factory(() => shareableDef.decorate(undefined));

const externalDef = flag('leyyo.graphql.federation.GraphqlExternal', ['field']);
/** `@external`: a field of a DTO that another subgraph resolves; named by `@requires` or `@provides`. */
export const GraphqlExternal = externalDef.factory(() => externalDef.decorate(undefined));

const inaccessibleDef = flag('leyyo.graphql.federation.GraphqlInaccessible', [
  'class',
  'field',
  'method',
]);
/** `@inaccessible`: kept out of the supergraph's API; only the router and the subgraphs see it. */
export const GraphqlInaccessible = inaccessibleDef.factory(() =>
  inaccessibleDef.decorate(undefined),
);

const fieldSetDef = (
  fqn: string,
  decorator: string,
): DecoratorDef<GraphqlFieldSetOptions, 'field' | 'method'> =>
  builtin(fqn, () =>
    registry.define<GraphqlFieldSetOptions, 'field' | 'method'>({
      fqn,
      targets: ['field', 'method'],
      validate: (options) => {
        checkFieldSet(options.fields, decorator);
      },
    }),
  );

const requiresDef = fieldSetDef('leyyo.graphql.federation.GraphqlRequires', 'GraphqlRequires');
/**
 * `@requires(fields:)`: the field's resolver needs these `@external` fields of its parent; the
 * router fetches them first and they arrive in the parent (`graphqlEngine.parentOf(ctx)`).
 */
export const GraphqlRequires = requiresDef.factory((fields: string) =>
  requiresDef.decorate({ fields }),
);

const providesDef = fieldSetDef('leyyo.graphql.federation.GraphqlProvides', 'GraphqlProvides');
/** `@provides(fields:)`: the field's result already carries these `@external` fields of its type. */
export const GraphqlProvides = providesDef.factory((fields: string) =>
  providesDef.decorate({ fields }),
);

const tagDef = builtin('leyyo.graphql.federation.GraphqlTag', () =>
  registry.define<GraphqlTagOptions, 'class' | 'field' | 'method'>({
    fqn: 'leyyo.graphql.federation.GraphqlTag',
    targets: ['class', 'field', 'method'],
    repeat: 'multiple',
  }),
);
/** `@tag(name:)`: a label for contracts of the supergraph (`@GraphqlTag('partner')`). */
export const GraphqlTag = tagDef.factory((name: string) => tagDef.decorate({ name }));

/** The definitions, for the subgraph's printer. */
export const federationDefs = {
  reference: referenceDef,
  key: keyDef,
  shareable: shareableDef,
  external: externalDef,
  inaccessible: inaccessibleDef,
  requires: requiresDef,
  provides: providesDef,
  tag: tagDef,
} as const;
