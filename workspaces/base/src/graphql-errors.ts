import type { BaseError } from '@leyyo/core';
import {
  asl,
  errorTexts,
  MultipleError,
  toErrorResult,
  type ErrorItem,
  type HandlerResult,
} from '@leyyo/core';
import { GraphQLError } from 'graphql';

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
}

class GraphqlErrorsImpl implements GraphqlErrors {
  of(result: HandlerResult & { readonly ok: false }): GraphQLError {
    const { name, message, params, items, correlation } = result.body;
    const isHidden = result.status >= 500;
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
