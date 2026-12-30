# Staged AzureTools v2 pipeline migration

This folder contains staged Azure DevOps entry points for migrating the Logic Apps VS Code build and release definitions from the legacy `.azure-pipelines` files to the published AzureTools v2 templates. The staged entries follow the documented `azext-pt/v1` contract used by the Resource Groups and Docker migration examples (Resource Groups #1447, Docker #334/#364/#365): select `azext-pt/v1`, satisfy the native package-script contract, and avoid unpublished template revisions or custom wrapper hooks.

## Current status

- `.config/1esmain.yml` is the canonical entry candidate for the registered build definition. It extends `azdo-pipelines/1es-mb-main.yml@azExtTemplates` at `azext-pt/v1`, sets `packageManager: pnpm`, passes `feedBaseUrl`, and relies on the required root scripts `lint`, `build`, `package`, and `test`.
- `.config/release.yml` is the entry candidate for the registered release definition. It extends `azdo-pipelines/1es-mb-release-extension.yml@azExtTemplates` at `azext-pt/v1` with only documented parameters. It is intentionally constrained to `dryRun: true` until an owner-approved protected release gate replaces or verifies the current environment-approval gap in the published template.
- `.config/vscode-e2e-cli.1es.yml` is the self-contained E2E entry used by the registered E2E definition. It directly extends `azure-pipelines/MicroBuild.1ES.Unofficial.yml@1esPipelines`, keeps no-output policy/check jobs as `templateContext.type: validationJob`, and runs artifact-producing build/suite lanes as ordinary 1ES jobs so their outputs go through normal artifact-publication policy. The selected ADO branch resolves `Build.SourceVersion` once, builds the test-only `vscode-e2e-build` artifact in the same run, then runs all 23 registered platform-compatible lanes against that admitted payload: 11 Linux lanes and 12 Windows lanes. Suite jobs do not depend on each other.

Native `pnpm run build` is not a clean type-check signal yet. A pnpm 11 native build produced the extension bundles and refreshed the compiled CLI E2E output, but the existing `tsup` `onSuccess` hook swallowed a TypeScript failure: `tsc` exited 2 with 32 errors in unchanged source/test files outside this migration diff (`validateNodeJsIsLatest.ts`, `registerCommands.ts`, `workspaceWebviewCommandHandler.ts`, `switchToDotnetProject.ts`, `azureClients.ts`, `requestUtils.ts`, `src/test/ui/designerHelpers.ts`, `run-e2e.ts`, and `runHelpers.ts`). Some errors are source/API-shape issues and some reflect the current pnpm 11 dependency layout (for example duplicate `@azure/core-client` service-client types). Treat this as a pre-cutover baseline blocker: the staged migration may produce bundles, but it must not be described as clean product type-check readiness until the swallowed `tsc` failures are fixed or the build hook is made fail-fast in a separate change.

For the branch-only producer trial, the current canonical `.config/1esmain.yml` content is copied into `.azure-pipelines/1esmain.yml` because the registered build definition still points at the registered legacy path. During that trial, the canonical `.config/1esmain.yml` remains unchanged; the temporary `.azure-pipelines/1esmain.yml` sets `NODE_OPTIONS=--max-old-space-size=6144` for subsequent native Root Node phases. Queue the trial with `isOfficialBuild=true` and `signType=none`; this uses the required official 1ES wrapper while keeping the validation unsigned and non-release. After the working producer YAML is validated, first copy any validated candidate changes from the temporary `.azure-pipelines/1esmain.yml` back into `.config/1esmain.yml`, then restore `.azure-pipelines/1esmain.yml` exactly from the current upstream `origin/main` version in a normal follow-up commit. The staged `.config` release and E2E validation entries do not register definitions or change the legacy release definition by themselves.

## Published wrapper contract

The published main wrapper runs a single native Root job by default:

1. checkout selected source;
2. setup Node from `.nvmrc`;
3. install the pinned package manager with `pnpm ci`;
4. run `pnpm run lint`, `pnpm run build`, `pnpm run package`, native signing/staging, then `pnpm run test`.

LogicAppsUX adapts to that contract in repo code:

- `.nvmrc` pins Node `22.13.0`, matching the minimum required by `pnpm@11.3.0`.
- `package.json` pins `packageManager: pnpm@11.3.0`, moves pnpm settings/overrides to `pnpm-workspace.yaml`, and exposes root `lint`, `build`, `package`, and `test` scripts.
- The tracked root `.npmrc` is intentionally absent. The published AzureTools setup template only writes the authenticated CFS `.npmrc` from `feedBaseUrl` when no checked-in `.npmrc` exists; that generated runtime `.npmrc` may exist during native lint/build/package/test, but is ignored so credentials are never tracked.
- Those root scripts preserve ordinary local behavior by default. When `LA_VSCODE_ADO_PIPELINE=true`, they run the VS Code extension build/package/test path required by the native wrapper.
- `.config/1esmain.yml` uses `additionalSetupSteps` only for supported build metadata preparation: it sets `NPM_CONFIG_USERCONFIG` to the absolute authenticated npmrc path for later native npm work in `apps/vs-code-designer/dist`, sets `LA_VSCODE_ADO_PIPELINE=true`, and writes the `AI_KEY` placeholder into the selected checkout before native build runs. It does not switch branches/tags mid-run.

The queued ADO branch or tag selects the source for the staged build/release candidates. The separate `.config/vscode-e2e-cli.1es.yml` validation pipeline uses the ADO Run Pipeline Branch selector to choose the source for its same-run test-only payload.

## E2E branch-driven validation contract

The VS Code E2E harness remains independent from ExTester webview DOM coverage and from the production VSIX producer. The validation pipeline is self-contained:

- ADO's Branch selector chooses the commit; `resolve_consumer_context` pins `Build.SourceVersion` once for all downstream jobs.
- `build_current_run_e2e_artifact` checks out that pinned SHA and compiles the extension and `@vscode/test-cli` tests through `pnpm --dir apps/vs-code-designer run test:e2e-cli:build` before publishing a test-only pipeline artifact named `vscode-e2e-build`.
- Marketplace extension dependencies are prepared once per selected OS by `apps/vs-code-designer/scripts/prepare-e2e-extension-dependencies.js`. The dedicated producer reads `apps/vs-code-designer/src/package.json`, uses the exact resolved VS Code build through `@vscode/test-electron`'s supported `bin/code` / `bin/code.cmd` installer, preserves the pinned C# Dev Kit prerequisite, and does not compile or run the ExTester launcher or download ChromeDriver.
- Each prepared dependency archive contains a semantic content manifest. The outer artifact manifest binds its SHA-256 together with the source SHA, OS, architecture, resolved VS Code version, and archive hash. Consumers verify that binding, validate every restored extension's identity, dependency closure, platform, and content, then rebuild `extensions.json` with consumer-local paths. The shared runner repeats semantic verification for the restored seed and every suite-local copy; only the relocatable registry may differ, and it is rebuilt before VS Code launches.

The semantic manifest uses a platform-bound file-mode policy: POSIX archives
retain full `0777` permission integrity, while Windows omits POSIX mode bits
that tar cannot round-trip reliably. Every regular file still binds its relative
path, size and byte SHA-256, and symbolic links remain invalid. Sorted file
records are retained for bounded relative-path diagnostics when verification
fails.
- The artifact root contains `extension-build.tar.gz`, `vscode-e2e-build-manifest.json`, and `extension-build.tar.gz.sha256`; it is not the shipping `Build Root` artifact and is not signed or released.
- Each suite job depends only on the shared context and build jobs, downloads the current run's `vscode-e2e-build` artifact, then verifies logical manifest artifact name `vscode-e2e-build`, archive hash, source SHA, current run ID, current definition ID, repository identity, and checkout ref before extracting or executing restored code. The configured Node 22 runtime is provisioned before the verifier runs.

The independent canonical jobs now keep the same scenario/assertion/variant inventory on both OS cohorts:

| OS | Suite jobs |
| --- | --- |
| Linux | `unitTests`, `createWorkspaceBehavior`, `createWorkspaceCoreMatrix`, `createWorkspacePreviewMatrix`, `createWorkspaceCodeful`, `msnWeatherLifecycle`, `httpTimeoutLifecycle`, `statelessVariablesLifecycle`, `runAfterPersistenceLifecycle`, `workspaceArtifactRegeneration`, `workspaceMultiRoot` |
| Windows | `unitTests`, `createWorkspaceBehavior`, `createWorkspaceCoreMatrix`, `createWorkspacePreviewMatrix`, `createWorkspaceCodeful`, `createWorkspaceBehaviorSmoke`, `msnWeatherLifecycle`, `httpTimeoutLifecycle`, `statelessVariablesLifecycle`, `runAfterPersistenceLifecycle`, `workspaceArtifactRegeneration`, `workspaceMultiRoot` |

The Windows-only `createWorkspaceBehaviorSmoke` lane is part of the `windows` alias and protected full-rollup gate because the registry declares it Windows-compatible. `unitTests` runs the extension activation and command smoke tests after its OS-specific focused lifecycle gate: Linux runs `test:e2e-lifecycle-focused`, while Windows runs that gate plus `test:e2e-lifecycle-windows`. The heavy complete CLI unit chain remains in the single shared build job instead of being repeated by both consumers. Every suite has its own visible agent job and tool/dependency preparation, while the extension/test artifact is built only once. Jobs invoke the registered suite's single-suite selector, not the `--suites` batch controller. A suite failure does not prevent another suite job from running. Internal lifecycle prerequisites, including bootstrap, workspace creation, authoring, reopen, workflow execution, evidence finalization, and cleanup, remain inside their owning suite and outer containment owner.

The pipeline resolves the stable VS Code build once per run and passes it into every suite job. Linux profiles must stay short and isolated to respect VS Code's Unix socket path limit; the deeply nested batch profile layout is not reused. WIF/AzureCLI credential setup is limited to the Azure-required MSN Weather, HTTP timeout, Stateless variables, Run After persistence, and MultiRoot debug jobs. They use `requiresAzureAccessToken: true`, the fixed `LogicAppsVSCode-E2E-SignIn` service connection, the approved `LogicAppsVSCode-E2E-Fixtures` resource group and configured location. The AzureCLI task derives and validates tenant/subscription identity from that authenticated service connection and supplies the scoped WIF token and fixture context; missing identity or token evidence fails instead of falling back to ambient credentials. MultiRoot drives affirmative connector context setup through the shared UI policy and reads the existing group; it does not create Azure resources. Non-Azure smoke and regeneration jobs do not receive live Azure credential variables.

Each suite publishes its own JUnit results and one consolidated sanitized diagnostics pipeline artifact named `vscode-e2e-cli-diagnostics-<os-suite>-attempt-<System.JobAttempt>`. The outer name remains attempt-qualified because the protected rollup uses it as immutable producer identity. The artifact contains `results/`, `log/`, compact ordered-evidence folders `e/` and `d/`, and `generated-workspaces/` so each independent lane has one artifact per attempt to inspect while the shared `vscode-e2e-build` artifact remains separate. Every registered suite also contains root-level `evidence.html`, `VS_CODE_CLI_EVIDENCE.md`, and `VS_CODE_CLI_EVIDENCE.json`, rendered from one schema-v2 producer manifest after manifest-allowlisted staging and before missing-file or strict terminal acceptance. `evidence.html` embeds verified PNG bytes and can be downloaded and opened offline as one file; this intentionally duplicates image bytes inside the diagnostics artifact for reviewer convenience. If embedding exceeds its 100 MiB ceiling or a second image-integrity read is unavailable, HTML degrades to a standalone summary with an explicit omission reason instead of failing the lane. The Markdown and JSON remain compatibility and machine-readable contracts. The suite runner initializes the ordered plan, the shared screenshot boundary records outcomes, and `stage-vscode-e2e-evidence.js` copies only referenced regular files after containment, extension, size, hash, duplicate, and symlink checks. The renderer does not scan screenshot trees or derive semantic identity from paths. Multi-root dynamic checkpoints use stable ordinals from authoritative root order; basenames are display labels only. HTTP retains `HTTP_TIMEOUT_LIFECYCLE_EVIDENCE.md` and `HTTP_TIMEOUT_LIFECYCLE_EVIDENCE.json` as compatibility projections of its exact 34-step manifest. Missing, failed, and not-reached evidence remains visible in the report, but reports never weaken native result, ordered phase, cleanup, process-closure, or terminal gates. Raw profiles, auth stores, unrestricted workspaces, runtime dependency roots, raw logs, credentials, rich screenshot sidecars, and screenshot target/event details are not uploaded or copied into reports. Diagnostic selected reruns report through `report_diagnostic_selected_rerun`; protected checks for full validation must bind `verify_both_os_full_rollup`, which only exists for non-diagnostic full runs. The full gate provisions Node 22 before validation and requires all 23 registered platform lanes to succeed, nonzero successful per-suite results, strict terminal receipts for every lifecycle family, stable variant coverage, and matching admitted artifact/source/run/repository/VS Code identity. Missing, skipped, failed, empty, mismatched, or diagnostic-only results cannot make the full gate green.

### Suite job retries and canonical diagnostics

Suite diagnostics are immutable per producing **suite job** attempt. The named
`diagnosticsIdentity` step emits `artifactName` and `jobAttempt` outputs and writes
`suite-attempt.json`, binding the physical artifact to logical job/suite, source
SHA, definition, run, and attempt. All four native CLI invocation paths and the
1ES publication output use the same attempt-qualified name; earlier failed
artifacts remain available for debugging. Publication is still `always()` and a
publication failure still fails the producing job.

The protected 23-lane rollup downloads only each dependency's emitted artifact,
not a prefix search, an artifact-list maximum, or its own job attempt. It rejects
missing/malformed outputs before downloads (an empty ADO artifact input would
otherwise download all artifacts). It checks the receipt and report's exact
physical artifact identity alongside the existing native/lifecycle and admitted
payload gates, and still requires each latest dependency result to be
`Succeeded`. Retrying only the protected gate reuses the completed suite attempts,
which can differ across lanes. There is no fallback to a previous attempt.

The new contract applies to runs compiled from this YAML revision. It does not
rewrite an older run's fixed-name artifacts or its already-compiled plan;
preserve that original failed evidence and validate the new contract on a
source-bound run before relying on reruns for acceptance.

This fixes **suite diagnostic** retries, not retries of the shared build or
prepared-dependency producer jobs. Those publications retain fixed names
(`vscode-e2e-build` and `vscode-e2e-prepared-extensions-<os>`), so a
`forceRetryAllJobs=true` stage retry can still collide there. A clean-pass
force-all-jobs native proof needs a coordinated extension: attempt-qualified
physical producer publications and downloads selected from producer outputs,
while preserving the logical admitted build name `vscode-e2e-build` and one exact
shared payload for all 23 lanes. Do not delete original artifacts, suppress
publication errors, or assume undocumented job-selective retry REST parameters.

The separate user-directed [bounded failed-job rerun policy](../docs/testing/vscode-cli-authoring.md#operational-policy-bounded-failed-job-reruns)
allows an initial failure plus at most two additional failed-job reruns in the
same run at the same immutable SHA, only after attempt safety is verified.
Three native failures require stopping retries and investigating a persistent
regression; publication collisions alone are not product regressions.

The E2E Run Pipeline form intentionally exposes only test-selection controls: `diagnosticOnly`, `runLinux`, `runWindows`, `linuxSuites`, and `windowsSuites`. Selection is validated before the artifact build. A normal run requires the full canonical inventory on both OSes, expressed through the `linux`/`windows` aliases or complete explicit lists; partial runs must be diagnostic. Unknown, duplicate, overlapping, or OS-incompatible selections are rejected. Diagnostic selection only schedules the selected independent jobs and cannot satisfy the full gate.

For a diagnostic `workspaceArtifactRegeneration` job, the producing attempt's
`log/regeneration/regeneration-diagnostics.jsonl` contains allowlisted,
invocation-bound product markers, sampled workbench observations, renderer
console classifications, deadline attribution, and explicit coverage or unavailable
statuses. The staging step checks the current source, run, job, attempt and
ordered-evidence invocation independently, recomputes the sanitized projection,
and rejects missing or changed aggregates. Product traces are projected from the
receipt-bound byte prefix, not later appends; raw per-phase files are not uploaded.
Failure screenshots are post-decision evidence staged only through the ordered-evidence manifest.
Renderer observations are sampled and begin after attachment, so they cannot
exclude a transient notification or workspace change between polls. Console
classifications omit raw messages and identify only the renderer window, not a
continuously verified workspace or extension-host process. Failure screenshots
use a post-decision renderer pause and physical-workspace checks, with explicit
unavailable states and no guarantee against external fixture swaps. The optional
Notification Center image is skipped when the center is closed; diagnostics do
not send input to open it. Sanitized VS Code
profile logs remain separate supporting evidence. See the
[CLI diagnostic contract](../apps/vs-code-designer/src/test/e2e/README.md#diagnostic-only-regeneration-observations)
for coverage and privacy limits.

Use diagnostic selection as the first native proof step, not the last. Bind the
run to the full admitted source SHA, inspect native JSON/JUnit, phase and
terminal receipts, cleanup ledgers, ordered-evidence validation and staged
reports, then queue the complete non-diagnostic Linux/Windows aliases against
that SHA or a newer explicitly recorded SHA containing the fix. Overall job
status does not identify whether the failure occurred in build/bootstrap,
native execution, cleanup/finalization, evidence staging or publication.

`runAfterPersistenceLifecycle` joined the canonical aliases and protected gate after
source-bound targeted validation passed Linux and Windows at
`1d89db5c3dfc33468b8144087afa2c274b4a8467` with all 35 ordered checkpoints,
all four phases, terminal completion, and cleanup verified.

`httpTimeoutLifecycle`, `statelessVariablesLifecycle`,
`workspaceArtifactRegeneration`, and `workspaceMultiRoot` have independent
Linux and Windows jobs using the same admitted payload, isolated
dependencies/profiles, secure Linux session and required result staging. Their
bootstrap/create/reopen prerequisites run inside their owning family. HTTP and
Stateless variables receive only the approved WIF-backed Azure fixture context
required by their affirmative connector setup; workspace-only families do not
receive live Azure credentials. All four families now participate in the
platform aliases and protected rollup. A targeted diagnostic green remains only
focused evidence; it does not certify the complete 23-lane inventory.

Supplementary success also requires a label-specific finalized terminal report:
the native summary must contain positive executed bodies without failures or
skips, all registry-declared phases must occur exactly once in order, every phase
must exit normally with accepted diagnostics/cleanup, and final owned cleanup
must be verified. `family-lifecycle-terminal.js` checks these gates during result
staging. A direct selector that exits zero without that terminal report fails
publication; a wizard pass alone cannot certify later regular-Code phases.
Original process closure is a separate acceptance gate. A tree reconstructed
only after its parent exits can miss reparented descendants, so supplementary
publication requires retained-original-identity evidence. Ordinary verified
closure is accepted without additional startup proof. An independently proven
dependency survivor may instead qualify through the shared
[lifecycle acceptance policy](../docs/testing/vscode-lifecycle-acceptance.md):
original Logic Apps shutdown/resource release must precede recovery, and an
actual subsequent startup must succeed. Preserve the original native exit and
report recovery separately; unknown ownership, shared Func survivors or missing
product proof still reject acceptance even if GUI bodies succeeded.

The registered Multi-root direct orchestration owns the complete wrapper
context, including `reportsRoot`, invocation and result paths, expected phases
and the configured workspace-root parent. Stable terminal and cleanup receipts
are invalidated before any setup operation that can fail, so an old success
cannot survive a workspace/dependency/preflight error. Multi-root body or
evidence success never bypasses its retained-original-identity lifecycle gate.

Multi-root jobs explicitly opt into complete native process observation only on
their dedicated ADO worker. The real dependency bootstrap attests the configured
Functions executable and its bytes; callers do not supply a free-form Func path
or hash. After ordinary activation/reload, command resolution and the observed
complete Func population must match that admission. The job archives the current
invocation, bootstrap and wizard handoffs, debug events, final result, screenshots
and collected logs, never the credential profile or dependency cache.

Azure DevOps runtime parameters are always shown in the manual queue UI, so source identity, WIF/service connection, resource group/location, pool, Node, and .NET values stay fixed in YAML instead of becoming optional blank inputs. Tenant and subscription identity are derived inside the AzureCLI task from the already-authenticated fixed service connection context, then validated as non-empty before live Azure suites run. Do not select an external producer resource for this validation flow; wrong source SHA, wrong run/definition identity, wrong repository, archive hash mismatch, or manifest mismatch remain rejection cases through the current-run artifact manifest admission.

The E2E consumer is intentionally separate from the producer build and release wrappers. It keeps source-resolution, full-rollup, and diagnostic-report coordination as no-output validation jobs while publishing the current-run build payload and per-suite diagnostics from ordinary 1ES jobs. This avoids pretending artifact producers have no outputs while preserving the test-only, non-release execution path. Unofficial/no-deployment routing is distinct from artifact security classification, so the artifact outputs retain their normal default scanning path unless owners explicitly approve a non-production artifact classification. The consumer does not set an explicit `networkIsolationPolicy` override; the unofficial wrapper is not an NI-disabled path, and this pipeline does not by itself prove unrestricted connector egress or full compliance readiness. Before using it for broader connector coverage, owners must verify the actual expanded run with the selected pool, centrally required controls, WIF/service connection, artifact-publication authorization, and actual connector connectivity. The existing diagnostic pipeline-artifact outputs stay enabled so failures remain observable; if artifact upload is not yet authorized, that onboarding is a cutover prerequisite rather than a reason to suppress diagnostics.

## Release limitations

The published release wrapper accepts `releaseApprovalEnvironment`, but the current `azext-pt/v1` source notes that `jobs.job` cannot enforce the environment binding there. For that reason, `.config/release.yml` keeps `dryRun: true` and documents the intended `VSCodeDeployLAUX` environment without claiming the staged release already preserves the legacy protected gate. Live release enablement requires an owner-approved protected-resource replacement or verified wrapper update. The legacy live release remains untouched.

The release pipeline validates `publishVersion` against the checked-in extension `package.json` present in the selected build artifact. It does not repackage an arbitrary version during release.

## External cutover requirements

These files do not register or update ADO definitions by themselves. Before making these paths authoritative, owners must:

1. Validate Azure DevOps template expansion for `.config/1esmain.yml` and `.config/release.yml` against `microsoft/vscode-azuretools@azext-pt/v1` (pinned source evidence used during local review: `e188f06528a3d50be5c4f7b6b957b2d3b8b09bed`).
2. Repoint the registered build definition to `.config/1esmain.yml` only after that canonical path is available on the default `main` branch, any validated candidate changes from the temporary registered-path producer trial have first been folded back into `.config/1esmain.yml`, `.azure-pipelines/1esmain.yml` has then been restored exactly from the current upstream `origin/main` version, and the owner-approved production build cutover is ready.
3. Use the registered E2E definition for `.config/vscode-e2e-cli.1es.yml`, preserving its approved WIF/service connection access and artifact-publication authorization for ordinary output-producing jobs. Queue the selected source branch with only the five test selectors; the pipeline builds and admits its own `vscode-e2e-build` artifact from the selected branch SHA, then schedules the selected independent suite jobs.
4. Confirm the self-contained validation run publishes and consumes the current run's `vscode-e2e-build` artifact on both Linux and Windows, and that the protected full-validation check binds `verify_both_os_full_rollup`.
5. Resolve the native build type-check baseline: either fix the unchanged-source TypeScript failures surfaced by pnpm 11, or make the `tsup` post-build type-check fail-fast and handle the resulting source/dependency work explicitly.
6. Approve a replacement for the legacy protected release environment/TSA owner metadata before enabling real release publishing.
7. Request any required M2 signing and marketplace publish authorization checks for the release definition.
8. Confirm Network Isolation policy/onboarding for live connector E2E before treating MSN Weather lifecycle failures as code failures. The E2E consumer is a test-only candidate for broader connector probes, not a network-policy fix or unlimited-egress guarantee.
9. Authorize the live WIF/service connection and protected-resource controls for the new E2E validation definition.

No upstream AzureTools changes, unpublished template refs, unsupported hook-based template extensions, direct MicroBuild equivalence wrappers, Network Isolation allowlists, live queues, grants, or pipeline registration are included here.
