import {
  type Container,
  type DeveloperWarning,
  developerWarnings,
  lazyRecords,
  lifecycleExtensions,
  packageGuard,
} from '@leyyo/core';
import { LAZY_RESOLVER_KIND, resolverClasses } from './resolver.ts';

/** The packages that serve the resolvers: the `/graphql` endpoint and its subscriptions. */
const HOST_PACKAGES: readonly string[] = ['@leyyo/graphql-http', '@leyyo/graphql-ws'];

/**
 * The start check of an application that has `@GraphqlResolver` classes but loads no GraphQL host
 * (graphql-235): nothing then mounts `/graphql`, and a call answers 404 with no hint. Since a setup
 * class no longer imports `GraphqlHttpHost` (graphql-228), only an import of the package loads it.
 * A warning, not a failure: a library may register resolvers for an application that serves them
 * elsewhere.
 */
interface GraphqlHostCheck {
  /**
   * Warns (`leyyo.graphql.host.missing`, once per process) when `container` sees resolvers and neither
   * `@leyyo/graphql-http` nor `@leyyo/graphql-ws` is loaded.
   * @returns The warning, logged or not; `undefined` when there is nothing to warn of.
   */
  check(container: Container): DeveloperWarning | undefined;
}

class GraphqlHostCheckImpl implements GraphqlHostCheck {
  check(container: Container): DeveloperWarning | undefined {
    // The `@Lazy()` resolvers are known by their records, without their classes.
    const names = [
      ...resolverClasses(container).map((r) => r.name),
      ...lazyRecords.of(LAZY_RESOLVER_KIND).map((r) => r.fqn),
    ];
    if (names.length === 0 || HOST_PACKAGES.some((p) => packageGuard.has(p))) {
      return undefined;
    }
    return developerWarnings.warn(
      'leyyo.graphql.host.missing',
      `The application has @GraphqlResolver classes (${names.join(', ')}) but loads no GraphQL host, so POST /graphql answers 404`,
      {
        resolvers: names,
        package: '@leyyo/graphql-http',
        hint: 'The resolvers are served by GraphqlHttpHost of @leyyo/graphql-http (and subscriptions by GraphqlWsHost of @leyyo/graphql-ws); nothing loads these packages unless the application imports them. A library that only registers resolvers for an application that serves them elsewhere can ignore this.',
        fix: "Add import '@leyyo/graphql-http'; to src/main.ts (or run leyyo add @leyyo/graphql-http), and import '@leyyo/graphql-ws'; for subscriptions.",
      },
    );
  }
}

const graphqlHostCheck: GraphqlHostCheck = new GraphqlHostCheckImpl();

// After the bootstrap hooks, when the container of the application is known, before it gets
// ready: the hosts mount at ready, so a missing one is told at the same start.
lifecycleExtensions.add({
  name: 'leyyo.graphql.host-check',
  attach: (container) => {
    graphqlHostCheck.check(container);
    return () => undefined;
  },
});
