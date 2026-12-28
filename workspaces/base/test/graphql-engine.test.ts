import { AsyncLocalStorage } from 'node:async_hooks';
import { afterEach, beforeEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  asl,
  callHandler,
  BaseError,
  callLanguage,
  config,
  Container,
  defineCheck,
  defineEnricher,
  defineLiteral,
  defineView,
  DeveloperError,
  errorI18n,
  Expose,
  Field,
  fieldGuard,
  ForbiddenError,
  ServiceUnavailableError,
  generic,
  Inject,
  Injectable,
  Input,
  HIDDEN_ERROR_NAME,
  logger,
  MultipleError,
  NoInput,
  NotFoundError,
  Output,
  Pii,
  PipelineSettings,
  registry,
  ROLES,
  Secret,
  setFqn,
  testResets,
  Timeout,
  token,
  tracing,
  type AnyClass,
  type CallScoped,
  type CallTracer,
  type DurationReport,
  type HandlerContext,
  type TraceSpan,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { HttpList, PageQuery } from '@leyyo/common-http';
import { CanView, DenyView, fieldAccess } from '@leyyo/security';
import { printSchema, type GraphQLError } from 'graphql';
import { veloPeople } from '@leyyo/test-velo';
import {
  GRAPHQL_SIGNAL,
  graphqlCall,
  graphqlEngine,
  GraphqlField,
  GraphqlMutation,
  GraphqlQuery,
  GraphqlResolver,
  GraphqlSubscription,
  type GraphqlRuntime,
} from '@leyyo/graphql';

// leyyo-define:literal
const ITEMS = ['pending', 'in-progress'] as const;
type TaskStatus = (typeof ITEMS)[number];
const TaskStatusItems: readonly [TaskStatus, ...TaskStatus[]] = ITEMS;
defineLiteral(TaskStatusItems, 'engine_test.TaskStatus');

const USER = token<string>('engine_test.User');
const calls: string[] = [];

// `@Public` of a security package: the engine finds it by the tag `opens-security`.
const publicDef = registry.define({
  fqn: 'engine_test.Public',
  targets: ['class', 'method'],
  tags: ['security', 'opens-security'],
});
const Public = publicDef.factory(() => publicDef.decorate());

const identifyDef = defineEnricher({ fqn: 'engine_test.Identify', contexts: ['graphql'] });
const HEADER = token<string>('engine_test.Header');
identifyDef.setCallback((ctx) => {
  calls.push('identify');
  ctx.set(USER, ctx.find(HEADER) ?? 'nobody');
});

const guardDef = defineCheck({
  fqn: 'engine_test.Guard',
  contexts: ['graphql'],
  tags: ['security'],
  failure: ForbiddenError,
});
guardDef.setCallback(() => {
  calls.push('guard');
  return asl.find(USER) !== 'nobody';
});

const brokenCheckDef = defineCheck({
  fqn: 'engine_test.BrokenCheck',
  contexts: ['graphql'],
  failure: ForbiddenError,
});
brokenCheckDef.setCallback(() => {
  throw new ServiceUnavailableError();
});

const inputCheckDef = defineCheck({
  fqn: 'engine_test.InputCheck',
  contexts: ['graphql'],
  stage: 'input',
  failure: ForbiddenError,
});
inputCheckDef.setCallback(() => true);

class TaskDto {
  @Field('leyyo.core.Integer')
  id!: number;
  @Field('engine_test.TaskStatus')
  status!: TaskStatus;
  @Field('date')
  dueAt!: Date;
}
setFqn(TaskDto, 'engine_test.TaskDto');

const MemoView = defineView('engine_test.MemoView', 'admin');

class MemoDto {
  @Field('string')
  title!: string;
  @Expose(MemoView, 'admin')
  @Field('string')
  audit!: string;
}
setFqn(MemoDto, 'engine_test.MemoDto');

@GraphqlResolver()
class MemoResolver {
  @GraphqlQuery()
  @Output(MemoDto)
  memo(): MemoDto {
    return { title: 'plan', audit: 'by ada' };
  }

  @GraphqlQuery()
  @Output(MemoDto, { view: 'admin', viewSet: MemoView })
  adminMemo(): MemoDto {
    return { title: 'plan', audit: 'by ada' };
  }
}

class ProjectDto {
  @Field('leyyo.core.Integer')
  id!: number;
}
setFqn(ProjectDto, 'engine_test.ProjectDto');

class PrefixDto {
  @Field('string')
  prefix!: string;
}
setFqn(PrefixDto, 'engine_test.PrefixDto');

let batchRuns = 0;
/** What reading an undeclared field of a parent threw. */
const parentMistakes: unknown[] = [];
/** The parents of `ownerLabel` as JSON. */
const parentJson: string[] = [];

/** A 4xx error whose answer cannot be made: its public form throws. */
class UnanswerableError extends NotFoundError {
  override toPublicJSON(): never {
    throw new BaseError('no public form');
  }
}

@GraphqlResolver(ProjectDto)
class ProjectResolver {
  @GraphqlQuery()
  @Output('engine_test.ProjectDto[]')
  projects(): ProjectDto[] {
    // `ownerId` is no field of ProjectDto: the output pipeline drops it.
    return [1, 2, 3].map((id) => ({ id, ownerId: id * 10 }));
  }

  @GraphqlField({ isBatch: true })
  @Output('string[]')
  @NoInput()
  ownerCode(_input: undefined, ctx: HandlerContext): string[] {
    const parents = (graphqlEngine.parentsOf(ctx) ?? []) as { id: number; ownerId: number }[];
    return parents.map((p) => {
      try {
        return `${String(p.id)}-${String(p.ownerId)}`;
      } catch (e) {
        parentMistakes.push(e);
        throw e;
      }
    });
  }

  @GraphqlField()
  @Output('string')
  @NoInput()
  ownerLabel(_input: undefined, ctx: HandlerContext): string {
    const parent = graphqlEngine.parentOf(ctx) as { id: number; ownerId: number };
    parentJson.push(JSON.stringify(parent));
    try {
      return String(parent.ownerId);
    } catch (e) {
      parentMistakes.push(e);
      throw e;
    }
  }

  @GraphqlField({ isBatch: true })
  @Output('string[]')
  @NoInput()
  owner(_input: undefined, ctx: HandlerContext): string[] {
    batchRuns++;
    const parents = (graphqlEngine.parentsOf(ctx) ?? []) as { id: number }[];
    return parents.map((p) => `owner ${String(p.id)}`);
  }

  @GraphqlField({ isBatch: true })
  @Input(PrefixDto)
  @Output('string[]')
  code(input: PrefixDto, ctx: HandlerContext): string[] {
    batchRuns++;
    const parents = (graphqlEngine.parentsOf(ctx) ?? []) as { id: number }[];
    return parents.map((p) => `${input.prefix}-${String(p.id)}`);
  }

  @GraphqlQuery()
  @Input(PageQuery)
  @Output(generic(HttpList, ProjectDto))
  projectList(input: PageQuery): HttpList<ProjectDto> {
    return {
      items: [{ id: input.offset + 1 }],
      pagination: { limit: input.limit, offset: input.offset, total: 9 },
    };
  }

  @GraphqlField({ isBatch: true })
  @Output('string[]')
  @NoInput()
  fieldOf(_input: undefined, ctx: HandlerContext): string[] {
    return (graphqlEngine.parentsOf(ctx) ?? []).map(() => graphqlCall.field ?? '');
  }

  @GraphqlField({ isBatch: true })
  @Output('string[]')
  broken(): string[] {
    return ['only one'];
  }

  @GraphqlField({ isBatch: true })
  @Output('string[]')
  unanswerable(): string[] {
    throw new UnanswerableError('cannot answer');
  }
}

class TaskIdDto {
  @Field('leyyo.core.Integer')
  id!: number;
}
setFqn(TaskIdDto, 'engine_test.TaskIdDto');

@GraphqlResolver(TaskDto)
class TaskResolver {
  @GraphqlQuery()
  @Output('engine_test.TaskDto[]')
  tasks(): TaskDto[] {
    calls.push(`tasks as ${String(asl.find(USER))}`);
    return [{ id: 1, status: 'in-progress', dueAt: new Date('2026-11-06T09:30:00.000Z') }];
  }

  @GraphqlQuery()
  @Input(TaskIdDto)
  @Output(TaskDto)
  task(input: TaskIdDto): TaskDto {
    throw new NotFoundError({ entity: 'task', id: input.id });
  }

  @GraphqlQuery()
  @Output('string')
  several(): string {
    throw MultipleError.of([
      new NotFoundError({ entity: 'task', id: 1 }),
      new NotFoundError({ entity: 'task', id: 2 }),
    ]);
  }

  @GraphqlQuery()
  @Output('string')
  callInfo(): string {
    return [
      graphqlCall.operationType,
      graphqlCall.operationName,
      graphqlCall.field,
      callHandler.source,
    ].join('|');
  }

  @GraphqlQuery()
  @Output('string')
  async slowA(): Promise<string> {
    await testTool.settle(10);
    return graphqlCall.field ?? '';
  }

  @GraphqlQuery()
  @Output('string')
  async slowB(): Promise<string> {
    await testTool.settle(5);
    return graphqlCall.field ?? '';
  }

  @GraphqlQuery()
  @Output('string')
  async slow(): Promise<string> {
    await testTool.settle(80);
    return 'late';
  }

  @GraphqlQuery()
  @Output('string')
  broken(): string {
    throw new BaseError('database password is wrong');
  }

  @GraphqlQuery()
  @Public()
  @Output('string')
  health(): string {
    return 'ok';
  }

  @GraphqlMutation()
  @Input(TaskIdDto)
  @Output('leyyo.core.Integer')
  closeTask(input: TaskIdDto): number {
    return input.id;
  }

  @GraphqlField()
  @Output('string')
  @NoInput()
  label(_input: undefined, ctx: HandlerContext): string {
    const task = graphqlEngine.parentOf(ctx) as { id: number };
    calls.push(`label as ${String(asl.find(USER))}`);
    return `task ${String(task.id)}`;
  }
}

class ShopDto {
  @Field('leyyo.core.Integer')
  id!: number;
}
setFqn(ShopDto, 'engine_test.ShopDto');

@GraphqlResolver(ShopDto)
class ShopResolver {
  @GraphqlQuery()
  @Public()
  @Output(ShopDto)
  shop(): ShopDto {
    return { id: 1 };
  }

  @GraphqlField()
  @Output('string')
  ownerEmail(): string {
    calls.push(`ownerEmail as ${String(asl.find(USER))}`);
    return 'owner@shop.test';
  }
}

/** A runtime of the shop alone, with the identify and guard middleware. */
function shopRuntime(): GraphqlRuntime {
  const settings = new PipelineSettings().use(identifyDef).use(guardDef);
  return graphqlEngine.create({
    resolvers: [ShopResolver],
    container: new Container({ classes: [ShopResolver] }),
    pipeline: settings,
  });
}

function runtime(...middleware: ('identify' | 'guard' | 'input')[]): GraphqlRuntime {
  const settings = new PipelineSettings();
  for (const name of middleware) {
    settings.use(name === 'identify' ? identifyDef : name === 'guard' ? guardDef : inputCheckDef);
  }
  const resolvers: AnyClass[] = [TaskResolver, MemoResolver, ProjectResolver];
  return graphqlEngine.create({
    resolvers,
    container: new Container({ classes: resolvers }),
    pipeline: settings,
  });
}

function load(values: Record<string, string>): void {
  config.load({ sources: [testTool.source({ ...values })] });
}

// Operations read GraphqlConfig, which the lifecycle loads in a service.
beforeEach(() => {
  load({});
});

afterEach(() => {
  config.$testReset();
});

describe('operations', () => {
  test('[graphql-t32] runs a query: enum names, ISO times and field resolvers with their parent', async () => {
    const result = await runtime().execute({ query: '{ tasks { id status dueAt label } }' });
    assert.equal(result.errors, undefined);
    testMatch.same(result.data, {
      tasks: [{ id: 1, status: 'IN_PROGRESS', dueAt: '2026-11-06T09:30:00.000Z', label: 'task 1' }],
    });
  });

  test('[graphql-t33] runs a mutation with its arguments through the input pipeline', async () => {
    const result = await runtime().execute({
      query: 'mutation Close($id: Float!) { closeTask(id: $id) }',
      variables: { id: 7 },
    });
    testMatch.same(result.data, { closeTask: 7 });
  });

  test('[graphql-t34] answers a refused call with its name, status and params, never a code', async () => {
    const result = await runtime().execute({ query: '{ task(id: 3) { id } }' });
    testMatch.same(result.data, { task: null });
    const [error] = result.errors ?? [];
    testMatch.same(error?.path, ['task']);
    testMatch.like(error?.extensions, {
      name: 'leyyo.core.NotFoundError',
      status: 404,
      params: { entity: 'task', id: 3 },
    });
    assert.equal(typeof error?.extensions['correlation'], 'string');
    assert.ok(!('code' in (error?.extensions ?? {})));
  });

  test('[graphql-t199] answers the params of the error as its public JSON gives them, never a $ param', async () => {
    const result = await runtime().execute({ query: '{ task(id: 3) { id } }' });
    // The reserved `$` params stay on the server, as in every Leyyo error answer (HTTP bodies
    // alike); the status travels beside the params, which `reviveError` of a caller reads.
    testMatch.same(result.errors?.[0]?.extensions['params'], { entity: 'task', id: 3 });
    assert.equal(result.errors?.[0]?.extensions['status'], 404);
  });

  test('[graphql-t35] hides the message of a 5xx and keeps the other fields', async () => {
    const result = await runtime().execute({ query: '{ broken health }' });
    testMatch.same(result.data, { broken: null, health: 'ok' });
    const [error] = result.errors ?? [];
    assert.equal(error?.message, 'Internal error');
    testMatch.like(error.extensions, { name: HIDDEN_ERROR_NAME, status: 500 });
  });

  test('[graphql-t36] runs the app middleware once per operation, in the context the resolvers share', async () => {
    calls.length = 0;
    const result = await runtime('identify', 'guard').execute(
      { query: '{ tasks { label } again: tasks { id } }' },
      (ctx) => {
        ctx.set(HEADER, 'ada');
      },
    );
    assert.equal(result.errors, undefined);
    testMatch.same(calls, ['identify', 'guard', 'tasks as ada', 'tasks as ada', 'label as ada']);
  });

  test('[graphql-t37] ends the operation when an app check refuses it', async () => {
    const result = await runtime('identify', 'guard').execute({ query: '{ tasks { id } }' });
    assert.equal(result.data, undefined);
    testMatch.like(result.errors?.[0]?.extensions, {
      name: 'leyyo.core.ForbiddenError',
      status: 403,
    });
  });

  test('[graphql-t38] leaves out the app security middleware only when every root field is public', async () => {
    calls.length = 0;
    const open = await runtime('identify', 'guard').execute({ query: '{ health __typename }' });
    testMatch.same(open.data, { health: 'ok', __typename: 'Query' });
    testMatch.same(calls, ['identify']);
    const mixed = await runtime('identify', 'guard').execute({ query: '{ health tasks { id } }' });
    testMatch.like(mixed.errors?.[0]?.extensions, { status: 403 });
  });

  test('[graphql-t39] runs the app security middleware when a field resolver below a public root is not public', async () => {
    calls.length = 0;
    const open = await shopRuntime().execute({ query: '{ shop { id } }' });
    testMatch.same(open.data, { shop: { id: 1 } });
    testMatch.same(calls, ['identify']);
    calls.length = 0;
    for (const query of [
      '{ shop { ownerEmail } }',
      '{ shop { ...Owner } } fragment Owner on Shop { ownerEmail }',
    ]) {
      const refused = await shopRuntime().execute({ query });
      testMatch.like(refused.errors?.[0]?.extensions, { status: 403 });
    }
    testMatch.same(calls, ['identify', 'guard', 'identify', 'guard']);
  });

  test('[graphql-t243] a refused operation logs at debug for a 4xx and at error for a 5xx', async () => {
    config.load({ sources: [testTool.source({ LOG_LEVEL: 'debug' }, 'env')] });
    const records = logger.$testCapture();
    const levelsOf = (message: string): string[] =>
      records.filter((r) => r.message === message).map((r) => r.level);
    const refused = await runtime('identify', 'guard').execute({ query: '{ tasks { id } }' });
    testMatch.like(refused.errors?.[0]?.extensions, { status: 403 });
    testMatch.same(levelsOf('operation refused'), ['debug']);
    testMatch.same(levelsOf('operation failed'), []);
    const broken = graphqlEngine.create({
      resolvers: [TaskResolver],
      container: new Container({ classes: [TaskResolver] }),
      pipeline: new PipelineSettings().use(brokenCheckDef),
    });
    const failed = await broken.execute({ query: '{ tasks { id } }' });
    testMatch.like(failed.errors?.[0]?.extensions, { status: 503 });
    testMatch.same(levelsOf('operation failed'), ['error']);
    testMatch.same(levelsOf('operation refused'), ['debug']);
  });

  test('[graphql-t40] answers syntax and validation errors without running anything', async () => {
    calls.length = 0;
    const syntax = await runtime('identify').execute({ query: '{ tasks {' });
    assert.ok(syntax.errors?.[0]?.message.includes('Syntax Error'));
    const invalid = await runtime('identify').execute({ query: '{ nothing }' });
    assert.ok(invalid.errors?.[0]?.message.includes('nothing'));
    testMatch.same(calls, []);
  });

  test('[graphql-t41] runs every operation in a graphql context of its own', async () => {
    let seen: string | undefined;
    await runtime().execute({ query: '{ health }' }, () => {
      seen = asl.kind;
    });
    assert.equal(seen, 'graphql');
  });
  test('[graphql-t42] serves every registered resolver when none are given', async () => {
    const result = await graphqlEngine.create().execute({ query: '{ health }' });
    testMatch.same(result.data, { health: 'ok' });
  });
  test('[graphql-t43] sends a field of a view only in that view, null elsewhere', async () => {
    const result = await runtime().execute({
      query: '{ memo { title audit } adminMemo { title audit } }',
    });
    assert.equal(result.errors, undefined);
    testMatch.same(result.data, {
      memo: { title: 'plan', audit: null },
      adminMemo: { title: 'plan', audit: 'by ada' },
    });
  });
  test('[graphql-t44] runs a batch field once for every parent, once per set of arguments', async () => {
    batchRuns = 0;
    const result = await runtime().execute({
      query: '{ projects { id owner a: code(prefix: "a") b: code(prefix: "b") } }',
    });
    assert.equal(result.errors, undefined);
    testMatch.same(result.data, {
      projects: [1, 2, 3].map((id) => ({
        id,
        owner: `owner ${String(id)}`,
        a: `a-${String(id)}`,
        b: `b-${String(id)}`,
      })),
    });
    assert.equal(batchRuns, 3);
  });

  test('[graphql-t45] fails every call of a batch that returns another number of results', async () => {
    const result = await runtime().execute({ query: '{ projects { id broken } }' });
    testMatch.same(result.data, {
      projects: [1, 2, 3].map((id) => ({ id, broken: null })),
    });
    assert.equal(result.errors?.length, 3);
    testMatch.like(result.errors[0]?.extensions, { name: HIDDEN_ERROR_NAME, status: 500 });
  });
  test('[graphql-t212] a batch field reading a field its parent DTO lacks fails once, with the DTO and the field named', async () => {
    parentMistakes.length = 0;
    const result = await runtime().execute({ query: '{ projects { id ownerCode } }' });
    testMatch.same(result.data, {
      projects: [1, 2, 3].map((id) => ({ id, ownerCode: null })),
    });
    assert.equal(result.errors?.length, 3);
    testMatch.like(result.errors[0]?.extensions, { name: HIDDEN_ERROR_NAME, status: 500 });
    assert.equal(parentMistakes.length, 1);
    testMatch.like(parentMistakes[0], {
      code: 'leyyo.graphql.parent-field-unknown',
      message:
        'ProjectResolver.ownerCode reads ownerId of its parent, but ProjectDto does not declare it',
      params: { parent: 'ProjectDto', field: 'ownerId', fields: ['id'] },
    });
  });

  test('[graphql-t213] a field resolver reading a field its parent DTO lacks gets the same error; declared fields and probes read as usual', async () => {
    parentMistakes.length = 0;
    parentJson.length = 0;
    const result = await runtime().execute({ query: '{ projects { id ownerLabel owner } }' });
    testMatch.same(
      (result.data?.['projects'] as { owner: string }[]).map((p) => p.owner),
      ['owner 1', 'owner 2', 'owner 3'],
    );
    assert.equal(parentMistakes.length, 3);
    testMatch.like(parentMistakes[0], {
      code: 'leyyo.graphql.parent-field-unknown',
      params: { target: 'ProjectResolver.ownerLabel', parent: 'ProjectDto', field: 'ownerId' },
    });
    // JSON.stringify asks for toJSON, which is no field either.
    testMatch.same(parentJson, ['{"id":1}', '{"id":2}', '{"id":3}']);
  });

  test('[graphql-t46] runs a paged list with the default paging of its input', async () => {
    const result = await runtime().execute({
      query:
        '{ first: projectList { items { id } pagination { limit offset total } } next: projectList(offset: 5) { items { id } } }',
    });
    assert.equal(result.errors, undefined);
    testMatch.same(result.data, {
      first: { items: [{ id: 1 }], pagination: { limit: 20, offset: 0, total: 9 } },
      next: { items: [{ id: 6 }] },
    });
  });

  test('[graphql-t47] a batch whose answer cannot be made fails its calls; none waits, nothing is unhandled', async () => {
    const result = await runtime().execute({ query: '{ projects { id unanswerable } }' });
    testMatch.same(result.data, {
      projects: [1, 2, 3].map((id) => ({ id, unanswerable: null })),
    });
    assert.equal(result.errors?.length, 3);
    assert.equal(result.errors[0]?.message, 'Internal error');
  });
});

describe('mistakes', () => {
  test('[graphql-t48] refuses an app check of the input stage', () => {
    const error = testTool.errorOf(() => runtime('input'));
    assert.ok(error instanceof DeveloperError);
    assert.equal(error.code, 'leyyo.graphql.app-input-check');
  });
});

describe('limits', () => {
  test('[graphql-t49] refuses an operation deeper than GRAPHQL_MAX_DEPTH before it runs', async () => {
    load({ GRAPHQL_MAX_DEPTH: '1' });
    calls.length = 0;
    const result = await runtime('identify').execute({ query: '{ tasks { id } }' });
    assert.equal(result.data, undefined);
    testMatch.like(result.errors?.[0]?.extensions, {
      name: 'leyyo.graphql.QueryTooDeepError',
      status: 400,
      params: { depth: 2, maxDepth: 1 },
    });
    testMatch.same(calls, []);
  });

  test('[graphql-t50] counts the fields of fragments and aliases against GRAPHQL_MAX_FIELDS', async () => {
    load({ GRAPHQL_MAX_FIELDS: '3' });
    const result = await runtime().execute({
      query: '{ a: health b: health ...More } fragment More on Query { c: health d: health }',
    });
    testMatch.like(result.errors?.[0]?.extensions, {
      name: 'leyyo.graphql.QueryTooLargeError',
      params: { fields: 4, maxFields: 3 },
    });
    load({ GRAPHQL_MAX_FIELDS: '4' });
    testMatch.same(
      (await runtime().execute({ query: '{ a: health b: health c: health d: health }' })).data,
      { a: 'ok', b: 'ok', c: 'ok', d: 'ok' },
    );
  });

  test('[graphql-t51] answers introspection in a stated development, refuses it in production and when no environment is stated', async () => {
    const query = '{ __schema { queryType { name } } __typename }';
    load({ GRAPHQL_MAX_DEPTH: '1' });
    // No DEPLOY_ENV: the security checks act as in production.
    testMatch.like((await runtime().execute({ query })).errors?.[0]?.extensions, {
      name: 'leyyo.graphql.IntrospectionOffError',
    });
    load({ GRAPHQL_MAX_DEPTH: '1', DEPLOY_ENV: 'development' });
    testMatch.same((await runtime().execute({ query })).data, {
      __schema: { queryType: { name: 'Query' } },
      __typename: 'Query',
    });
    load({ DEPLOY_ENV: 'production' });
    const refused = await runtime().execute({ query });
    testMatch.like(refused.errors?.[0]?.extensions, {
      name: 'leyyo.graphql.IntrospectionOffError',
    });
    testMatch.same((await runtime().execute({ query: '{ __typename }' })).data, {
      __typename: 'Query',
    });
  });

  test('[graphql-t52] lets GRAPHQL_INTROSPECTION win over the environment', async () => {
    load({ DEPLOY_ENV: 'production', GRAPHQL_INTROSPECTION: 'true' });
    const result = await runtime().execute({ query: '{ __type(name: "Query") { name } }' });
    testMatch.same(result.data, { __type: { name: 'Query' } });
  });

  test('[graphql-t53] measures each fragment once and stops at the first limit passed', async () => {
    // Every fragment spreads the one before twice: 2^40 fields once expanded.
    const levels = Array.from(
      { length: 40 },
      (_, i) => `fragment F${String(i + 1)} on Query { ...F${String(i)} ...F${String(i)} }`,
    );
    const query = `{ ...F40 } fragment F0 on Query { health } ${levels.join(' ')}`;
    const started = Date.now();
    const result = await runtime().execute({ query });
    assert.ok(Date.now() - started < 1_000);
    testMatch.like(result.errors?.[0]?.extensions, {
      name: 'leyyo.graphql.QueryTooLargeError',
    });
  });

  test('[graphql-t54] refuses an operation of more tokens than GRAPHQL_MAX_TOKENS before parsing it through', async () => {
    load({ GRAPHQL_MAX_TOKENS: '5' });
    const result = await runtime().execute({ query: '{ a: health b: health c: health }' });
    assert.equal(result.data, undefined);
    testMatch.like(result.errors?.[0]?.extensions, {
      name: 'leyyo.graphql.QueryTooLongError',
      status: 400,
      params: { maxTokens: 5 },
    });
    // A syntax error within the limit stays the syntax error of graphql-js, also in a long text.
    load({ GRAPHQL_MAX_TOKENS: '6' });
    const broken = await runtime().execute({ query: '{ a: } b: health c: health d: health }' });
    assert.ok(broken.errors?.[0]?.message.startsWith('Syntax Error'));
    assert.equal(broken.errors?.[0]?.extensions['name'], undefined);
    load({ GRAPHQL_MAX_TOKENS: '5' }); // exactly its tokens
    testMatch.same((await runtime().execute({ query: '{ a: health }' })).data, { a: 'ok' });
  });

  test('[graphql-t55] counts the fields below __schema and __type against GRAPHQL_MAX_FIELDS', async () => {
    load({ GRAPHQL_MAX_FIELDS: '2', DEPLOY_ENV: 'development' });
    const result = await runtime().execute({
      query: '{ __schema { queryType { name kind } } }',
    });
    testMatch.like(result.errors?.[0]?.extensions, {
      name: 'leyyo.graphql.QueryTooLargeError',
    });
  });

  test('[graphql-t56] answers introspection only on a developer machine or in development', async () => {
    const query = '{ __type(name: "Query") { name } }';
    for (const env of ['staging', 'test']) {
      load({ DEPLOY_ENV: env });
      testMatch.like((await runtime().execute({ query })).errors?.[0]?.extensions, {
        name: 'leyyo.graphql.IntrospectionOffError',
      });
    }
    load({ DEPLOY_ENV: 'staging', IS_LOCAL: 'true' });
    testMatch.same((await runtime().execute({ query })).data, { __type: { name: 'Query' } });
    load({ DEPLOY_ENV: 'development' });
    testMatch.same((await runtime().execute({ query })).data, { __type: { name: 'Query' } });
  });
});

describe('error texts', () => {
  afterEach(() => {
    errorI18n.$testReset();
    callLanguage.$testReset();
  });

  test("[graphql-t57] answers an error in the call's language, the items of a multiple error too", async () => {
    const translations: Readonly<Record<string, Readonly<Record<string, string>>>> = {
      tr: { NotFoundError: '{{entity}} {{id}} bulunamadı', MultipleError: 'Birden çok hata' },
    };
    errorI18n.use({ text: (key, locale) => translations[locale]?.[key] });
    const result = await runtime().execute({ query: '{ task(id: 3) { id } several }' }, () => {
      callLanguage.set('tr');
    });
    const [notFound, multiple] = result.errors ?? [];
    assert.equal(notFound?.message, 'task 3 bulunamadı');
    assert.equal(multiple?.message, 'Birden çok hata');
    testMatch.like(multiple.extensions['items'], [
      { name: 'leyyo.core.NotFoundError', message: 'task 1 bulunamadı' },
      { name: 'leyyo.core.NotFoundError', message: 'task 2 bulunamadı' },
    ]);
  });

  test('[graphql-t58] keeps the hidden message of a 5xx in every language', async () => {
    const translations: Readonly<Record<string, Readonly<Record<string, string>>>> = {
      tr: { [HIDDEN_ERROR_NAME]: 'İç hata' },
    };
    errorI18n.use({ text: (key, locale) => translations[locale]?.[key] });
    const result = await runtime().execute({ query: '{ broken }' }, () => {
      callLanguage.set('tr');
    });
    assert.equal(result.errors?.[0]?.message, 'Internal error');
  });
});

describe('durations and timeouts', () => {
  function withSettings(settings: PipelineSettings): GraphqlRuntime {
    const resolvers: AnyClass[] = [TaskResolver, MemoResolver, ProjectResolver];
    return graphqlEngine.create({
      resolvers,
      container: new Container({ classes: resolvers }),
      pipeline: settings,
    });
  }

  test('[graphql-t59] reports the whole operation once, besides each resolver', async () => {
    const reports: DurationReport[] = [];
    const settings = new PipelineSettings().configure({
      durationLimits: { warnMs: 10_000 },
      onDuration: (report) => {
        reports.push(report);
      },
    });
    await withSettings(settings).execute({ query: 'query Health { health tasks { id } }' });
    const operations = reports.filter((r) => r.target === 'graphql.Health');
    assert.equal(operations.length, 1);
    testMatch.like(operations[0], { context: 'graphql', kind: 'expected' });
    testMatch.same(
      reports.map((r) => r.target),
      testMatch.someOf(['TaskResolver.health', 'TaskResolver.tasks', 'graphql.Health']),
    );
  });

  test("[graphql-t60] lets the app's @Timeout end the whole operation with a 504", async () => {
    const settings = new PipelineSettings().use(registry.get(Timeout), 20);
    const result = await withSettings(settings).execute({ query: '{ slow }' });
    assert.equal(result.data, undefined);
    testMatch.like(result.errors?.[0]?.extensions, {
      name: 'leyyo.core.GatewayTimeoutError',
      status: 504,
    });
  });
});

describe('call fields', () => {
  test('[graphql-t61] writes the operation once and the field of each resolver', async () => {
    const result = await runtime().execute({ query: 'query Named { callInfo }' });
    testMatch.same(result.data, { callInfo: 'query|Named|Query.callInfo|Query.callInfo' });
  });

  test('[graphql-t62] gives fields running at once a fork each, so they never see each other', async () => {
    const result = await runtime().execute({ query: '{ slowA slowB }' });
    testMatch.same(result.data, { slowA: 'Query.slowA', slowB: 'Query.slowB' });
  });

  test('[graphql-t63] writes the field of a batch in the fork of its run', async () => {
    const result = await runtime().execute({ query: '{ projects { fieldOf } }' });
    testMatch.same(result.data, {
      projects: [1, 2, 3].map(() => ({ fieldOf: 'Project.fieldOf' })),
    });
  });
});

const tallyEvents: string[] = [];
let tallies = 0;

@Injectable({ scope: 'call' })
class Tally implements CallScoped {
  readonly id = ++tallies;

  complete(): void {
    tallyEvents.push(`complete ${String(this.id)}`);
  }

  fail(error: BaseError): void {
    tallyEvents.push(`fail ${String(this.id)} ${error.message}`);
  }

  release(): void {
    tallyEvents.push(`release ${String(this.id)}`);
  }
}

@GraphqlResolver()
class TallyResolver {
  @Inject(Tally)
  accessor tally!: Tally;

  @GraphqlQuery()
  @Output('leyyo.core.Integer')
  first(): number {
    return this.tally.id;
  }

  @GraphqlQuery()
  @Output('leyyo.core.Integer')
  second(): number {
    return this.tally.id;
  }

  @GraphqlQuery()
  @Output('leyyo.core.Integer')
  broken(): number {
    if (this.tally.id > 0) {
      throw new ForbiddenError();
    }
    return 0;
  }
}

describe('the call scope of an operation', () => {
  const tallyRuntime = (): GraphqlRuntime =>
    graphqlEngine.create({
      resolvers: [TallyResolver],
      container: new Container({ classes: [TallyResolver, Tally] }),
    });

  afterEach(() => {
    tallyEvents.length = 0;
  });

  test('[graphql-t64] the resolvers of one operation share one instance, completed once', async () => {
    const result = await tallyRuntime().execute({ query: '{ first second }' });
    const data = result.data as { first: number; second: number };
    assert.equal(data.first, data.second);
    testMatch.same(tallyEvents, [
      `complete ${String(data.first)}`,
      `release ${String(data.first)}`,
    ]);
  });

  test('[graphql-t65] an operation with errors fails the instances instead of completing them', async () => {
    const result = await tallyRuntime().execute({ query: '{ first broken }' });
    assert.equal(result.errors?.length, 1);
    testMatch.same(tallyEvents, [testMatch.text(/^fail \d+ /), testMatch.text(/^release \d+$/)]);
  });
});

describe('traces of an operation', () => {
  interface Recorded {
    readonly name: string;
    readonly parent: string | undefined;
    attributes?: Readonly<Record<string, unknown>>;
    error?: string;
  }
  const recorded: Recorded[] = [];
  const active = new AsyncLocalStorage<string>();
  const tracer: CallTracer = {
    start: (name, _kind, parent): TraceSpan => {
      const span: Recorded = { name, parent: active.getStore() ?? (parent as string | undefined) };
      recorded.push(span);
      return {
        within: (fn) => active.run(name, fn),
        end: (attributes, error) => {
          span.attributes = attributes;
          if (error !== undefined) {
            span.error = error.name;
          }
        },
      };
    },
    inject: () => undefined,
    extract: (headers) => headers['traceparent'],
    activeIds: () => undefined,
  };

  afterEach(async () => {
    recorded.length = 0;
    await testResets.$testRun();
    load({});
  });

  test('[graphql-t66] an operation is a span named after it, the parent of its resolvers', async () => {
    tracing.use(tracer);
    const result = await runtime().execute({ query: 'query Board { tasks { id } health }' });
    assert.equal(result.errors, undefined);
    const [operation, ...resolvers] = recorded;
    assert.equal(operation?.name, 'query Board');
    testMatch.like(operation.attributes, {
      'graphql.operation.type': 'query',
      'graphql.operation.name': 'Board',
      'ctx.kind': 'graphql',
    });
    assert.ok(resolvers.length > 1);
    const roots = resolvers.filter((r) => r.parent === 'query Board');
    assert.ok(roots.length > 1);
    // A field resolver below a root field is a child of the root field's span.
    assert.equal(
      resolvers.every((r) => r.parent === 'query Board' || roots.some((i) => i.name === r.parent)),
      true,
    );
  });

  test('[graphql-t67] the trace context of the caller is the parent; an error ends the span with it', async () => {
    tracing.use(tracer);
    await runtime().execute({ query: '{ task(id: 3) { id } }' }, () => {
      tracing.extract({ traceparent: 'caller' });
    });
    testMatch.like(recorded[0], { name: 'query', parent: 'caller', error: 'NotFoundError' });
  });
});

class TickDto {
  @Field('leyyo.core.Integer')
  n!: number;
  @Field('leyyo.core.PlainText')
  label!: string;
}
setFqn(TickDto, 'engine_test.TickDto');

class TickInput {
  @Field('leyyo.core.Integer')
  count!: number;
}
setFqn(TickInput, 'engine_test.TickInput');

@GraphqlResolver()
class TickResolver {
  @GraphqlQuery()
  @Output('leyyo.core.PlainText')
  ping(): string {
    return 'pong';
  }

  @GraphqlQuery()
  @Output('leyyo.core.PlainText')
  async slow(): Promise<string> {
    await testTool.settle(10);
    return 'late';
  }

  @GraphqlSubscription()
  @Input(TickInput)
  @Output(TickDto)
  async *ticks(input: TickInput): AsyncIterable<TickDto> {
    for (let n = 1; n <= input.count; n++) {
      await Promise.resolve();
      yield Object.assign(new TickDto(), { n, label: `tick ${String(n)}`, hidden: 'x' });
    }
  }

  @GraphqlSubscription()
  @Input(TickInput)
  @Output(TickDto)
  async *failing(input: TickInput): AsyncIterable<TickDto> {
    await Promise.resolve();
    yield Object.assign(new TickDto(), { n: 1, label: 'first' });
    if (input.count === 1) {
      // Stands in for a driver's error with a message that must not reach the client.
      throw new TypeError('connection to db-7.internal:5432 refused');
    }
    throw new NotFoundError({ entity: 'tick', id: input.count });
  }

  @GraphqlSubscription()
  @Output(TickDto)
  once(): TickDto {
    return Object.assign(new TickDto(), { n: 1, label: 'once' });
  }
}

describe('subscriptions', () => {
  const tickRuntime = (): GraphqlRuntime =>
    graphqlEngine.create({
      resolvers: [TickResolver],
      container: new Container({ classes: [TickResolver] }),
    });

  test('[graphql-t68] a subscription gives one result per item, each through @Output', async () => {
    const events = await tickRuntime().subscribe({
      query: 'subscription { ticks(count: 2) { n label } }',
    });
    assert.equal(Symbol.asyncIterator in events, true);
    const got: unknown[] = [];
    for await (const event of events as AsyncIterable<{ data?: unknown }>) {
      got.push(event.data);
    }
    testMatch.same(got, [
      { ticks: { n: 1, label: 'tick 1' } },
      { ticks: { n: 2, label: 'tick 2' } },
    ]);
    assert.equal(tickRuntime().schema.getSubscriptionType()?.name, 'Subscription');
  });

  test('[graphql-t69] over execute a subscription is refused; a method that answers once is a developer error', async () => {
    const runtime = tickRuntime();
    const refused = await runtime.execute({ query: 'subscription { ticks(count: 1) { n } }' });
    assert.ok(refused.errors?.[0]?.message.includes('WebSocket'));
    const query = await runtime.subscribe({ query: '{ ping }' });
    testMatch.same((query as { data?: unknown }).data, { ping: 'pong' });
    const once = await runtime.subscribe({ query: 'subscription { once { n } }' });
    assert.equal((once as { errors?: unknown[] }).errors?.length, 1);
  });

  test('[graphql-t70] an error after the first event ends the stream with an answered error: a 5xx hidden, a public error with its text', async () => {
    const runtime = tickRuntime();
    const read = async (count: number): Promise<Record<string, unknown>[]> => {
      const events = await runtime.subscribe({
        query: `subscription { failing(count: ${String(count)}) { n } }`,
      });
      const got: Record<string, unknown>[] = [];
      for await (const event of events as AsyncIterable<Record<string, unknown>>) {
        got.push(event);
      }
      return got;
    };
    const hidden = await read(1);
    assert.equal(hidden.length, 2);
    testMatch.same(hidden[0]?.['data'], { failing: { n: 1 } });
    const [internal] = (hidden[1]?.['errors'] ?? []) as GraphQLError[];
    assert.equal(internal?.message, 'Internal error');
    testMatch.like(internal.extensions, { name: HIDDEN_ERROR_NAME, status: 500 });
    assert.ok(!JSON.stringify(hidden).includes('db-7'));
    const refused = await read(2);
    const [missing] = (refused[1]?.['errors'] ?? []) as GraphQLError[];
    testMatch.like(missing?.extensions, {
      name: 'leyyo.core.NotFoundError',
      status: 404,
      params: { entity: 'tick', id: 2 },
    });
    assert.notEqual(missing?.message, 'Internal error');
  });

  test('[graphql-t71] a stopped subscription aborts its signal; a source that ignores it is left after the grace', async () => {
    const seen: AbortSignal[] = [];
    @GraphqlResolver()
    class WaitingResolver {
      @GraphqlQuery()
      @Output('boolean')
      @NoInput()
      isOpen(_input: undefined, ctx: HandlerContext): boolean {
        seen.push(ctx.get(GRAPHQL_SIGNAL));
        return !ctx.get(GRAPHQL_SIGNAL).aborted;
      }

      @GraphqlSubscription()
      @Output(TickDto)
      @NoInput()
      async *heeding(_input: undefined, ctx: HandlerContext): AsyncIterable<TickDto> {
        const signal = ctx.get(GRAPHQL_SIGNAL);
        seen.push(signal);
        yield Object.assign(new TickDto(), { n: 1, label: 'first' });
        await new Promise((resolve) => {
          signal.addEventListener('abort', resolve, { once: true });
        });
      }

      @GraphqlSubscription()
      @Output(TickDto)
      async *deaf(): AsyncIterable<TickDto> {
        yield Object.assign(new TickDto(), { n: 1, label: 'first' });
        // An event that never comes, without a look at the signal.
        await new Promise(() => undefined);
      }
    }
    const runtime = graphqlEngine.create({
      resolvers: [WaitingResolver],
      container: new Container({ classes: [WaitingResolver] }),
    });
    const query = await runtime.execute({ query: '{ isOpen }' });
    testMatch.same(query.data, { isOpen: true });
    assert.equal(seen[0]?.aborted, true);
    for (const field of ['heeding', 'deaf']) {
      const events = (await runtime.subscribe({
        query: `subscription { ${field} { n } }`,
      })) as AsyncIterableIterator<unknown>;
      assert.equal((await events.next()).done, false);
      const pending = events.next();
      const startedAt = performance.now();
      await events.return?.();
      testMatch.like(await pending, { done: true });
      const tookMs = performance.now() - startedAt;
      assert.ok(field === 'heeding' ? tookMs < 500 : tookMs < 2_000, `${field} ${String(tookMs)}`);
    }
    assert.equal(seen[1]?.aborted, true);
  });

  test('[graphql-t72] a signal of the transport is joined: the signal of the operation ends with it, that of the transport stays', async () => {
    const seen: AbortSignal[] = [];
    @GraphqlResolver()
    class SignalResolver {
      @GraphqlQuery()
      @Output('boolean')
      @NoInput()
      given(_input: undefined, ctx: HandlerContext): boolean {
        seen.push(ctx.get(GRAPHQL_SIGNAL));
        return true;
      }
    }
    const runtime = graphqlEngine.create({
      resolvers: [SignalResolver],
      container: new Container({ classes: [SignalResolver] }),
    });
    const transport = new AbortController();
    const events = await runtime.subscribe({ query: '{ given }' }, undefined, [
      [GRAPHQL_SIGNAL, transport.signal],
    ]);
    testMatch.same((events as { data?: unknown }).data, { given: true });
    assert.equal(transport.signal.aborted, false);
    assert.equal(seen[0]?.aborted, true);
  });

  test('[graphql-t73] a source that fails after the client left is never an unhandled rejection', async () => {
    @GraphqlResolver()
    class FailingResolver {
      @GraphqlQuery()
      @Output('boolean')
      isOpen(): boolean {
        return true;
      }

      @GraphqlSubscription()
      @Output(TickDto)
      @NoInput()
      async *failing(_input: undefined, ctx: HandlerContext): AsyncIterable<TickDto> {
        const signal = ctx.get(GRAPHQL_SIGNAL);
        yield Object.assign(new TickDto(), { n: 1, label: 'first' });
        await new Promise((resolve) => {
          signal.addEventListener('abort', resolve, { once: true });
        });
        // The connection the source read from is gone with the operation.
        throw new NotFoundError('the source is closed');
      }
    }
    const runtime = graphqlEngine.create({
      resolvers: [FailingResolver],
      container: new Container({ classes: [FailingResolver] }),
    });
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      const events = (await runtime.subscribe({
        query: 'subscription { failing { n } }',
      })) as AsyncIterableIterator<unknown>;
      assert.equal((await events.next()).done, false);
      const pending = events.next();
      await events.return?.();
      testMatch.like(await pending, { done: true });
      await testTool.settle(50);
      assert.equal(unhandled.length, 0);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});

const TENANT = token<string>('engine_test.Tenant');

class BadgeDto {
  @Field('leyyo.core.Integer')
  n!: number;
  @DenyView({ role: ['intern'] })
  @Field('leyyo.core.PlainText | undefined')
  secret?: string;
}
setFqn(BadgeDto, 'engine_test.BadgeDto');

@GraphqlResolver(BadgeDto)
class BadgeResolver {
  @GraphqlSubscription()
  @Input(TickInput)
  @Output(BadgeDto)
  async *badges(input: TickInput): AsyncIterable<BadgeDto> {
    for (let n = 1; n <= input.count; n++) {
      await testTool.settle(5);
      yield Object.assign(new BadgeDto(), { n, secret: `secret ${String(n)}` });
    }
  }

  @GraphqlField()
  @Output('leyyo.core.PlainText')
  @NoInput()
  seenBy(): string {
    return `${asl.find(TENANT) ?? '-'}/${asl.find(USER) ?? '-'}`;
  }
}

@GraphqlResolver()
class CountedResolver {
  @Inject(Tally)
  accessor tally!: Tally;

  @GraphqlSubscription()
  @Input(TickInput)
  @Output(TickDto)
  counted(input: TickInput): AsyncIterable<TickDto> {
    // The operation's instance, read when the subscription starts, used by every event.
    const tally = this.tally;
    return (async function* (): AsyncIterable<TickDto> {
      for (let n = 1; n <= input.count; n++) {
        await Promise.resolve();
        yield Object.assign(new TickDto(), {
          n: tally.id,
          label: tallyEvents.length === 0 ? 'open' : tallyEvents.join(' '),
        });
      }
    })();
  }
}

describe('the context of subscription events', () => {
  const badgeRuntime = (): GraphqlRuntime =>
    graphqlEngine.create({
      resolvers: [BadgeResolver, TickResolver],
      container: new Container({ classes: [BadgeResolver, TickResolver] }),
    });
  const as =
    (tenant: string, user: string) =>
    (ctx: HandlerContext): void => {
      ctx.set(TENANT, tenant);
      ctx.set(USER, user);
      ctx.set(ROLES, ['intern']);
    };
  const query = (count: number): string =>
    `subscription { badges(count: ${String(count)}) { n secret seenBy } }`;

  beforeEach(() => {
    fieldGuard.use(fieldAccess);
  });

  afterEach(() => {
    fieldGuard.$testReset();
    tallyEvents.length = 0;
  });

  test('[graphql-t230] an event runs in a fork of the operation: its resolvers see the tenant and the caller, a denied field stays null', async () => {
    const events = await badgeRuntime().subscribe({ query: query(2) }, as('t1', 'ada'));
    const got: unknown[] = [];
    // Read outside any context, as a transport reads them.
    for await (const event of events as AsyncIterable<{ data?: unknown; errors?: unknown }>) {
      assert.equal(event.errors, undefined);
      got.push(event.data);
    }
    testMatch.same(got, [
      { badges: { n: 1, secret: null, seenBy: 't1/ada' } },
      { badges: { n: 2, secret: null, seenBy: 't1/ada' } },
    ]);
  });

  test('[graphql-t231] two subscribers of different tenants, read in turns, never see the context of the other', async () => {
    const runtime = badgeRuntime();
    const first = (await runtime.subscribe(
      { query: query(3) },
      as('t1', 'ada'),
    )) as AsyncIterableIterator<{ data?: { badges: { seenBy: string } } }>;
    const second = (await runtime.subscribe(
      { query: query(3) },
      as('t2', 'bob'),
    )) as AsyncIterableIterator<{ data?: { badges: { seenBy: string } } }>;
    const seenBy = (step: IteratorResult<{ data?: { badges: { seenBy: string } } }>): string =>
      step.done === true ? 'none' : (step.value.data?.badges.seenBy ?? 'none');
    const seen: string[] = [];
    for (let round = 0; round < 3; round++) {
      const [a, b] = await Promise.all([first.next(), second.next()]);
      seen.push(seenBy(a), seenBy(b));
    }
    testMatch.same(seen, ['t1/ada', 't2/bob', 't1/ada', 't2/bob', 't1/ada', 't2/bob']);
    assert.equal((await first.next()).done, true);
    await second.return?.();
    assert.equal(asl.find(TENANT), undefined);
  });

  test('[graphql-t232] the call-scoped instances of a subscription live until its stream ends, released before the last next() or return() settles', async () => {
    const runtime = graphqlEngine.create({
      resolvers: [CountedResolver, TickResolver],
      container: new Container({ classes: [CountedResolver, TickResolver, Tally] }),
    });
    const read = (count: number): Promise<AsyncIterableIterator<{ data?: unknown }>> =>
      runtime.subscribe({
        query: `subscription { counted(count: ${String(count)}) { n label } }`,
      }) as Promise<AsyncIterableIterator<{ data?: unknown }>>;
    const ended = await read(2);
    const labels: unknown[] = [];
    for await (const event of ended) {
      labels.push(event.data);
    }
    const [id] = (labels as { counted: { n: number } }[]).map((i) => i.counted.n);
    // No event saw its instance completed or released: it lived through the stream.
    testMatch.same(labels, [
      { counted: { n: id, label: 'open' } },
      { counted: { n: id, label: 'open' } },
    ]);
    testMatch.same(tallyEvents, [`complete ${String(id)}`, `release ${String(id)}`]);
    tallyEvents.length = 0;
    const left = await read(5);
    const firstEvent = await left.next();
    testMatch.like(firstEvent.value, { data: { counted: { label: 'open' } } });
    assert.equal(tallyEvents.length, 0);
    await left.return?.();
    testMatch.same(tallyEvents, [
      testMatch.text(/^complete \d+$/),
      testMatch.text(/^release \d+$/),
    ]);
  });
});

describe('@defer and @stream', () => {
  const tickRuntime = (): GraphqlRuntime =>
    graphqlEngine.create({
      resolvers: [TickResolver],
      container: new Container({ classes: [TickResolver] }),
    });

  test('[graphql-t74] a deferred field comes in a later payload; execute refuses parts', async () => {
    const runtime = tickRuntime();
    const query = '{ ping ... @defer { slow } }';
    const payloads = await runtime.subscribe({ query });
    assert.equal(Symbol.asyncIterator in payloads, true);
    const got: Record<string, unknown>[] = [];
    for await (const payload of payloads as AsyncIterable<Record<string, unknown>>) {
      got.push(payload);
    }
    testMatch.like(got[0], {
      data: { ping: 'pong' },
      pending: [{ id: '0', path: [] }],
      hasNext: true,
    });
    testMatch.like(got.at(-1), { hasNext: false });
    assert.ok(JSON.stringify(got.slice(1)).includes('"slow":"late"'));
    const once = await runtime.execute({ query });
    assert.ok((once.errors?.length ?? NaN) > 0);
    assert.notEqual(runtime.schema.getDirective('defer'), undefined);
    assert.notEqual(runtime.schema.getDirective('stream'), undefined);
  });
});

class EmployeeDto {
  @Field('leyyo.core.PlainText')
  name!: string;
  @CanView({ role: ['hr'] })
  @Field('leyyo.core.Integer | undefined')
  salary?: number;
  @CanView({ role: ['hr'] })
  @Field('leyyo.core.Integer | undefined')
  bonus?: number;
  @DenyView({ role: ['intern'] })
  @Field('leyyo.core.PlainText | undefined')
  rank?: string;
}
setFqn(EmployeeDto, 'engine_test.EmployeeDto');

const resolved: string[] = [];

@GraphqlResolver(EmployeeDto)
class EmployeeResolver {
  @GraphqlQuery()
  @Output('engine_test.EmployeeDto[]')
  employees(): EmployeeDto[] {
    return [
      Object.assign(new EmployeeDto(), { name: 'ada', salary: 100 }),
      Object.assign(new EmployeeDto(), { name: 'alan', salary: 200 }),
    ];
  }

  @GraphqlField()
  @Output('leyyo.core.Integer')
  @NoInput()
  bonus(_input: undefined, ctx: HandlerContext): number {
    const employee = graphqlEngine.parentOf(ctx) as EmployeeDto;
    resolved.push(`bonus ${employee.name}`);
    return (employee.salary ?? 0) / 10;
  }

  @GraphqlField({ isBatch: true })
  @Output('leyyo.core.PlainText[]')
  @NoInput()
  rank(_input: undefined, ctx: HandlerContext): string[] {
    const employees = graphqlEngine.parentsOf(ctx) as EmployeeDto[];
    resolved.push(`rank ${String(employees.length)}`);
    return employees.map((e) => `rank of ${e.name}`);
  }
}

describe('field rules of @leyyo/security', () => {
  const employeeRuntime = (): GraphqlRuntime =>
    graphqlEngine.create({
      resolvers: [EmployeeResolver],
      container: new Container({ classes: [EmployeeResolver] }),
    });
  const query = '{ employees { name salary bonus rank } }';

  beforeEach(() => {
    fieldGuard.use(fieldAccess);
    resolved.length = 0;
  });

  afterEach(() => {
    fieldGuard.$testReset();
  });

  test('[graphql-t75] a field a caller may not see is null, also when a field resolver gives it', async () => {
    const result = await employeeRuntime().execute({ query });
    assert.equal(result.errors, undefined);
    testMatch.same(result.data, {
      employees: [
        { name: 'ada', salary: null, bonus: null, rank: 'rank of ada' },
        { name: 'alan', salary: null, bonus: null, rank: 'rank of alan' },
      ],
    });
    testMatch.same(resolved, ['rank 2']);
  });

  test('[graphql-t76] a caller who may see it gets the value from the field resolver', async () => {
    const result = await employeeRuntime().execute({ query }, (ctx) => {
      ctx.set(ROLES, ['hr']);
    });
    assert.equal(result.errors, undefined);
    testMatch.same(result.data, {
      employees: [
        { name: 'ada', salary: 100, bonus: 10, rank: 'rank of ada' },
        { name: 'alan', salary: 200, bonus: 20, rank: 'rank of alan' },
      ],
    });
    testMatch.same(resolved, ['bonus ada', 'bonus alan', 'rank 2']);
  });

  test('[graphql-t77] a denied batch field never runs and is null for every parent', async () => {
    const result = await employeeRuntime().execute(
      { query: '{ employees { name rank } }' },
      (ctx) => {
        ctx.set(ROLES, ['intern']);
      },
    );
    assert.equal(result.errors, undefined);
    testMatch.same(result.data, {
      employees: [
        { name: 'ada', rank: null },
        { name: 'alan', rank: null },
      ],
    });
    testMatch.same(resolved, []);
  });

  test('[graphql-t78] fields with view rules are nullable in the schema', () => {
    const text = printSchema(employeeRuntime().schema);
    assert.ok(
      text.includes(
        [
          'type Employee {',
          '  name: String!',
          '  salary: Float',
          '  bonus: Float',
          '  rank: String',
          '}',
        ].join('\n'),
      ),
    );
  });
});

class PayslipDto {
  @Field('leyyo.core.PlainText')
  name!: string;
  @Pii()
  @Field('leyyo.core.Email')
  email!: string;
  @Secret()
  @Field('leyyo.core.PlainText')
  iban!: string;
  @CanView({ role: ['hr'] })
  @Field('leyyo.core.Integer | undefined')
  salary?: number;
  @CanView({ role: ['hr'] })
  @Field('leyyo.core.Integer | undefined')
  bonus?: number;
}
setFqn(PayslipDto, 'engine_test.PayslipDto');

/** A payslip as the service holds it: a property its DTO does not declare rides along. */
const payslip = (): PayslipDto =>
  Object.assign(new PayslipDto(), {
    name: 'ada',
    email: 'ada@velo.example',
    iban: 'TR330006100519786457841326',
    salary: 100,
    internalNote: 'not for the wire',
  });

const payslipCalls: string[] = [];

@GraphqlResolver(PayslipDto)
class PayslipResolver {
  @GraphqlQuery()
  @Output(PayslipDto)
  @NoInput()
  payslip(): PayslipDto {
    return payslip();
  }

  @GraphqlSubscription()
  @Input(TickInput)
  @Output(PayslipDto)
  async *payslips(input: TickInput): AsyncIterable<PayslipDto> {
    for (let n = 1; n <= input.count; n++) {
      await Promise.resolve();
      yield payslip();
    }
  }

  @GraphqlField()
  @Output('leyyo.core.Integer')
  @NoInput()
  bonus(_input: undefined, ctx: HandlerContext): number {
    const parent = graphqlEngine.parentOf(ctx) as PayslipDto;
    payslipCalls.push(`bonus ${parent.name}`);
    return (parent.salary ?? 0) / 10;
  }

  @GraphqlField()
  @Output('leyyo.core.PlainText')
  @NoInput()
  parentKeys(_input: undefined, ctx: HandlerContext): string {
    const parent = graphqlEngine.parentOf(ctx) as Record<string, unknown>;
    const keys = ['internalNote', 'iban', 'salary'].filter((key) => key in parent);
    return `on parent: ${keys.length === 0 ? 'none' : keys.join(',')}`;
  }
}

describe('field rules on subscription events', () => {
  const payslipRuntime = (): GraphqlRuntime =>
    graphqlEngine.create({
      resolvers: [PayslipResolver],
      container: new Container({ classes: [PayslipResolver] }),
    });
  const fields = '{ name email salary bonus parentKeys }';
  /** The data of every event of a subscription, read outside any context as a transport does. */
  const eventsOf = async (
    runtime: GraphqlRuntime,
    roles: readonly string[],
  ): Promise<unknown[]> => {
    const events = await runtime.subscribe(
      { query: `subscription { payslips(count: 2) ${fields} }` },
      (ctx) => {
        ctx.set(ROLES, [...roles]);
      },
    );
    const got: unknown[] = [];
    for await (const event of events as AsyncIterable<{ data?: unknown; errors?: unknown }>) {
      assert.equal(event.errors, undefined);
      got.push((event.data as { payslips: unknown }).payslips);
    }
    return got;
  };
  const answerOf = async (runtime: GraphqlRuntime, roles: readonly string[]): Promise<unknown> => {
    const result = await runtime.execute({ query: `{ payslip ${fields} }` }, (ctx) => {
      ctx.set(ROLES, [...roles]);
    });
    assert.equal(result.errors, undefined);
    return (result.data as { payslip: unknown }).payslip;
  };

  beforeEach(() => {
    fieldGuard.use(fieldAccess);
    payslipCalls.length = 0;
  });

  afterEach(() => {
    fieldGuard.$testReset();
  });

  test('[graphql-t236] an event hides the fields its caller may not see and never runs their field resolvers, as the answer of a query does', async () => {
    const runtime = payslipRuntime();
    const hidden = {
      name: 'ada',
      email: 'ada@velo.example',
      salary: null,
      bonus: null,
      parentKeys: 'on parent: none',
    };
    testMatch.same(await eventsOf(runtime, ['intern']), [hidden, hidden]);
    testMatch.same(await answerOf(runtime, ['intern']), hidden);
    testMatch.same(payslipCalls, []);
  });

  test('[graphql-t237] an event shows a caller who may see them the fields and their field resolvers, as the answer of a query does', async () => {
    const runtime = payslipRuntime();
    const shown = {
      name: 'ada',
      email: 'ada@velo.example',
      salary: 100,
      bonus: 10,
      parentKeys: 'on parent: salary',
    };
    testMatch.same(await eventsOf(runtime, ['hr']), [shown, shown]);
    testMatch.same(await answerOf(runtime, ['hr']), shown);
    testMatch.same(payslipCalls, ['bonus ada', 'bonus ada', 'bonus ada']);
  });

  test('[graphql-t238] a @Secret field is in no output type and never reaches an event; a @Pii field is sent as it is, as in an HTTP answer', async () => {
    const runtime = payslipRuntime();
    const text = printSchema(runtime.schema);
    assert.ok(text.includes('type Payslip {'));
    assert.equal(/^\s+iban:/m.test(text), false);
    const refused = await runtime.subscribe(
      { query: 'subscription { payslips(count: 1) { iban } }' },
      (ctx) => {
        ctx.set(ROLES, ['hr']);
      },
    );
    assert.equal(Symbol.asyncIterator in refused, false);
    assert.ok(((refused as { errors?: readonly unknown[] }).errors?.length ?? 0) > 0);
    const [event] = await eventsOf(runtime, ['hr']);
    testMatch.like(event, { email: 'ada@velo.example' });
  });
});

describe('scalars on the wire', () => {
  // Velo: a branch ledger counts past 2^53; its clerk is a person of the dictionary.
  class LedgerKeyDto {
    @Field('bigint')
    number!: bigint;
  }
  setFqn(LedgerKeyDto, 'velo.branches.LedgerKey');

  class LedgerEntryDto {
    @Field('bigint')
    number!: bigint;
    @Field('bigint')
    next!: bigint;
    @Field('leyyo.core.Email')
    clerk!: string;
    @Field('date')
    bookedAt!: Date;
  }
  setFqn(LedgerEntryDto, 'velo.branches.LedgerEntry');

  @GraphqlResolver()
  class LedgerResolver {
    @GraphqlQuery()
    @Input(LedgerKeyDto)
    @Output(LedgerEntryDto)
    entry(input: LedgerKeyDto): LedgerEntryDto {
      return {
        number: input.number,
        next: input.number + 1n,
        clerk: veloPeople[0]?.email ?? '',
        bookedAt: new Date('2026-11-19T08:30:00.000Z'),
      };
    }
  }

  test('[graphql-t79] a Long is read from text and sent as text, an Email and a DateTime as text', async () => {
    const result = await graphqlEngine
      .create({
        resolvers: [LedgerResolver],
        container: new Container({ classes: [LedgerResolver] }),
      })
      .execute({
        query: 'query ($n: Long!) { entry(number: $n) { number next clerk bookedAt } }',
        variables: { n: '9007199254740993' },
      });
    assert.equal(result.errors, undefined);
    testMatch.same(result.data, {
      entry: {
        number: '9007199254740993',
        next: '9007199254740994',
        clerk: veloPeople[0]?.email,
        bookedAt: '2026-11-19T08:30:00.000Z',
      },
    });
  });
});
