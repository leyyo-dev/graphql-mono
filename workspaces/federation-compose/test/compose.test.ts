import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { composeServices } from '@apollo/composition';
// graphql 16 of this workspace, the one Apollo's composition runs on; the subgraphs are built with
// the graphql 17 of @leyyo/graphql and handed over as SDL text.
import { parse } from 'graphql';
import { Field, generic, Input, NoInput, Output, setFqn, type HandlerContext } from '@leyyo/core';
import { HttpList, PageQuery } from '@leyyo/common-http';
import {
  GraphqlField,
  GraphqlInterface,
  GraphqlQuery,
  GraphqlResolver,
  GraphqlValueType,
  graphqlEngine,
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
import { veloBrands, veloFqns } from '@leyyo/test-velo';

// Velo's catalog owns its bikes; the rental fleet prices them by their weight and names their
// last rider, a person of the people subgraph.

class BikeDto {
  @Field('string')
  id!: string;
  @Field('string')
  model!: string;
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
class CatalogResolver {
  @GraphqlReference()
  @Input(BikeKeyDto)
  @Output('velo.catalog.Bike | undefined')
  bike(): undefined {
    return undefined;
  }

  @GraphqlQuery()
  @Output('velo.catalog.Bike[]')
  @GraphqlTag('partner')
  bikes(): BikeDto[] {
    return [];
  }
}

@GraphqlKey('id', { resolvable: false })
class RiderDto {
  @Field('string')
  id!: string;
}
setFqn(RiderDto, 'velo.rental.Person');

class RentalBikeDto {
  @Field('string')
  id!: string;
  @GraphqlExternal()
  @Field('leyyo.core.Integer')
  weightGrams!: number;
  @Field('velo.rental.Person | undefined')
  lastRider?: RiderDto;
}
setFqn(RentalBikeDto, 'velo.rental.Bike');

@GraphqlResolver(RentalBikeDto)
class RentalResolver {
  @GraphqlReference()
  @Input(BikeKeyDto)
  @Output('velo.catalog.BikeKey')
  bike(input: BikeKeyDto): BikeKeyDto {
    return input;
  }

  @GraphqlField()
  @GraphqlRequires('weightGrams')
  @Output('number')
  @NoInput()
  dayRate(_input: undefined, ctx: HandlerContext): number {
    return (graphqlEngine.parentOf(ctx) as { weightGrams: number }).weightGrams / 1000;
  }

  @GraphqlQuery()
  @Output('velo.rental.Bike[]')
  @GraphqlProvides('weightGrams')
  rentable(): RentalBikeDto[] {
    return [];
  }
}

class PersonDto {
  @Field('string')
  id!: string;
  @Field('string')
  givenName!: string;
}
setFqn(PersonDto, veloFqns.person);

class PersonKeyDto {
  @Field('string')
  id!: string;
}
setFqn(PersonKeyDto, 'velo.people.PersonKey');

@GraphqlResolver(PersonDto)
class PeopleResolver {
  @GraphqlReference()
  @Input(PersonKeyDto)
  @Output('velo.people.Person | undefined')
  person(): undefined {
    return undefined;
  }

  @GraphqlQuery()
  @Output('velo.people.Person[]')
  people(): PersonDto[] {
    return [];
  }
}

// A second catalog that also resolves `Bike.model`, without saying it is shared.
@GraphqlResolver(BikeDto)
class CopyResolver {
  @GraphqlReference()
  @Input(BikeKeyDto)
  @Output('velo.catalog.Bike | undefined')
  bike(): undefined {
    return undefined;
  }

  @GraphqlQuery()
  @Output('velo.catalog.Bike[]')
  copies(): BikeDto[] {
    return [];
  }
}

const subgraph = (name: string, resolver: abstract new () => unknown) => ({
  name,
  url: `http://${name}.velo.example/graphql`,
  typeDefs: parse(graphqlFederation.sdl([resolver])),
});

describe('composition of Apollo Federation 2', () => {
  test('[graphql-t142] the subgraphs of catalog, rental and people compose into one supergraph', () => {
    const result = composeServices([
      subgraph('catalog', CatalogResolver),
      subgraph('rental', RentalResolver),
      subgraph('people', PeopleResolver),
    ]);
    assert.deepEqual(
      result.errors?.map((e) => e.message),
      undefined,
    );
    const supergraph = result.supergraphSdl ?? '';
    assert.ok(supergraph.includes('@join__type(graph: CATALOG, key: "id")'));
    assert.ok(supergraph.includes('@join__type(graph: RENTAL, key: "id")'));
    assert.ok(
      supergraph.includes('dayRate: Float @join__field(graph: RENTAL, requires: "weightGrams")'),
    );
    assert.ok(supergraph.includes('supplierNote: String! @inaccessible'));
    assert.ok(supergraph.includes('@join__type(graph: RENTAL, key: "id", resolvable: false)'));
  });

  test('[graphql-t143] a field two subgraphs resolve without @shareable is refused', () => {
    const result = composeServices([
      subgraph('catalog', CatalogResolver),
      subgraph('copy', CopyResolver),
    ]);
    const codes = (result.errors ?? []).map((e) => e.extensions['code']);
    assert.ok(codes.includes('INVALID_FIELD_SHARING'), codes.join(', '));
  });
});

// Value types: the lookup of a brand, as the catalog serves it (`brandLookup(id)`, a paged
// `brandLookups`) and as the rental fleet embeds it in its bikes (`rentalBike.brand`), both with
// paged lists, so `HttpPagination` is in both subgraphs too. Like `LookupDto` of
// `@leyyo/entity-graphql`: a value interface, its implementers values by inheritance.

@GraphqlValueType()
@GraphqlInterface()
class LookupDto {
  @Field('string')
  id!: string;
  @Field('string')
  name!: string;
}
setFqn(LookupDto, 'velo.common.LookupDto');

class BrandLookupDto extends LookupDto {
  @Field('string | undefined')
  country?: string;
}
setFqn(BrandLookupDto, 'velo.catalog.BrandLookup');

const brandLookupOf = (id: string): BrandLookupDto | undefined => {
  const brand = veloBrands.find((b) => b.id === id);
  return brand === undefined
    ? undefined
    : Object.assign(new BrandLookupDto(), {
        id: brand.id,
        name: brand.name,
        country: brand.country,
      });
};

class IdDto {
  @Field('string')
  id!: string;
}
setFqn(IdDto, 'velo.common.Id');

@GraphqlResolver()
class BrandResolver {
  @GraphqlQuery()
  @Input(IdDto)
  @Output('velo.catalog.BrandLookup | undefined')
  brandLookup(input: IdDto): BrandLookupDto | undefined {
    return brandLookupOf(input.id);
  }

  @GraphqlQuery()
  @Input(PageQuery)
  @Output(generic(HttpList, BrandLookupDto))
  brandLookups(): HttpList<BrandLookupDto> {
    return HttpList.of(veloBrands.flatMap((b) => brandLookupOf(b.id) ?? []));
  }
}

class FleetBikeDto {
  @Field('string')
  id!: string;
  @Field('velo.catalog.BrandLookup')
  brand!: BrandLookupDto;
}
setFqn(FleetBikeDto, 'velo.rental.FleetBike');

@GraphqlResolver()
class RentalBikeResolver {
  @GraphqlQuery()
  @Input(IdDto)
  @Output('velo.rental.FleetBike | undefined')
  rentalBike(): FleetBikeDto | undefined {
    return undefined;
  }

  @GraphqlQuery()
  @Input(PageQuery)
  @Output(generic(HttpList, FleetBikeDto))
  rentalBikes(): HttpList<FleetBikeDto> {
    return HttpList.of([]);
  }
}

// The same shapes without the value marker: a lookup interface and a brand lookup of the same GraphQL
// names (`Lookup`, `BrandLookup`), served by two subgraphs.
@GraphqlInterface()
class PlainLookupDto {
  @Field('string')
  id!: string;
  @Field('string')
  name!: string;
}
setFqn(PlainLookupDto, 'velo.plain.LookupDto');

class PlainBrandLookupDto extends PlainLookupDto {}
setFqn(PlainBrandLookupDto, 'velo.plain.BrandLookup');

@GraphqlResolver()
class PlainBrandResolver {
  @GraphqlQuery()
  @Input(IdDto)
  @Output('velo.plain.BrandLookup | undefined')
  brandLookup(): PlainBrandLookupDto | undefined {
    return undefined;
  }
}

class PlainRentalBikeDto {
  @Field('string')
  id!: string;
  @Field('velo.plain.BrandLookup')
  brand!: PlainBrandLookupDto;
}
setFqn(PlainRentalBikeDto, 'velo.plain.RentalBike');

@GraphqlResolver()
class PlainRentalBikeResolver {
  @GraphqlQuery()
  @Input(IdDto)
  @Output('velo.plain.RentalBike | undefined')
  rentalBike(): PlainRentalBikeDto | undefined {
    return undefined;
  }
}

// A type that is neither a value nor an entity, served by two subgraphs next to the lookup.
class BrandStatsDto {
  @Field('string')
  brand!: string;
  @Field('leyyo.core.Integer')
  rentals!: number;
}
setFqn(BrandStatsDto, 'velo.rental.BrandStats');

@GraphqlResolver()
class CatalogStatsResolver {
  @GraphqlQuery()
  @Input(IdDto)
  @Output('velo.catalog.BrandLookup | undefined')
  brandLookup(input: IdDto): BrandLookupDto | undefined {
    return brandLookupOf(input.id);
  }

  @GraphqlQuery()
  @Output('velo.rental.BrandStats[]')
  catalogStats(): BrandStatsDto[] {
    return [];
  }
}

@GraphqlResolver()
class RentalStatsResolver {
  @GraphqlQuery()
  @Input(IdDto)
  @Output('velo.rental.FleetBike | undefined')
  rentalBike(): FleetBikeDto | undefined {
    return undefined;
  }

  @GraphqlQuery()
  @Output('velo.rental.BrandStats[]')
  rentalStats(): BrandStatsDto[] {
    return [];
  }
}

const codesOf = (result: ReturnType<typeof composeServices>): readonly unknown[] =>
  (result.errors ?? []).map((e) => e.extensions['code']);

describe('value types served by several subgraphs', () => {
  test('[graphql-t144] a lookup type and the paging types are @shareable in the subgraph SDL', () => {
    const sdl = graphqlFederation.sdl([BrandResolver]);
    assert.ok(sdl.includes('type BrandLookup implements Lookup @shareable {'), sdl);
    assert.ok(sdl.includes('type BrandLookupHttpList @shareable {'), sdl);
    assert.ok(sdl.includes('type HttpPagination @shareable {'), sdl);
    // Never on the interface: Federation allows @shareable on object types and fields only.
    assert.ok(sdl.includes('interface Lookup {'), sdl);
  });

  test('[graphql-t145] the catalog and the rental subgraphs both serving BrandLookup compose', () => {
    const result = composeServices([
      subgraph('catalog', BrandResolver),
      subgraph('rental', RentalBikeResolver),
    ]);
    assert.deepEqual(
      result.errors?.map((e) => e.message),
      undefined,
    );
    const supergraph = result.supergraphSdl ?? '';
    assert.ok(
      supergraph.includes(
        'type BrandLookup implements Lookup\n  @join__implements(graph: CATALOG, interface: "Lookup")',
      ),
      supergraph,
    );
    assert.ok(
      supergraph.includes('type HttpPagination\n  @join__type(graph: CATALOG)'),
      supergraph,
    );
  });

  test('[graphql-t146] the same lookup type without the value marker is refused', () => {
    const result = composeServices([
      subgraph('catalog', PlainBrandResolver),
      subgraph('rental', PlainRentalBikeResolver),
    ]);
    assert.ok(codesOf(result).includes('INVALID_FIELD_SHARING'), codesOf(result).join(', '));
  });

  test('[graphql-t147] a type that is not a value, served next to the lookup by two subgraphs, is refused', () => {
    const result = composeServices([
      subgraph('catalog', CatalogStatsResolver),
      subgraph('rental', RentalStatsResolver),
    ]);
    const messages = (result.errors ?? []).map((e) => e.message);
    assert.ok(codesOf(result).includes('INVALID_FIELD_SHARING'), messages.join('\n'));
    assert.ok(
      messages.every((m) => !m.includes('BrandLookup')),
      messages.join('\n'),
    );
    assert.ok(
      messages.some((m) => m.includes('BrandStats.rentals')),
      messages.join('\n'),
    );
  });
});

describe('the workspace', () => {
  test('[graphql-t241] is private, so no publish of the repository ever takes it', () => {
    const manifest = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as { private?: unknown };
    assert.equal(manifest.private, true);
  });
});
