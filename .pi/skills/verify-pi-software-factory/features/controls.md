# Pause, resume and cancel

Control an active factory run at safe boundaries while retaining artifacts.

## Sub-features

- `pause`: request a pause at the next safe boundary.
- `resume`: resume a safe paused run.
- `cancel`: request cancellation and retain artifacts.

## How to get to it (user POV)

- `/factory pause`, `/factory resume`, or `/factory cancel` in Pi.

## Driving it with Pi RPC

Preconditions: an explicitly authorized, isolated live run as described in `start.md`, with the same Pi process still running. Capture asynchronous notifications and reports as well as command responses.

- **Pause.** Send `{"id":"pause","type":"prompt","message":"/factory pause"}` while the run is active. Expect `Pause requested at the next safe boundary.` Wait for the persisted paused state and confirm with `/factory status`.
- **Resume.** Once safely paused, send `{"id":"resume","type":"prompt","message":"/factory resume"}`. Observe subsequent progress and final report; inspect the retained state and worktree.
- **Cancel.** Start another isolated run and send `{"id":"cancel","type":"prompt","message":"/factory cancel"}` while active. Expect cancellation to be requested and eventually a cancelled report; verify artifacts remain.

## Gotchas

- Pause and cancel are requests, not proof the run already stopped. Wait for the report and inspect state.
- Interrupted or uncertain operations can block resume; follow the README's recovery guidance, never blindly delete locks. No active run is seeded by the offline helper.

## Offline refusal

Run `"$FACTORY_SOURCE/.pi/skills/verify-pi-software-factory/verify.py" controls-empty "$FACTORY_SOURCE" "$FACTORY_PROOF"`. It checks the handled `/factory pause` response, exact `Error: No factory run` notification and unchanged recorded state. This refusal cannot demonstrate active pause, resume or cancel behavior.
