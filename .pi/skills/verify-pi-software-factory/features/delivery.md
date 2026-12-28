# Delivery retry

Retry delivery of a finalized delivery-failed run, or verify an already completed receipt, without rerunning implementation.

## Sub-features

- `deliver-local`: validate or record a local delivery receipt.
- `deliver-github`: reconcile a GitHub branch and draft PR.

## How to get to it (user POV)

- `/factory deliver` in Pi.

## Driving it with Pi RPC

Preconditions: an isolated finalized run with a delivery failure or completed receipt, retained clean factory worktree and verification evidence. For GitHub, use an authorized disposable repository and authenticated `gh`; obtain explicit approval for remote mutations. The offline helper creates no eligible run.

- **Local retry.** In Pi on the eligible isolated local repo, send `{"id":"deliver","type":"prompt","message":"/factory deliver"}`. Capture the resulting report and inspect the local receipt, final commit, worktree and refs. Confirm no new implementation or verification occurred.
- **GitHub retry.** On an eligible authorized GitHub run send the same message. Capture the report and inspect the remote branch, draft PR, base and revision independently; compare them with the retained final candidate. Confirm no duplicate PR and no force push.

## Gotchas

- A normal completed status or an empty repository is not a delivery-failed fixture. Report missing eligibility instead of treating a refused retry as success.
- Concurrent remote changes and uncertain operations can require manual recovery; read the project README before retrying. Do not remove retained artifacts or modify a user's worktree.

## Offline refusal

Run `"$FACTORY_SOURCE/.pi/skills/verify-pi-software-factory/verify.py" deliver-empty "$FACTORY_SOURCE" "$FACTORY_PROOF"`. The real RPC `/factory deliver` must notify exactly `Error: No factory run`, return a handled response, and leave the recorded state unchanged. This is a refusal, not evidence that an eligible retry or delivery works.

## Delivery evidence (separately authorized live scenarios)

- For a completed local receipt, repeat `/factory deliver` and compare the receipt revision, branch and worktree with the final commit and retained report. For a blocked delivery with a persisted intent, capture the transition to completed and cleared intent. Check clean worktree, commit parent and final gate evidence; a dirty or changed worktree must be refused.
- For GitHub, independently compare the receipt and remote draft PR head, base and revision, including the verification text. A completed receipt must still match the remote PR. Observe branch and PRs before and after retry to detect duplication or unexpected pushes. A failed verification verdict after five completed repairs is reported against the final revision; do not describe that draft as passing.
- These scenarios require separate approval for model calls and, for GitHub, remote mutations. They are not covered by the offline refusal. Do not fabricate state or induce failures in an unauthorized environment.
