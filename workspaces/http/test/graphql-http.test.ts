import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  asl,
  CALL_REQUEST,
  callLanguage,
  config,
  Container,
  languagePolicy,
  defineAslRules,
  defineEnricher,
  correlation,
  DeveloperError,
  errorTexts,
  Field,
  Input,
  MapErrorTextSource,
  NotFoundError,
  Output,
  PipelineSettings,
  provider,
  setFqn,
  type HandlerContext,
} from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import {
  graphqlEngine,
  GraphqlMutation,
  GraphqlQuery,
  GraphqlResolver,
  type GraphqlRuntime,
} from '@leyyo/graphql';
import { GraphqlHttpHost, graphqlHttp } from '@leyyo/graphql-http';
import {
  HTTP_REQUEST,
  httpServer,
  HttpServerHost,
  MemoryHttpProvider,
  type HttpReply,
} from '@leyyo/server';

class NoteIdDto {
  @Field('integer') id!: number;
}
setFqn(NoteIdDto, 'http_test.NoteIdDto');

/** A propagated context field, as a service declares one. */
const noteTenant = defineAslRules<{ tenantId: string }>('http_test.Tenant', {
  tenantId: { type: 'text', propagate: true },
});

const seenAgents: (string | undefined)[] = [];
const seenInContext: boolean[] = [];
const seenCallAgents: (string | undefined)[] = [];

@GraphqlResolver()
class NoteResolver {
  @GraphqlQuery()
  @Output('string')
  hello(_input: unknown, ctx: HandlerContext): string {
    seenAgents.push(ctx.find(HTTP_REQUEST)?.headers['user-agent']);
    seenCallAgents.push(ctx.find(CALL_REQUEST)?.headers['user-agent']);
    // The request stays in the handler contexts, out of the async local storage (ctx.6.2).
    seenInContext.push(asl.find(HTTP_REQUEST) !== undefined);
    return 'hi';
  }

  @GraphqlQuery()
  @Output('string')
  async later(): Promise<string> {
    await testTool.settle(5);
    return 'late';
  }

  @GraphqlQuery()
  @Output('string')
  tenant(): string {
    return noteTenant.tenantId ?? '';
  }

  @GraphqlQuery()
  @Output('string')
  missing(): string {
    throw new NotFoundError({ entity: 'note', id: 9 });
  }

  @GraphqlMutation()
  @Input(NoteIdDto)
  @Output('integer')
  removeNote(input: NoteIdDto): number {
    return input.id;
  }
}

/** The language a caller middleware would read from the request, set for the operation. */
const turkishDef = defineEnricher({ fqn: 'http_test.Turkish', contexts: ['graphql'] });
turkishDef.setCallback(() => {
  callLanguage.set('tr');
});

function runtime(settings = new PipelineSettings()): GraphqlRuntime {
  return graphqlEngine.create({
    resolvers: [NoteResolver],
    container: new Container({ classes: [NoteResolver] }),
    pipeline: settings,
  });
}

function server(): MemoryHttpProvider {
  const memory = MemoryHttpProvider.create().http({ contextPath: 'notes-api' }).attach();
  graphqlHttp.mount(runtime());
  return memory;
}

const bodyOf = (reply: HttpReply): unknown => JSON.parse(reply.body as string);

// Operations read GraphqlConfig, which the lifecycle loads in a service.
beforeEach(() => {
  config.load({ sources: [testTool.source()] });
});

afterEach(() => {
  languagePolicy.$testReset();
  config.$testReset();
  correlation.$testReset();
  httpServer.$testReset();
  errorTexts.$testReset();
  callLanguage.$testReset();
  provider.$testClear('http-server');
});

describe('[2.1] endpoint', () => {
  it('[2.1.1] answers a POST under the context path as graphql-response+json', async () => {
    const reply = await server().inject({
      method: 'POST',
      path: '/notes-api/graphql',
      headers: { 'user-agent': 'test-agent' },
      body: { query: '{ hello }' },
    });
    expect(reply.status).toBe(200);
    expect(reply.contentType).toBe('application/graphql-response+json; charset=utf-8');
    expect(bodyOf(reply)).toEqual({ data: { hello: 'hi' } });
    expect(seenAgents.at(-1)).toBe('test-agent');
    expect(seenInContext.at(-1)).toBe(false);
    expect(seenCallAgents.at(-1)).toBe('test-agent');
  });

  it('[2.1.2] runs a mutation with variables', async () => {
    const reply = await server().inject({
      method: 'POST',
      path: '/notes-api/graphql',
      body: { query: 'mutation ($id: Int!) { removeNote(id: $id) }', variables: { id: 5 } },
    });
    expect(bodyOf(reply)).toEqual({ data: { removeNote: 5 } });
  });

  it('[2.1.3] answers a GET query and refuses a GET mutation with 405', async () => {
    const memory = server();
    const query = await memory.inject({ method: 'GET', path: '/notes-api/graphql?query={hello}' });
    expect(bodyOf(query)).toEqual({ data: { hello: 'hi' } });
    const mutation = await memory.inject({
      method: 'GET',
      path: '/notes-api/graphql',
      query: { query: 'mutation { removeNote(id: 1) }' },
    });
    expect(mutation.status).toBe(405);
    expect(mutation.headers['Allow']).toBe('POST');
  });

  it('[2.1.4] answers 400 for a request without a query or with a broken one', async () => {
    const memory = server();
    const empty = await memory.inject({ method: 'POST', path: '/notes-api/graphql', body: {} });
    expect(empty.status).toBe(400);
    expect(bodyOf(empty)).toEqual({ errors: [{ message: 'The request needs a query' }] });
    const broken = await memory.inject({
      method: 'POST',
      path: '/notes-api/graphql',
      body: { query: '{ nothing }' },
    });
    expect(broken.status).toBe(400);
  });

  it('[2.1.5] answers 200 as application/json to a client that asks only for it', async () => {
    const reply = await server().inject({
      method: 'POST',
      path: '/notes-api/graphql',
      headers: { accept: 'application/json' },
      body: { query: '{ nothing }' },
    });
    expect(reply.status).toBe(200);
    expect(reply.contentType).toBe('application/json; charset=utf-8');
  });

  it('[2.1.6] takes the correlation id of the request and sends it back', async () => {
    const reply = await server().inject({
      method: 'POST',
      path: '/notes-api/graphql',
      headers: { 'correlation-id': 'corr-42' },
      body: { query: '{ hello }' },
    });
    const header = Object.entries(reply.headers).find(
      ([name]) => name.toLowerCase() === 'correlation-id',
    );
    expect(header?.[1]).toBe('corr-42');
  });
  it('[2.1.7] answers through httpServer.dispatch too, as the own bulk of the service calls it', async () => {
    server();
    const reply = await httpServer.dispatch({
      method: 'POST',
      path: '/notes-api/graphql',
      query: {},
      headers: {},
      body: { query: '{ hello }' },
      files: {},
    });
    expect(bodyOf(reply)).toEqual({ data: { hello: 'hi' } });
  });

  it("[2.1.8] sends Content-Language with errors in the call's language", async () => {
    errorTexts.use(
      new MapErrorTextSource({ tr: { NotFoundError: '{{entity}} {{id}} bulunamadı' } }),
    );
    const memory = MemoryHttpProvider.create().http({ contextPath: 'notes-api' }).attach();
    graphqlHttp.mount(runtime(new PipelineSettings().use(turkishDef)));
    const reply = await memory.inject({
      method: 'POST',
      path: '/notes-api/graphql',
      body: { query: '{ missing }' },
    });
    expect(reply.headers['Content-Language']).toBe('tr');
    expect(bodyOf(reply)).toMatchObject({ errors: [{ message: 'note 9 bulunamadı' }] });
  });
});

describe('[2.2] mistakes', () => {
  it('[2.2.1] refuses to mount without an HTTP server', () => {
    const error = testTool.errorOf(() => graphqlHttp.mount(runtime()));
    expect(error).toBeInstanceOf(DeveloperError);
    expect((error as DeveloperError).code).toBe('leyyo.graphql.no-server');
  });
});

describe('[2.3] lifecycle', () => {
  it('[2.3.1] mounts every resolver at /graphql before the server starts', async () => {
    const memory = MemoryHttpProvider.create().http({ contextPath: 'notes-api' }).attach();
    const lifecycle = testTool.lifecycle([HttpServerHost, GraphqlHttpHost]);
    await lifecycle.start();
    const reply = await memory.inject({
      method: 'POST',
      path: '/notes-api/graphql',
      body: { query: '{ hello }' },
    });
    expect(bodyOf(reply)).toEqual({ data: { hello: 'hi' } });
    await lifecycle.stop();
  });

  it('[2.3.2] needs an HTTP server when there are resolvers', () => {
    const error = testTool.errorOf(() => {
      new GraphqlHttpHost().serve();
    });
    expect((error as DeveloperError).code).toBe('leyyo.graphql.no-server');
  });
});

describe('[2.4] propagation', () => {
  it('[2.4.1] the fields of the baggage header are set in the operation context', async () => {
    // A trusted caller only (an internal service): isBaggageTrusted of the HTTP server.
    const memory = MemoryHttpProvider.create()
      .http({ contextPath: 'notes-api', isBaggageTrusted: true })
      .attach();
    graphqlHttp.mount(runtime());
    const reply = await memory.inject({
      method: 'POST',
      path: '/notes-api/graphql',
      headers: { baggage: 'http_test.Tenant.tenantId=%22t-4%22' },
      body: { query: '{ tenant }' },
    });
    expect(bodyOf(reply)).toEqual({ data: { tenant: 't-4' } });
  });

  it('[2.4.2] the baggage of an untrusted caller never reaches the operation, by default', async () => {
    const reply = await server().inject({
      method: 'POST',
      path: '/notes-api/graphql',
      headers: { baggage: 'http_test.Tenant.tenantId=%22t-4%22' },
      body: { query: '{ tenant }' },
    });
    expect(bodyOf(reply)).toEqual({ data: { tenant: '' } });
  });

  it('[2.4.3] SERVER_IS_BAGGAGE_TRUSTED trusts the callers as for the routes of the server', async () => {
    config.$testReset();
    config.load({ sources: [testTool.source({ SERVER_IS_BAGGAGE_TRUSTED: true })] });
    const reply = await server().inject({
      method: 'POST',
      path: '/notes-api/graphql',
      headers: { baggage: 'http_test.Tenant.tenantId=%22t-5%22' },
      body: { query: '{ tenant }' },
    });
    expect(bodyOf(reply)).toEqual({ data: { tenant: 't-5' } });
  });
});

describe('[2.5] answers in parts', () => {
  it('[2.5.1] a client that accepts multipart/mixed gets @defer in parts; another gets an error', async () => {
    const memory = MemoryHttpProvider.create().http({ contextPath: 'notes-api' }).attach();
    graphqlHttp.mount(runtime());
    const query = '{ hello ... @defer { later } }';
    const parts = await memory.inject({
      method: 'POST',
      path: '/notes-api/graphql',
      headers: { accept: 'multipart/mixed; deferSpec=20220824, application/json' },
      body: { query },
    });
    expect(parts.status).toBe(200);
    expect(parts.contentType).toContain('multipart/mixed');
    const text = String(parts.body);
    expect(text).toContain('"hello":"hi"');
    expect(text).toContain('"later":"late"');
    expect(text.endsWith('\r\n-----\r\n')).toBe(true);
    const once = await memory.inject({
      method: 'POST',
      path: '/notes-api/graphql',
      body: { query },
    });
    expect(JSON.stringify(once.body)).toContain('answers in parts');
  });
});

/** The locale a caller middleware would set under a locale package's policy. */
const brazilDef = defineEnricher({ fqn: 'http_test.Brazil', contexts: ['graphql'] });
brazilDef.setCallback(() => {
  callLanguage.set('pt-br');
});

describe('[2.6] locales', () => {
  it('[2.6.1] Content-Language is the locale the language policy accepted', async () => {
    errorTexts.use(
      new MapErrorTextSource({ pt: { NotFoundError: '{{entity}} {{id}} não encontrado' } }),
    );
    const memory = MemoryHttpProvider.create().http({ contextPath: 'notes-api' }).attach();
    graphqlHttp.mount(runtime(new PipelineSettings().use(brazilDef)));
    const ask = (): Promise<HttpReply> =>
      memory.inject({ method: 'POST', path: '/notes-api/graphql', body: { query: '{ missing }' } });
    // The default policy of leyyo/core keeps the language only.
    expect((await ask()).headers['Content-Language']).toBe('pt');
    languagePolicy.use({
      accept: (tag) => new Intl.Locale(tag).toString(),
      negotiate: (header) => header,
      languageOf: (tag) => new Intl.Locale(tag).language,
    });
    const reply = await ask();
    expect(reply.headers['Content-Language']).toBe('pt-BR');
    expect(bodyOf(reply)).toMatchObject({ errors: [{ message: 'note 9 não encontrado' }] });
  });
});

describe('[2.7] media type of a POST', () => {
  it('[2.7.1] a form, multipart or text body is refused with 415 and never runs', async () => {
    const memory = server();
    for (const contentType of [
      'application/x-www-form-urlencoded',
      'multipart/form-data; boundary=x',
      'text/plain;charset=UTF-8',
    ]) {
      const reply = await memory.inject({
        method: 'POST',
        path: '/notes-api/graphql',
        headers: { 'content-type': contentType },
        body: { query: 'mutation { removeNote(id: 3) }' },
      });
      expect(reply.status).toBe(415);
      expect(bodyOf(reply)).toEqual({
        errors: [{ message: 'A POST sends its operation as application/json' }],
      });
    }
  });

  it('[2.7.2] application/json with a charset is taken; no Content-Type needs a parsed body', async () => {
    const memory = server();
    const json = await memory.inject({
      method: 'POST',
      path: '/notes-api/graphql',
      headers: { 'content-type': 'Application/JSON; charset=utf-8' },
      body: { query: '{ hello }' },
    });
    expect(bodyOf(json)).toEqual({ data: { hello: 'hi' } });
    const raw = await memory.inject({
      method: 'POST',
      path: '/notes-api/graphql',
      body: '{"query":"{ hello }"}',
    });
    expect(raw.status).toBe(415);
  });
});
