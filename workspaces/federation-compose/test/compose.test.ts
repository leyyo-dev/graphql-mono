import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { composeServices } from '@apollo/composition';
// graphql 16 of this workspace, the one Apollo's composition runs on; the subgraphs are built with
// the graphql 17 of @leyyo/graphql and handed over as SDL text.
import { parse } from 'graphql';
import { Field, Input, Output, setFqn, type HandlerContext } from '@leyyo/core';
import { GraphqlField, GraphqlQuery, GraphqlResolver, graphqlEngine } from '@leyyo/graphql';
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
import { veloFqns } from '@leyyo/test-velo';

// Velo's catalog owns its bikes; the rental fleet prices them by their weight and names their
// last rider, a person of the people subgraph.

class BikeDto {
  @Field('string') id!: string;
  @Field('string') model!: string;
  @GraphqlShareable() @Field('leyyo.core.Integer') weightGrams!: number;
  @GraphqlInaccessible() @Field('string') supplierNote!: string;
}
setFqn(BikeDto, veloFqns.bike);

class BikeKeyDto {
  @Field('string') id!: string;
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
  @Field('string') id!: string;
}
setFqn(RiderDto, 'velo.rental.Person');

class RentalBikeDto {
  @Field('string') id!: string;
  @GraphqlExternal() @Field('leyyo.core.Integer') weightGrams!: number;
  @Field('velo.rental.Person | undefined') lastRider?: RiderDto;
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
  dayRate(_input: unknown, ctx: HandlerContext): number {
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
  @Field('string') id!: string;
  @Field('string') givenName!: string;
}
setFqn(PersonDto, veloFqns.person);

class PersonKeyDto {
  @Field('string') id!: string;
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

describe('[1.1] composition of Apollo Federation 2', () => {
  test('[1.1.1] the subgraphs of catalog, rental and people compose into one supergraph', () => {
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

  test('[1.1.2] a field two subgraphs resolve without @shareable is refused', () => {
    const result = composeServices([
      subgraph('catalog', CatalogResolver),
      subgraph('copy', CopyResolver),
    ]);
    const codes = (result.errors ?? []).map((e) => e.extensions['code']);
    assert.ok(codes.includes('INVALID_FIELD_SHARING'), codes.join(', '));
  });
});
