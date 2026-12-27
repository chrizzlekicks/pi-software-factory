# Status

Show the factory outcome and evidence, or report that no factory run exists.

## Sub-features

- `status-empty`: report no run.
- `status-active`: show progress and evidence for a persisted run.

## How to get to it (user POV)

- `/factory status` or `/factory` in Pi.

## Driving it with Pi RPC

Preconditions: follow the skill's Launch and Doctor. For `status-active`, an isolated repo must contain a real run created with the start journey.

- **Empty status.** Run `"$FACTORY_SOURCE/.pi/skills/verify-pi-software-factory/verify.py" status "$FACTORY_SOURCE" "$FACTORY_PROOF"`. The notification is `Error: No factory run`; its RPC response is handled. The before/after state files match.
- **Bare command.** In your own isolated RPC session send `{"id":"bare","type":"prompt","message":"/factory"}`. With no run, expect the same notification and a handled response; compare refs, worktrees and factory files before and after.
- **Active status.** In a session on the isolated repo with a real run, send `{"id":"active","type":"prompt","message":"/factory status"}`. Capture the notification's outcome, request, checks, delivery and worktree, and compare them to the retained report and repository state.

## Gotchas

- The helper proves only explicit `status`, not the bare alias or a populated report.
- A handled response does not imply the notified outcome was successful. Never inspect a user's in-progress factory worktree by changing it.
