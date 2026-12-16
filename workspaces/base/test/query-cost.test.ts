import { afterEach, beforeEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  config,
  Container,
  DeveloperError,
  Field,
  Input,
  NoInput,
  Output,
  PipelineSettings,
  setFqn,
  type AnyClass,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  graphqlEngine,
  GraphqlMutation,
  GraphqlQuery,
  GraphqlResolver,
  type GraphqlRuntime,
} from '@leyyo/graphql';

class OwnerDto {
  @Field('string')
  name!: string;
}
setFqn(OwnerDto, 'cost_test.OwnerDto');

class NodeDto {
  @Field('leyyo.core.Integer')
  id!: number;
  @Field('cost_test.OwnerDto')
  owner!: OwnerDto;
}
setFqn(NodeDto, 'cost_test.NodeDto');

class SizeInput {
  @Field('leyyo.core.Integer | undefined')
  first?: number;
}
setFqn(SizeInput, 'cost_test.SizeInput');

@GraphqlResolver()
class CostResolver {
  @GraphqlQuery()
  @Input(SizeInput)
  @Output('cost_test.NodeDto[]')
  nodes(input: SizeInput): NodeDto[] {
    return Array.from({ length: input.first ?? 1 }, (_, index) => ({
      id: index + 1,
      owner: { name: 'ada' },
    }));
  }

  @GraphqlQuery({ cost: 50 })
  @Output('string')
  @NoInput()
  report(): string {
    return 'done';
  }
}

function runtime(): GraphqlRuntime {
  const resolvers: AnyClass[] = [CostResolver];
  return graphqlEngine.create({
    resolvers,
    container: new Container({ classes: resolvers }),
    pipeline: new PipelineSettings(),
  });
}

function load(values: Record<string, string>): void {
  config.load({ sources: [testTool.source({ ...values })] });
}

beforeEach(() => {
  load({});
});

afterEach(() => {
  config.$testReset();
});

describe('cost', () => {
  test('[graphql-t254] refuses an operation that costs more than GRAPHQL_MAX_COST: sizes multiply what is asked below', async () => {
    load({ GRAPHQL_MAX_COST: '100' });
    // 1 for the list, 10 times 1 for the owner; scalars cost nothing.
    const fits = await runtime().execute({ query: '{ nodes(first: 10) { id owner { name } } }' });
    assert.equal(fits.errors, undefined);
    assert.equal((fits.data?.['nodes'] as unknown[]).length, 10);
    // A size from a variable: 1 + 100 times 1.
    const refused = await runtime().execute({
      query: 'query($n: Float) { nodes(first: $n) { owner { name } } }',
      variables: { n: 100 },
    });
    assert.equal(refused.data, undefined);
    testMatch.like(refused.errors?.[0]?.extensions, {
      name: 'leyyo.graphql.QueryTooCostlyError',
      status: 400,
      params: { cost: 101, maxCost: 100 },
    });
    // The default of the variable counts when the request gives none.
    const byDefault = await runtime().execute({
      query: 'query($n: Float = 200) { nodes(first: $n) { owner { name } } }',
    });
    testMatch.like(byDefault.errors?.[0]?.extensions, { params: { cost: 201 } });
  });

  test('[graphql-t255] weighs a field by the cost of its decorator and measures each fragment once', async () => {
    load({ GRAPHQL_MAX_COST: '62' });
    const fragments = await runtime().execute({
      query:
        '{ report a: nodes(first: 5) { ...Owned } b: nodes(first: 5) { ...Owned } } fragment Owned on Node { owner { name } }',
    });
    assert.equal(fragments.errors, undefined);
    load({ GRAPHQL_MAX_COST: '49' });
    testMatch.like((await runtime().execute({ query: '{ report }' })).errors?.[0]?.extensions, {
      name: 'leyyo.graphql.QueryTooCostlyError',
      params: { cost: 50, maxCost: 49 },
    });
    load({ GRAPHQL_MAX_COST: '61' });
    testMatch.like(
      (
        await runtime().execute({
          query:
            '{ report a: nodes(first: 5) { ...Owned } b: nodes(first: 5) { ...Owned } } fragment Owned on Node { owner { name } }',
        })
      ).errors?.[0]?.extensions,
      {
        params: { cost: 62, maxCost: 61 },
      },
    );
  });

  test('[graphql-t256] refuses a cost that is not a whole number from 0', () => {
    const error = testTool.errorOf(() => {
      class Wrong {
        @GraphqlMutation({ cost: -1 })
        @Output('string')
        @NoInput()
        run(): string {
          return 'x';
        }
      }
      return Wrong;
    });
    assert.ok(error instanceof DeveloperError);
    assert.equal(error.code, 'leyyo.graphql.invalid-cost');
  });
});
