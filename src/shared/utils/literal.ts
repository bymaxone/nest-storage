/**
 * @fileoverview Gives a literal value its readonly literal type without `as const`. Stryker does not
 * look inside an `as` expression, so a value written under one gets no mutants.
 * @layer shared/utils
 * @see https://www.typescriptlang.org/docs/handbook/release-notes/typescript-5-0.html#const-type-parameters
 */

/** Returns `value` itself, inferred the way `as const` would infer it. */
export const literal = <const T>(value: T): T => value
