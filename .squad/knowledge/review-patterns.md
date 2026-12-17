# Review Patterns

Curated patterns for PR comments, reviewer feedback, and final summaries. Add entries through `session-knowledge-curator`.

## Current Patterns

### Track every actionable comment to closure

- Learning: PR comment triage should map each actionable review thread to a concrete fix, validation evidence, and final summary response. GitHub thread resolution may remain manual even when code changes address the comment.
- Why it matters: It separates implementation completeness from GitHub UI thread state and produces reviewer-ready summaries.
- Source: Current session PR comment resolution workflow.
- Applies to: `pr-comment-triage`, `release-scribe`, `chief-engineer`.
- Status: verified.

### Scope-deferred reviewer suggestions need an explicit rationale reply

- Learning: When declining a reviewer suggestion (e.g., "extract these helpers into the shared module"), reply on the thread with the scope rationale (broadening the PR, requiring additional phase coverage, risking other suites) and confirm the in-scope fix that was applied. Do not silently skip a non-blocking suggestion.
- Why it matters: PR #9161 closed a reviewer thread about helper extraction by accepting the in-scope flakiness fix and explicitly deferring the cross-suite refactor with rationale. This kept the PR focused while leaving an auditable trail for the suggestion.
- Source: Azure/LogicAppsUX#9161 helper-extraction review thread.
- Applies to: `pr-comment-triage`, `release-scribe`, `pr-orchestrator`, `chief-engineer`.
- Status: verified.

### PR body must conform to .github/pull_request_template.md or AI PR Validation fails

- Learning: Opening a PR on `Azure/LogicAppsUX` with a freeform description (no template checkboxes ticked, no `## Contributors` section, no matching `risk:<level>` label) makes the `AI PR Validation` workflow (`pr-ai-validation.yml`) post a `github-actions` bot comment flagging missing sections and apply the `needs-pr-update` label. The PR cannot pass validation until the body satisfies the template AND the matching `risk:<level>` label is applied AND the `needs-pr-update` label is removed.
- Why it matters: PR #9164 hit this on initial open — the `release-scribe`-style PR body shipped without ticking Commit Type, Risk Level, or Test Plan E2E boxes and without a `## Contributors` section, so AI PR Validation flagged 3 sections ❌ + 2 ⚠️. Rewriting the body to match `.github/pull_request_template.md` and applying `risk:medium` cleared all 8 sections to ✅. The bot re-runs on `pull_request_target.types: [edited, labeled, unlabeled]` so a single `gh pr edit --body-file ... --add-label risk:<level> --remove-label needs-pr-update` triggers a fresh validation pass.
- Pattern (release-scribe and pr-orchestrator):
  1. Read `.github/pull_request_template.md` before authoring any PR body — do NOT improvise sections.
  2. **Preserve every section, every comment hint, and every checkbox from the template verbatim.** Tick only the ones that apply; leave the rest as `- [ ]`. Never delete unticked checkbox rows or section comments — reviewers expect the full grid.
  3. Tick exactly one `Commit Type` and exactly one `Risk Level` checkbox. The PR title prefix (`fix:`, `feat:`, `perf:`, `test:`, `ci:`, `docs:`, `chore:`) must match the single ticked commit type.
  4. Apply the matching repo label (`risk:low` / `risk:medium` / `risk:high`) in the same `gh pr edit` call.
  5. Include a literal `## Contributors` section listing `@user` mentions — a trailing `Co-authored-by:` git trailer alone does NOT satisfy this requirement.
  6. Tick the Test Plan boxes that actually apply. If the diff adds a `*.spec.ts(x)` file under a test folder, "Unit tests added/updated" must be ticked. Cite CI run IDs and per-shard wall-times when CI evidence exists.
  7. Remove `needs-pr-update` in the same edit operation.
  8. Wait ~5-7 minutes for the bot to re-validate and verify all sections show ✅ before declaring the body work complete.
- Source: PR #9164 AI PR Validation bot iterations; `.github/workflows/pr-ai-validation.yml`; `.github/pull_request_template.md`.
- Applies to: `release-scribe`, `pr-orchestrator`, `chief-engineer`, `pr-comment-triage`.
- Status: verified.

## Triggers → use this file

- PR comment triage, reviewer feedback, GitHub thread resolution
- PR body authoring, `.github/pull_request_template.md`, AI PR Validation
- `risk:<level>` labels, `needs-pr-update`, `Contributors` section
- Test Plan checkboxes vs actual diff, Commit Type vs title prefix

### AI PR Validation 500s are external unless the report names body defects

- Learning: If `validate-pr` fails with `API request failed with status 500`, inspect the failed log before editing the PR. If no validation report identifies body/title/test-plan defects, treat the first failure as a service-side retry case.
- Why it matters: During #9164 collapse, `validate-pr` returned HTTP 500 three times even though labels/body were structurally correct. A shorter body re-triggered validation and passed, but the failure mode was an API error, not a code/check regression.
- Pattern: capture run/job IDs and the 500 log line, rerun failed jobs with backoff, avoid weakening labels/checks, and only edit the body if the bot report or repeated service failure suggests the body may be triggering the service.
- Source: Azure/LogicAppsUX#9164 `validate-pr` run `26108962474` failed with HTTP 500; run `26111149301` passed after body simplification.
- Applies to: `release-scribe`, `pr-orchestrator`, `ci-sentinel`, `chief-engineer`.
- Status: verified.

### Superseded side PRs should be closed only after integration CI is green

- Learning: When side PRs are collapsed into an integration PR, leave them open until the integration PR contains their heads and has fresh green checks. Then close each side PR with a comment pointing to the integrated head and validation evidence.
- Why it matters: #9175/#9178/#9179/#9180/#9181 had stale labels/checks as independent PRs, but closing them before #9164's collapsed head was green would have made recovery and reviewer traceability harder.
- Source: Azure/LogicAppsUX#9164 collapsed head `4b68281a`; final status comment `#issuecomment-4489982690`; side PR close comments.
- Applies to: `pr-orchestrator`, `release-scribe`, `chief-engineer`.
- Status: verified.

### Provisional rendering geometry needs transition and consumer evidence

- Learning: When adding initial node dimensions or handles, test a measured node being recreated by selection, not just its initial coordinates. Also exercise full-graph fit with culled nodes; an API accepting initial dimensions does not prove its fit command includes them.
- Pattern: Before calling a handle container fixed-height, inspect all its children in editing, read-only and monitoring views, including localized labels and runtime pagers. Use the installed XYFlow adoption path for content-sized headers, retain explicitly fixed-height counterexamples, and verify native fit excludes hidden nodes and preserves an empty canvas. When a new hook is mocked by consumer tests, cover its real scheduling and subscription lifetime at the owning hook.
- Dependency-upgrade check: Trace each browser route to its actual designer version. Verify that fit changes the viewport and leaves drag targets above registered host overlays; a mocked bounds call alone does not establish either behavior. Paint-probe negative controls must place an actual opaque occluder above the installed renderer's edge stacking, without claiming that a synthetic overlay reproduces old-source CSS.
- Evidence: [PR #9713 validation and commands](https://github.com/Azure/LogicAppsUX/pull/9713#test-plan). Original rendering revision: `46dabf39a4cc8bdc9bf143e3194741ce67e3bb84`; behavioral and test fix: `50eef61afd60f95f83ec8122d10c5ae851dd1b7c`.

| Finding and original inputs | Observed gap | Fix, prevention and replay | Status and owner |
| --- | --- | --- | --- |
| [Wrapping-header review](https://github.com/Azure/LogicAppsUX/pull/9713#discussion_r4603833207); native Switch-case and agent-condition nodes, XYFlow system 0.0.69 | Coordinate-only tests missed measured bounds being replaced after selection recreated the node. | DOM-measured fallback; both actual `adoptUserNodes` transition cases failed before the fix and pass afterward. Fixed-height, horizontal and unsupported-family cases remain covered. | Prevention validated locally; published in #9713, owner @rllyy97. |
| [Zero-coverage report](https://github.com/Azure/LogicAppsUX/pull/9713#issuecomment-6957271051); new idle-deferral hook | Operation-card tests mocked `useInitialMountSettled`, so passing consumer tests left the hook itself unexecuted. | Real shared idle-callback, unmount/remount and timer-fallback tests; 100% local line and branch coverage. Final rendering cohort: 227 passed, 1 intentionally skipped. | Local prevention validated; published-head coverage must still be checked in #9713, owner @rllyy97. |
| [Until monitoring-pager review](https://github.com/Azure/LogicAppsUX/pull/9713#pullrequestreview-5945222894); reviewed `0ecdd853ac1582d276773eb276dabb1e028ba472`, native `UNTIL_DO` selection | The earlier sibling audit inspected header titles but missed `SubgraphCardNode` appending a pager inside the same handle container. Its existing pager tests did not exercise XYFlow node recreation. | All content-sized subgraph headers now use DOM measurement; only explicitly 44px adders retain estimates. A mounted `SubgraphCardNode` pager stub plus real `adoptUserNodes` reproduces measured bounds being replaced by y=26: two checks fail before the fix and pass afterward. Geometry is supplied by the test, not a browser pixel measurement; localized small-header siblings are conservatively DOM-measured too. | Local prevention validated; fix and regression are in this PR's commit history. Fresh published-head review/CI remain required, owner @rllyy97. |
| [Native fit/drag CI failures](https://github.com/Azure/LogicAppsUX/actions/runs/44164399295/job/134326477932); reviewed `e6bafb9d31e9c9a7531f5a6baab2a1eef94ce919`, workspace XYFlow upgrade | Earlier V2 bounds tests and Settings navigation did not cover the legacy `/` fit command. Its queued fit remained blocked by node readiness; fitted native targets could also land beneath the host footer. | Both designers fit adopted public bounds within the registered usable viewport. Focused local browser checks exercise the existing scope and actual drag scenarios; helper checks cover culled/hidden nodes, empty canvases and nonoverlapping overlays. Prior CI failures and local acceptance are different environments, not a controlled same-machine before/after replay. | Local compatibility evidence retained in the PR session; final published-head checks remain required, owner @rllyy97. |
| [Shared RIGHT paint-probe CI failures](https://github.com/Azure/LogicAppsUX/actions/runs/44164399295/job/134326477932); same reviewed SHA, XYFlow system 0.0.69 | The opaque-panel negative assumed edges remained below the panel. Upgraded nested-edge elevation invalidated that test assumption; this did not prove a product layering defect. | A document-plane opaque overlay verifies deliberate occlusion and is removed before restoration checks. No shared product geometry/layering change. Existing encoded-ID selector failures on main are tracked separately and are not fixed by changing the probe. | Synthetic-control compatibility covered locally; not an old-source rendering replay. Final CI and inherited selector failures remain separately tracked, owner @rllyy97. |

- Applies to: `test`, `senior-swe-reviewer`, `pr-orchestrator`, `chief-engineer`.
- Status: locally verified; use the PR's current CI for publication readiness, not these historical results.

### Editable Compare graph reload and nested-ID regressions

| Finding and original inputs | Observed gap | Fix, prevention and replay | Status and owner |
| --- | --- | --- | --- |
| [Nested-scope revert](https://github.com/Azure/LogicAppsUX/pull/9850#discussion_r4968466207), reviewed `93319310b`: baseline `Outer > Inner`, Draft `Inner > Outer` | Earlier collision checks indexed the Draft before rebuilding the destination ancestor, so they missed an ID newly introduced by that ancestor. | `revertPatch.spec.ts` replays the inverted scopes. The old patch duplicates `Outer`; the new patch rejects the collision before committing any change. | Local replay verified; published-head review and CI pending, owner @rllyy97. |
| [Rename hydration](https://github.com/Azure/LogicAppsUX/pull/9850#pullrequestreview-6399350516), reviewed `93319310b`: rename a node whose ID overlaps the baseline | Prior delayed-hydration coverage exercised Revert, not the live diff reload triggered by rename. | `compareRevert.spec.ts` holds rename hydration unfinished and verifies unrelated edits cannot enter until it completes. `compareSelectors.spec.tsx` verifies the temporary Compare-only edit lock. | Corrected path verified locally; controlled pre-fix race replay not recorded. Published-head review and CI pending, owner @rllyy97. |
| [Parameter-validation checkpoint](https://github.com/Azure/LogicAppsUX/pull/9850#issuecomment-7753146837), reviewed `1f180bcaf`: a stale removed diff for `Env` while the Draft contains `Env` and `ENV` under distinct row IDs | The earlier fixture put a removed baseline row in Draft state and let the validator use diff state as a filter, contradicting the pure-Draft architecture. | `laDesignerV2.compareTransition.spec.ts` reproduces the stale diff without inserting a ghost row. The original validator serializes the duplicate rows; the new validator rejects them, while unique Draft rows still serialize with a removed baseline entry in the diff. | Same-input replay verified locally; published-head review and CI pending, owner @rllyy97. |
| [Foundry rename](https://github.com/Azure/LogicAppsUX/pull/9850#discussion_r4968992569), reviewed `1f180bcaf`: a colliding rename consumes an ID replacement while an update is staged | Earlier rename coverage checked the graph and diff, but not the external update queue. | `compareRevert.spec.ts` verifies the rename moves the staged update onto the new ID. Revert and rename share the queue reconciliation step. | Published-head review and CI pending; no controlled pre-fix execution, owner @rllyy97. |
| [Dangling subtree references](https://github.com/Azure/LogicAppsUX/pull/9850#discussion_r4968992654), reviewed `1f180bcaf`: replacing a Scope removes its descendants without using the editor deletion path | Earlier structural tests covered `runAfter` but not expressions pointing to deleted actions or variables. | `revertPatch.spec.ts` exercises structured inputs, direct and nested references, and a string interpolation. The JSON patch removes affected expression segments and preserves the surviving parent token, escaped literal, and original Draft. | Published-head review and CI pending; no controlled pre-fix execution, owner @rllyy97. |
| [Dangling workflow outputs](https://github.com/Azure/LogicAppsUX/pull/9850#discussion_r4969243741), reviewed `cca3c508f`: a removed action or variable is referenced by a workflow output | The earlier cleanup test stopped at operation inputs; the serializer also preserves definition-level outputs across graph reloads. | `revertPatch.spec.ts` exercises direct and nested references in typed outputs. The reviewed patch left both outputs dangling; the fix drops affected declarations without changing valid outputs or inventing replacement values. | Same-input replay covers typed outputs, unaffected expressions, escaped literals and nested constants; published-head review and CI pending, owner @rllyy97. |
| [Foundry Messages on a saved Draft](https://github.com/Azure/LogicAppsUX/pull/9850#discussion_r4969243812), reviewed `cca3c508f`: restored instructions differ from the selected Foundry version and the queue is empty | Earlier tests began with pending updates, missing the initialization path that reapplies agent-version instructions on panel reopen. | The parameters-tab helper regression expects an instructions-only pending update with the selected agent, project and version. The reviewed helper returned no update; the fix stages one only when the restored instructions differ and an agent target is known. | Same-input replay at the reconciliation boundary, not a browser remount; published-head review and CI pending, owner @rllyy97. |
| [Undo of workflow outputs](https://github.com/Azure/LogicAppsUX/pull/9850#discussion_r4969591277), reviewed `316c6183e`: Revert removes an action referenced by a typed workflow output | The patch test covered output cleanup and the history test covered restored nodes, but neither serialized the definition after history navigation. | `compareRevert.spec.ts` serializes after Revert, Undo, and Redo: the reviewed checkpoint restored the action but lost its output. Graph-replacing checkpoints now retain the definition, and `undoredo.spec.ts` verifies that ordinary checkpoints never reuse full-definition bytes. | Same-input replay verified locally; published-head review and CI pending, owner @rllyy97. |
| [Restored custom-code file](https://github.com/Azure/LogicAppsUX/pull/9850#discussion_r4969591336), reviewed `316c6183e`: a restored Scope contains a script with a pending file deletion | Earlier structural Revert tests exercised workflow JSON but not editable file data, hydration, or the save payload. | `compareRevert.spec.ts` verifies that the editor reads the exact saved PowerShell contents and the save mapping stages a write rather than a deletion. It also checks Undo/Redo, unrelated deletion flags, and missing versus empty files. The reviewed mapping contained an empty, deleted file. | Same-input replay at the editor hydration and save mapping boundaries, not a live publish; published-head review and CI pending, owner @rllyy97. |
