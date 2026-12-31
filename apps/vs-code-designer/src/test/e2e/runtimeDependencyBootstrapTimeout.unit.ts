import * as assert from 'assert';
import {
  defaultRuntimeDependencyBootstrapTimeoutMs,
  resolveRuntimeDependencyBootstrapTimeout,
  windowsColdRuntimeDependencyBootstrapTimeoutMs,
} from './runtimeDependencyBootstrapTimeout';

function main(): void {
  assert.strictEqual(resolveRuntimeDependencyBootstrapTimeout({}, 'linux'), defaultRuntimeDependencyBootstrapTimeoutMs);
  assert.strictEqual(resolveRuntimeDependencyBootstrapTimeout({}, 'win32'), defaultRuntimeDependencyBootstrapTimeoutMs);

  const approved = {
    LA_E2E_CLI_RUNTIME_DEPENDENCY_BOOTSTRAP_TIMEOUT_MS: String(windowsColdRuntimeDependencyBootstrapTimeoutMs),
    LA_E2E_CLI_PROFILE_PHASE: 'workspace-artifact-regeneration-bootstrap',
    LA_E2E_CLI_EXPECT_EMPTY_RUNTIME_DEPENDENCIES_ROOT: '1',
    LA_E2E_CLI_EMPTY_RUNTIME_DEPENDENCIES_ROOT_CONFIRMED: '1',
  };
  assert.strictEqual(resolveRuntimeDependencyBootstrapTimeout(approved, 'win32'), windowsColdRuntimeDependencyBootstrapTimeoutMs);
  assert.throws(() => resolveRuntimeDependencyBootstrapTimeout(approved, 'linux'), /Windows-only/);
  assert.throws(
    () => resolveRuntimeDependencyBootstrapTimeout({ ...approved, LA_E2E_CLI_PROFILE_PHASE: 'msn-weather-bootstrap' }, 'win32'),
    /regeneration-only/
  );
  assert.throws(
    () => resolveRuntimeDependencyBootstrapTimeout({ ...approved, LA_E2E_CLI_EXPECT_EMPTY_RUNTIME_DEPENDENCIES_ROOT: '0' }, 'win32'),
    /expected cold/
  );
  assert.throws(
    () =>
      resolveRuntimeDependencyBootstrapTimeout({ ...approved, LA_E2E_CLI_EMPTY_RUNTIME_DEPENDENCIES_ROOT_CONFIRMED: undefined }, 'win32'),
    /confirmed cold/
  );
  assert.throws(
    () => resolveRuntimeDependencyBootstrapTimeout({ ...approved, LA_E2E_CLI_EMPTY_RUNTIME_DEPENDENCIES_ROOT_CONFIRMED: '0' }, 'win32'),
    /confirmed cold/
  );
  assert.throws(
    () => resolveRuntimeDependencyBootstrapTimeout({ ...approved, LA_E2E_CLI_RUNTIME_DEPENDENCY_BOOTSTRAP_TIMEOUT_MS: '1200000' }, 'win32'),
    /approved cold Windows budget/
  );
  console.log('[runtimeDependencyBootstrapTimeout.unit] all tests passed');
}

main();
