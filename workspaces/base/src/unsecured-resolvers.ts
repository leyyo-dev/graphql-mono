import {
  type AnyClass,
  config,
  deployment,
  DeveloperError,
  developerTodos,
  developerWarnings,
  type Environment,
  type PlannedMiddleware,
  registry,
  settings,
  suppressions,
  WarningSettings,
} from '@leyyo/core';
import { GraphqlConfig } from './config/graphql.config.ts';
import { classOrigin } from './class-origin.ts';

/** A resolver method as `unsecuredResolvers.check` looks at it. */
interface CheckedResolver {
  /** The `@GraphqlResolver` class (or the host of an extension's resolver). */
  readonly cls: AnyClass;
  readonly member: string;
  /** The field it resolves, with its type: `Query.orders`, `Order.customer`. */
  readonly field: string;
  /** The middleware that runs for it: the app's of the `graphql` context, then its own. */
  readonly middleware: readonly Pick<PlannedMiddleware, 'def'>[];
}

/** The environments where a resolver without security is closed; elsewhere it is a warning. */
const CLOSING_ENVIRONMENTS: readonly Environment[] = ['production', 'staging'];

/**
 * The check of a resolver without security, run once when a runtime is created (common-1363), as
 * `@leyyo/server` checks its routes: a resolver none of whose middleware (the app's of the
 * `graphql` context, its class's, its method's) carries the `security` tag, and that has no
 * decorator tagged `opens-security` (`@Public` of `@leyyo/security`) on its method or its class,
 * is a `DeveloperWarning` (`leyyo.graphql.resolver.unsecured`), also written to `.TODO.md` on a
 * developer machine. In production and staging it is closed too: its field answers a developer
 * error. The resolvers of Leyyo's own classes (`classOrigin`) are not checked.
 * `@Suppress(key, reason)` on the class or the method, or `suppress` of `WarningSettings`,
 * silences the warning and keeps the resolver open.
 */
interface UnsecuredResolvers {
  /**
   * Checks a resolver and warns when it has no security.
   * @returns The developer error to close it with; `undefined` when it runs (it has security, is
   * `@Public`, is Leyyo's own, the warning is silenced, or `shouldClose` is off).
   */
  check(resolver: CheckedResolver): DeveloperError | undefined;
  /**
   * Whether a resolver without security is closed: in production and staging
   * (`deployment.environment` of leyyo/core, `production` until `DEPLOY_ENV` or `NODE_ENV` states
   * it) unless `GRAPHQL_SHOULD_CLOSE_UNSECURED_HANDLERS=false`; in a stated development or test
   * environment and before the config is loaded, it is a warning only.
   */
  readonly shouldClose: boolean;
}

class UnsecuredResolversImpl implements UnsecuredResolvers {
  check(resolver: CheckedResolver): DeveloperError | undefined {
    const { cls, member, field } = resolver;
    if (resolver.middleware.some((m) => m.def.tags.includes('security'))) {
      return undefined;
    }
    const opens = registry.decoratorsOf(cls, { tags: ['opens-security'] });
    if (opens.some((e) => e.member === undefined || e.member === member)) {
      return undefined;
    }
    if (classOrigin.isOfLeyyo(cls)) {
      return undefined;
    }
    const where = `${cls.name}.${member}`;
    const key = 'leyyo.graphql.resolver.unsecured';
    const message = `The resolver ${where} of ${field} has neither security nor @Public`;
    const params = {
      field,
      target: where,
      hint: 'Every resolver says who may call it: a security middleware (@Authenticate, a permission rule, an app-wide one of the graphql context) or @Public for a field open to everyone. In production and staging, and while DEPLOY_ENV (or NODE_ENV) states no environment, a resolver that says nothing is closed (its field answers a developer error, 500) unless GRAPHQL_SHOULD_CLOSE_UNSECURED_HANDLERS=false.',
      fix: `Put a security decorator of @leyyo/security on ${where} or its class (or add one for the app), or @Public() when the field is open on purpose.`,
    };
    const target = { cls, member };
    developerWarnings.warn('leyyo.graphql.resolver.unsecured', message, params, target);
    if (
      suppressions.reasonOf(key, target) !== undefined ||
      (settings.isLoaded && Object.hasOwn(settings.get(WarningSettings).suppress, key))
    ) {
      return undefined;
    }
    const error = new DeveloperError('leyyo.graphql.unsecured-resolver', message, params);
    developerTodos.write(error);
    return this.shouldClose ? error : undefined;
  }

  get shouldClose(): boolean {
    return (
      config.isLoaded &&
      CLOSING_ENVIRONMENTS.includes(deployment.environment) &&
      config.get(GraphqlConfig).shouldCloseUnsecuredHandlers
    );
  }
}

/** The check of resolvers without security, when a runtime is created. */
export const unsecuredResolvers: UnsecuredResolvers = new UnsecuredResolversImpl();
