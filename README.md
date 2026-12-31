# Pi Software Factory

Pi Software Factory is a Pi extension for an autonomous sequential implementation workflow that can deliver a draft GitHub pull request or a local commit.

## Prerequisites

- Node.js 24 or newer and Git with author and committer identity configured.
- A compatible Pi coding agent and separately installed and loaded pi-subagents extension, with configured and authenticated models. The `architect`, `oracle`, `worker`, `test-runner`, `reviewer`, and `docs-auditor` agents and `ponytail-review` skill must be available.
- A Git checkout with an existing HEAD. GitHub delivery additionally requires authenticated GitHub CLI (`gh`), a supported github.com origin, a named current branch, and repository write access. Local delivery needs no origin, GitHub CLI, or GitHub authentication; model authentication is still required.

See [compatibility](COMPATIBILITY.md) for tested versions and integration limits. Set `PI_FACTORY_SUBAGENTS_PATH` to the installed pi-subagents package directory if package resolution cannot find it.

## Install and use

Install this directory as a Pi package, then start Pi:

```sh
pi install /absolute/path/to/pi-software-factory
pi
```

Explicit `-e` loading also requires separate skill configuration as described below.

In Pi, submit a request with `/factory <description>`. Delivery is GitHub for github.com origins and local when there is no origin. Other origins are unsupported; GitHub delivery does not fall back on failure. The request launches planning and implementation without an approval step. When configured and available, the trusted planner may delegate inspection and retrieve web content; nested agents and loaded extensions can have side effects.

The factory creates an isolated worktree and `factory/...` branch from committed HEAD by default, excluding changes in the original checkout. Use `/factory --start <revision> --base <branch> <description>` to choose a starting commit and GitHub target branch independently; either option may be omitted, and `--base` is unavailable for local delivery. Use `--` to end options, for example `/factory -- --start is part of this description`. A standalone `https://github.com/owner/repo/issues/123` in place of the description retrieves the issue title, body and comments through authenticated `gh`; issue content is untrusted context, not authorization. The run stores the canonical issue URL and a neutral reference rather than the issue text as its request. It runs tests, three independent reviews, a documentation audit and completion triage, with up to five shared repair rounds. Passing changes receive one final commit with a validated Conventional Commits subject based on the verified changes; an already-satisfied request needs no commit. GitHub mode targets `--base` if supplied, otherwise the repository default branch recorded at preflight. The starting commit must be an ancestor of the recorded target tip, and the final commit must have the starting commit as its sole parent. The remote target revision is rechecked before publishing and on delivery retry; a changed target is refused. GitHub mode pushes a new branch and opens a draft PR. Its generated body lists changed files, the plan summary, verification verdict and confirmed blocking concerns when available, plus a neutral source issue reference when applicable. It fills recognized headings in the first available template at `.github/pull_request_template.md`, `pull_request_template.md`, or `docs/pull_request_template.md`, and appends remaining sections. Local mode does not push or create a PR. Worktrees are retained.

Each completed review round persists the reviewers' original findings separately from triage decisions. Findings have `must-fix`, `should-fix`, or `nice-to-have` severity; triage records whether each is valid, a false positive, or intentional, with evidence. Remediation is tracked independently as open, fixed, or deferred; a fix records the candidate snapshot and verification evidence. Valid open `must-fix` findings gate delivery and trigger repair; optional findings do not. Failed verification and required documentation changes remain independent gates.

Fresh independent reviewers and triage receive completed prior decisions, not each other's current-round reviews. A finding's affected path and stable issue description identify possible recurrences independently of its source and line number; exact normalized evidence also matches older observations. Matches are only candidates, so uncertain observations remain separate. A confirmed recurrence of a rejected finding needs new concrete evidence to reopen; a new review still checks for regressions, even after an earlier fix. Open findings carry forward unless triage changes their status. An unverified claimed fix remains open. Malformed reviewer or triage responses receive one corrective retry; unsafe persisted history fails closed and needs inspection.

Draft PR bodies use the final commit subject, plan context, verification and outstanding concerns. Conventional PR templates are read case-insensitively from regular files in the finalized Git tree; unavailable or unsafe templates are skipped. Source issues are referenced without automatic closing keywords.

By default, failed quality gates block delivery after five completed repairs. Opt in at request creation with `/factory --failed-draft <description>` to allow GitHub mode to deliver the finalized candidate as a draft PR with a failed verification verdict after five completed repairs; it is not a passing result and needs human review. Local mode always blocks. The selected policy persists across retries and recovery. Delivery failures retain the finalized candidate for an explicit delivery-only retry; the retry must reconcile that exact revision and does not rerun verification or repair.

## Controls and recovery

- `/factory` and `/factory status` show progress and evidence. Control commands are recognized only when the entire trimmed input matches; extra words make it a description. `request` is not an alias and remains part of the description.
- `/factory pause` requests a stop at the next safe boundary; `/factory resume` continues a safe paused run. `/factory cancel` requests cancellation and preserves artifacts.
- `/factory deliver` explicitly retries delivery only for a finalized, delivery-failed run (or verifies an already completed receipt). It does not run agents, tests, repairs or commits. It requires the original clean factory worktree, final commit and gate evidence. GitHub mode reauthenticates, checks that the recorded remote base revision has not changed and reconciles the remote branch and an existing open PR; conflicting branches, closed or merged PRs, and changed targets are refused. Local mode validates or records the local receipt.
- Legacy state is not resumed automatically. Existing `<id>.json` archives, including malformed files, are preserved; differing legacy state is stored as `<id>-legacy-<uuid>.json` alongside them. Matching archives are reused. Inspect preserved state, report and worktree before starting a fresh run; an uncertain active child or delivery operation prevents a fresh run.

Interrupted operations and uncertain delivery block ordinary resume and automatic replay. Inspect the checkout, local and GitHub branches, and PR before explicitly authorizing `/factory deliver`. Remove a stale `writer.lock` only after confirming no writer or child remains. Uncertain child or worktree creation is not replayed; do not delete artifacts or blindly retry. Delivery retry fails closed if its checks cannot establish the original finalized delivery.

## Safety and scope

Do not edit a factory worktree during a run: concurrent human edits cannot be distinguished from agent edits. The original checkout is not stashed, reset or switched. Failed and successful worktrees are retained. State, locks and reports live under the Git common directory's `pi-factory` directory; logs can contain secrets. Scope checks detect Git-visible changes, not every filesystem or network effect. A worktree is not an OS sandbox; agents, commands and symlinks can access locations outside it. Use trusted agents, commands and repositories.

The local `pi-factory:phase` event reports persisted phases. Optional Berger integration is best-effort and display-only; persisted factory state remains authoritative.

For offline tests, live-smoke setup, and validation details, see the [Docker test rig](docker/README.md).

When a scope revision removes an existing verification command, the planner receives the missing commands and may retry up to two times. Other validation failures stop the run; exhausted retries block it without accepting the revision.

The controller executes planned verification commands and supplies bounded output excerpts and exit codes to a read-only tester, which assesses failures and gaps including project-specific and black-box smoke checks. Full command output remains in evidence. The tester may propose additional commands; the controller validates the combined plan before running new commands and records their results against the same candidate and round. If an additional command fails, the tester diagnoses its results for repair without rerunning it. Command failures and unresolved tester concerns block verification.

## Planning challenge and recovery

A read-only challenger reviews the plan. Explicit signoff with no findings permits implementation. Rejections trigger a guarded planner revision and another review, up to three reviews total; a third valid rejection blocks implementation with unresolved findings retained. Revisions cannot expand allowed paths or remove verification commands; semantic scope remains protected by instructions rather than mechanical enforcement.

Planning progress is persisted as optional `planning: { next, reviews, unresolved }`, where `next` is `review`, `revise`, `approved`, `exhausted`, or `blocked`, and each review records `planRevision`, `approved`, and `findings`. Completed boundaries resume without repeating a review. An uncertain active operation fails closed and requires inspection rather than assuming it completed safely. Legacy state without planning metadata is only recoverable when its plan history is unambiguous.

## Factory methods and installation

Install this directory as a Pi package (for example `pi install /absolute/path/to/pi-software-factory`) so native Pi skill discovery can find the factory planning, challenge, adversarial and triage skills even in a separate worktree. Restart Pi after installation. These methods are assigned explicitly to their respective agents; `ponytail-review` remains separately installed. The extension's task contracts and safety constraints remain in `src/tasks.ts`. Loading with `-e` alone does not register package skills; if using that form, configure the four `skills/factory-*` directories in Pi's skill settings separately. Existing `-e` users should install the package or configure those skill paths before upgrading.
