import { AsyncLocalStorage } from 'node:async_hooks';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  asl,
  BaseError,
  Inject,
  Injectable,
  type CallScoped,
  callLanguage,
  config,
  Container,
  defineCheck,
  defineEnricher,
  defineLiteral,
  defineView,
  generic,
  DeveloperError,
  errorTexts,
  Expose,
  Field,
  fieldGuard,
  ForbiddenError,
  Input,
  MapErrorTextSource,
  MultipleError,
  NotFoundError,
  Output,
  PipelineSettings,
  registry,
  ROLES,
  setFqn,
  Timeout,
  token,
  type AnyClass,
  type DurationReport,
  type HandlerContext,
  testResets,
  tracing,
  type CallTracer,
  type TraceSpan,
  envSource,
} from '@leyyo/core';
import { HttpList, PageQuery } from '@leyyo/common-http';
import { CanView, DenyView, fieldAccess } from '@leyyo/security';
import { printSchema } from 'graphql';
import {
  graphqlCall,
  graphqlEngine,
  GraphqlField,
  GraphqlMutation,
  GraphqlQuery,
  GraphqlResolver,
  GraphqlSubscription,
  type GraphqlRuntime,
} from '@leyyo/graphql';

// samet-define:literal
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

const inputCheckDef = defineCheck({
  fqn: 'engine_test.InputCheck',
  contexts: ['graphql'],
  stage: 'input',
  failure: ForbiddenError,
});
inputCheckDef.setCallback(() => true);

class TaskDto {
  @Field('integer') id!: number;
  @Field('engine_test.TaskStatus') status!: TaskStatus;
  @Field('date') dueAt!: Date;
}
setFqn(TaskDto, 'engine_test.TaskDto');

const MemoView = defineView('engine_test.MemoView', 'admin');

class MemoDto {
  @Field('string') title!: string;
  @Expose(MemoView, 'admin') @Field('string') audit!: string;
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
  @Field('integer') id!: number;
}
setFqn(ProjectDto, 'engine_test.ProjectDto');

class PrefixDto {
  @Field('string') prefix!: string;
}
setFqn(PrefixDto, 'engine_test.PrefixDto');

let batchRuns = 0;

@GraphqlResolver(ProjectDto)
class ProjectResolver {
  @GraphqlQuery()
  @Output('engine_test.ProjectDto[]')
  projects(): ProjectDto[] {
    return [{ id: 1 }, { id: 2 }, { id: 3 }];
  }

  @GraphqlField({ isBatch: true })
  @Output('string[]')
  owner(_input: unknown, ctx: HandlerContext): string[] {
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
  fieldOf(_input: unknown, ctx: HandlerContext): string[] {
    return (graphqlEngine.parentsOf(ctx) ?? []).map(() => graphqlCall.field ?? '');
  }

  @GraphqlField({ isBatch: true })
  @Output('string[]')
  broken(): string[] {
    return ['only one'];
  }
}

class TaskIdDto {
  @Field('integer') id!: number;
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
    return [graphqlCall.operationType, graphqlCall.operationName, graphqlCall.field].join('|');
  }

  @GraphqlQuery()
  @Output('string')
  async slowA(): Promise<string> {
    await new Promise((resolve) => setTimeout(resolve, 10));
    return graphqlCall.field ?? '';
  }

  @GraphqlQuery()
  @Output('string')
  async slowB(): Promise<string> {
    await new Promise((resolve) => setTimeout(resolve, 5));
    return graphqlCall.field ?? '';
  }

  @GraphqlQuery()
  @Output('string')
  async slow(): Promise<string> {
    await new Promise((resolve) => setTimeout(resolve, 80));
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
  @Output('integer')
  closeTask(input: TaskIdDto): number {
    return input.id;
  }

  @GraphqlField()
  @Output('string')
  label(_input: unknown, ctx: HandlerContext): string {
    const task = graphqlEngine.parentOf(ctx) as { id: number };
    calls.push(`label as ${String(asl.find(USER))}`);
    return `task ${String(task.id)}`;
  }
}

class ShopDto {
  @Field('integer') id!: number;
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
  config.load({ sources: [envSource({ env: { ...values } })] });
}

// Operations read GraphqlConfig, which the lifecycle loads in a service.
beforeEach(() => {
  load({});
});

afterEach(() => {
  config.$testReset();
});

describe('[6.1] operations', () => {
  it('[6.1.1] runs a query: enum names, ISO times and field resolvers with their parent', async () => {
    const result = await runtime().execute({ query: '{ tasks { id status dueAt label } }' });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      tasks: [{ id: 1, status: 'IN_PROGRESS', dueAt: '2026-11-06T09:30:00.000Z', label: 'task 1' }],
    });
  });

  it('[6.1.2] runs a mutation with its arguments through the input pipeline', async () => {
    const result = await runtime().execute({
      query: 'mutation Close($id: Int!) { closeTask(id: $id) }',
      variables: { id: 7 },
    });
    expect(result.data).toEqual({ closeTask: 7 });
  });

  it('[6.1.3] answers a refused call with its name, status and params, never a code', async () => {
    const result = await runtime().execute({ query: '{ task(id: 3) { id } }' });
    expect(result.data).toEqual({ task: null });
    const [error] = result.errors ?? [];
    expect(error?.path).toEqual(['task']);
    expect(error?.extensions).toMatchObject({
      name: 'leyyo.core.NotFoundError',
      status: 404,
      params: { entity: 'task', id: 3 },
    });
    expect(error?.extensions['correlation']).toBeTypeOf('string');
    expect(error?.extensions).not.toHaveProperty('code');
  });

  it('[6.1.4] hides the message of a 5xx and keeps the other fields', async () => {
    const result = await runtime().execute({ query: '{ broken health }' });
    expect(result.data).toEqual({ broken: null, health: 'ok' });
    const [error] = result.errors ?? [];
    expect(error?.message).toBe('Internal error');
    expect(error?.extensions).toMatchObject({ name: 'InternalError', status: 500 });
  });

  it('[6.1.5] runs the app middleware once per operation, in the context the resolvers share', async () => {
    calls.length = 0;
    const result = await runtime('identify', 'guard').execute(
      { query: '{ tasks { label } again: tasks { id } }' },
      (ctx) => {
        ctx.set(HEADER, 'ada');
      },
    );
    expect(result.errors).toBeUndefined();
    expect(calls).toEqual(['identify', 'guard', 'tasks as ada', 'tasks as ada', 'label as ada']);
  });

  it('[6.1.6] ends the operation when an app check refuses it', async () => {
    const result = await runtime('identify', 'guard').execute({ query: '{ tasks { id } }' });
    expect(result.data).toBeUndefined();
    expect(result.errors?.[0]?.extensions).toMatchObject({
      name: 'leyyo.core.ForbiddenError',
      status: 403,
    });
  });

  it('[6.1.7] leaves out the app security middleware only when every root field is public', async () => {
    calls.length = 0;
    const open = await runtime('identify', 'guard').execute({ query: '{ health __typename }' });
    expect(open.data).toEqual({ health: 'ok', __typename: 'Query' });
    expect(calls).toEqual(['identify']);
    const mixed = await runtime('identify', 'guard').execute({ query: '{ health tasks { id } }' });
    expect(mixed.errors?.[0]?.extensions).toMatchObject({ status: 403 });
  });

  it('[6.1.15] runs the app security middleware when a field resolver below a public root is not public', async () => {
    calls.length = 0;
    const open = await shopRuntime().execute({ query: '{ shop { id } }' });
    expect(open.data).toEqual({ shop: { id: 1 } });
    expect(calls).toEqual(['identify']);
    calls.length = 0;
    for (const query of [
      '{ shop { ownerEmail } }',
      '{ shop { ...Owner } } fragment Owner on Shop { ownerEmail }',
    ]) {
      const refused = await shopRuntime().execute({ query });
      expect(refused.errors?.[0]?.extensions).toMatchObject({ status: 403 });
    }
    expect(calls).toEqual(['identify', 'guard', 'identify', 'guard']);
  });

  it('[6.1.8] answers syntax and validation errors without running anything', async () => {
    calls.length = 0;
    const syntax = await runtime('identify').execute({ query: '{ tasks {' });
    expect(syntax.errors?.[0]?.message).toContain('Syntax Error');
    const invalid = await runtime('identify').execute({ query: '{ nothing }' });
    expect(invalid.errors?.[0]?.message).toContain('nothing');
    expect(calls).toEqual([]);
  });

  it('[6.1.9] runs every operation in a graphql context of its own', async () => {
    let seen: string | undefined;
    await runtime().execute({ query: '{ health }' }, () => {
      seen = asl.kind;
    });
    expect(seen).toBe('graphql');
  });
  it('[6.1.10] serves every registered resolver when none are given', async () => {
    const result = await graphqlEngine.create().execute({ query: '{ health }' });
    expect(result.data).toEqual({ health: 'ok' });
  });
  it('[6.1.11] sends a field of a view only in that view, null elsewhere', async () => {
    const result = await runtime().execute({
      query: '{ memo { title audit } adminMemo { title audit } }',
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      memo: { title: 'plan', audit: null },
      adminMemo: { title: 'plan', audit: 'by ada' },
    });
  });
  it('[6.1.12] runs a batch field once for every parent, once per set of arguments', async () => {
    batchRuns = 0;
    const result = await runtime().execute({
      query: '{ projects { id owner a: code(prefix: "a") b: code(prefix: "b") } }',
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      projects: [1, 2, 3].map((id) => ({
        id,
        owner: `owner ${String(id)}`,
        a: `a-${String(id)}`,
        b: `b-${String(id)}`,
      })),
    });
    expect(batchRuns).toBe(3);
  });

  it('[6.1.13] fails every call of a batch that returns another number of results', async () => {
    const result = await runtime().execute({ query: '{ projects { id broken } }' });
    expect(result.data).toEqual({
      projects: [1, 2, 3].map((id) => ({ id, broken: null })),
    });
    expect(result.errors).toHaveLength(3);
    expect(result.errors?.[0]?.extensions).toMatchObject({ name: 'InternalError', status: 500 });
  });
  it('[6.1.14] runs a paged list with the default paging of its input', async () => {
    const result = await runtime().execute({
      query:
        '{ first: projectList { items { id } pagination { limit offset total } } next: projectList(offset: 5) { items { id } } }',
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      first: { items: [{ id: 1 }], pagination: { limit: 20, offset: 0, total: 9 } },
      next: { items: [{ id: 6 }] },
    });
  });
});

describe('[6.2] mistakes', () => {
  it('[6.2.1] refuses an app check of the input stage', () => {
    let error: unknown;
    try {
      runtime('input');
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(DeveloperError);
    expect((error as DeveloperError).code).toBe('leyyo.graphql.app-input-check');
  });
});

describe('[6.3] limits', () => {
  it('[6.3.1] refuses an operation deeper than GRAPHQL_MAX_DEPTH before it runs', async () => {
    load({ GRAPHQL_MAX_DEPTH: '1' });
    calls.length = 0;
    const result = await runtime('identify').execute({ query: '{ tasks { id } }' });
    expect(result.data).toBeUndefined();
    expect(result.errors?.[0]?.extensions).toMatchObject({
      name: 'leyyo.graphql.QueryTooDeepError',
      status: 400,
      params: { depth: 2, maxDepth: 1 },
    });
    expect(calls).toEqual([]);
  });

  it('[6.3.2] counts the fields of fragments and aliases against GRAPHQL_MAX_FIELDS', async () => {
    load({ GRAPHQL_MAX_FIELDS: '3' });
    const result = await runtime().execute({
      query: '{ a: health b: health ...More } fragment More on Query { c: health d: health }',
    });
    expect(result.errors?.[0]?.extensions).toMatchObject({
      name: 'leyyo.graphql.QueryTooLargeError',
      params: { fields: 4, maxFields: 3 },
    });
    load({ GRAPHQL_MAX_FIELDS: '4' });
    expect(
      (await runtime().execute({ query: '{ a: health b: health c: health d: health }' })).data,
    ).toEqual({ a: 'ok', b: 'ok', c: 'ok', d: 'ok' });
  });

  it('[6.3.3] answers introspection outside production and refuses it in production', async () => {
    const query = '{ __schema { queryType { name } } __typename }';
    load({ GRAPHQL_MAX_DEPTH: '1' });
    expect((await runtime().execute({ query })).data).toEqual({
      __schema: { queryType: { name: 'Query' } },
      __typename: 'Query',
    });
    load({ DEPLOY_ENV: 'production' });
    const refused = await runtime().execute({ query });
    expect(refused.errors?.[0]?.extensions).toMatchObject({
      name: 'leyyo.graphql.IntrospectionOffError',
    });
    expect((await runtime().execute({ query: '{ __typename }' })).data).toEqual({
      __typename: 'Query',
    });
  });

  it('[6.3.4] lets GRAPHQL_INTROSPECTION win over the environment', async () => {
    load({ DEPLOY_ENV: 'production', GRAPHQL_INTROSPECTION: 'true' });
    const result = await runtime().execute({ query: '{ __type(name: "Query") { name } }' });
    expect(result.data).toEqual({ __type: { name: 'Query' } });
  });

  it('[6.3.5] measures each fragment once and stops at the first limit passed', async () => {
    // Every fragment spreads the one before twice: 2^40 fields once expanded.
    const levels = Array.from(
      { length: 40 },
      (_, i) => `fragment F${String(i + 1)} on Query { ...F${String(i)} ...F${String(i)} }`,
    );
    const query = `{ ...F40 } fragment F0 on Query { health } ${levels.join(' ')}`;
    const started = Date.now();
    const result = await runtime().execute({ query });
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(result.errors?.[0]?.extensions).toMatchObject({
      name: 'leyyo.graphql.QueryTooLargeError',
    });
  });

  it('[6.3.6] refuses an operation of more tokens than GRAPHQL_MAX_TOKENS before parsing it through', async () => {
    load({ GRAPHQL_MAX_TOKENS: '5' });
    const result = await runtime().execute({ query: '{ a: health b: health c: health }' });
    expect(result.data).toBeUndefined();
    expect(result.errors?.[0]?.message).toContain('tokens');
  });

  it('[6.3.7] counts the fields below __schema and __type against GRAPHQL_MAX_FIELDS', async () => {
    load({ GRAPHQL_MAX_FIELDS: '2' });
    const result = await runtime().execute({
      query: '{ __schema { queryType { name kind } } }',
    });
    expect(result.errors?.[0]?.extensions).toMatchObject({
      name: 'leyyo.graphql.QueryTooLargeError',
    });
  });

  it('[6.3.8] answers introspection only on a developer machine or in development', async () => {
    const query = '{ __type(name: "Query") { name } }';
    for (const env of ['staging', 'test']) {
      load({ DEPLOY_ENV: env });
      expect((await runtime().execute({ query })).errors?.[0]?.extensions).toMatchObject({
        name: 'leyyo.graphql.IntrospectionOffError',
      });
    }
    load({ DEPLOY_ENV: 'staging', IS_LOCAL: 'true' });
    expect((await runtime().execute({ query })).data).toEqual({ __type: { name: 'Query' } });
    load({ DEPLOY_ENV: 'development' });
    expect((await runtime().execute({ query })).data).toEqual({ __type: { name: 'Query' } });
  });
});

describe('[6.4] error texts', () => {
  afterEach(() => {
    errorTexts.$testReset();
    callLanguage.$testReset();
  });

  it("[6.4.1] answers an error in the call's language, the items of a multiple error too", async () => {
    errorTexts.use(
      new MapErrorTextSource({
        tr: { NotFoundError: '{{entity}} {{id}} bulunamadı', MultipleError: 'Birden çok hata' },
      }),
    );
    const result = await runtime().execute({ query: '{ task(id: 3) { id } several }' }, () => {
      callLanguage.set('tr');
    });
    const [notFound, multiple] = result.errors ?? [];
    expect(notFound?.message).toBe('task 3 bulunamadı');
    expect(multiple?.message).toBe('Birden çok hata');
    expect(multiple?.extensions['items']).toMatchObject([
      { name: 'leyyo.core.NotFoundError', message: 'task 1 bulunamadı' },
      { name: 'leyyo.core.NotFoundError', message: 'task 2 bulunamadı' },
    ]);
  });

  it('[6.4.2] keeps the hidden message of a 5xx in every language', async () => {
    errorTexts.use(new MapErrorTextSource({ tr: { InternalError: 'İç hata' } }));
    const result = await runtime().execute({ query: '{ broken }' }, () => {
      callLanguage.set('tr');
    });
    expect(result.errors?.[0]?.message).toBe('Internal error');
  });
});

describe('[6.5] durations and timeouts', () => {
  function withSettings(settings: PipelineSettings): GraphqlRuntime {
    const resolvers: AnyClass[] = [TaskResolver, MemoResolver, ProjectResolver];
    return graphqlEngine.create({
      resolvers,
      container: new Container({ classes: resolvers }),
      pipeline: settings,
    });
  }

  it('[6.5.1] reports the whole operation once, besides each resolver', async () => {
    const reports: DurationReport[] = [];
    const settings = new PipelineSettings().configure({
      durationLimits: { warnMs: 10_000 },
      onDuration: (report) => {
        reports.push(report);
      },
    });
    await withSettings(settings).execute({ query: 'query Health { health tasks { id } }' });
    const operations = reports.filter((r) => r.target === 'graphql.Health');
    expect(operations).toHaveLength(1);
    expect(operations[0]).toMatchObject({ context: 'graphql', kind: 'expected' });
    expect(reports.map((r) => r.target)).toEqual(
      expect.arrayContaining(['TaskResolver.health', 'TaskResolver.tasks', 'graphql.Health']),
    );
  });

  it("[6.5.2] lets the app's @Timeout end the whole operation with a 504", async () => {
    const settings = new PipelineSettings().use(registry.get(Timeout), 20);
    const result = await withSettings(settings).execute({ query: '{ slow }' });
    expect(result.data).toBeUndefined();
    expect(result.errors?.[0]?.extensions).toMatchObject({ name: 'InternalError', status: 504 });
  });
});

describe('[6.6] call fields', () => {
  it('[6.6.1] writes the operation once and the field of each resolver', async () => {
    const result = await runtime().execute({ query: 'query Named { callInfo }' });
    expect(result.data).toEqual({ callInfo: 'query|Named|Query.callInfo' });
  });

  it('[6.6.2] gives fields running at once a fork each, so they never see each other', async () => {
    const result = await runtime().execute({ query: '{ slowA slowB }' });
    expect(result.data).toEqual({ slowA: 'Query.slowA', slowB: 'Query.slowB' });
  });

  it('[6.6.3] writes the field of a batch in the fork of its run', async () => {
    const result = await runtime().execute({ query: '{ projects { fieldOf } }' });
    expect(result.data).toEqual({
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
  @Inject(Tally) accessor tally!: Tally;

  @GraphqlQuery()
  @Output('integer')
  first(): number {
    return this.tally.id;
  }

  @GraphqlQuery()
  @Output('integer')
  second(): number {
    return this.tally.id;
  }

  @GraphqlQuery()
  @Output('integer')
  broken(): number {
    if (this.tally.id > 0) {
      throw new ForbiddenError();
    }
    return 0;
  }
}

describe('[6.7] the call scope of an operation', () => {
  const tallyRuntime = (): GraphqlRuntime =>
    graphqlEngine.create({
      resolvers: [TallyResolver],
      container: new Container({ classes: [TallyResolver, Tally] }),
    });

  afterEach(() => {
    tallyEvents.length = 0;
  });

  it('[6.7.1] the resolvers of one operation share one instance, completed once', async () => {
    const result = await tallyRuntime().execute({ query: '{ first second }' });
    const data = result.data as { first: number; second: number };
    expect(data.first).toBe(data.second);
    expect(tallyEvents).toEqual([
      `complete ${String(data.first)}`,
      `release ${String(data.first)}`,
    ]);
  });

  it('[6.7.2] an operation with errors fails the instances instead of completing them', async () => {
    const result = await tallyRuntime().execute({ query: '{ first broken }' });
    expect(result.errors).toHaveLength(1);
    expect(tallyEvents).toEqual([
      expect.stringMatching(/^fail \d+ /),
      expect.stringMatching(/^release \d+$/),
    ]);
  });
});

describe('[6.8] traces of an operation', () => {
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

  it('[6.8.1] an operation is a span named after it, the parent of its resolvers', async () => {
    tracing.use(tracer);
    const result = await runtime().execute({ query: 'query Board { tasks { id } health }' });
    expect(result.errors).toBeUndefined();
    const [operation, ...resolvers] = recorded;
    expect(operation?.name).toBe('query Board');
    expect(operation?.attributes).toMatchObject({
      'graphql.operation.type': 'query',
      'graphql.operation.name': 'Board',
      'ctx.kind': 'graphql',
    });
    expect(resolvers.length).toBeGreaterThan(1);
    const roots = resolvers.filter((r) => r.parent === 'query Board');
    expect(roots.length).toBeGreaterThan(1);
    // A field resolver below a root field is a child of the root field's span.
    expect(
      resolvers.every((r) => r.parent === 'query Board' || roots.some((i) => i.name === r.parent)),
    ).toBe(true);
  });

  it('[6.8.2] the trace context of the caller is the parent; an error ends the span with it', async () => {
    tracing.use(tracer);
    await runtime().execute({ query: '{ task(id: 3) { id } }' }, () => {
      tracing.extract({ traceparent: 'caller' });
    });
    expect(recorded[0]).toMatchObject({ name: 'query', parent: 'caller', error: 'NotFoundError' });
  });
});

class TickDto {
  @Field('integer') n!: number;
  @Field('text') label!: string;
}
setFqn(TickDto, 'engine_test.TickDto');

class TickInput {
  @Field('integer') count!: number;
}
setFqn(TickInput, 'engine_test.TickInput');

@GraphqlResolver()
class TickResolver {
  @GraphqlQuery()
  @Output('text')
  ping(): string {
    return 'pong';
  }

  @GraphqlQuery()
  @Output('text')
  async slow(): Promise<string> {
    await new Promise((resolve) => setTimeout(resolve, 10));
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
  @Output(TickDto)
  once(): TickDto {
    return Object.assign(new TickDto(), { n: 1, label: 'once' });
  }
}

describe('[6.9] subscriptions', () => {
  const tickRuntime = (): GraphqlRuntime =>
    graphqlEngine.create({
      resolvers: [TickResolver],
      container: new Container({ classes: [TickResolver] }),
    });

  it('[6.9.1] a subscription gives one result per item, each through @Output', async () => {
    const events = await tickRuntime().subscribe({
      query: 'subscription { ticks(count: 2) { n label } }',
    });
    expect(Symbol.asyncIterator in events).toBe(true);
    const got: unknown[] = [];
    for await (const event of events as AsyncIterable<{ data?: unknown }>) {
      got.push(event.data);
    }
    expect(got).toEqual([
      { ticks: { n: 1, label: 'tick 1' } },
      { ticks: { n: 2, label: 'tick 2' } },
    ]);
    expect(tickRuntime().schema.getSubscriptionType()?.name).toBe('Subscription');
  });

  it('[6.9.2] over execute a subscription is refused; a method that answers once is a developer error', async () => {
    const runtime = tickRuntime();
    const refused = await runtime.execute({ query: 'subscription { ticks(count: 1) { n } }' });
    expect(refused.errors?.[0]?.message).toContain('WebSocket');
    const query = await runtime.subscribe({ query: '{ ping }' });
    expect((query as { data?: unknown }).data).toEqual({ ping: 'pong' });
    const once = await runtime.subscribe({ query: 'subscription { once { n } }' });
    expect((once as { errors?: unknown[] }).errors).toHaveLength(1);
  });
});

describe('[6.10] @defer and @stream', () => {
  const tickRuntime = (): GraphqlRuntime =>
    graphqlEngine.create({
      resolvers: [TickResolver],
      container: new Container({ classes: [TickResolver] }),
    });

  it('[6.10.1] a deferred field comes in a later payload; execute refuses parts', async () => {
    const runtime = tickRuntime();
    const query = '{ ping ... @defer { slow } }';
    const payloads = await runtime.subscribe({ query });
    expect(Symbol.asyncIterator in payloads).toBe(true);
    const got: Record<string, unknown>[] = [];
    for await (const payload of payloads as AsyncIterable<Record<string, unknown>>) {
      got.push(payload);
    }
    expect(got[0]).toMatchObject({ data: { ping: 'pong' }, hasNext: true });
    expect(got.at(-1)).toMatchObject({ hasNext: false });
    expect(JSON.stringify(got.slice(1))).toContain('"slow":"late"');
    const once = await runtime.execute({ query });
    expect(once.errors?.length).toBeGreaterThan(0);
    expect(runtime.schema.getDirective('defer')).toBeDefined();
    expect(runtime.schema.getDirective('stream')).toBeDefined();
  });
});

class EmployeeDto {
  @Field('text') name!: string;
  @CanView({ role: ['hr'] }) @Field('integer | undefined') salary?: number;
  @CanView({ role: ['hr'] }) @Field('integer | undefined') bonus?: number;
  @DenyView({ role: ['intern'] }) @Field('text | undefined') rank?: string;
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
  @Output('integer')
  bonus(_input: unknown, ctx: HandlerContext): number {
    const employee = graphqlEngine.parentOf(ctx) as EmployeeDto;
    resolved.push(`bonus ${employee.name}`);
    return (employee.salary ?? 0) / 10;
  }

  @GraphqlField({ isBatch: true })
  @Output('text[]')
  rank(_input: unknown, ctx: HandlerContext): string[] {
    const employees = graphqlEngine.parentsOf(ctx) as EmployeeDto[];
    resolved.push(`rank ${String(employees.length)}`);
    return employees.map((e) => `rank of ${e.name}`);
  }
}

describe('[6.11] field rules of @leyyo/security', () => {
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

  it('[6.11.1] a field a caller may not see is null, also when a field resolver gives it', async () => {
    const result = await employeeRuntime().execute({ query });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      employees: [
        { name: 'ada', salary: null, bonus: null, rank: 'rank of ada' },
        { name: 'alan', salary: null, bonus: null, rank: 'rank of alan' },
      ],
    });
    expect(resolved).toEqual(['rank 2']);
  });

  it('[6.11.2] a caller who may see it gets the value from the field resolver', async () => {
    const result = await employeeRuntime().execute({ query }, (ctx) => {
      ctx.set(ROLES, ['hr']);
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      employees: [
        { name: 'ada', salary: 100, bonus: 10, rank: 'rank of ada' },
        { name: 'alan', salary: 200, bonus: 20, rank: 'rank of alan' },
      ],
    });
    expect(resolved).toEqual(['bonus ada', 'bonus alan', 'rank 2']);
  });

  it('[6.11.3] a denied batch field never runs and is null for every parent', async () => {
    const result = await employeeRuntime().execute(
      { query: '{ employees { name rank } }' },
      (ctx) => {
        ctx.set(ROLES, ['intern']);
      },
    );
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      employees: [
        { name: 'ada', rank: null },
        { name: 'alan', rank: null },
      ],
    });
    expect(resolved).toEqual([]);
  });

  it('[6.11.4] fields with view rules are nullable in the schema', () => {
    const text = printSchema(employeeRuntime().schema);
    expect(text).toContain(
      [
        'type Employee {',
        '  name: String!',
        '  salary: Int',
        '  bonus: Int',
        '  rank: String',
        '}',
      ].join('\n'),
    );
  });
});
