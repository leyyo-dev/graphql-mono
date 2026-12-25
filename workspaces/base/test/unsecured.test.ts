import { afterEach, describe, onTestFinished, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  config,
  Container,
  defineCheck,
  developerTodos,
  developerWarnings,
  ForbiddenError,
  Output,
  PipelineSettings,
  registry,
  type AnyClass,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { graphqlEngine, GraphqlQuery, GraphqlResolver, type GraphqlRuntime } from '@leyyo/graphql';
import { NamedResolver } from './fixtures-app/named.resolver.ts';
import { ProbeResolver } from './fixtures-package/probe.resolver.ts';

/** A security middleware as `@leyyo/security` tags its own: `security`. */
const securedDef = defineCheck({
  fqn: 'unsecured_test.Secured',
  contexts: ['graphql'],
  tags: ['security'],
  failure: ForbiddenError,
  defaultCallback: () => true,
});
const Secured = securedDef.factory(() => securedDef.decorate(undefined));

/** A decorator tagged `opens-security`, as `@Public` of `@leyyo/security` is. */
const openDef = registry.define({
  fqn: 'unsecured_test.Open',
  targets: ['class', 'method'],
  tags: ['security', 'opens-security'],
});
const Open = openDef.factory(() => openDef.decorate());

@GraphqlResolver()
class ShopResolver {
  @GraphqlQuery()
  @Output('string')
  open(): string {
    return 'open';
  }

  @GraphqlQuery()
  @Secured()
  @Output('string')
  secured(): string {
    return 'secured';
  }

  @GraphqlQuery()
  @Open()
  @Output('string')
  public(): string {
    return 'public';
  }
}

@GraphqlResolver()
@Open()
class StockResolver {
  @GraphqlQuery()
  @Output('string')
  stock(): string {
    return 'stock';
  }
}

const RESOLVERS: readonly AnyClass[] = [ShopResolver, StockResolver, ProbeResolver];

function runtime(
  pipeline = new PipelineSettings(),
  resolvers: readonly AnyClass[] = RESOLVERS,
): GraphqlRuntime {
  return graphqlEngine.create({
    resolvers,
    container: new Container({ classes: [...resolvers] }),
    pipeline,
  });
}

/**
 * The targets of the `leyyo.graphql.resolver.unsecured` warnings from now on, until the test ends;
 * `clear` forgets those seen so far.
 */
function warned(): { (): unknown[]; clear(): void } {
  const spy = vi.spyOn(developerWarnings, 'warn');
  const written = vi.spyOn(developerTodos, 'write').mockImplementation(() => undefined);
  onTestFinished(() => {
    spy.mockRestore();
    written.mockRestore();
  });
  const targets = (): unknown[] =>
    spy.mock.calls
      .filter((c) => c[0] === 'leyyo.graphql.resolver.unsecured')
      .map((c) => c[2]?.['target']);
  return Object.assign(targets, {
    clear: () => {
      spy.mockClear();
    },
  });
}

afterEach(() => {
  config.$testReset();
});

describe('resolvers without security', () => {
  test('[graphql-t200] a resolver with neither security nor @Public is warned of; in development it runs', async () => {
    const targets = warned();
    for (const env of [{ DEPLOY_ENV: 'development' }, { NODE_ENV: 'test' }]) {
      config.$testReset();
      config.load({ sources: [testTool.source(env)] });
      targets.clear();
      const result = await runtime().execute({ query: '{ open secured public stock probe }' });
      testMatch.same(targets(), ['ShopResolver.open']);
      testMatch.same(result.data, {
        open: 'open',
        secured: 'secured',
        public: 'public',
        stock: 'stock',
        probe: 'ok',
      });
    }
  });

  test('[graphql-t201] in production and staging it is refused with a developer error; security, @Public and an app security middleware keep it open', async () => {
    const targets = warned();
    for (const env of [{ DEPLOY_ENV: 'production' }, { NODE_ENV: 'staging' }]) {
      config.$testReset();
      config.load({ sources: [testTool.source(env)] });
      const server = runtime();
      const refused = await server.execute({ query: '{ open }' });
      testMatch.same(refused.data, { open: null });
      assert.equal(refused.errors?.length, 1);
      testMatch.like(refused.errors[0]?.extensions, { status: 500 });
      // The client sees a hidden 500; the log names the problem.
      assert.ok(refused.errors[0]?.message.includes('ShopResolver') === false);
      testMatch.same((await server.execute({ query: '{ secured public stock probe }' })).data, {
        secured: 'secured',
        public: 'public',
        stock: 'stock',
        probe: 'ok',
      });
      // A security middleware of the app's graphql context secures every resolver.
      targets.clear();
      const app = runtime(new PipelineSettings().use(securedDef));
      testMatch.same(targets(), []);
      testMatch.same((await app.execute({ query: '{ open }' })).data, { open: 'open' });
    }
  });

  test('[graphql-t202] GRAPHQL_SHOULD_CLOSE_UNSECURED_HANDLERS=false keeps it open in production, with the warning', async () => {
    config.load({
      sources: [
        testTool.source({
          DEPLOY_ENV: 'production',
          GRAPHQL_SHOULD_CLOSE_UNSECURED_HANDLERS: 'false',
        }),
      ],
    });
    const targets = warned();
    const result = await runtime().execute({ query: '{ open }' });
    testMatch.same(targets(), ['ShopResolver.open']);
    testMatch.same(result.data, { open: 'open' });
  });

  test('[graphql-t271] a resolver of the application named leyyo.* is checked too; one of a package is not', async () => {
    config.load({ sources: [testTool.source({ DEPLOY_ENV: 'production' })] });
    const targets = warned();
    const server = runtime(new PipelineSettings(), [NamedResolver, ProbeResolver]);
    testMatch.same(targets(), ['NamedResolver.named']);
    const result = await server.execute({ query: '{ named probe }' });
    testMatch.same(result.data, { named: null, probe: 'ok' });
  });
});
