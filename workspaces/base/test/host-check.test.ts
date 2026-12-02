import { describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { developerWarnings, Output, packageGuard } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { GraphqlQuery, GraphqlResolver } from '@leyyo/graphql';

@GraphqlResolver()
class ParcelResolver {
  @GraphqlQuery()
  @Output('string')
  parcel(): string {
    return 'parcel';
  }
}

/** The `leyyo.graphql.host.missing` warnings of a start of `classes`, with `loaded` as loaded packages. */
async function hostWarnings(
  classes: Parameters<typeof testTool.lifecycle>[0],
  loaded: readonly string[] = [],
): Promise<Parameters<typeof developerWarnings.warn>[]> {
  const real = packageGuard.has.bind(packageGuard);
  vi.spyOn(packageGuard, 'has').mockImplementation((name) => loaded.includes(name) || real(name));
  const spy = vi.spyOn(developerWarnings, 'warn');
  try {
    const lifecycle = testTool.lifecycle(classes);
    await lifecycle.start();
    await lifecycle.stop();
    return spy.mock.calls.filter((c) => c[0] === 'leyyo.graphql.host.missing');
  } finally {
    vi.restoreAllMocks();
    developerWarnings.$testReset();
  }
}

describe('host check', () => {
  test('[graphql-t239] resolvers without @leyyo/graphql-http or @leyyo/graphql-ws are warned of at start, naming the import; none with a host loaded or without resolvers', async () => {
    const [call] = await hostWarnings([ParcelResolver]);
    assert.ok(call !== undefined);
    assert.match(call[1], /ParcelResolver/);
    assert.match(String(call[2]?.['fix']), /import '@leyyo\/graphql-http'/);
    assert.equal((await hostWarnings([ParcelResolver], ['@leyyo/graphql-http'])).length, 0);
    assert.equal((await hostWarnings([ParcelResolver], ['@leyyo/graphql-ws'])).length, 0);
    assert.equal((await hostWarnings([])).length, 0);
  });
});
