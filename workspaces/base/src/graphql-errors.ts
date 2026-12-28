import type { BaseError } from '@leyyo/core';
import {
  asl,
  errorTexts,
  logger,
  MultipleError,
  testResets,
  toErrorResult,
  type ErrorItem,
  type ErrorResponse,
  type HandlerResult,
} from '@leyyo/core';
import { GraphQLError } from 'graphql';
import { FQN } from './leyyo/namespace.ts';

/** An error to answer, as an error filter sees it (`graphqlErrors.addFilter`). */
export interface GraphqlErrorCase {
  /** The error as it is: its class, its params (sensitive ones too), its causes. */
  readonly error: BaseError;
  /** The status of the error (`$status`, else 500). */
  readonly status: number;
  /**
   * The public body of the error (`ErrorResponse` of `@leyyo/core`): in the call's language, hidden
   * behind `leyyo.core.InternalError` for a 5xx unless its class is shown.
   */
  readonly body: ErrorResponse;
  /** The standard GraphQL error; a filter may answer another one built from it. */
  readonly standard: GraphQLError;
}

/**
 * Gives the GraphQL error to answer, or `undefined` to let the next filter answer; the standard
 * error is the last. It runs in the operation's context, synchronously; one that throws is logged
 * and skipped. Keep the error as the `cause` of the one it gives, so the call's ends see it.
 */
export type GraphqlErrorFilter = (errorCase: GraphqlErrorCase) => GraphQLError | undefined;

/** Turns Leyyo errors into GraphQL errors, as every GraphQL transport answers them. */
export interface GraphqlErrors {
  /**
   * A failed result as a GraphQL error: the public error, never a code, with
   * `extensions: { name, status, params }` (and `items`, `correlation`). Its message (and the
   * items' of a multiple error) is in the call's language (`errorTexts.localize`); a 5xx keeps
   * its hidden message. Call it in the operation's context, where the middleware set the language.
   */
  of(result: HandlerResult & { readonly ok: false }): GraphQLError;
  /**
   * A thrown error as a GraphQL error, through `toErrorResult` of leyyo/core: the error of a
   * request a transport refuses before any operation runs (no query, a wrong media type), in the
   * envelope of the operations' errors.
   */
  from(thrown: unknown): GraphQLError;
  /**
   * Adds an error filter for every error the GraphQL transports answer, asked in the order added,
   * as `httpErrorFilters.add(...)` of `@leyyo/http-server` does for HTTP answers.
   */
  addFilter(filter: GraphqlErrorFilter): void;
  /** Forgets the filters. Only for tests. */
  $testReset(): void;
}

const log = logger.named(FQN.of('GraphqlErrors'));

class GraphqlErrorsImpl implements GraphqlErrors {
  private _filters: GraphqlErrorFilter[] = [];

  of(result: HandlerResult & { readonly ok: false }): GraphQLError {
    const standard = this._standard(result);
    for (const filter of this._filters) {
      try {
        const answer = filter({
          error: result.error,
          status: result.status,
          body: result.body,
          standard,
        });
        if (answer !== undefined) {
          return answer;
        }
      } catch (e) {
        // Code of the application: an error filter never hides the error, the next one answers.
        log.error('an error filter failed and is skipped', e, { error: result.body.name });
      }
    }
    return standard;
  }

  addFilter(filter: GraphqlErrorFilter): void {
    this._filters.push(filter);
  }

  $testReset(): void {
    this._filters = [];
  }

  /** The standard GraphQL error of a failed result. */
  private _standard(result: HandlerResult & { readonly ok: false }): GraphQLError {
    const { name, message, params, items, correlation } = result.body;
    // A 5xx is hidden unless its class is shown (`@ErrorDef({ isShown: true })`), as
    // `toErrorResult` hides it: a shown one keeps its message and its items (graphql-9).
    const isHidden =
      result.status >= 500 && (result.error.constructor as typeof BaseError).isShown !== true;
    return new GraphQLError(isHidden ? message : errorTexts.localize(result.error), {
      // Kept for the call's ends and its span; never answered.
      cause: result.error,
      extensions: {
        name,
        status: result.status,
        params,
        ...(items === undefined || isHidden
          ? {}
          : { items: this._localizedItems(result.error, items) }),
        ...(correlation === undefined ? {} : { correlation }),
      },
    });
  }

  from(thrown: unknown): GraphQLError {
    const result = toErrorResult(thrown, asl.correlationId);
    return result.ok ? new GraphQLError('Internal error') : this.of(result);
  }

  /** The items of a multiple error (one level), their messages in the call's language. */
  private _localizedItems(error: BaseError, items: readonly ErrorItem[]): ErrorItem[] {
    const leaves = error instanceof MultipleError ? error.leaves : [];
    return items.map((item, index) => {
      const leaf = leaves[index];
      return leaf === undefined ? item : { ...item, message: errorTexts.localize(leaf) };
    });
  }
}

/** The GraphQL errors of Leyyo errors: `graphqlErrors.of(result)`, `graphqlErrors.from(e)`. */
export const graphqlErrors: GraphqlErrors = new GraphqlErrorsImpl();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.graphql.errors', () => {
  graphqlErrors.$testReset();
});
