"""Validate the fixed Otto pilot and emit a diagnostic only after attestation."""

import hashlib
import json
import math
import os
import re
import subprocess
import sys
from pathlib import Path


BASE_REF = "otto-synthetic-regression-baseline"
POLICY_PATH = "samples/otto-squad-pilot/boundary-policy.js"
VERIFIER_PATH = ".github/otto-synthetic-regression/verify.py"
WORKFLOW_PATH = ".github/workflows/otto-synthetic-regression.yml"
# The .js suffix makes the sample editable by Otto; Git blobs are read as data, never imported.
EXCLUSIVE = b"export default 'exclusive';\n"
INCLUSIVE = b"export default 'inclusive';\n"
LIMIT = 10
RECEIPT_PREFIX = "OTTO_SYNTHETIC_REGRESSION_V1 "
SHA = re.compile(r"[0-9a-f]{40}")


class VerificationError(Exception):
    pass


def require(condition, message):
    if not condition:
        raise VerificationError(message)


def git(*args):
    return subprocess.run(
        ["git", "--no-replace-objects", *args],
        check=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
    ).stdout


def commit_sha(value):
    require(isinstance(value, str) and SHA.fullmatch(value), "invalid commit SHA")
    return value


def runtime_id(key):
    value = os.environ[key]
    require(re.fullmatch(r"[1-9][0-9]*", value), f"invalid {key}")
    return int(value)


def verify_event_repository(event, base, repository_id):
    name = os.environ["GITHUB_REPOSITORY"]
    require(re.fullmatch(r"[^/\s]+/[^/\s]+", name), "invalid repository name")
    for repo in (event["repository"], base["repo"]):
        require(
            type(repo["id"]) is int and repo["id"] == repository_id and repo["full_name"] == name,
            "repository identity does not match the runner context",
        )


def read_identity():
    require(os.environ["GITHUB_EVENT_NAME"] == "pull_request", "expected pull_request event")
    require(os.environ["GITHUB_JOB"] == "verify", "unexpected job key")
    with Path(os.environ["GITHUB_EVENT_PATH"]).open(encoding="utf-8") as event_file:
        event = json.load(event_file)
    pr = event["pull_request"]
    base = pr["base"]
    number = event["number"]
    require(type(number) is int and number > 0, "invalid pull request number")
    require(base["ref"] == BASE_REF, "unexpected pull request base ref")
    base_sha = commit_sha(base["sha"])
    # In CI the shell uses BASE_SHA before Python can check the event payload.
    require(os.environ.get("BASE_SHA", base_sha) == base_sha, "extracted verifier is not from the event base")
    repository_id = runtime_id("GITHUB_REPOSITORY_ID")
    verify_event_repository(event, base, repository_id)
    return {
        "base_sha": base_sha,
        "head_sha": commit_sha(pr["head"]["sha"]),
        "merge_sha": commit_sha(os.environ["GITHUB_SHA"]),
        "workflow_sha": commit_sha(os.environ["GITHUB_WORKFLOW_SHA"]),
        "repository_id": repository_id,
        "run_id": runtime_id("GITHUB_RUN_ID"),
        "run_attempt": runtime_id("GITHUB_RUN_ATTEMPT"),
        "pr_number": number,
        "job_key": os.environ["GITHUB_JOB"],
    }


def verify_topology(base, head, merge, workflow):
    require(len({base, head, merge}) == 3, "base, head, and merge must be distinct")
    require(workflow == merge, "workflow SHA is not the event merge SHA")
    require(git("rev-parse", "--verify", "HEAD") == merge.encode() + b"\n", "checkout is not the event merge")
    # Read the actual parent headers, not a history traversal that could rewrite them.
    headers = git("cat-file", "commit", merge).split(b"\n\n", 1)[0].split(b"\n")
    parents = [line for line in headers if line.startswith(b"parent ")]
    require(parents == [b"parent " + base.encode(), b"parent " + head.encode()], "unexpected merge parents")
    git("merge-base", "--is-ancestor", base, head)


def verify_scope(base, target):
    # Compare raw paths so quoting, rename detection, and submodule settings cannot hide changes.
    changed = git(
        "diff-tree",
        "-r",
        "--no-commit-id",
        "--name-only",
        "-z",
        "--no-relative",
        "--no-renames",
        "--no-ext-diff",
        "--no-textconv",
        "--ignore-submodules=none",
        base,
        target,
        "--",
    )
    require(changed == POLICY_PATH.encode() + b"\0", "only the policy path may differ from the base")


def regular_blob(commit, path):
    entry = git("ls-tree", "-z", commit, "--", path)
    metadata, _, name = entry.partition(b"\t")
    fields = metadata.split()
    require(
        name == path.encode() + b"\0" and len(fields) == 3 and fields[:2] == [b"100644", b"blob"],
        f"expected a regular non-executable blob at {path}",
    )
    return fields[2].decode("ascii")


def verify_policy(blob, expected, role):
    require(int(git("cat-file", "-s", blob)) == len(expected), f"unexpected {role} policy size")
    data = git("cat-file", "blob", blob)
    require(data == expected, f"unexpected {role} policy bytes")
    return data


def read_policies(base, head, merge):
    verify_scope(base, head)
    verify_scope(base, merge)
    base_blob = regular_blob(base, POLICY_PATH)
    head_blob = regular_blob(head, POLICY_PATH)
    merge_blob = regular_blob(merge, POLICY_PATH)
    require(head_blob == merge_blob, "head and merge policy blobs differ")
    return verify_policy(base_blob, EXCLUSIVE, "base"), verify_policy(head_blob, INCLUSIVE, "head")


def evaluate(policy, value):
    # Exact native number types reject booleans and strings without coercion.
    if type(value) not in (int, float) or (type(value) is float and not math.isfinite(value)):
        raise ValueError("expected a finite number")
    return value < LIMIT if policy == EXCLUSIVE else value <= LIMIT


def rejects_invalid(policy, value):
    try:
        evaluate(policy, value)
    except ValueError:
        return True
    return False


def attest(phase, policy):
    # RED succeeds only for the deliberate equality regression, not a broken test setup.
    cases = (("interior", LIMIT - 1, True), ("equal", LIMIT, True), ("outside", LIMIT + 1, False))
    failures = [label for label, value, expected in cases if evaluate(policy, value) is not expected]
    invalid = (True, False, "10", None, float("nan"), float("inf"), -float("inf"))
    if not all(rejects_invalid(policy, value) for value in invalid):
        failures.append("invalid")
    if phase == "RED":
        require(failures == ["equal"] and evaluate(policy, LIMIT) is False, "expected only the equality regression")
        return failures, "equal expected true got false"
    require(not failures, "corrected policy failed the oracle")
    return failures, None


def build_receipt(phase):
    identity = read_identity()
    base, head, merge = (identity[key] for key in ("base_sha", "head_sha", "merge_sha"))
    verify_topology(base, head, merge, identity["workflow_sha"])
    base_policy, head_policy = read_policies(base, head, merge)
    verifier = git("cat-file", "blob", regular_blob(base, VERIFIER_PATH))
    require(Path(__file__).read_bytes() == verifier, "running verifier differs from the base verifier")
    workflow = git("cat-file", "blob", regular_blob(base, WORKFLOW_PATH))
    policy = base_policy if phase == "RED" else head_policy
    failures, mismatch = attest(phase, policy)
    return {
        **identity,
        "phase": phase,
        "limit": LIMIT,
        "failures": failures,
        "mismatch": mismatch,
        "verifier_sha256": hashlib.sha256(verifier).hexdigest(),
        "workflow_sha256": hashlib.sha256(workflow).hexdigest(),
        "policy_sha256": hashlib.sha256(policy).hexdigest(),
    }


def main():
    try:
        require(len(sys.argv) == 2 and sys.argv[1] in ("RED", "GREEN"), "expected phase RED or GREEN")
        receipt = build_receipt(sys.argv[1])
    except VerificationError as error:
        print(f"Otto verifier: {error}", file=sys.stderr)
        return 1
    except (KeyError, OSError, TypeError, ValueError, subprocess.CalledProcessError):
        print("Otto verifier: invalid event context or unavailable Git evidence", file=sys.stderr)
        return 1
    print(RECEIPT_PREFIX + json.dumps(receipt, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
