import { afterEach, beforeEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { catalog, config, Field, lazyRecords, NoInput, Output, setFqn } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { GraphqlQuery, GraphqlResolver } from '@leyyo/graphql';
import { graphqlFederation } from '@leyyo/graphql-federation';

beforeEach(() => {
  config.load({ sources: [testTool.source({})] });
});

afterEach(() => {
  config.$testReset();
  catalog.$testReset();
});

class ReportInputDto {
  @Field('string')
  readonly name: string = '';
}
setFqn(ReportInputDto, 'federation_lazy_test.ReportInputDto');

@GraphqlResolver()
class PingResolver {
  @GraphqlQuery('ping')
  @NoInput()
  @Output('string')
  ping(): string {
    return 'pong';
  }
}

describe('the SDL of a subgraph with lazy resolvers', () => {
  test('[graphql-t251] sdl() takes the root fields of the @Lazy() resolvers from their records, without loading them; a given list takes none', () => {
    let loads = 0;
    const data = {
      options: {},
      methods: [
        { member: 'build', decorator: 'GraphqlQuery', args: ['lazyReport'] },
        { member: 'build', decorator: 'Input', args: ['federation_lazy_test.ReportInputDto'] },
        { member: 'build', decorator: 'Output', args: ['string'] },
      ],
    };
    lazyRecords.register({
      fqn: 'federation_lazy_test.ReportResolver',
      kind: 'resolver',
      file: 'src/report.resolver.ts',
      data,
      hash: lazyRecords.hashOf('resolver', data),
      load: () => {
        loads++;
        return Promise.resolve();
      },
    });
    const sdl = graphqlFederation.sdl();
    assert.match(sdl, /\bping: String\b/);
    assert.match(sdl, /\blazyReport\(/);
    assert.match(sdl, /extend schema/);
    assert.equal(loads, 0);
    const given = graphqlFederation.sdl([PingResolver]);
    assert.match(given, /\bping: String\b/);
    assert.doesNotMatch(given, /lazyReport/);
  });
});
