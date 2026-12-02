# PR Explainer Pipeline

Dependency-free Node.js (`>=20`) ESM pipeline that turns pinned Git PR snapshots into a verified sticky GitHub PR comment (with native Mermaid diagram) and a script-free offline HTML explainer bundle.

## Module Layout

| File | Responsibility |
| --- | --- |
| `evidence.mjs` | Read-only Git evidence collector (`collectPrEvidence()`) pinned to verified commit and blob OIDs. |
| `contract.v1.schema.json` | Canonical Draft 2020-12 JSON Schema for wire requests, Otto responses, DiagramIR, and sticky metadata. |
| `request.mjs` | Single-merge-base resolution, evidence projection, 98,304-byte budget fitter, canonical identity hashing, and bounded HTTPS transport. |
| `verify.mjs` | Independent schema/identity verification, strict source-window grounding (drop, never clamp), diagram topology pruning, and adversarial text sanitization. |
| `render-comment.mjs` | Deterministic Mermaid compiler (generated safe IDs) and 48 KiB sticky PR comment renderer (live + evidence-only fallback). |
| `render-html.mjs` | Script-free, CSP-locked offline `index.html` generator (`<= 500 KiB`) with accessible inline SVG and native `<details>` walkthrough. |
| `publish.mjs` | Fork-PR TOCTOU eligibility checks, Actions bot numeric ID verification, live PR freshness recheck, and idempotent comment upsert with ambiguous-write reconciliation. |
| `run.mjs` | CLI orchestrator (`prepare`, `generate`, `publish`, `all`) emitting redacted `diagnostics.json` and `$GITHUB_STEP_SUMMARY`. |
| `fixtures/v1.json` | Shared golden contract fixtures for cross-repo parity and adversarial test coverage. |

## CLI Usage

Dry-run locally against a pinned base/head commit pair without calling GitHub or Otto:

```bash
node scripts/pr-explainer/run.mjs \
  --mode all \
  --dry-run \
  --pr 9715 \
  --base <40-hex-base-sha> \
  --head <40-hex-head-sha> \
  --out-dir /tmp/pr-explainer-out
```

Supported flags:
- `--mode prepare|generate|publish|all`
- `--base <40-hex>` / `--head <40-hex>`
- `--pr <number>`
- `--out-dir <path>`
- `--repo-root <path>`
- `--strict` (fail closed on missing configuration, Otto error, or invalid model output; never posts fallback)
- `--dry-run` (skips GitHub comment writes)

## GitHub Environment Setup (Operators)

Configure a protected GitHub Environment named `pr-explainer` restricted to the default branch:
- **Secret**: `OTTO_PR_EXPLAINER_URL` — provisioned HTTPS callback URL for this repository's dedicated workflow.
- **Variable**: `OTTO_PR_EXPLAINER_ORIGIN` — expected HTTPS origin (and optional fixed path prefix) validated before every request.

To roll back, disable `.github/workflows/pr-explainer.yml` or revoke/clear `OTTO_PR_EXPLAINER_URL` in the `pr-explainer` Environment. Normal PR runs degrade cleanly to an **Evidence-only fallback — no Otto analysis** sticky comment and remain non-required.

## Reviewer Notes

- **Fork PRs**: External/fork PRs never run automatically on `opened` or `synchronize`. A maintainer with write/maintain/admin permissions can approve a single immutable `(base, head)` snapshot by applying the `external-approved` label; subsequent force-pushes do not inherit approval.
- **Offline HTML**: Download the `pr-explainer-bundle` artifact from the linked Actions run and open `index.html` locally. Artifacts expire according to repository retention policy and contain no raw diffs, source windows, or external network requests.
- **Provenance vs. truth**: Every rendered claim cites an exact verified file path, commit SHA, and line range from the PR diff, and inferred statements are labeled explicitly. Always review the linked source lines directly.

## Validation

```bash
npx biome check scripts/pr-explainer scripts/__test__/pr-explainer*.spec.mjs
npx vitest run -c scripts/vitest.config.ts scripts/__test__/pr-explainer*.spec.mjs
```
