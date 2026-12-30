---
name: verify-pi-software-factory
description: Verify Pi Software Factory's Pi slash-command surface in an isolated Git checkout; use when checking factory behavior or collecting user-path evidence.
---

# Verify Pi Software Factory

Primary surface: `/factory` in Pi. The factory also emits status, reports and a local commit or draft PR; see `features/README.md` for the maintained entry-point map. The helper exercises the real Pi extension without a model or GitHub; intake checks replace `gh` with a fixture and stop before agent execution or delivery.

## Launch

Requires Node 24+, Git, Python 3, Pi on `PATH`, and this checkout's installed `node_modules` (`npm ci` if missing). From the factory checkout:

```sh
export FACTORY_SOURCE="$(git rev-parse --show-toplevel)"
export FACTORY_PROOF="$(mktemp -d "${TMPDIR:-/tmp}/factory-proof-XXXXXXXX")"
"$FACTORY_SOURCE/.pi/skills/verify-pi-software-factory/verify.py" doctor "$FACTORY_SOURCE" "$FACTORY_PROOF"
```

The helper starts Pi in RPC mode in its own empty Git repo with an initial commit, isolated HOME and agent directory, offline startup, no session, MCP, discovered extensions, or prompt templates. It explicitly loads `src/index.ts` and every skill in the package's declared Pi skill directories. The declared skills are discovered from the checkout’s package manifest. There is no server or shared profile. `doctor: passed` means the real `factory` command and every declared package skill are loaded from this checkout; a no-model warning is expected. Each invocation starts and tears down its own instance, so concurrent invocations must use separate evidence directories. Never drive an instance you did not start.

## Doctor

Run the `doctor` command above whenever anything looks wrong. It checks extension/skill source paths and that the disposable repository, refs, worktrees, remotes and factory files are unchanged. If it fails, inspect `doctor-stdout.jsonl`, `doctor-stderr.txt` and `doctor-state.json` in `$FACTORY_PROOF`; do not proceed on a different instance as though it passed.

## Drive

Read `features/README.md`, then the relevant feature. To prove the no-run status path:

```sh
"$FACTORY_SOURCE/.pi/skills/verify-pi-software-factory/verify.py" status "$FACTORY_SOURCE" "$FACTORY_PROOF"
```

The helper sends Pi's real RPC `prompt` with `/factory status`, checks the `No factory run` notification and handled response, and rechecks Git and factory state. The same invocation also checks command and skill loading. A `status: passed` line is the assertion result; the complete action and response are in the evidence files. For the no-run delivery refusal, run `"$FACTORY_SOURCE/.pi/skills/verify-pi-software-factory/verify.py" deliver-empty "$FACTORY_SOURCE" "$FACTORY_PROOF"`. It checks the exact `Error: No factory run` notification, handled response and unchanged state via real RPC. Neither mode covers a configured model, active run, local delivery or GitHub delivery. See the feature map for the additional offline refusal and intake checks.

## Evidence

Keep `$FACTORY_PROOF`: each run records launch arguments and isolated environment, RPC requests and responses, stderr, exit code, and before/after Git refs, worktrees, status, remote names and factory-file names. It also records fake `gh` calls and any persisted factory state; `issue-start` records the temporary worktree path and HEAD before cleanup. Verify the action and resulting state, not just a final screen; for mutations also inspect the resulting commit, files, remote refs or PR independently. Exercise the real user path, not internal setters or test-only endpoints. Use mocks only at an existing production boundary, and record what they replace. Offline startup is not an OS network sandbox: for any additional dry run, observe actual filesystem, network and Git effects rather than trusting its name. Never infer untested feature coverage from this status proof.

## Cleanup

The helper waits for Pi to exit and removes only its disposable repo and profile, including on failure; it never kills by name. Evidence lives outside that scratch directory and survives cleanup. Confirm it remains with `ls -l "$FACTORY_PROOF"`. The helper's 30-second timeout terminates its own Pi process. Do not remove `$FACTORY_PROOF` until evidence is no longer needed.

## Helpers

`verify.py doctor|status|deliver-empty|controls-empty|issue-start|base-local|base-ahead /absolute/factory/repo /absolute/evidence-dir` creates a fresh instance per invocation. RPC notifications, including errors, are protocol output; a successful RPC response alone is not proof of successful behavior. The extra modes and their limits are described in the feature map. For features requiring an active run, see their map entries and use a separately authorized, isolated live environment rather than this offline helper.
