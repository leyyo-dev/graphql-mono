import { listFormats } from '@leyyo/core';

/**
 * The scalars of the schema read back into the types of leyyo/core, for code made from an SDL
 * (leyyo/cli-mono [24]): the reverse of the schema builder's scalars (`docs/design.md`, "Schema
 * names" 8).
 */
export interface GraphqlScalars {
  /**
   * The type expression of a scalar: a built-in scalar's (`String` → `string`, `Int` →
   * `leyyo.core.Integer`, `DateTime` → `date`, `Long` → `bigint`, `JSON` → `unknown`), or the
   * FQN of the format that names the scalar for itself (`Email` → `leyyo.core.Email`; its
   * JavaScript type comes from the format's `primitive`). `undefined` for a scalar no loaded format
   * names: the caller writes `unknown` with a `TODO`, never `string`.
   */
  typeOf(scalar: string): string | undefined;
}

/** The type expressions of the scalars the schema builder makes itself. */
const BUILT_IN: Readonly<Record<string, string>> = {
  String: 'string',
  Boolean: 'boolean',
  Float: 'number',
  // An Int is a 32-bit integer: a safe integer fits it.
  Int: 'leyyo.core.Integer',
  // An id is a text or an integer (as `EntityId`), which the schema builder writes as `ID` again.
  ID: 'leyyo.core.PlainText | leyyo.core.Integer',
  DateTime: 'date',
  Long: 'bigint',
  JSON: 'unknown',
};

class GraphqlScalarsImpl implements GraphqlScalars {
  typeOf(scalar: string): string | undefined {
    return BUILT_IN[scalar] ?? listFormats().find((f) => f.scalar?.name === scalar)?.fqn;
  }
}

/** The scalars of the schema read back into the types of leyyo/core. */
export const graphqlScalars: GraphqlScalars = new GraphqlScalarsImpl();
