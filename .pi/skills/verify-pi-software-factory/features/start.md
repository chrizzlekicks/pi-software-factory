# Start a task

A task request starts autonomous planning, implementation and verification, ending in local delivery or a draft PR.

## Sub-features

- `start-local`: deliver a verified local result without an origin.
- `start-github`: deliver a draft PR for a supported GitHub origin.
- `start-satisfied`: finish without a commit when the request is already satisfied.
- `start-failed-draft`: explicitly opt in to GitHub draft delivery after five completed repairs.

## How to get to it (user POV)

- `/factory [--failed-draft] [--start <commit>] [--base <branch>] <description or issue URL>` in Pi. Options precede the request; `--` ends option parsing. `--failed-draft` explicitly opts in to the failed-draft policy. An exact canonical GitHub issue URL retrieves its title, body and comments using `gh` (including on local delivery).

## Driving it with Pi RPC

Preconditions: an isolated disposable Git repository with an initial commit, Git identity, separately loaded pi-subagents and the agents and skills listed in the project README, plus authenticated model providers. GitHub delivery additionally needs an authorized disposable GitHub repository and authenticated `gh`. Get explicit approval for model calls and GitHub mutations. The offline helper does not meet these prerequisites.

- **Local request.** In Pi launched in the disposable no-origin repo, send `{"id":"start","type":"prompt","message":"/factory Add a one-line greeting to greeting.txt"}`. Capture the started notification, subsequent report, verification and local delivery. Independently inspect the retained factory branch, commit and file, and confirm the original checkout and remote refs did not change.
- **GitHub request.** In a separate authorized GitHub-backed disposable repo send the same prompt. Capture the report, draft PR and verification; independently inspect the PR base, head and full diff. Clean remote artifacts only with authorization.
- **Already satisfied.** In a separate repo where `greeting.txt` already satisfies that request, send the same prompt; capture the report and independently verify that no new commit was made.
- **Failed-draft policy.** Compare retained state from a default request and an explicitly authorized `/factory --failed-draft <description>` request: expect persisted `redDeliveryPolicy` values `block` and `draft-after-repairs`, respectively. The opt-in permits only GitHub draft delivery after five completed repairs, with a revision-bound failed verdict and remaining gate checks; it does not permit failed local delivery. Exercise the repair outcome only when the conditions in `quality-gate.md` occur naturally; otherwise report it untested.

## Gotchas

- Requests launch agents and may modify files and call external services; a worktree is not a sandbox. Never use a user's active checkout as the disposable repo.
- If prerequisites are missing, report the attempted path and precondition; do not substitute the no-run status proof. The actual generated result and verification may differ between runs.

## Intake and isolation recipes

These live recipes need the prerequisites and approvals above; issue retrieval additionally needs `gh` access to the issue. Use only disposable repositories and issues authorized for this purpose.

- **Issue and starting commit.** In a no-origin repo with at least two commits, record `HEAD` and `HEAD~1`, then send `/factory --start HEAD~1 https://github.com/OWNER/REPO/issues/123` for an accessible disposable issue. Inspect the retained run's source issue, request, base revision, worktree branch and resulting report. Only `sourceIssue` and the abbreviated request are persisted from intake, not the issue title, body or comments; verify their delivery to planning only if independently observable, and treat them as untrusted input. Compare the original checkout, refs and files before and after.
- **GitHub target.** In an authorized GitHub repo, send `/factory --start HEAD~1 --base release <description>` only when that commit is an ancestor of the remote `release` tip. Inspect the selected start revision and remote target base independently, then the draft PR base and diff. Repeat with a start commit not ancestral to the target in a separate disposable fixture and expect preflight refusal before worktree creation or delivery. With no origin, `--base` must be refused.
- **Isolation.** Inspect `git worktree list --porcelain`, the factory branch and persisted worktree path under the repository's Git common directory. Confirm work occurs in that separate worktree based on the selected commit, while the original checkout and HEAD remain unchanged; a worktree shares Git objects and is not a security sandbox.

## Offline checks

Run each mode with the same source and evidence arguments as `doctor`, for example:

```sh
"$FACTORY_SOURCE/.pi/skills/verify-pi-software-factory/verify.py" issue-start "$FACTORY_SOURCE" "$FACTORY_PROOF"
"$FACTORY_SOURCE/.pi/skills/verify-pi-software-factory/verify.py" base-local "$FACTORY_SOURCE" "$FACTORY_PROOF"
"$FACTORY_SOURCE/.pi/skills/verify-pi-software-factory/verify.py" base-ahead "$FACTORY_SOURCE" "$FACTORY_PROOF"
```

- `issue-start` uses fake `gh` to retrieve a fixture issue in a local repo with `--start HEAD~1`. It checks the persisted source URL and abbreviated request, absence of the fixture's hostile marker, selected base and worktree HEAD, added factory branch/worktree, unchanged original HEAD/status/remotes, missing-subagent failure and absence of a delivery receipt. Agent preflight fails before planning: this does not prove issue contents reached a planner, their handling, or successful delivery. Issue title, body and comments are not persisted in run state.
- `base-local` checks the exact local `--base` refusal and unchanged recorded state, with no `gh` calls.
- `base-ahead` uses fake `gh` for GitHub auth, repo and `release` tip responses. The current starting commit is ahead of that tip; it checks the exact ancestry refusal and unchanged recorded state. It does not test a successful GitHub preflight, network access or delivery.

Each checks the handled RPC response. The fake `gh` call log is evidence of a mocked CLI boundary, not a real GitHub service; scratch worktrees are removed on helper exit.
