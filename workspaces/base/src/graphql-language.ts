import { callLanguage, errorTexts, HIDDEN_ERROR_NAMES } from '@leyyo/core';
import type { GraphqlPayload } from './graphql-engine.ts';

/** The language of a call as an answer needs it, read in the operation's context. */
export interface GraphqlCallLanguage {
  /** The language the call set (`callLanguage.given`); `undefined` when it set none. */
  readonly given: string | undefined;
  /** The locale its texts are written in (`callLanguage.locale`): the default when none set. */
  readonly locale: string;
}

/**
 * The language of a GraphQL answer, by the rule every Leyyo transport follows for
 * `Content-Language`: it names the locale of the texts an answer carries and is given only when
 * there are such texts.
 */
export interface GraphqlLanguage {
  /** The language of the running call; read it in the operation's context (`asl.bind`). */
  read(): GraphqlCallLanguage;
  /**
   * The locale a payload names (`call.locale`), or `undefined`: an error whose message the error
   * texts wrote (the process has error texts, `errorTexts.use`, and the error is a public Leyyo
   * error: `extensions.name`, not a hidden one of `HIDDEN_ERROR_NAMES`), or data of a call that set a
   * language of its own (`call.given`). GraphQL's own errors (syntax, validation) are English and
   * name none.
   */
  of(payload: GraphqlPayload, call: GraphqlCallLanguage): string | undefined;
}

class GraphqlLanguageImpl implements GraphqlLanguage {
  read(): GraphqlCallLanguage {
    return { given: callLanguage.given, locale: callLanguage.locale };
  }

  of(payload: GraphqlPayload, call: GraphqlCallLanguage): string | undefined {
    const hasData = ('data' in payload && payload.data !== null) || 'incremental' in payload;
    if (hasData && call.given !== undefined) {
      return call.locale;
    }
    return errorTexts.source !== undefined && this._hasLocalizedError(payload)
      ? call.locale
      : undefined;
  }

  /** Whether a payload has a public Leyyo error, top-level or in an incremental part. */
  private _hasLocalizedError(payload: GraphqlPayload): boolean {
    const errors = [
      ...('errors' in payload ? (payload.errors ?? []) : []),
      ...('incremental' in payload
        ? (payload.incremental ?? []).flatMap((i) => i.errors ?? [])
        : []),
      ...('completed' in payload ? (payload.completed ?? []).flatMap((c) => c.errors ?? []) : []),
    ];
    return errors.some((e) => {
      const { name } = e.extensions;
      return typeof name === 'string' && !HIDDEN_ERROR_NAMES.has(name);
    });
  }
}

/** The language of GraphQL answers: `graphqlLanguage.of(payload, call)`. */
export const graphqlLanguage: GraphqlLanguage = new GraphqlLanguageImpl();
