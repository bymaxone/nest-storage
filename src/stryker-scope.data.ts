/**
 * @fileoverview What `stryker-scope.spec.ts` reads about this library: the shipped files left out of
 * mutation testing and why, and the size of the source closure.
 *
 * @layer tests
 */
import type { Exclusion } from './stryker-scope.types'

/** Every shipped source file that `mutate` leaves out. */
export const EXCLUSIONS: readonly Exclusion[] = [
  {
    kind: 'barrel',
    reason:
      'Re-exports only: there is no statement to mutate, and a barrel that gains logic fails the spec.',
    files: [
      'src/server/index.ts',
      'src/server/interfaces/index.ts',
      'src/observability/index.ts',
      'src/shared/index.ts'
    ]
  },
  {
    kind: 'types',
    reason:
      'Types only: it compiles to nothing, and a runtime declaration added to it fails the spec.',
    files: ['src/server/interfaces/*.interface.ts', 'src/shared/types/*.ts']
  },
  {
    kind: 'const-table',
    reason:
      'Exported `as const` literals only: Stryker generates 0 mutants for them, and ' +
      '`src/shared/constants/constant-tables.spec.ts` and ' +
      '`src/server/constants/timer.constants.spec.ts` check the values.',
    files: [
      'src/server/constants/timer.constants.ts',
      'src/shared/constants/default-ttls.constants.ts',
      'src/shared/constants/error-codes.constants.ts'
    ]
  },
  {
    kind: 'constants',
    reason:
      'Constant data with imports, booleans or arrays, which `const-table` rejects, and no logic: ' +
      '`src/shared/constants/constant-tables.spec.ts` and ' +
      '`src/server/constants/default-options.constants.spec.ts` check the values.',
    files: [
      'src/server/constants/default-options.constants.ts',
      'src/shared/constants/mime-types.constants.ts'
    ]
  }
]

/** The package entries, files the closure must hold, and the exact number of files in it. */
export const EXPECTED = {
  entries: 3,
  includes: ['src/server/index.ts', 'src/observability/index.ts', 'src/shared/index.ts'],
  shipped: 98
}

/** The build copies no non-TypeScript file. */
export const SHIPPED_DATA: readonly { readonly path: string; readonly tsupNeedle: string }[] = []

/** No exclusion is judged by an end-to-end suite. */
export const E2E_OWNED: { readonly suites: readonly string[]; readonly subpath: string } | null =
  null
