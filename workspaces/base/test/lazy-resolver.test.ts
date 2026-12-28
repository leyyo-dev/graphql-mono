import { afterEach, beforeEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  catalog,
  config,
  defineCheck,
  developerWarnings,
  Field,
  ForbiddenError,
  Fqn,
  HIDDEN_ERROR_NAME,
  Input,
  Lazy,
  lazyRecords,
  logger,
  Output,
  PipelineSettings,
  registry,
  setFqn,
  type AnyClass,
  type LogRecord,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { printSchema } from 'graphql';
import {
  graphqlEngine,
  graphqlLazy,
  GraphqlMutation,
  GraphqlQuery,
  GraphqlResolver,
  GraphqlSubscription,
} from '@leyyo/graphql';

// Operations read GraphqlConfig, which the lifecycle loads in a service.
beforeEach(() => {
  config.load({ sources: [testTool.source({})] });
});

afterEach(() => {
  config.$testReset();
  catalog.$testReset();
  developerWarnings.$testReset();
  logger.$testReset();
});

// `@Public` of a security package: the engine finds it by the tag `opens-security`.
const publicDef = registry.define({
  fqn: 'lazy_test.Public',
  targets: ['class', 'method'],
  tags: ['security', 'opens-security'],
});
const Public = publicDef.factory(() => publicDef.decorate());

/** The app's security middleware: it refuses every caller. */
const refuseDef = defineCheck({
  fqn: 'lazy_test.Refuse',
  contexts: ['graphql'],
  tags: ['security'],
  failure: ForbiddenError,
});
refuseDef.setCallback(() => false);

class ReportInputDto {
  @Field('string')
  readonly name: string = '';
}
setFqn(ReportInputDto, 'lazy_test.ReportInputDto');

/** A method decorator of a record, as `leyyo extract` writes it. */
interface RecordedMethod {
  readonly member: string;
  readonly decorator: string;
  readonly args: readonly unknown[];
}

interface RecordedResolver {
  readonly fqn: string;
  /** The field names of its query and its mutation. */
  readonly query: string;
  readonly mutation: string;
  /** How many times its file was imported. */
  loads: number;
  /** Whether the next import fails, as a module with an error at its top level. */
  shouldFail: boolean;
}

let sequence = 0;

/** How the module of a recorded resolver defines its class when it is imported. */
type Define = (resolver: RecordedResolver) => AnyClass;

/** The class of a `@Lazy()` resolver, as its module defines it. */
const resolverClass: Define = ({ fqn, query, mutation }) => {
  @Lazy()
  @Fqn(fqn)
  @GraphqlResolver()
  class ReportResolver {
    @GraphqlQuery(query)
    @Input('lazy_test.ReportInputDto')
    @Output('string')
    build(input: ReportInputDto): string {
      return `built ${input.name}`;
    }

    @GraphqlMutation(mutation)
    @Output('boolean')
    drop(): boolean {
      return true;
    }
  }
  return ReportResolver;
};

/**
 * Registers the record of a `@Lazy()` resolver, as `src/leyyo/gen/lazy.ts` does: its methods as
 * `leyyo extract` read them from the class; `define` is what the class has when it is imported (they
 * differ for a stale record). Every call gives a new FQN and field names.
 */
const recordedResolver = (
  define: Define = resolverClass,
  methods?: (query: string, mutation: string) => readonly RecordedMethod[],
): RecordedResolver => {
  sequence++;
  const fqn = `lazy_test.Report${String(sequence)}Resolver`;
  const query = `report${String(sequence)}`;
  const mutation = `dropReport${String(sequence)}`;
  const resolver: RecordedResolver = { fqn, query, mutation, loads: 0, shouldFail: false };
  let isDefined = false;
  const data = {
    options: {},
    methods: methods?.(query, mutation) ?? [
      { member: 'build', decorator: 'GraphqlQuery', args: [query] },
      { member: 'build', decorator: 'Input', args: ['lazy_test.ReportInputDto'] },
      { member: 'build', decorator: 'Output', args: ['string'] },
      { member: 'drop', decorator: 'GraphqlMutation', args: [mutation] },
      { member: 'drop', decorator: 'Output', args: ['boolean'] },
    ],
  };
  lazyRecords.register({
    fqn,
    kind: 'resolver',
    file: `src/report-${String(sequence)}.resolver.ts`,
    data,
    hash: lazyRecords.hashOf('resolver', data),
    load: async () => {
      resolver.loads++;
      // A real import resolves later; the calls that come meanwhile share it.
      await testTool.settle(5);
      if (resolver.shouldFail) {
        resolver.shouldFail = false;
        throw new TypeError('the module failed at its top level');
      }
      if (!isDefined) {
        define(resolver);
        isDefined = true;
      }
    },
  });
  return resolver;
};

/** The stale-record warnings about the FQN among the captured lines. */
const staleOf = (lines: readonly LogRecord[], fqn: string): number =>
  lines.filter(
    (l) => l.error?.code === 'leyyo.core.lazy.stale.record' && l.error.params?.['fqn'] === fqn,
  ).length;

/** Whether a logged line carries an error with `text` in it (its key, its message). */
const hasError = (line: LogRecord, text: string): boolean =>
  line.error !== undefined && JSON.stringify(line.error).includes(text);

describe('a @Lazy() resolver (common-1665)', () => {
  test('[graphql-t244] its record puts its fields into the schema at start without importing the class, which loads once on the first call', async () => {
    const lines = logger.$testCapture();
    const resolver = recordedResolver();
    assert.equal(graphqlLazy.isRecorded, true);
    const runtime = graphqlEngine.create();
    const sdl = printSchema(runtime.schema);
    assert.ok(sdl.includes(`${resolver.query}(name: String! = "")`), sdl);
    assert.ok(sdl.includes(`${resolver.mutation}: Boolean`), sdl);
    assert.equal(resolver.loads, 0);
    // The calls that come during the load share it.
    const answers = await Promise.all([
      runtime.execute({ query: `{ ${resolver.query}(name: "a") }` }),
      runtime.execute({ query: `{ ${resolver.query}(name: "b") }` }),
      runtime.execute({ query: `mutation { ${resolver.mutation} }` }),
    ]);
    testMatch.same(answers, [
      { data: { [resolver.query]: 'built a' } },
      { data: { [resolver.query]: 'built b' } },
      { data: { [resolver.mutation]: true } },
    ]);
    testMatch.same(await runtime.execute({ query: `{ ${resolver.query}(name: "c") }` }), {
      data: { [resolver.query]: 'built c' },
    });
    assert.equal(resolver.loads, 1);
    assert.ok(lines.some((l) => l.message === 'lazy GraphQL resolver loaded'));
    // The class declares what its record holds: no warning.
    assert.equal(staleOf(lines, resolver.fqn), 0);
  });

  test('[graphql-t245] a load that fails answers a hidden error and the next call loads again; a stale record warns and its lost field fails', async () => {
    const lines = logger.$testCapture();
    const resolver = recordedResolver();
    // The class renamed its query after leyyo extract wrote the record.
    const stale = recordedResolver((r) => resolverClass({ ...r, query: `${r.query}Renamed` }));
    const runtime = graphqlEngine.create();
    resolver.shouldFail = true;
    const failed = await runtime.execute({ query: `{ ${resolver.query}(name: "a") }` });
    testMatch.like(failed, {
      data: { [resolver.query]: null },
      errors: [{ extensions: { name: HIDDEN_ERROR_NAME } }],
    });
    assert.ok(
      lines.some(
        (l) =>
          l.message === 'a lazy GraphQL resolver could not be loaded' &&
          hasError(l, 'leyyo.graphql.lazy-load-failed'),
      ),
    );
    testMatch.same(await runtime.execute({ query: `{ ${resolver.query}(name: "b") }` }), {
      data: { [resolver.query]: 'built b' },
    });
    assert.equal(resolver.loads, 2);

    testMatch.like(await runtime.execute({ query: `{ ${stale.query}(name: "c") }` }), {
      data: { [stale.query]: null },
      errors: [{ extensions: { name: HIDDEN_ERROR_NAME } }],
    });
    assert.equal(staleOf(lines, stale.fqn), 1);
    assert.ok(lines.some((l) => hasError(l, 'leyyo.graphql.lazy-field-missing')));
    // Its other field is still the same and is served.
    testMatch.same(await runtime.execute({ query: `mutation { ${stale.mutation} }` }), {
      data: { [stale.mutation]: true },
    });
  });

  test('[graphql-t246] a class with a record that loaded before the start is served from its class, its record only compared with it', async () => {
    const lines = logger.$testCapture();
    const early = recordedResolver();
    const earlyClass = resolverClass(early);
    const runtime = graphqlEngine.create();
    testMatch.same(await runtime.execute({ query: `{ ${early.query}(name: "a") }` }), {
      data: { [early.query]: 'built a' },
    });
    assert.equal(early.loads, 0);
    assert.equal(staleOf(lines, early.fqn), 0);

    // A class that no longer fits its record.
    const changed = recordedResolver();
    resolverClass({ ...changed, mutation: `${changed.mutation}Renamed` });
    graphqlEngine.create();
    assert.equal(staleOf(lines, changed.fqn), 1);
    // A list given by hand takes no record.
    const other = recordedResolver();
    const schema = graphqlEngine.create({ resolvers: [earlyClass] }).schema;
    assert.equal(schema.getQueryType()?.getFields()[other.query], undefined);
  });

  test('[graphql-t247] a record of a field resolver, of no operation or of a name GraphQL refuses fails the start', () => {
    const cases: readonly (readonly [string, (q: string, m: string) => RecordedMethod[]])[] = [
      [
        'leyyo.graphql.lazy-field-resolver',
        (q) => [{ member: 'total', decorator: 'GraphqlField', args: [q] }],
      ],
      [
        'leyyo.graphql.lazy-no-fields',
        () => [{ member: 'build', decorator: 'Output', args: ['string'] }],
      ],
      [
        'leyyo.graphql.invalid-name',
        () => [{ member: 'build', decorator: 'GraphqlQuery', args: ['not a name'] }],
      ],
      [
        'leyyo.graphql.name-repeated',
        (q) => [
          { member: 'a', decorator: 'GraphqlQuery', args: [q] },
          { member: 'b', decorator: 'GraphqlQuery', args: [q] },
        ],
      ],
    ];
    for (const [code, methods] of cases) {
      catalog.$testReset();
      recordedResolver(resolverClass, methods);
      assert.throws(() => graphqlEngine.create(), testMatch.error({ code }));
    }
  });

  test('[graphql-t248] a lazy field never opens the app security; a @Public class fails its load', async () => {
    const lines = logger.$testCapture();
    const opened = recordedResolver(({ fqn, query, mutation }) => {
      @Lazy()
      @Fqn(fqn)
      @GraphqlResolver()
      @Public()
      class OpenResolver {
        @GraphqlQuery(query)
        @Input('lazy_test.ReportInputDto')
        @Output('string')
        build(input: ReportInputDto): string {
          return input.name;
        }

        @GraphqlMutation(mutation)
        @Output('boolean')
        drop(): boolean {
          return true;
        }
      }
      return OpenResolver;
    });
    const plain = recordedResolver();
    @GraphqlResolver()
    @Public()
    class OpenEagerResolver {
      @GraphqlQuery(`open${String(sequence)}`)
      @Output('string')
      open(): string {
        return 'open';
      }
    }
    const runtime = graphqlEngine.create({
      pipeline: new PipelineSettings().use(refuseDef),
    });
    // An eager @Public resolver skips the app's security; a lazy field never does.
    testMatch.same(await runtime.execute({ query: `{ open${String(sequence)} }` }), {
      data: { [`open${String(sequence)}`]: 'open' },
    });
    testMatch.like(await runtime.execute({ query: `{ ${plain.query}(name: "a") }` }), {
      errors: [{ extensions: { name: 'leyyo.core.ForbiddenError' } }],
    });
    assert.equal(plain.loads, 0);
    assert.ok(registry.has(OpenEagerResolver, publicDef));
    const open = graphqlEngine.create();
    testMatch.like(await open.execute({ query: `{ ${opened.query}(name: "a") }` }), {
      data: { [opened.query]: null },
      errors: [{ extensions: { name: HIDDEN_ERROR_NAME } }],
    });
    assert.ok(lines.some((l) => hasError(l, 'leyyo.graphql.lazy-public')));
  });

  test('[graphql-t249] a lazy subscription gives its events once its class loaded', async () => {
    const resolver = recordedResolver(
      ({ fqn, query, mutation }) => {
        @Lazy()
        @Fqn(fqn)
        @GraphqlResolver()
        class TickResolver {
          @GraphqlQuery(query)
          @Output('string')
          build(): string {
            return 'built';
          }

          @GraphqlSubscription(mutation)
          @Output('leyyo.core.Integer')
          async *ticks(): AsyncGenerator<number> {
            yield await Promise.resolve(1);
            yield 2;
          }
        }
        return TickResolver;
      },
      (query, mutation) => [
        { member: 'build', decorator: 'GraphqlQuery', args: [query] },
        { member: 'build', decorator: 'Output', args: ['string'] },
        { member: 'ticks', decorator: 'GraphqlSubscription', args: [mutation] },
        { member: 'ticks', decorator: 'Output', args: ['leyyo.core.Integer'] },
      ],
    );
    const runtime = graphqlEngine.create();
    assert.ok(runtime.schema.getSubscriptionType()?.getFields()[resolver.mutation] !== undefined);
    const events = await runtime.subscribe({ query: `subscription { ${resolver.mutation} }` });
    assert.ok(Symbol.asyncIterator in events);
    const got: unknown[] = [];
    for await (const event of events) {
      got.push(event);
    }
    testMatch.same(got, [
      { data: { [resolver.mutation]: 1 } },
      { data: { [resolver.mutation]: 2 } },
    ]);
    assert.equal(resolver.loads, 1);
  });
});
