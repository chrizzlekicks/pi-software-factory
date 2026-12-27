# Start a task

A task request starts autonomous planning, implementation and verification, ending in local delivery or a draft PR.

## Sub-features

- `start-local`: deliver a verified local result without an origin.
- `start-github`: deliver a draft PR for a supported GitHub origin.
- `start-satisfied`: finish without a commit when the request is already satisfied.

## How to get to it (user POV)

- `/factory <description>` in Pi.

## Driving it with Pi RPC

Preconditions: an isolated disposable Git repository with an initial commit, Git identity, separately loaded pi-subagents and the agents and skills listed in the project README, plus authenticated model providers. GitHub delivery additionally needs an authorized disposable GitHub repository and authenticated `gh`. Get explicit approval for model calls and GitHub mutations. The offline helper does not meet these prerequisites.

- **Local request.** In Pi launched in the disposable no-origin repo, send `{"id":"start","type":"prompt","message":"/factory Add a one-line greeting to greeting.txt"}`. Capture the started notification, subsequent report, verification and local delivery. Independently inspect the retained factory branch, commit and file, and confirm the original checkout and remote refs did not change.
- **GitHub request.** In a separate authorized GitHub-backed disposable repo send the same prompt. Capture the report, draft PR and verification; independently inspect the PR base, head and full diff. Clean remote artifacts only with authorization.
- **Already satisfied.** In a separate repo where `greeting.txt` already satisfies that request, send the same prompt; capture the report and independently verify that no new commit was made.

## Gotchas

- Requests launch agents and may modify files and call external services; a worktree is not a sandbox. Never use a user's active checkout as the disposable repo.
- If prerequisites are missing, report the attempted path and precondition; do not substitute the no-run status proof. The actual generated result and verification may differ between runs.
