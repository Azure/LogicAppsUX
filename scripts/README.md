# Scripts Testing

This directory contains utility scripts for the LogicAppsUX project and their corresponding tests.

## PR AI validation

Run the workflow regression suite without installing project dependencies:

```bash
node --test scripts/pr-ai-validation.test.mjs
```

The suite executes the workflow's inline JavaScript with fake GitHub APIs and its
verdict parser with Python 3. It does not call GitHub or run the model. Normal PR
CI runs these tests from the proposed changes; `pull_request_target` runs the
trusted target-branch workflow, so that check alone does not test workflow edits.

### External contributor approval

Repository writers and admins are eligible automatically. For other PR authors:

1. Read the pending validation notice and review the current changes, title,
   description and labels.
2. Apply `external-approved`.
3. Submit an **Approve** review on the current head commit. Include the exact
   `AI-Validation-Snapshot: <digest>` line from the pending notice in the review
   body.
4. Select **Re-run all jobs** in the latest PR AI Validation run for the current
   head commit.

A label alone is insufficient. The latest decisive review from a current
repository writer or admin other than the author must approve that snapshot.
Comments do not supersede approval; changes requested or a dismissed review do.

The snapshot binds the PR number, base/head commits, title, description, relevant
labels, source branch name and author. Editing metadata can invalidate approval
even without a new commit. If those inputs change, select **Re-run all jobs** on
the latest run for the current head to obtain an updated notice, review the new
snapshot and approve it again. **Re-run failed jobs** can retain a successful
analyzer's old snapshot when only the publisher failed; retrying that publisher
cannot refresh the snapshot. The approval label and this workflow's result
labels are excluded from both the model input and snapshot so publishing a result
does not invalidate itself.

### Reruns and failure handling

Manual dispatch requires the repository's default workflow branch, an explicit
PR number and full current head SHA, and a dispatcher with current repository
write or admin access. It does not bypass the PR-author approval policy.
Automatic validation also supports PRs targeting other repository branches.
Neither path checks out the PR head or executes fork code.

Diffs use an immutable base/head comparison. Oversized diffs use partial file
patches from the same comparison, not a fresh mutable PR file listing. GitHub's
first-page file limit and the workflow's line/byte limits mean the model sees
only a sample, not a full code review.

The publisher rechecks the artifact's snapshot, live metadata, permissions and
approval before writing comments or labels. Stale results fail. GitHub does not
provide an atomic snapshot precondition for these writes; a change racing after
the final check can still require another validation run.

A missing, unavailable or invalid CLI verdict fails validation. The legacy
PR-number-only Logic App fallback is no longer used because its result cannot
be tied to the analyzed snapshot. Fix the underlying CLI/API failure and rerun all
jobs on the latest run for the current head; an unavailable validator must not
produce a successful check.

## Test local packages in Portal

`portal-local.js` builds the LogicAppsUX library packages consumed by Portal, packs and extracts them directly into that Portal checkout without accessing a package registry or changing its manifests, and runs the Portal hybrid development build and server.

The helper works with regular Portal checkouts and Portal git worktrees. Pass either the Portal repository/worktree root or its `src\Extension\Client\React` directory:

```powershell
pnpm portal:local --portal-root D:\path\to\portal
```

Use `--no-serve` to build without starting the Portal server, or `--dry-run` to validate paths and print the commands without making changes. `LOGIC_APPS_PORTAL_ROOT` can provide the default Portal path.

The helper discovers the intersection of Portal dependencies and publishable LogicAppsUX libraries, includes their local workspace dependencies, and installs the generated tarballs directly. This ensures Portal resolves the package contents built from the active LogicAppsUX worktree even when the package version matches a published version.

The `tar` command must be available, and only one helper can target a given Portal worktree at a time. After a successful build, the local packages remain installed in that Portal worktree; run the Portal checkout's normal `npm ci` to restore its published dependencies. If installation, verification, or the Portal build fails, the helper restores the original packages automatically.

## Shared Utilities

### version-utils.ts

A shared utility module containing common version management functions used by both `calculate-next-version.ts` and `get-current-version.ts`:

- `getPackageVersion()` - Reads version from package.json
- `getLatestVersionFromTags()` - Gets the latest version tag from git
- `getLatestPatchTag()` - Gets the latest patch tag for a specific major.minor version
- `parseHotfixBranch()` - Parses hotfix branch names to extract version info
- `sortVersionTags()` - Sorts version tags in ascending order
- `outputForGitHub()` - Outputs version information for GitHub Actions

## calculate-next-version.ts

A TypeScript script that calculates the next semantic version based on release type and branch context. This script replaces the complex bash logic previously used in the GitHub Actions workflow.

### Usage

```bash
# Run with tsx
npx tsx calculate-next-version.ts <release_type> <branch_name>

# Examples
npx tsx calculate-next-version.ts minor main
npx tsx calculate-next-version.ts patch hotfix/v5.109
npx tsx calculate-next-version.ts major main
```

### Parameters

- `release_type`: `major` | `minor` | `patch` (default: `minor`)
- `branch_name`: Git branch name (default: `main`)

### Logic

- **Minor releases**: Increment minor version, reset patch to 0
- **Major releases**: Increment major version, reset minor and patch to 0  
- **Patch releases**: 
  - On hotfix branches (`hotfix/v5.109`): Extract target version from branch name
  - On other branches: Use current package.json major.minor
  - Find latest existing patch tag and increment by 1
  - If no existing tags found, start at patch 1

### Output

The script outputs version information to console and sets GitHub Actions outputs:
- `new_version`: The calculated next version (e.g., `5.111.0`)
- `tag_name`: The git tag name (e.g., `v5.111.0`)

## Testing

### Run All Tests

```bash
# Quick way
./scripts/test-version-script.sh

# Manual way
cd scripts && npx vitest run
```

### Test Types

#### Unit Tests (`__test__/calculate-next-version.spec.ts`)

Comprehensive unit tests with mocked dependencies:

- ✅ **Minor releases**: Version increment logic
- ✅ **Major releases**: Version increment logic
- ✅ **Patch releases**: 
  - Non-hotfix branches using package.json version
  - Hotfix branches extracting version from branch name
  - Git tag parsing and sorting
  - Edge cases (no tags, git errors, malformed input)
- ✅ **Version tag sorting**: Semantic version ordering
- ✅ **Hotfix branch parsing**: Various branch name formats
- ✅ **Error handling**: Graceful failure scenarios

#### Integration Tests (`__test__/integration.spec.ts`)

End-to-end tests that actually execute the script:

- ✅ **CLI execution**: Full script execution via `npx tsx`
- ✅ **Output format**: Validates console output and GitHub Actions format
- ✅ **Different scenarios**: Minor, major, patch releases
- ✅ **Default parameters**: Behavior when no args provided

### Test Commands

```bash
# Run all tests
cd scripts && npx vitest run

# Run tests in watch mode  
cd scripts && npx vitest

# Run specific test file
cd scripts && npx vitest run __test__/calculate-next-version.spec.ts

# Run with coverage
cd scripts && npx vitest run --coverage

# Run integration tests only
cd scripts && npx vitest run __test__/integration.spec.ts
```

### Test Coverage

The test suite covers:

- **Happy paths**: All release types with various starting versions
- **Edge cases**: Error conditions, malformed input, missing files
- **Git integration**: Tag parsing, sorting, branch detection
- **GitHub Actions**: Output format validation
- **CLI interface**: Argument parsing, default values

## Files

- `portal-local.js` - Builds and installs local LogicAppsUX packages into a Portal checkout or worktree
- `__test__/portal-local.spec.ts` - Unit tests for the Portal local-package helper
- `calculate-next-version.ts` - Main version calculation script
- `vitest.config.ts` - Vitest configuration for scripts directory
- `test-version-script.sh` - Convenient test runner script
- `__test__/calculate-next-version.spec.ts` - Unit tests with mocks
- `__test__/integration.spec.ts` - Integration tests (actual execution)
- `README.md` - This documentation

## GitHub Actions Integration

The script is used in `.github/workflows/version-release.yml`:

```yaml
- name: 'Calculate Next Version'
  id: version
  run: |
    npx tsx scripts/calculate-next-version.ts "${{ github.event.inputs.release_type || 'minor' }}" "${{ github.ref_name }}"
```

This replaces a previous 74-line bash script with a single line, while maintaining all functionality and adding comprehensive test coverage.