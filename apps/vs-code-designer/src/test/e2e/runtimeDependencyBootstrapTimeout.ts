import * as assert from 'assert';

export const defaultRuntimeDependencyBootstrapTimeoutMs = 600_000;
export const windowsColdRuntimeDependencyBootstrapTimeoutMs = 900_000;

export function resolveRuntimeDependencyBootstrapTimeout(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): number {
  const raw = env.LA_E2E_CLI_RUNTIME_DEPENDENCY_BOOTSTRAP_TIMEOUT_MS;
  if (!raw) {
    return defaultRuntimeDependencyBootstrapTimeoutMs;
  }

  assert.strictEqual(platform, 'win32', 'Runtime dependency bootstrap timeout override is Windows-only');
  assert.strictEqual(
    env.LA_E2E_CLI_PROFILE_PHASE,
    'workspace-artifact-regeneration-bootstrap',
    'Runtime dependency bootstrap timeout override is regeneration-only'
  );
  assert.strictEqual(
    env.LA_E2E_CLI_EXPECT_EMPTY_RUNTIME_DEPENDENCIES_ROOT,
    '1',
    'Runtime dependency bootstrap timeout override requires an expected cold dependency root'
  );
  assert.strictEqual(
    env.LA_E2E_CLI_EMPTY_RUNTIME_DEPENDENCIES_ROOT_CONFIRMED,
    '1',
    'Runtime dependency bootstrap timeout override requires a confirmed cold dependency root'
  );
  const timeoutMs = Number(raw);
  assert.strictEqual(
    timeoutMs,
    windowsColdRuntimeDependencyBootstrapTimeoutMs,
    'Runtime dependency bootstrap timeout override must use the approved cold Windows budget'
  );
  return timeoutMs;
}
