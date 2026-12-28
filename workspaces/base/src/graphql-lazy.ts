import { formatType, lazyRecords, nameOf, type AnyClass } from '@leyyo/core';
import {
  LAZY_RESOLVER_KIND,
  recordedResolversOf,
  resolversOf,
  type GraphqlEndpoint,
} from './resolver.ts';

/**
 * A `@Lazy()` resolver whose class is not loaded: known by the record `leyyo extract` wrote of it, its
 * root fields are in the schema from the start and its class loads on the first call of one.
 */
export interface GraphqlLazyResolver {
  /** The FQN of its class, the entry of the unit that imports its file. */
  readonly fqn: string;
  /** Its root fields, read from the record (`host` is `undefined`, `lazy` the FQN). */
  readonly endpoints: readonly GraphqlEndpoint[];
}

/** The `@Lazy()` resolvers of the process, read from their records (`lazyRecords.of('resolver')`). */
export interface GraphqlLazy {
  /** Whether a `@Lazy()` resolver is recorded, so the hosts build a schema without a loaded resolver. */
  readonly isRecorded: boolean;
  /**
   * The `@Lazy()` resolvers whose class is not among `loaded`, from their records, in the order
   * they were registered. A class among `loaded` that has a record (imported before the start, or
   * `LEYYO_LAZY=off`) is served from its class, and its record is only compared with it (`verify`).
   * @throws {DeveloperError} the errors of reading a record: `leyyo.graphql.lazy-field-resolver`,
   * `leyyo.graphql.lazy-no-fields`, `leyyo.graphql.invalid-name`, `leyyo.graphql.name-repeated`.
   */
  of(loaded: readonly AnyClass[]): readonly GraphqlLazyResolver[];
  /**
   * Compares the root fields of a loaded resolver class (kind, name, arguments, result) with its
   * record. A record that reads otherwise is stale: `leyyo extract` was not run after the class
   * changed, and the schema keeps the recorded fields until the next start. Logged as the developer
   * warning `leyyo.core.lazy.stale.record`; nothing is thrown.
   * @returns `false` when the record is stale; `true` when it fits or there is none.
   */
  verify(cls: AnyClass): boolean;
}

/** What the schema reads of an endpoint, to compare a record with its class. */
type Shape = readonly [string, string, string, string | undefined, string | undefined];

class GraphqlLazyImpl implements GraphqlLazy {
  get isRecorded(): boolean {
    return lazyRecords.of(LAZY_RESOLVER_KIND).length > 0;
  }

  of(loaded: readonly AnyClass[]): readonly GraphqlLazyResolver[] {
    const names = new Set<string>();
    for (const cls of loaded) {
      const fqn = nameOf(cls);
      names.add(fqn);
      if (lazyRecords.find(fqn)?.kind === LAZY_RESOLVER_KIND) {
        this.verify(cls);
      }
    }
    return lazyRecords
      .of(LAZY_RESOLVER_KIND)
      .filter((r) => !names.has(r.fqn))
      .map((r) => ({ fqn: r.fqn, endpoints: recordedResolversOf(r.fqn, r.data) }));
  }

  verify(cls: AnyClass): boolean {
    const fqn = nameOf(cls);
    const record = lazyRecords.find(fqn);
    if (record?.kind !== LAZY_RESOLVER_KIND) {
      return true;
    }
    const loaded = this._shapesOf(resolversOf(cls));
    let recorded: readonly Shape[] | undefined;
    try {
      recorded = this._shapesOf(recordedResolversOf(fqn, record.data));
    } catch {
      // A record the class no longer fits (a field resolver, no operation left) is stale too.
      recorded = undefined;
    }
    if (JSON.stringify(recorded) === JSON.stringify(loaded)) {
      return true;
    }
    // The record holds the decorators as written, the class only what they stored; compared by
    // what the schema reads of both, a stale one is reported by core with the class's fields,
    // whose hash never equals the record's.
    return lazyRecords.verify(fqn, { fields: loaded });
  }

  /** The endpoints as the schema reads them, sorted by member like a record. */
  private _shapesOf(endpoints: readonly GraphqlEndpoint[]): readonly Shape[] {
    return endpoints
      .map((e): Shape => [
        e.member,
        e.kind,
        e.name,
        e.input === undefined ? undefined : formatType(e.input),
        e.output === undefined ? undefined : formatType(e.output),
      ])
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  }
}

/** The `@Lazy()` resolvers of the process. */
export const graphqlLazy: GraphqlLazy = new GraphqlLazyImpl();
