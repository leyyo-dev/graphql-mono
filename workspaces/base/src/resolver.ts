import {
  builtin,
  container as globalContainer,
  defineEndpoint,
  defineHost,
  DeveloperError,
  findByFqn,
  Input,
  Output,
  registry,
  stereotypes,
  toNode,
  typeRecords,
  type AnyClass,
  type Container,
  type TypeInput,
  type TypeNode,
} from '@leyyo/core';
import { classOrigin } from './class-origin.ts';

/**
 * Where a resolver method sits in the schema: a root field of `Query`, `Mutation` or
 * `Subscription`, or a field of its type.
 */
export type GraphqlOperationKind = 'query' | 'mutation' | 'subscription' | 'field';

/** Options of `@GraphqlQuery`, `@GraphqlMutation` and `@GraphqlField` as stored. */
export interface GraphqlOperationOptions {
  readonly kind: GraphqlOperationKind;
  /** The field name in the schema; the method name when left out. */
  readonly name?: string;
  /** A field resolver called once for many parents (`@GraphqlField({ isBatch: true })`). */
  readonly isBatch?: boolean;
  /** The weight of the field in the cost of an operation (`GRAPHQL_MAX_COST`). */
  readonly cost?: number;
}

/** Options of `@GraphqlQuery`, `@GraphqlMutation` and `@GraphqlSubscription`. */
export interface GraphqlRootOptions {
  /** The field name in the schema; the method name when left out. */
  readonly name?: string;
  /**
   * The weight of the field in the cost of an operation, a whole number from 0
   * (`GRAPHQL_MAX_COST`): 1 when left out, as every field that is not a scalar or an enum; the
   * arguments `first`, `last` or `limit` multiply the cost of what is asked below it.
   */
  readonly cost?: number;
}

/** Options of `@GraphqlField`. */
export interface GraphqlFieldOptions {
  /** The field name in the schema; the method name when left out. */
  readonly name?: string;
  /** The weight of the field in the cost of an operation, as `GraphqlRootOptions.cost`. */
  readonly cost?: number;
  /**
   * Called once for every parent the operation asks the field of, instead of once per parent:
   * the method reads them with `graphqlEngine.parentsOf(ctx)` and returns one result per parent,
   * in their order; its `@Output` is that list (`@Output('CustomerDto[]')`), the field's type
   * its item. Calls with other arguments are batched apart.
   */
  readonly isBatch?: boolean;
}

declare module '@leyyo/core' {
  interface StereotypeMap {
    /** A class of `@GraphqlResolver`: the queries, mutations and field resolvers of a service. */
    resolver: true;
  }
}

// The registry is global: a module reloaded in a test finds the stereotype already there.
if (!stereotypes.has('resolver')) {
  stereotypes.define('resolver', {
    description: 'A class that resolves GraphQL queries, mutations and fields',
    suffix: 'resolver',
    overrides: ['service', 'host'],
  });
}

/** The recorded types that stand for no value (`leyyo gen` writes a `void` return as it is). */
const NO_VALUE: ReadonlySet<string> = new Set(['void', 'undefined']);

/** A GraphQL name: `[_A-Za-z][_0-9A-Za-z]*`, never starting with `__` (reserved for introspection). */
const NAME = /^(?!__)[_A-Za-z][_0-9A-Za-z]*$/;

/** The decorator of each kind of operation, as a developer writes it. */
const DECORATORS: Readonly<Record<GraphqlOperationKind, string>> = {
  query: 'GraphqlQuery',
  mutation: 'GraphqlMutation',
  subscription: 'GraphqlSubscription',
  field: 'GraphqlField',
};

/**
 * @throws {DeveloperError} `leyyo.graphql.invalid-name` when `name` is no GraphQL name; its fix
 * names the decorator of `kind` in the form it takes, a plain string.
 */
function checkName(name: string | undefined, kind: GraphqlOperationKind): void {
  if (name !== undefined && !NAME.test(name)) {
    const decorator = DECORATORS[kind];
    throw new DeveloperError(
      'leyyo.graphql.invalid-name',
      `@${decorator} needs a GraphQL name such as 'orders', not '${name}'`,
      {
        decorator,
        name,
        hint: 'A GraphQL name is letters, digits and _, not starting with a digit or __ (reserved for introspection); the name becomes a field of the schema.',
        fix: `Give a GraphQL name, e.g. @${decorator}('orders'), or leave the name out to use the method's name.`,
      },
    );
  }
}

const resolverDef = builtin('leyyo.graphql.GraphqlResolver', () =>
  defineHost<AnyClass | undefined>({
    fqn: 'leyyo.graphql.GraphqlResolver',
    context: 'graphql',
    stereotype: 'resolver',
    validate: (type) => {
      if (type !== undefined && typeof type !== 'function') {
        throw new DeveloperError(
          'leyyo.graphql.invalid-resolver-type',
          '@GraphqlResolver takes the class of the type its fields belong to',
          {
            type: String(type),
            hint: '@GraphqlResolver(Type) names the class whose fields the resolver adds (@GraphqlField); anything else has no fields to add to.',
            fix: '@GraphqlResolver(Order) for the fields of Order, or @GraphqlResolver() for a resolver of root queries and mutations only.',
          },
        );
      }
    },
  }),
);

/**
 * A class that resolves GraphQL fields: root queries and mutations, and, with the class of a
 * type (`@GraphqlResolver(Order)`), the fields of that type (`@GraphqlField`). Resolvers are
 * injectable.
 */
export const GraphqlResolver = resolverDef.factory((type?: AnyClass) => {
  const decorate = resolverDef.decorate(type);
  const decorateFrom: typeof decorate = (value, context) => {
    if (typeof value === 'function') {
      classOrigin.record(value, decorateFrom);
    }
    decorate(value, context);
  };
  return decorateFrom;
});

const operationDef = builtin('leyyo.graphql.GraphqlOperation', () =>
  defineEndpoint<GraphqlOperationOptions>({
    fqn: 'leyyo.graphql.GraphqlOperation',
    context: 'graphql',
    validate: (options) => {
      checkName(options.name, options.kind);
      checkCost(options.cost, options.kind);
    },
  }),
);

const queryDef = builtin('leyyo.graphql.GraphqlQuery', () =>
  operationDef.alias({ fqn: 'leyyo.graphql.GraphqlQuery', defaults: { kind: 'query' } }),
);
const mutationDef = builtin('leyyo.graphql.GraphqlMutation', () =>
  operationDef.alias({ fqn: 'leyyo.graphql.GraphqlMutation', defaults: { kind: 'mutation' } }),
);
const subscriptionDef = builtin('leyyo.graphql.GraphqlSubscription', () =>
  operationDef.alias({
    fqn: 'leyyo.graphql.GraphqlSubscription',
    defaults: { kind: 'subscription' },
  }),
);
const fieldDef = builtin('leyyo.graphql.GraphqlField', () =>
  operationDef.alias({ fqn: 'leyyo.graphql.GraphqlField', defaults: { kind: 'field' } }),
);

/** Builds the stored options; a name is kept only when given, so the method name stays the default. */
function optionsOf(
  kind: GraphqlOperationKind,
  given: string | GraphqlRootOptions | undefined,
): GraphqlOperationOptions {
  const { name, cost } =
    typeof given === 'string' ? { name: given, cost: undefined } : (given ?? {});
  return {
    kind,
    ...(name === undefined ? {} : { name }),
    ...(cost === undefined ? {} : { cost }),
  };
}

/**
 * @throws {DeveloperError} `leyyo.graphql.invalid-cost` when `cost` is not a whole number from 0.
 */
function checkCost(cost: unknown, kind: GraphqlOperationKind): void {
  if (cost !== undefined && !(Number.isSafeInteger(cost) && (cost as number) >= 0)) {
    const shown = typeof cost === 'number' || typeof cost === 'string' ? String(cost) : typeof cost;
    const decorator = DECORATORS[kind];
    throw new DeveloperError(
      'leyyo.graphql.invalid-cost',
      `@${decorator} takes a cost that is a whole number from 0, not ${shown}`,
      {
        decorator,
        cost: shown,
        hint: 'The cost is the weight of the field in the cost of an operation, checked against GRAPHQL_MAX_COST before it runs.',
        fix: `Give a whole number, e.g. @${decorator}({ cost: 5 }), or leave cost out for 1.`,
      },
    );
  }
}

/** A root field of `Query`: reads, never changes anything. Its name is the method name by default. */
export const GraphqlQuery = queryDef.factory((nameOrOptions?: string | GraphqlRootOptions) =>
  queryDef.decorate(optionsOf('query', nameOrOptions)),
);
/**
 * A root field of `Subscription`: the method returns an async iterable (an `async *` method), each
 * item, through its `@Output` (the type of one item), an event of the subscription, sent until the
 * iterable ends or the client stops. It runs over WebSocket (`@leyyo/graphql-ws`), never over
 * HTTP. Its name is the method name by default.
 */
export const GraphqlSubscription = subscriptionDef.factory(
  (nameOrOptions?: string | GraphqlRootOptions) =>
    subscriptionDef.decorate(optionsOf('subscription', nameOrOptions)),
);
/** A root field of `Mutation`: changes something. Its name is the method name by default. */
export const GraphqlMutation = mutationDef.factory((nameOrOptions?: string | GraphqlRootOptions) =>
  mutationDef.decorate(optionsOf('mutation', nameOrOptions)),
);
/**
 * A field of the resolver's type (`@GraphqlResolver(Order)`), resolved by the method instead of
 * read from the parent object: `@GraphqlField()`, `@GraphqlField('total')`, or with options,
 * `@GraphqlField({ isBatch: true })`. Its name is the method name by default.
 */
export const GraphqlField = fieldDef.factory((nameOrOptions?: string | GraphqlFieldOptions) => {
  const isBatch = typeof nameOrOptions === 'string' ? undefined : nameOrOptions?.isBatch;
  return fieldDef.decorate({
    ...optionsOf('field', nameOrOptions),
    ...(isBatch === true ? { isBatch } : {}),
  });
});

const interfaceDef = builtin('leyyo.graphql.GraphqlInterface', () =>
  registry.define({
    fqn: 'leyyo.graphql.GraphqlInterface',
    targets: ['class'],
    // Only the class it is written on: its subclasses implement the interface, they are not one.
    inherit: 'none',
  }),
);

/**
 * Makes the type of a DTO class a GraphQL interface in answers: `@GraphqlInterface() class LookupDto`
 * gives `interface Lookup`, and every output type whose class extends it implements it
 * (`type BrandLookup implements Lookup`), so a client selects the shared fields of any of them with
 * one fragment. A field typed with the interface itself finds the type of a value by its class
 * (`instanceof`), else by its `__typename`. As an input the class is an ordinary input type.
 */
export const GraphqlInterface = interfaceDef.factory(() => interfaceDef.decorate(undefined));

/** Whether the class itself (not a parent of it) carries `@GraphqlInterface`. */
export function isGraphqlInterface(cls: AnyClass): boolean {
  return registry.has(cls, interfaceDef);
}

const valueTypeDef = builtin('leyyo.graphql.GraphqlValueType', () =>
  registry.define({
    fqn: 'leyyo.graphql.GraphqlValueType',
    targets: ['class'],
    // The subclasses are values too: the lookup types of every entity extend `LookupDto`.
    inherit: 'inherit',
  }),
);

/**
 * Makes the type of a DTO class a value type: data without an identity of its own, which any
 * service may answer as it is (a lookup, a paging block, an amount). The class and every class that
 * extends it, so `@GraphqlValueType() @GraphqlInterface() class LookupDto` covers `BrandLookup` and
 * every other implementer. Only a marker of the base: a package that reads it gives it its meaning,
 * e.g. `@leyyo/graphql-federation` prints `@shareable` on each such object type.
 */
export const GraphqlValueType = valueTypeDef.factory(() => valueTypeDef.decorate(undefined));

/** The GraphQL name of a type: `GraphQL`'s form, a letter or `_` first, then letters, digits or `_`. */
const GRAPHQL_NAME = /^[_A-Za-z][_0-9A-Za-z]*$/;

const nameDef = builtin('leyyo.graphql.GraphqlName', () =>
  registry.define<string, 'class'>({
    fqn: 'leyyo.graphql.GraphqlName',
    targets: ['class'],
    // A name belongs to one type: a subclass is another type and gets its own.
    inherit: 'none',
    validate: (name) => {
      if (!GRAPHQL_NAME.test(name) || name.startsWith('__')) {
        throw new DeveloperError(
          'leyyo.graphql.invalid-name',
          `@GraphqlName('${name}') is no GraphQL name`,
          {
            name,
            hint: 'A GraphQL name is a letter or _ followed by letters, digits or _, and never starts with __ (reserved for introspection).',
            fix: "Give a name such as @GraphqlName('OrderFilter').",
          },
        );
      }
    },
  }),
);

/**
 * Gives the GraphQL type of a DTO class its name as it is, instead of the short name of its FQN
 * (and `Input` for an input): `@GraphqlName('OrderFilter') class OrderFilterDto` is
 * `input OrderFilter`. For a schema that must keep the names it has (code made from an SDL,
 * `leyyo generate graphql --from`). A name taken by another type is the developer error
 * `leyyo.core.contract.name-clash`.
 * @throws {DeveloperError} `leyyo.graphql.invalid-name` for a name GraphQL does not take.
 */
export const GraphqlName = nameDef.factory((name: string) => nameDef.decorate(name));

/** The name `@GraphqlName` gives the class itself; `undefined` without one. */
export function graphqlNameOf(cls: AnyClass): string | undefined {
  const [entry] = registry.decoratorsOf(cls, { def: nameDef });
  return entry?.options as string | undefined;
}

/**
 * The DTOs of the paging contract (`pag`) of `@leyyo/common-http`, which the base serves as
 * `HttpPagination` and `OrderHttpList`: value types by their FQN, so that package needs no
 * dependency on GraphQL.
 */
const PAGING_FQNS = ['leyyo.http.HttpPagination', 'leyyo.http.HttpList'];

/**
 * Whether the type of a DTO class is a value type: the class or a parent of it carries
 * `@GraphqlValueType`, or it is a paging DTO of `@leyyo/common-http` (`HttpPagination`,
 * `HttpList` and every list bound to an item, `OrderHttpList`) or a subclass of one.
 */
export function isGraphqlValueType(cls: AnyClass): boolean {
  if (registry.has(cls, valueTypeDef)) {
    return true;
  }
  // By identity: reading the FQN of every class would keep a later `setFqn` from naming it.
  return PAGING_FQNS.some((fqn) => {
    const paging = findByFqn(fqn);
    return typeof paging === 'function' && (cls === paging || cls.prototype instanceof paging);
  });
}

/** One resolver method, as the schema builder and the executor see it. */
export interface GraphqlEndpoint {
  /**
   * The `@GraphqlResolver` class of the method; `undefined` for a field of a `@Lazy()` resolver
   * read from its record (`lazy`), whose class loads on the first call of one of its fields.
   */
  readonly host: AnyClass | undefined;
  /** The FQN of the `@Lazy()` resolver whose record gave the endpoint; left out for a class's. */
  readonly lazy?: string;
  readonly member: string;
  readonly kind: GraphqlOperationKind;
  /** The field name in the schema. */
  readonly name: string;
  /** The type whose field it resolves (`kind: 'field'`); `undefined` for queries and mutations. */
  readonly parent: AnyClass | undefined;
  /** The arguments (`@Input`, else the recorded type of its first parameter), if any. */
  readonly input: TypeNode | undefined;
  /**
   * The result (`@Output`, else its recorded return type), if known; for a batch field the list
   * of its results.
   */
  readonly output: TypeNode | undefined;
  /** The type of the field in the schema: the result, for a batch field the item of the list. */
  readonly result: TypeNode | undefined;
  /** Called once for many parents (`@GraphqlField({ isBatch: true })`). */
  readonly isBatch: boolean;
  /** The weight of the field in the cost of an operation, when the decorator gives one. */
  readonly cost?: number;
}

/** The item of a list type (`T[]`, `Array<T>`, `List<T>`), if it is one. */
function itemOf(node: TypeNode | undefined): TypeNode | undefined {
  if (node?.kind === 'array') {
    return node.item;
  }
  return node?.kind === 'ref' && ['Array', 'List'].includes(node.name) ? node.args[0] : undefined;
}

/**
 * The resolver methods of a `@GraphqlResolver` class, in written order.
 * @throws {DeveloperError} `leyyo.graphql.not-resolver` when the class has no `@GraphqlResolver`,
 * `leyyo.graphql.field-without-type` for a
 * `@GraphqlField` in a resolver without a type, `leyyo.graphql.batch-output` for a batch field
 * whose output (`@Output` or the recorded return type) is not a list, and `leyyo.graphql.name-repeated` when two methods of a class
 * give the same field.
 */
export function resolversOf(cls: AnyClass): readonly GraphqlEndpoint[] {
  const entries = registry.decoratorsOf(cls);
  const host = entries.find((e) => e.member === undefined && e.def.isA(resolverDef));
  if (host === undefined) {
    throw new DeveloperError('leyyo.graphql.not-resolver', `${cls.name} has no @GraphqlResolver`, {
      target: cls.name,
      hint: 'The schema and the engine take only resolver classes; their operations come from @GraphqlQuery, @GraphqlMutation and @GraphqlField of a class with @GraphqlResolver.',
      fix: `Put @GraphqlResolver() on ${cls.name} (@GraphqlResolver(Type) for the fields of a type), or leave it out of resolvers.`,
    });
  }
  const parent = host.options as AnyClass | undefined;
  // Without @Input / @Output the type comes from the method's signature in types.json (leyyo gen),
  // as for an HTTP route, so a plain interface types the arguments or the result. A recorded
  // `void` is no type: no arguments, or an answer of the JSON scalar.
  const typeOf = (member: string, io: typeof Input | typeof Output): TypeNode | undefined => {
    const [entry] = registry.decoratorsOf(cls, { def: registry.get(io), member });
    const type = (entry?.options as { readonly type: TypeInput } | undefined)?.type;
    if (type !== undefined) {
      return toNode(type);
    }
    const recorded = typeRecords.signatureOf(cls, member)?.[io === Input ? 'input' : 'output'];
    return recorded === undefined || NO_VALUE.has(recorded) ? undefined : toNode(recorded);
  };
  const endpoints: GraphqlEndpoint[] = [];
  const seen = new Set<string>();
  // Members come in written order. A method carries one operation decorator: they are aliases of
  // one definition, so the core refuses a second (`leyyo.core.decorator.repeated`).
  for (const e of entries) {
    if (e.member === undefined || !e.def.isA(operationDef)) {
      continue;
    }
    const member = e.member;
    const { kind, name = member, isBatch = false, cost } = e.options as GraphqlOperationOptions;
    checkName(name, kind);
    if (kind === 'field' && parent === undefined) {
      throw new DeveloperError(
        'leyyo.graphql.field-without-type',
        `${cls.name}.${member} is a @GraphqlField, so ${cls.name} needs its type: @GraphqlResolver(Type)`,
        {
          target: cls.name,
          member,
          hint: 'A @GraphqlField resolves a field of a type; the type comes from @GraphqlResolver(Type) of its class.',
          fix: `Name the type on the class, @GraphqlResolver(Order) class ${cls.name} { ... }, or make ${member} a @GraphqlQuery for a root field.`,
        },
      );
    }
    const key = `${kind}:${name}`;
    if (seen.has(key)) {
      throw new DeveloperError(
        'leyyo.graphql.name-repeated',
        `${cls.name} gives the ${kind} field '${name}' twice`,
        {
          target: cls.name,
          kind,
          name,
          hint: 'A type has one field per name; two methods giving the same name would leave it unclear which one resolves it.',
          fix: `Rename one of the methods, or give it another field name: @${DECORATORS[kind]}('otherName').`,
        },
      );
    }
    seen.add(key);
    const output = typeOf(member, Output);
    const item = isBatch ? itemOf(output) : output;
    if (isBatch && item === undefined) {
      throw new DeveloperError(
        'leyyo.graphql.batch-output',
        `${cls.name}.${member} is a batch field, so its @Output is the list of its results, e.g. @Output('CustomerDto[]')`,
        {
          target: cls.name,
          member,
          hint: 'A batch field resolves the field of many parents in one call, so it returns a list with one result per parent, in their order.',
          fix: `Declare a list output on ${member}: @GraphqlField({ isBatch: true }) @Output('CustomerDto[]'), or leave isBatch out to resolve one parent per call.`,
        },
      );
    }
    endpoints.push({
      host: cls,
      member,
      kind,
      name,
      parent: kind === 'field' ? parent : undefined,
      input: typeOf(member, Input),
      output,
      result: item,
      isBatch,
      ...(cost === undefined ? {} : { cost }),
    });
  }
  return endpoints;
}

/**
 * The type of a `@GraphqlResolver(Type)` class, whose fields it resolves; `undefined` for a
 * resolver of root fields only, or a class that is no resolver.
 */
export function resolverTypeOf(cls: AnyClass): AnyClass | undefined {
  const host = registry
    .decoratorsOf(cls)
    .find((e) => e.member === undefined && e.def.isA(resolverDef));
  return host?.options as AnyClass | undefined;
}

/**
 * The `@GraphqlResolver` classes of `container` (the global one by default, which sees every
 * one), in the order they were defined. The hosts give the container of the application they run
 * in, so an application with its own `classes` serves only its own resolvers.
 */
export function resolverClasses(container: Container = globalContainer): readonly AnyClass[] {
  return container.classesBy(resolverDef);
}

/** The kind of the records of `@Lazy()` resolvers (`lazyRecords.of`), as `leyyo gen` writes it. */
export const LAZY_RESOLVER_KIND = 'resolver';

/**
 * A method decorator in the record of a `@Lazy()` resolver, as `leyyo gen` writes it: the member,
 * the decorator's name and its arguments as written
 * (`{ member: 'orders', decorator: 'Output', args: ['OrderDto[]'] }`).
 */
interface RecordedMethod {
  readonly member: string;
  readonly decorator?: string;
  readonly args: readonly unknown[];
}

/** The root kinds of the operation decorators a record names; `@GraphqlField` is refused. */
const RECORDED_KINDS: Readonly<Record<string, GraphqlOperationKind>> = {
  GraphqlQuery: 'query',
  GraphqlMutation: 'mutation',
  GraphqlSubscription: 'subscription',
  GraphqlField: 'field',
};

/**
 * The root fields of a `@Lazy()` resolver from its record (`LAZY_RESOLVER_KIND`), without its
 * class: the kind and the name of each `@GraphqlQuery`, `@GraphqlMutation` and
 * `@GraphqlSubscription` method, its arguments from `@Input` (else the recorded signature of
 * `types.json`, as `resolversOf` reads them) and its result from `@Output` (or the signature). The
 * endpoints carry no `host`, and `lazy` names the class; sorted by member, as the record is.
 * @throws {DeveloperError} `leyyo.graphql.lazy-field-resolver` for a `@GraphqlField` (a lazy
 * resolver resolves root fields only), `leyyo.graphql.lazy-no-fields` for a record without an
 * operation, and `leyyo.graphql.invalid-name`, `leyyo.graphql.name-repeated` as `resolversOf`.
 */
export function recordedResolversOf(fqn: string, data: unknown): readonly GraphqlEndpoint[] {
  const methods = (data as { readonly methods?: readonly RecordedMethod[] } | undefined)?.methods;
  const byMember = new Map<string, RecordedMethod[]>();
  for (const m of methods ?? []) {
    byMember.set(m.member, [...(byMember.get(m.member) ?? []), m]);
  }
  const typeOf = (
    decorators: readonly RecordedMethod[],
    member: string,
    io: 'Input' | 'Output',
  ): TypeNode | undefined => {
    const written = decorators.find((d) => d.decorator === io)?.args[0] as TypeInput | undefined;
    if (written !== undefined) {
      return toNode(written);
    }
    const recorded = typeRecords.handler(`${fqn}.${member}`)?.[io === 'Input' ? 'input' : 'output'];
    return recorded === undefined || NO_VALUE.has(recorded) ? undefined : toNode(recorded);
  };
  const endpoints: GraphqlEndpoint[] = [];
  const seen = new Set<string>();
  for (const [member, decorators] of byMember) {
    const operation = decorators.find(
      (d) => d.decorator !== undefined && d.decorator in RECORDED_KINDS,
    );
    const kind =
      operation?.decorator === undefined ? undefined : RECORDED_KINDS[operation.decorator];
    if (operation === undefined || kind === undefined) {
      continue;
    }
    if (kind === 'field') {
      throw new DeveloperError(
        'leyyo.graphql.lazy-field-resolver',
        `The lazy resolver ${fqn} has the field resolver ${member}; a @Lazy() resolver resolves root fields only`,
        {
          resolver: fqn,
          member,
          hint: 'The schema is built at start from the record of a @Lazy() resolver, without its class; the type a @GraphqlField belongs to is a class (@GraphqlResolver(Order)), which a record cannot name.',
          fix: `Move ${member} to an eager @GraphqlResolver(Type) class, and keep only @GraphqlQuery, @GraphqlMutation and @GraphqlSubscription methods in ${fqn}.`,
        },
      );
    }
    const [given] = operation.args;
    const options =
      typeof given === 'object' && given !== null ? (given as GraphqlRootOptions) : {};
    const name = typeof given === 'string' ? given : (options.name ?? member);
    checkName(name, kind);
    checkCost(options.cost, kind);
    const key = `${kind}:${name}`;
    if (seen.has(key)) {
      throw new DeveloperError(
        'leyyo.graphql.name-repeated',
        `${fqn} gives the ${kind} field '${name}' twice`,
        {
          target: fqn,
          kind,
          name,
          hint: 'A type has one field per name; two methods giving the same name would leave it unclear which one resolves it.',
          fix: `Rename one of the methods, or give it another field name: @${DECORATORS[kind]}('otherName').`,
        },
      );
    }
    seen.add(key);
    const output = typeOf(decorators, member, 'Output');
    endpoints.push({
      host: undefined,
      lazy: fqn,
      member,
      kind,
      name,
      parent: undefined,
      input: typeOf(decorators, member, 'Input'),
      output,
      result: output,
      isBatch: false,
      ...(options.cost === undefined ? {} : { cost: options.cost }),
    });
  }
  if (endpoints.length === 0) {
    throw new DeveloperError(
      'leyyo.graphql.lazy-no-fields',
      `The record of the lazy resolver ${fqn} has no @GraphqlQuery, @GraphqlMutation or @GraphqlSubscription`,
      {
        resolver: fqn,
        hint: 'The fields of a @Lazy() resolver are put into the schema at start from its record, before its class is loaded; without one it would never run.',
        fix: 'Give the class a @GraphqlQuery, @GraphqlMutation or @GraphqlSubscription method and run leyyo gen; never edit src/leyyo.lazy.gen.ts by hand.',
      },
    );
  }
  return endpoints;
}
