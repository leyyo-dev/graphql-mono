import { DeveloperError, fieldsOf, type AnyClass, type HandlerPlan } from '@leyyo/core';

/**
 * Names that code reading any object asks for without meaning a field: awaiting it (`then`),
 * `JSON.stringify` (`toJSON`), `util.inspect`, test matchers and React-like checks. They never
 * name a missing field.
 */
const PROBES: ReadonlySet<string> = new Set([
  'then',
  'toJSON',
  'inspect',
  'asymmetricMatch',
  '$$typeof',
  'nodeType',
]);

/**
 * The parent of a field resolver as `graphqlEngine.parentOf` and `parentsOf` give it: what the
 * parent's resolver sent through its `@Output` DTO, so a field the DTO does not declare is not
 * there. Reading such a field is a mistake that would otherwise surface far away (a batch whose
 * results are all `undefined`, one "got undefined" per parent); the view names it where it is
 * read.
 * @internal
 */
export interface ParentView {
  /**
   * `parent` as its field resolver reads it: a view that throws the developer error
   * `leyyo.graphql.parent-field-unknown` when a field the parent's DTO does not declare is read;
   * the value itself when it is no object or the parent has no DTO.
   */
  of(cls: AnyClass | undefined, plan: HandlerPlan, parent: unknown): unknown;
}

class ParentViewImpl implements ParentView {
  private readonly _fields = new WeakMap<AnyClass, ReadonlySet<string>>();

  of(cls: AnyClass | undefined, plan: HandlerPlan, parent: unknown): unknown {
    if (cls === undefined || typeof parent !== 'object' || parent === null) {
      return parent;
    }
    const declared = this._declaredOf(cls);
    if (declared.size === 0) {
      return parent;
    }
    return new Proxy(parent, {
      get: (target, key, receiver) => {
        if (typeof key === 'string' && !(key in target) && !declared.has(key) && !PROBES.has(key)) {
          throw this._unknown(cls, key, plan, declared);
        }
        return Reflect.get(target, key, receiver) as unknown;
      },
    });
  }

  /** The fields a DTO declares, read once per class. */
  private _declaredOf(cls: AnyClass): ReadonlySet<string> {
    let declared = this._fields.get(cls);
    if (declared === undefined) {
      declared = new Set(fieldsOf(cls).map((f) => f.name));
      this._fields.set(cls, declared);
    }
    return declared;
  }

  private _unknown(
    cls: AnyClass,
    field: string,
    plan: HandlerPlan,
    declared: ReadonlySet<string>,
  ): DeveloperError {
    const target = `${plan.host.name}.${plan.member}`;
    return new DeveloperError(
      'leyyo.graphql.parent-field-unknown',
      `${target} reads ${field} of its parent, but ${cls.name} does not declare it`,
      {
        target,
        parent: cls.name,
        field,
        fields: [...declared],
        hint: `The parent of a field resolver is what the parent's resolver sent through its @Output DTO; a field ${cls.name} does not declare is dropped there, so it is never on the parent.`,
        fix: `Declare the field on ${cls.name}: @Field('...') ${field}!: ...; it then shows in the schema too. Or read another field of the parent.`,
      },
    );
  }
}

/**
 * The parent views of the process.
 * @internal
 */
export const parentView: ParentView = new ParentViewImpl();
