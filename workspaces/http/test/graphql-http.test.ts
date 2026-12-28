import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { httpAnswerHeaders } from '@leyyo/common-http';
import {
  asl,
  CALL_REQUEST,
  callLanguage,
  config,
  Container,
  correlation,
  defineAslRules,
  defineEnricher,
  DeveloperError,
  errorHeaders,
  errorI18n,
  Field,
  Injectable,
  Input,
  languagePolicy,
  NoInput,
  NotFoundError,
  OnBootstrap,
  Output,
  PipelineSettings,
  provider,
  setFqn,
  TooManyRequestsError,
  type HandlerContext,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  graphqlEngine,
  persistedQueries,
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
  @Field('leyyo.core.Integer')
  id!: number;
}
setFqn(NoteIdDto, 'http_test.NoteIdDto');

/** A propagated context field, as a service declares one. */
const noteTenant = defineAslRules<{ tenantId: string }>('http_test.Tenant', {
  tenantId: { type: 'leyyo.core.PlainText', propagate: true, maxLength: 64 },
});

const seenAgents: (string | undefined)[] = [];
const seenInContext: boolean[] = [];
const seenCallAgents: (string | undefined)[] = [];

@GraphqlResolver()
class NoteResolver {
  @GraphqlQuery()
  @Output('string')
  @NoInput()
  hello(_input: undefined, ctx: HandlerContext): string {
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
  @Output('leyyo.core.Integer')
  removeNote(input: NoteIdDto): number {
    return input.id;
  }
}

/** The language a caller middleware would read from the request, set for the operation. */
const turkishDef = defineEnricher({ fqn: 'http_test.Turkish', contexts: ['graphql'] });
turkishDef.setCallback(() => {
  callLanguage.set('tr');
});

/** A refusal of every call before its resolver, as the rate limit of leyyo/caller-mono gives it. */
const busyDef = defineEnricher({ fqn: 'http_test.Busy', contexts: ['graphql'] });
busyDef.setCallback(() => {
  throw errorHeaders.set(new TooManyRequestsError({ retryAfterSeconds: 7 }), {
    'Retry-After': '7',
    RateLimit: '"app";a=0;w=7',
  });
});

const countedDef = defineEnricher({ fqn: 'http_test.Counted', contexts: ['graphql'] });
countedDef.setCallback(() => {
  httpAnswerHeaders.set('RateLimit-Policy', '"app";q=5;w=10');
  httpAnswerHeaders.set('RateLimit', '"app";a=4;w=10');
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
  errorI18n.$testReset();
  callLanguage.$testReset();
  provider.$testClear('http-server');
  persistedQueries.$testReset();
});

describe('endpoint', () => {
  test('[graphql-t156] answers a POST under the context path as graphql-response+json', async () => {
    const reply = await server().inject({
      method: 'POST',
      path: '/notes-api/graphql',
      headers: { 'user-agent': 'test-agent' },
      body: { query: '{ hello }' },
    });
    assert.equal(reply.status, 200);
    assert.equal(reply.contentType, 'application/graphql-response+json; charset=utf-8');
    testMatch.same(bodyOf(reply), { data: { hello: 'hi' } });
    assert.equal(seenAgents.at(-1), 'test-agent');
    assert.equal(seenInContext.at(-1), false);
    assert.equal(seenCallAgents.at(-1), 'test-agent');
  });

  test('[graphql-t157] runs a mutation with variables', async () => {
    const reply = await server().inject({
      method: 'POST',
      path: '/notes-api/graphql',
      body: { query: 'mutation ($id: Float!) { removeNote(id: $id) }', variables: { id: 5 } },
    });
    testMatch.same(bodyOf(reply), { data: { removeNote: 5 } });
  });

  test('[graphql-t158] answers a GET query and refuses a GET mutation with 405', async () => {
    const memory = server();
    const query = await memory.inject({ method: 'GET', path: '/notes-api/graphql?query={hello}' });
    testMatch.same(bodyOf(query), { data: { hello: 'hi' } });
    const mutation = await memory.inject({
      method: 'GET',
      path: '/notes-api/graphql',
      query: { query: 'mutation { removeNote(id: 1) }' },
    });
    assert.equal(mutation.status, 405);
    assert.equal(mutation.headers['Allow'], 'POST');
  });

  test('[graphql-t159] answers 400 for a request without a query or with a broken one', async () => {
    const memory = server();
    const empty = await memory.inject({ method: 'POST', path: '/notes-api/graphql', body: {} });
    assert.equal(empty.status, 400);
    testMatch.like(bodyOf(empty), {
      errors: [
        {
          message: 'The query of the request must be a text',
          extensions: {
            name: 'leyyo.graphql.OperationInvalidError',
            status: 400,
            params: { field: 'query', expected: 'a text' },
          },
        },
      ],
    });
    const broken = await memory.inject({
      method: 'POST',
      path: '/notes-api/graphql',
      body: { query: '{ nothing }' },
    });
    assert.equal(broken.status, 400);
  });

  test('[graphql-t160] answers 200 as application/json to a client that asks only for it', async () => {
    const reply = await server().inject({
      method: 'POST',
      path: '/notes-api/graphql',
      headers: { accept: 'application/json' },
      body: { query: '{ nothing }' },
    });
    assert.equal(reply.status, 200);
    assert.equal(reply.contentType, 'application/json; charset=utf-8');
  });

  test('[graphql-t161] takes the correlation id of the request and sends it back', async () => {
    const reply = await server().inject({
      method: 'POST',
      path: '/notes-api/graphql',
      headers: { 'correlation-id': 'corr-42' },
      body: { query: '{ hello }' },
    });
    const header = Object.entries(reply.headers).find(
      ([name]) => name.toLowerCase() === 'correlation-id',
    );
    assert.equal(header?.[1], 'corr-42');
  });
  test('[graphql-t162] answers through httpServer.dispatch too, as the own bulk of the service calls it', async () => {
    server();
    const reply = await httpServer.dispatch({
      method: 'POST',
      path: '/notes-api/graphql',
      query: {},
      headers: {},
      body: { query: '{ hello }' },
      files: {},
    });
    testMatch.same(bodyOf(reply), { data: { hello: 'hi' } });
  });

  test('[graphql-t261] an error that asks for headers sends them with the status it gives; a 200 of the legacy media type does not', async () => {
    const memory = MemoryHttpProvider.create().http({ contextPath: 'notes-api' }).attach();
    graphqlHttp.mount(runtime(new PipelineSettings().use(busyDef)));
    const reply = await memory.inject({
      method: 'POST',
      path: '/notes-api/graphql',
      body: { query: '{ hello }' },
    });
    assert.equal(reply.status, 429);
    assert.equal(reply.headers['Retry-After'], '7');
    assert.equal(reply.headers['RateLimit'], '"app";a=0;w=7');
    testMatch.like(bodyOf(reply), {
      errors: [
        {
          extensions: { name: 'leyyo.core.TooManyRequestsError', params: { retryAfterSeconds: 7 } },
        },
      ],
    });
    const legacy = await memory.inject({
      method: 'POST',
      path: '/notes-api/graphql',
      headers: { accept: 'application/json' },
      body: { query: '{ hello }' },
    });
    assert.equal(legacy.status, 200);
    assert.equal(legacy.headers['Retry-After'], undefined);
  });

  test('[graphql-t276] the headers a package left in the answer headers of the call go on an allowed answer, also of the legacy media type', async () => {
    const memory = MemoryHttpProvider.create().http({ contextPath: 'notes-api' }).attach();
    graphqlHttp.mount(runtime(new PipelineSettings().use(countedDef)));
    for (const accept of ['application/graphql-response+json', 'application/json']) {
      const reply = await memory.inject({
        method: 'POST',
        path: '/notes-api/graphql',
        headers: { accept },
        body: { query: '{ hello }' },
      });
      assert.equal(reply.status, 200, accept);
      assert.equal(reply.headers['RateLimit-Policy'], '"app";q=5;w=10', accept);
      assert.equal(reply.headers['RateLimit'], '"app";a=4;w=10', accept);
    }
  });

  test('[graphql-t277] on a refused answer the headers of the error win over those of the call', async () => {
    const memory = MemoryHttpProvider.create().http({ contextPath: 'notes-api' }).attach();
    graphqlHttp.mount(runtime(new PipelineSettings().use(countedDef).use(busyDef)));
    const reply = await memory.inject({
      method: 'POST',
      path: '/notes-api/graphql',
      body: { query: '{ hello }' },
    });
    assert.equal(reply.status, 429);
    assert.equal(reply.headers['RateLimit'], '"app";a=0;w=7');
    assert.equal(reply.headers['RateLimit-Policy'], '"app";q=5;w=10');
    assert.equal(reply.headers['Retry-After'], '7');
  });

  test("[graphql-t163] sends Content-Language with errors in the call's language", async () => {
    const translations: Readonly<Record<string, Readonly<Record<string, string>>>> = {
      tr: { NotFoundError: '{{entity}} {{id}} bulunamadı' },
    };
    errorI18n.use({ text: (key, locale) => translations[locale]?.[key] });
    const memory = MemoryHttpProvider.create().http({ contextPath: 'notes-api' }).attach();
    graphqlHttp.mount(runtime(new PipelineSettings().use(turkishDef)));
    const reply = await memory.inject({
      method: 'POST',
      path: '/notes-api/graphql',
      body: { query: '{ missing }' },
    });
    assert.equal(reply.headers['Content-Language'], 'tr');
    testMatch.like(bodyOf(reply), { errors: [{ message: 'note 9 bulunamadı' }] });
  });
});

describe('mistakes', () => {
  test('[graphql-t164] refuses to mount without an HTTP server', () => {
    const error = testTool.errorOf(() => graphqlHttp.mount(runtime()));
    assert.ok(error instanceof DeveloperError);
    assert.equal(error.code, 'leyyo.graphql.no-server');
  });
});

describe('lifecycle', () => {
  test('[graphql-t165] mounts the resolvers of the application at /graphql before the server starts', async () => {
    const memory = MemoryHttpProvider.create().http({ contextPath: 'notes-api' }).attach();
    const lifecycle = testTool.lifecycle([HttpServerHost, GraphqlHttpHost, NoteResolver]);
    await lifecycle.start();
    const reply = await memory.inject({
      method: 'POST',
      path: '/notes-api/graphql',
      body: { query: '{ hello }' },
    });
    testMatch.same(bodyOf(reply), { data: { hello: 'hi' } });
    await lifecycle.stop();
  });

  test('[graphql-t240] a host on the global container serves every resolver the process defined', async () => {
    const memory = MemoryHttpProvider.create().http({ contextPath: 'notes-api' }).attach();
    // Made by no container of its own: its container is the global one, as after `bootstrap`
    // without `classes`.
    new GraphqlHttpHost().serve();
    const reply = await memory.inject({
      method: 'POST',
      path: '/notes-api/graphql',
      body: { query: '{ hello }' },
    });
    testMatch.same(bodyOf(reply), { data: { hello: 'hi' } });
  });

  test('[graphql-t225] a resolver defined in the process but not in the application is not served', async () => {
    const memory = MemoryHttpProvider.create().http({ contextPath: 'notes-api' }).attach();
    const lifecycle = testTool.lifecycle([HttpServerHost, GraphqlHttpHost]);
    await lifecycle.start();
    const reply = await memory.inject({
      method: 'POST',
      path: '/notes-api/graphql',
      body: { query: '{ hello }' },
    });
    assert.equal(reply.status, 404);
    await lifecycle.stop();
  });

  test('[graphql-t233] mounts after a setup class of the application attached the server in its bootstrap', async () => {
    let memory: MemoryHttpProvider | undefined;
    @Injectable()
    class NoteSetup {
      @OnBootstrap()
      attach(): void {
        memory = MemoryHttpProvider.create().http({ contextPath: 'notes-api' }).attach();
      }
    }
    // The setup comes last and says nothing about the order.
    const lifecycle = testTool.lifecycle([
      HttpServerHost,
      GraphqlHttpHost,
      NoteResolver,
      NoteSetup,
    ]);
    await lifecycle.start();
    assert.ok(memory !== undefined);
    const reply = await memory.inject({
      method: 'POST',
      path: '/notes-api/graphql',
      body: { query: '{ hello }' },
    });
    testMatch.same(bodyOf(reply), { data: { hello: 'hi' } });
    await lifecycle.stop();
  });

  test('[graphql-t166] needs an HTTP server when there are resolvers', () => {
    const error = testTool.errorOf(() => {
      new GraphqlHttpHost().serve();
    });
    assert.equal((error as DeveloperError).code, 'leyyo.graphql.no-server');
  });
});

describe('propagation', () => {
  test('[graphql-t167] the fields of the baggage header are set in the operation context', async () => {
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
    testMatch.same(bodyOf(reply), { data: { tenant: 't-4' } });
  });

  test('[graphql-t168] the baggage of an untrusted caller never reaches the operation, by default', async () => {
    const reply = await server().inject({
      method: 'POST',
      path: '/notes-api/graphql',
      headers: { baggage: 'http_test.Tenant.tenantId=%22t-4%22' },
      body: { query: '{ tenant }' },
    });
    testMatch.same(bodyOf(reply), { data: { tenant: '' } });
  });

  test('[graphql-t169] SERVER_IS_BAGGAGE_TRUSTED trusts the callers as for the routes of the server', async () => {
    config.$testReset();
    config.load({ sources: [testTool.source({ SERVER_IS_BAGGAGE_TRUSTED: true })] });
    const reply = await server().inject({
      method: 'POST',
      path: '/notes-api/graphql',
      headers: { baggage: 'http_test.Tenant.tenantId=%22t-5%22' },
      body: { query: '{ tenant }' },
    });
    testMatch.same(bodyOf(reply), { data: { tenant: 't-5' } });
  });

  test('[graphql-t170] without a setting of the HTTP server, PROPAGATION_TRUSTED_KINDS with graphql decides', async () => {
    const call = () =>
      server().inject({
        method: 'POST',
        path: '/notes-api/graphql',
        headers: { baggage: 'http_test.Tenant.tenantId=%22t-6%22' },
        body: { query: '{ tenant }' },
      });
    config.$testReset();
    config.load({ sources: [testTool.source({ PROPAGATION_TRUSTED_KINDS: 'event' }, 'env')] });
    testMatch.same(bodyOf(await call()), { data: { tenant: '' } });
    httpServer.$testReset();
    provider.$testClear('http-server');
    config.$testReset();
    config.load({
      sources: [testTool.source({ PROPAGATION_TRUSTED_KINDS: 'event;graphql' }, 'env')],
    });
    testMatch.same(bodyOf(await call()), { data: { tenant: 't-6' } });
  });
});

describe('answers in parts', () => {
  test('[graphql-t171] a client that accepts multipart/mixed gets @defer in parts; another gets an error', async () => {
    const memory = MemoryHttpProvider.create().http({ contextPath: 'notes-api' }).attach();
    graphqlHttp.mount(runtime());
    const query = '{ hello ... @defer { later } }';
    const parts = await memory.inject({
      method: 'POST',
      path: '/notes-api/graphql',
      headers: { accept: 'multipart/mixed; deferSpec=20220824, application/json' },
      body: { query },
    });
    assert.equal(parts.status, 200);
    assert.ok(parts.contentType?.includes('multipart/mixed'));
    const text = String(parts.body);
    assert.ok(text.includes('"hello":"hi"'));
    assert.ok(text.includes('"later":"late"'));
    assert.equal(text.endsWith('\r\n-----\r\n'), true);
    const once = await memory.inject({
      method: 'POST',
      path: '/notes-api/graphql',
      body: { query },
    });
    assert.ok(JSON.stringify(once.body).includes('answers in parts'));
  });
});

/** The locale a caller middleware would set under a locale package's policy. */
const brazilDef = defineEnricher({ fqn: 'http_test.Brazil', contexts: ['graphql'] });
brazilDef.setCallback(() => {
  callLanguage.set('pt-br');
});

describe('locales', () => {
  test('[graphql-t172] Content-Language is the locale the language policy accepted', async () => {
    const translations: Readonly<Record<string, Readonly<Record<string, string>>>> = {
      pt: { NotFoundError: '{{entity}} {{id}} não encontrado' },
    };
    // The fallback of a locale to its base is the source's own.
    errorI18n.use({ text: (key, locale) => translations[new Intl.Locale(locale).language]?.[key] });
    const memory = MemoryHttpProvider.create().http({ contextPath: 'notes-api' }).attach();
    graphqlHttp.mount(runtime(new PipelineSettings().use(brazilDef)));
    const ask = (): Promise<HttpReply> =>
      memory.inject({ method: 'POST', path: '/notes-api/graphql', body: { query: '{ missing }' } });
    // The default policy of leyyo/core keeps the language only.
    assert.equal((await ask()).headers['Content-Language'], 'pt');
    languagePolicy.use({
      accept: (tag) => new Intl.Locale(tag).toString(),
      negotiate: (header) => header,
      languageOf: (tag) => new Intl.Locale(tag).language,
    });
    const reply = await ask();
    assert.equal(reply.headers['Content-Language'], 'pt-BR');
    testMatch.like(bodyOf(reply), { errors: [{ message: 'note 9 não encontrado' }] });
  });
});

describe('media type of a POST', () => {
  test('[graphql-t173] a form, multipart or text body is refused with 415 and never runs', async () => {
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
      assert.equal(reply.status, 415);
      testMatch.like(bodyOf(reply), {
        errors: [
          {
            message: 'A POST sends its operation as application/json',
            extensions: { name: 'leyyo.core.UnsupportedMediaTypeError', status: 415 },
          },
        ],
      });
    }
  });

  test('[graphql-t174] application/json with a charset is taken; no Content-Type needs a parsed body', async () => {
    const memory = server();
    const json = await memory.inject({
      method: 'POST',
      path: '/notes-api/graphql',
      headers: { 'content-type': 'Application/JSON; charset=utf-8' },
      body: { query: '{ hello }' },
    });
    testMatch.same(bodyOf(json), { data: { hello: 'hi' } });
    const raw = await memory.inject({
      method: 'POST',
      path: '/notes-api/graphql',
      body: '{"query":"{ hello }"}',
    });
    assert.equal(raw.status, 415);
  });
});

describe('refused requests', () => {
  test('[graphql-t175] answer the public error envelope: the class name, its status and params', async () => {
    const memory = server();
    const variables = await memory.inject({
      method: 'POST',
      path: '/notes-api/graphql',
      body: { query: '{ hello }', variables: [1] },
    });
    assert.equal(variables.status, 400);
    testMatch.like(bodyOf(variables), {
      errors: [
        {
          message: 'The variables of the request must be an object',
          extensions: {
            name: 'leyyo.graphql.OperationInvalidError',
            params: { field: 'variables' },
          },
        },
      ],
    });
    const name = await memory.inject({
      method: 'POST',
      path: '/notes-api/graphql',
      body: { query: '{ hello }', operationName: 5 },
    });
    testMatch.like(bodyOf(name), {
      errors: [
        {
          extensions: {
            name: 'leyyo.graphql.OperationInvalidError',
            params: { field: 'operationName' },
          },
        },
      ],
    });
    const mutation = await memory.inject({
      method: 'GET',
      path: '/notes-api/graphql',
      query: { query: 'mutation { removeNote(id: 1) }' },
    });
    assert.equal(mutation.status, 405);
    assert.equal(mutation.headers['Allow'], 'POST');
    testMatch.like(bodyOf(mutation), {
      errors: [
        {
          message: 'A mutation is sent with POST',
          extensions: { name: 'leyyo.graphql.MutationOverGetError', status: 405 },
        },
      ],
    });
    // Without error texts nothing is localized: no Content-Language.
    assert.equal(mutation.headers['Content-Language'], undefined);
  });

  test('[graphql-t176] with error texts the refusal is localized in the default language and says so', async () => {
    const translations: Readonly<Record<string, Readonly<Record<string, string>>>> = {
      tr: { OperationInvalidError: 'İsteğin {{field}} alanı {{expected}} olmalı' },
    };
    errorI18n.use({ text: (key, locale) => translations[locale]?.[key] });
    callLanguage.setDefault('tr');
    const reply = await server().inject({ method: 'POST', path: '/notes-api/graphql', body: {} });
    assert.equal(reply.status, 400);
    assert.equal(reply.headers['Content-Language'], 'tr');
    assert.equal(reply.headers['Vary'], 'Accept-Language');
    testMatch.like(bodyOf(reply), {
      errors: [{ message: 'İsteğin query alanı a text olmalı' }],
    });
  });
});

describe('Content-Language', () => {
  test('[graphql-t177] data of a call with a language names it', async () => {
    const memory = MemoryHttpProvider.create().http({ contextPath: 'notes-api' }).attach();
    graphqlHttp.mount(runtime(new PipelineSettings().use(turkishDef)));
    const reply = await memory.inject({
      method: 'POST',
      path: '/notes-api/graphql',
      body: { query: '{ hello }' },
    });
    assert.equal(reply.headers['Content-Language'], 'tr');
    assert.equal(reply.headers['Vary'], 'Accept-Language');
  });

  test("[graphql-t178] an error not written by the error texts names nothing: GraphQL's own, hidden 5xx", async () => {
    const translations: Readonly<Record<string, Readonly<Record<string, string>>>> = {
      tr: { NotFoundError: 'bulunamadı' },
    };
    errorI18n.use({ text: (key, locale) => translations[locale]?.[key] });
    const memory = server();
    const invalid = await memory.inject({
      method: 'POST',
      path: '/notes-api/graphql',
      body: { query: '{ nothing }' },
    });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.headers['Content-Language'], undefined);
    const missing = await memory.inject({
      method: 'POST',
      path: '/notes-api/graphql',
      body: { query: '{ missing }' },
    });
    // A call without a language of its own: the texts, and the header, of the default locale.
    assert.equal(missing.headers['Content-Language'], 'en');
  });

  test('[graphql-t179] answers in parts name the language of a call that set one', async () => {
    const memory = MemoryHttpProvider.create().http({ contextPath: 'notes-api' }).attach();
    graphqlHttp.mount(runtime(new PipelineSettings().use(turkishDef)));
    const parts = await memory.inject({
      method: 'POST',
      path: '/notes-api/graphql',
      headers: { accept: 'multipart/mixed; deferSpec=20220824, application/json' },
      body: { query: '{ hello ... @defer { later } }' },
    });
    assert.ok(parts.contentType?.includes('multipart/mixed'));
    assert.equal(parts.headers['Content-Language'], 'tr');
  });

  test('[graphql-t180] data of a call without a language of its own names nothing', async () => {
    const plain = await server().inject({
      method: 'POST',
      path: '/notes-api/graphql',
      body: { query: '{ hello }' },
    });
    assert.equal(plain.status, 200);
    assert.equal(plain.headers['Content-Language'], undefined);
  });
});

describe('persisted queries (graphql-7)', () => {
  const query = '{ hello }';
  const sha256Hash = createHash('sha256').update(query).digest('hex');
  const extensions = { persistedQuery: { version: 1, sha256Hash } };

  test('[graphql-t257] a hash alone is not found first, runs after the text was sent with it', async () => {
    const memory = server();
    const unknown = await memory.inject({
      method: 'POST',
      path: '/notes-api/graphql',
      body: { extensions },
    });
    assert.equal(unknown.status, 400);
    testMatch.like(bodyOf(unknown), {
      errors: [
        {
          message: 'PersistedQueryNotFound',
          extensions: { name: 'leyyo.graphql.PersistedQueryNotFoundError' },
        },
      ],
    });
    const sent = await memory.inject({
      method: 'POST',
      path: '/notes-api/graphql',
      body: { query, extensions },
    });
    testMatch.same(bodyOf(sent), { data: { hello: 'hi' } });
    // A GET of the hash alone, which a cache in front can keep.
    const cached = await memory.inject({
      method: 'GET',
      path: '/notes-api/graphql',
      query: { extensions: JSON.stringify(extensions) },
    });
    testMatch.same(bodyOf(cached), { data: { hello: 'hi' } });
  });

  test('[graphql-t268] a text that cannot run is not kept for its hash', async () => {
    const memory = server();
    // Not GraphQL, no field of the schema, more tokens than allowed.
    for (const text of ['x'.repeat(1000), '{ nothing }', `{ ${'hello '.repeat(10_001)}}`]) {
      const hash = createHash('sha256').update(text).digest('hex');
      const asked = { persistedQuery: { version: 1, sha256Hash: hash } };
      const sent = await memory.inject({
        method: 'POST',
        path: '/notes-api/graphql',
        body: { query: text, extensions: asked },
      });
      assert.equal(sent.status, 400);
      const alone = await memory.inject({
        method: 'POST',
        path: '/notes-api/graphql',
        body: { extensions: asked },
      });
      testMatch.like(bodyOf(alone), {
        errors: [{ extensions: { name: 'leyyo.graphql.PersistedQueryNotFoundError' } }],
      });
    }
  });

  test('[graphql-t258] a text without the hash sent, or an extension of another shape, is refused', async () => {
    const memory = server();
    const mismatch = await memory.inject({
      method: 'POST',
      path: '/notes-api/graphql',
      body: { query: '{ hello hello }', extensions },
    });
    assert.equal(mismatch.status, 400);
    testMatch.like(bodyOf(mismatch), {
      errors: [{ extensions: { name: 'leyyo.graphql.PersistedQueryMismatchError' } }],
    });
    const shape = await memory.inject({
      method: 'POST',
      path: '/notes-api/graphql',
      body: { query, extensions: { persistedQuery: { version: 2, sha256Hash } } },
    });
    testMatch.like(bodyOf(shape), {
      errors: [{ extensions: { params: { field: 'extensions.persistedQuery' } } }],
    });
  });

  test('[graphql-t259] off: a hash alone is not supported, a text with it runs', async () => {
    config.$testReset();
    config.load({ sources: [testTool.source({ GRAPHQL_PERSISTED_QUERIES: 'false' })] });
    const memory = server();
    const alone = await memory.inject({
      method: 'POST',
      path: '/notes-api/graphql',
      body: { extensions },
    });
    testMatch.like(bodyOf(alone), { errors: [{ message: 'PersistedQueryNotSupported' }] });
    const withText = await memory.inject({
      method: 'POST',
      path: '/notes-api/graphql',
      body: { query, extensions },
    });
    testMatch.same(bodyOf(withText), { data: { hello: 'hi' } });
  });
});
