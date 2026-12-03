import { afterEach, beforeEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  asl,
  config,
  Container,
  defineCheck,
  defineEnricher,
  Field,
  ForbiddenError,
  Input,
  NoInput,
  NotFoundError,
  Output,
  PipelineSettings,
  setFqn,
  token,
  type HandlerContext,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  GraphqlField,
  GraphqlQuery,
  GraphqlInterface,
  GraphqlResolver,
  GraphqlValueType,
  graphqlEngine,
  type GraphqlRuntime,
} from '@leyyo/graphql';
import {
  GraphqlExternal,
  GraphqlInaccessible,
  GraphqlKey,
  GraphqlProvides,
  GraphqlReference,
  GraphqlRequires,
  GraphqlShareable,
  GraphqlTag,
  graphqlFederation,
} from '@leyyo/graphql-federation';
import { veloFactories, veloFqns, veloPeople, type VeloBike } from '@leyyo/test-velo';

// Velo's catalog subgraph owns its bikes; the rental fleet's subgraph prices them by weight.
const bikes: readonly VeloBike[] = veloFactories.bikes.count(3).make();
const weightOf = (id: string): number => 9000 + 500 * bikes.findIndex((b) => b.id === id);

const CALLER = token<string>('federation_test.Caller');
const FORWARDED = token<string>('federation_test.Forwarded');
const seen: string[] = [];

// The router forwards the user's token; an enricher of the app reads it as for any caller.
const identifyDef = defineEnricher({ fqn: 'federation_test.Identify', contexts: ['graphql'] });
identifyDef.setCallback((ctx) => {
  ctx.set(CALLER, ctx.find(FORWARDED) ?? 'nobody');
});
const guardDef = defineCheck({
  fqn: 'federation_test.Guard',
  contexts: ['graphql'],
  tags: ['security'],
  failure: ForbiddenError,
});
guardDef.setCallback(() => {
  seen.push('guard');
  return asl.find(CALLER) !== 'nobody';
});

class BikeDto {
  @Field('string')
  id!: string;
  @Field('string')
  model!: string;
  @Field('string')
  frameNumber!: string;
  @GraphqlShareable()
  @Field('leyyo.core.Integer')
  weightGrams!: number;
  @GraphqlInaccessible()
  @Field('string')
  supplierNote!: string;
}
setFqn(BikeDto, veloFqns.bike);

class BikeKeyDto {
  @Field('string')
  id!: string;
}
setFqn(BikeKeyDto, 'velo.catalog.BikeKey');

@GraphqlResolver(BikeDto)
class CatalogBikeResolver {
  @GraphqlReference()
  @Input(BikeKeyDto)
  @Output('velo.catalog.Bike | undefined')
  bike(input: BikeKeyDto): BikeDto | undefined {
    seen.push(`bike ${input.id} for ${asl.find(CALLER) ?? '?'}`);
    const bike = bikes.find((b) => b.id === input.id);
    if (bike === undefined) {
      throw new NotFoundError({ entity: 'bike', id: input.id });
    }
    return {
      id: bike.id,
      model: bike.model,
      frameNumber: bike.frameNumber,
      weightGrams: weightOf(bike.id),
      supplierNote: 'kept inside',
    };
  }

  @GraphqlQuery()
  @Output('velo.catalog.Bike[]')
  @GraphqlTag('partner')
  bikes(): BikeDto[] {
    return [];
  }
}

// A rider of the fleet is a person another subgraph owns: a stub this one only refers to.
@GraphqlKey('id', { resolvable: false })
class RiderDto {
  @Field('string')
  id!: string;
}
setFqn(RiderDto, veloFqns.person);

// The rental fleet's view of a bike: the catalog's entity, with its weight from there.
class RentalBikeDto {
  @Field('string')
  id!: string;
  @GraphqlExternal()
  @Field('leyyo.core.Integer')
  weightGrams!: number;
  @Field('velo.people.Person | undefined')
  lastRider?: RiderDto;
}
setFqn(RentalBikeDto, 'velo.rental.Bike');

@GraphqlResolver(RentalBikeDto)
class RentalBikeResolver {
  // The fleet knows only the key; the router brings the weight in the representation.
  @GraphqlReference()
  @Input(BikeKeyDto)
  @Output('velo.catalog.BikeKey')
  bike(input: BikeKeyDto): BikeKeyDto {
    return { id: input.id };
  }

  @GraphqlField()
  @GraphqlRequires('weightGrams')
  @Output('number')
  @NoInput()
  dayRate(_input: undefined, ctx: HandlerContext): number {
    const parent = graphqlEngine.parentOf(ctx) as { readonly weightGrams?: number };
    return 10 + (parent.weightGrams ?? 0) / 1000;
  }

  @GraphqlQuery()
  @Output('velo.rental.Bike[]')
  @GraphqlProvides('weightGrams')
  rentable(): RentalBikeDto[] {
    return [];
  }
}

@GraphqlResolver()
class NoTypeResolver {
  @GraphqlReference()
  @Input(BikeKeyDto)
  @Output('string')
  thing(): string {
    return '';
  }
}

@GraphqlResolver(BikeDto)
class WrongKeyResolver {
  @GraphqlReference('serial')
  @Input(BikeKeyDto)
  @Output('velo.catalog.Bike')
  bike(): undefined {
    return undefined;
  }
}

// A query of its own type only, so a schema of another subgraph's references can be built alone
// (two subgraphs' Bike types in one schema would clash by name).
@GraphqlResolver()
class PingResolver {
  @GraphqlQuery()
  @Output('string')
  ping(): string {
    return 'pong';
  }
}

function runtime(...resolvers: (abstract new () => unknown)[]): GraphqlRuntime {
  const settings = new PipelineSettings();
  settings.use(identifyDef);
  settings.use(guardDef);
  return graphqlEngine.create({
    resolvers,
    container: new Container({ classes: resolvers }),
    pipeline: settings,
  });
}

/** The router's call: its own token checked by the app, the user's forwarded. */
const asRouter =
  (user: string) =>
  (ctx: HandlerContext): void => {
    ctx.set(FORWARDED, user);
  };

const defne = veloPeople[0]?.id ?? 'defne-yildirim';

beforeEach(() => {
  config.load({ sources: [testTool.source({})] });
  seen.length = 0;
});

afterEach(() => {
  config.$testReset();
});

describe('the subgraph SDL', () => {
  test('[graphql-t148] links Federation 2 and keys the entity of a reference resolver by id', () => {
    const sdl = graphqlFederation.sdl([CatalogBikeResolver]);
    assert.ok(
      sdl.startsWith(
        'extend schema @link(url: "https://specs.apollo.dev/federation/v2.5", import: [',
      ),
    );
    for (const name of ['key', 'shareable', 'external', 'requires', 'provides', 'inaccessible']) {
      assert.ok(sdl.includes(`"@${name}"`), name);
    }
    assert.ok(sdl.includes('type Bike @key(fields: "id") {'));
    assert.ok(!sdl.includes('_service') && !sdl.includes('_entities'));
    assert.ok(!sdl.includes('directive @defer'));
  });

  test('[graphql-t149] puts the directives of DTO fields, classes and resolver methods', () => {
    const catalog = graphqlFederation.sdl([CatalogBikeResolver]);
    assert.ok(catalog.includes('weightGrams: Float! @shareable'));
    assert.ok(catalog.includes('supplierNote: String! @inaccessible'));
    assert.ok(catalog.includes('bikes: [Bike!] @tag(name: "partner")'));
    const rental = graphqlFederation.sdl([RentalBikeResolver]);
    assert.ok(rental.includes('type Bike @key(fields: "id") {'));
    assert.ok(rental.includes('type Person @key(fields: "id", resolvable: false) {'));
    assert.ok(rental.includes('weightGrams: Float! @external'));
    assert.ok(rental.includes('dayRate: Float @requires(fields: "weightGrams")'));
    assert.ok(rental.includes('rentable: [Bike!] @provides(fields: "weightGrams")'));
  });

  test('[graphql-t150] a reference needs the entity of its resolver and keys of its fields', () => {
    assert.equal(
      testTool.codeOf(() => graphqlFederation.sdl([CatalogBikeResolver, NoTypeResolver])),
      'leyyo.graphql.federation.reference-without-type',
    );
    assert.equal(
      testTool.codeOf(() => graphqlFederation.sdl([PingResolver, WrongKeyResolver])),
      'leyyo.graphql.federation.unknown-key-field',
    );
    assert.equal(
      testTool.codeOf(() => graphqlFederation.sdl([CatalogBikeResolver, WrongKeyResolver])),
      'leyyo.graphql.federation.reference-repeated',
    );
  });
});

describe('the subgraph at run time', () => {
  let off: (() => void) | undefined;

  beforeEach(() => {
    off = graphqlFederation.enable();
  });

  afterEach(() => {
    off?.();
  });

  test('[graphql-t151] answers _service { sdl } with the SDL, only once enabled', async () => {
    const result = await runtime(CatalogBikeResolver).execute(
      { query: '{ _service { sdl } }' },
      asRouter(defne),
    );
    assert.equal(result.errors, undefined);
    testMatch.same(result.data, {
      _service: { sdl: graphqlFederation.sdl([CatalogBikeResolver]) },
    });
    off?.();
    const plain = await runtime(CatalogBikeResolver).execute({ query: '{ _service { sdl } }' });
    assert.ok((plain.errors?.length ?? 0) > 0);
  });

  test('[graphql-t152] resolves representations through the reference resolver, an unknown one fails alone', async () => {
    const [first, second] = bikes;
    const result = await runtime(CatalogBikeResolver).execute(
      {
        query:
          'query ($r: [_Any!]!) { _entities(representations: $r) { ... on Bike { id model weightGrams } } }',
        variables: {
          r: [
            { __typename: 'Bike', id: first?.id },
            { __typename: 'Bike', id: 'bike-999' },
            { __typename: 'Scooter', id: second?.id },
          ],
        },
      },
      asRouter(defne),
    );
    testMatch.same(result.data, {
      _entities: [{ id: first?.id, model: first?.model, weightGrams: 9000 }, null, null],
    });
    const errorAt = (index: number): unknown =>
      result.errors?.find((e) => e.path?.[1] === index)?.extensions;
    testMatch.like(errorAt(1), { status: 404 });
    testMatch.like(errorAt(2), { status: 400, params: { typename: 'Scooter' } });
  });

  test('[graphql-t153] the router passes the app security, and the forwarded user reaches the resolver', async () => {
    const query = 'query ($r: [_Any!]!) { _entities(representations: $r) { ... on Bike { id } } }';
    const variables = { r: [{ __typename: 'Bike', id: bikes[0]?.id }] };
    const refused = await runtime(CatalogBikeResolver).execute({ query, variables });
    testMatch.like(refused.errors?.[0]?.extensions, { status: 403 });
    seen.length = 0;
    await runtime(CatalogBikeResolver).execute({ query, variables }, asRouter(defne));
    testMatch.same(seen, ['guard', `bike ${bikes[0]?.id ?? ''} for ${defne}`]);
  });

  test('[graphql-t154] a field that requires external fields reads them from the representation', async () => {
    const result = await runtime(RentalBikeResolver).execute(
      {
        query:
          'query ($r: [_Any!]!) { _entities(representations: $r) { ... on Bike { id dayRate } } }',
        variables: { r: [{ __typename: 'Bike', id: bikes[1]?.id, weightGrams: 9500 }] },
      },
      asRouter(defne),
    );
    assert.equal(result.errors, undefined);
    testMatch.same(result.data, { _entities: [{ id: bikes[1]?.id, dayRate: 19.5 }] });
  });
});

describe('value types', () => {
  test('[graphql-t155] a value type is @shareable once, an interface never, and keys stay', () => {
    @GraphqlValueType()
    @GraphqlInterface()
    class TagDto {
      @Field('string')
      id!: string;
    }
    setFqn(TagDto, 'velo.common.TagDto');

    class ColourTagDto extends TagDto {}
    setFqn(ColourTagDto, 'velo.catalog.ColourTag');

    // Marked by hand too: printed once, `@shareable` is not repeatable.
    @GraphqlShareable()
    class SizeTagDto extends TagDto {}
    setFqn(SizeTagDto, 'velo.catalog.SizeTag');

    // A value with a key: Federation allows `@shareable` next to `@key`.
    @GraphqlValueType()
    @GraphqlKey('id', { resolvable: false })
    class DepotDto {
      @Field('string')
      id!: string;
    }
    setFqn(DepotDto, 'velo.rental.Depot');

    @GraphqlResolver()
    class TagResolver {
      @GraphqlQuery()
      @Output('velo.catalog.ColourTag[]')
      colours(): ColourTagDto[] {
        return [];
      }

      @GraphqlQuery()
      @Output('velo.catalog.SizeTag[]')
      sizes(): SizeTagDto[] {
        return [];
      }

      @GraphqlQuery()
      @Output('velo.rental.Depot | undefined')
      depot(): undefined {
        return undefined;
      }
    }

    const sdl = graphqlFederation.sdl([TagResolver]);
    assert.ok(sdl.includes('type ColourTag implements Tag @shareable {'), sdl);
    assert.ok(sdl.includes('type SizeTag implements Tag @shareable {'), sdl);
    assert.ok(sdl.includes('interface Tag {'), sdl);
    assert.ok(sdl.includes('type Depot @key(fields: "id", resolvable: false) @shareable {'), sdl);
  });
});
