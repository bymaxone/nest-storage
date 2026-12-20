import type { Config } from 'jest'
import base from './jest.config.ts'

/**
 * End-to-end test configuration. Targets specs under `test/e2e` that exercise
 * the library against a real MinIO instance (Testcontainers). The package name
 * is mapped to the source entry points so fixtures consume the public API
 * exactly as a downstream app would. Worker count stays capped at 50% (from the
 * base config) so only one container is exercised at a time. A run that selects no
 * test fails.
 */
const config: Config = {
  ...base,
  rootDir: '.',
  // Rooted at the repository; specs are scoped to `test/e2e` via `testMatch`.
  roots: ['<rootDir>'],
  testMatch: ['<rootDir>/test/e2e/**/*.e2e-spec.ts'],
  modulePathIgnorePatterns: ['<rootDir>/dist/', '<rootDir>/.stryker-tmp/'],
  collectCoverageFrom: undefined,
  coverageThreshold: undefined,
  testTimeout: 60_000,
  moduleNameMapper: {
    '^@bymax-one/nest-storage/shared$': '<rootDir>/src/shared/index.ts',
    '^@bymax-one/nest-storage/uploads$': '<rootDir>/src/uploads/index.ts',
    '^@bymax-one/nest-storage/admin$': '<rootDir>/src/admin/index.ts',
    '^@bymax-one/nest-storage$': '<rootDir>/src/server/index.ts'
  }
}

export default config
