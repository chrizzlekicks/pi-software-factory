import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { Git, execute, validateCommand, validatePlan, validCommitSubject } from "./git.ts";
import { canonicalIssueUrl, retrieveIssue } from "./intake.ts";
import type { IntakeOptions } from "./intake.ts";
import { advanceLedger, findingCandidates, ledgerBlocks, verifiedRound } from "./ledger.ts";
import type { Resolution } from "./ledger.ts";
import { preservesCandidate, reviewRoles } from "./roles.ts";
import type { Role } from "./roles.ts";
import { Store, validateRun, MAX_REVIEW_FINDINGS } from "./state.ts";
import type { Run, Phase, Plan, Finding, Command } from "./state.ts";
import {
  planningTask,
  mutationTask,
  scopeRevisionTask,
  testingTask,
  testingDiagnosisTask,
  reviewTask,
  triageTask,
  planChallengeTask,
  planRevisionTask,
  documentationTask,
  repairTask,
  reviewFocus,
  coverageCorrection,
  scopeFeedback,
} from "./tasks.ts";
import {
  isRecord,
  validateFindings,
  reviewCoverage,
  validateReviewPaths,
  evaluateFinalGate,
  validateTesterEvidence,
  validateDocsEvidence,
  validateTriage,
} from "./verification.ts";

export interface Agents {
  preflight(cwd: string): Promise<void>;
  run(
    role: Role,
    task: string,
    cwd: string,
    identity: { requestId: string; ownerRunId: string; nodeId: string },
    signal?: AbortSignal,
  ): Promise<unknown>;
}

export interface Delivery {
  preflight(base?: string, startRevision?: string): Promise<Run["target"]>;
  deliver(state: Run, report: string, boundary: () => void): Promise<NonNullable<Run["pr"]>>;
  reconcile?(state: Run, boundary: () => void, completed: boolean): Promise<NonNullable<Run["pr"]>>;
}

class StopRequested extends Error {}

export class MalformedAgentResponse extends Error {}

type CommandOutcome = { command: Command; code: number; stdout: string; stderr: string };

function testerOutcomes(outcomes: CommandOutcome[]): string {
  const excerpt = (output: string) =>
    output.length <= 512
      ? output
      : `${output.slice(0, 256)}\n[truncated; full output is in command evidence]\n${output.slice(-256)}`;
  return JSON.stringify(
    outcomes.map(({ command, code, stdout, stderr }) => ({
      command,
      code,
      stdout: excerpt(stdout),
      stderr: excerpt(stderr),
    })),
  );
}

export class Factory {
  store: Store;
  git: Git;
  agents: Agents;
  delivery: Delivery;
  changed: (s: Run) => void;
  private running = false;
  private abort: AbortController | undefined;
  private pauseWanted = false;
  private cancelWanted = false;

  constructor(
    store: Store,
    git: Git,
    agents: Agents,
    delivery: Delivery,
    changed: (s: Run) => void = () => {},
  ) {
    this.store = store;
    this.git = git;
    this.agents = agents;
    this.delivery = delivery;
    this.changed = changed;
  }

  get state() {
    if (!this.store.state) {
      if (this.store.legacy) {
        throw new Error(
          "Legacy factory state cannot resume automatically; inspect preserved artifacts and start a fresh run",
        );
      }
      throw new Error("No factory run");
    }
    return this.store.state;
  }

  save(phase?: Phase) {
    if (phase) {
      this.state.phase = phase;
    }
    this.store.save();
    try {
      this.changed(this.state);
    } catch {}
  }

  private idle() {
    if (this.running) {
      throw new Error("Factory controller is busy");
    }
  }

  async request(
    request: string,
    delivery?: "github" | "local",
    options: IntakeOptions | NonNullable<Run["redDeliveryPolicy"]> = {},
  ) {
    await this.plan(request, delivery, options);
    await this.drive();
  }

  async plan(
    request: string,
    delivery?: "github" | "local",
    intake: IntakeOptions | NonNullable<Run["redDeliveryPolicy"]> = {},
  ) {
    const options = typeof intake === "string" ? { redDeliveryPolicy: intake } : intake;
    const redDeliveryPolicy = options.redDeliveryPolicy ?? "block";
    this.idle();
    if (!request.trim()) {
      throw new Error("A development request is required");
    }
    if (redDeliveryPolicy !== "block" && redDeliveryPolicy !== "draft-after-repairs") {
      throw new Error("Invalid red delivery policy");
    }
    const old = this.store.state;
    if (this.store.legacy?.active || this.store.legacy?.deliveryIntent) {
      throw new Error(
        "Legacy run has an uncertain operation; inspect the preserved state and confirm all children stopped before starting a fresh run",
      );
    }
    if (old?.active || old?.deliveryIntent) {
      throw new Error("Prior operation is uncertain; reconcile before starting a new run");
    }
    if (old && !["completed", "failed"].includes(old.phase) && !old.cancelled) {
      throw new Error("Active run exists; inspect or cancel it first");
    }
    if (delivery === undefined) {
      const hasOrigin = this.git.git(["remote"]).split("\n").includes("origin");
      const origin = hasOrigin ? this.git.git(["remote", "get-url", "origin"]) : "";
      if (
        hasOrigin &&
        !/^(?:[a-z][a-z0-9+.-]*:\/\/(?:[^/@]+@)?github\.com(?=[:/]|$)|(?:[^/@:]+@)?github\.com:)/i.test(
          origin,
        )
      ) {
        throw new Error("Unsupported origin: delivery requires a github.com origin or no origin");
      }
      delivery = hasOrigin ? "github" : "local";
    }
    if (delivery === "local" && options.base !== undefined) {
      throw new Error("--base is only supported for GitHub delivery");
    }
    const originalHead = this.git.head();
    const baseRevision =
      options.start === undefined
        ? originalHead
        : this.git.git(["rev-parse", "--verify", "--end-of-options", `${options.start}^{commit}`]);
    const sourceIssue = canonicalIssueUrl(request);
    const startingBranch =
      delivery === "github" ? this.git.git(["symbolic-ref", "--short", "HEAD"]) : undefined;
    this.pauseWanted = false;
    this.cancelWanted = false;
    this.running = true;
    try {
      const issueData = sourceIssue ? await retrieveIssue(sourceIssue, this.git.repo) : undefined;
      if (sourceIssue) {
        request = `GitHub issue #${sourceIssue.split("/").at(-1)}`;
      }
      if (delivery !== "github" && delivery !== "local") {
        throw new Error("Invalid delivery mode");
      }
      if (delivery === "local") {
        this.git.head();
        for (const key of ["GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"]) {
          this.git.git(["var", key]);
        }
      }
      const target =
        delivery === "github"
          ? await this.delivery.preflight(options.base, baseRevision)
          : undefined;
      if (delivery === "github" && !target) {
        throw new Error("GitHub preflight did not provide a delivery target");
      }
      if (
        target &&
        (this.git.head() !== originalHead ||
          this.git.git(["symbolic-ref", "--short", "HEAD"]) !== startingBranch)
      ) {
        throw new Error("Starting branch changed before GitHub preflight");
      }
      this.boundary();
      this.store.archive();
      const id = randomUUID();
      this.store.state = {
        version: 2,
        location: "worktree",
        id,
        request,
        ...(sourceIssue ? { sourceIssue } : {}),
        repo: this.git.repo,
        baseRevision,
        phase: "planning",
        planRevision: 1,
        plans: [],
        branch: "factory/" + id,
        delivery,
        redDeliveryPolicy,
        target,
        step: "implement",
        task: 0,
        repairs: 0,
        round: 0,
        documented: false,
        paused: false,
        cancelled: false,
        executions: [],
        evidence: [],
        findings: [],
        reviewLedger: { rounds: [], entries: [] },
        updated: Date.now(),
      };
      this.state.active = { role: "worktree-create", requestId: randomUUID(), started: Date.now() };
      this.save();
      this.state.worktree = this.git.create(this.state, originalHead);
      this.state.revision = baseRevision;
      this.state.active = undefined;
      this.save();
      await this.agents.preflight(this.checkout(this.state));
      const snapshot = this.git.snapshot(this.state);
      const plan = validatePlan(await this.agent("planner", planningTask(request, issueData)));
      this.boundary();
      if (this.git.snapshot(this.state) !== snapshot) {
        throw new Error("Planner changed worktree");
      }
      this.state.plans.push(plan);
      this.save();
      this.state.planning = { next: "review", reviews: [], unresolved: [] };
      this.save();
    } catch (e) {
      if (this.store.state && this.store.state !== old) {
        this.state.error = String(e);
        if (this.cancelWanted) {
          this.state.cancelled = true;
          this.state.paused = true;
        } else if (this.pauseWanted) {
          this.state.paused = true;
        }
        this.save("failed");
        writeFileSync(join(this.store.dir, "report.md"), this.report(), { mode: 0o600 });
      }
      throw e;
    } finally {
      this.running = false;
    }
  }

  private recordPause() {
    const s = this.state;
    s.paused = true;
    s.pauseSnapshot = undefined;
    if (s.worktree && !s.active) {
      try {
        s.pauseSnapshot = this.git.snapshot(s);
      } catch (e) {
        s.error = "Pause snapshot failed; inspected recovery required: " + String(e);
      }
    }
  }

  pause() {
    this.pauseWanted = true;
    if (!this.running) {
      this.recordPause();
      this.save();
    }
  }

  cancel() {
    this.cancelWanted = true;
    this.abort?.abort();
    if (!this.running) {
      this.state.cancelled = true;
      this.state.paused = true;
      this.save("blocked");
    }
  }

  async resume() {
    this.idle();
    const s = this.state;
    if (s.active || s.deliveryIntent) {
      throw new Error(
        "Uncertain operation: inspect artifacts. Reconcile with the explicit recovery procedure; no automatic replay.",
      );
    }
    if (s.cancelled || ["completed", "failed"].includes(s.phase)) {
      throw new Error("Cancelled or terminal run cannot resume");
    }
    if (s.phase === "blocked" && !s.paused) {
      throw new Error("Quality gate blocked; inspect findings, do not bypass it");
    }
    this.git.unchanged(s, this.currentRevision(s));
    if (s.paused && (!s.pauseSnapshot || this.git.snapshot(s) !== s.pauseSnapshot)) {
      throw new Error("Paused checkout changed or snapshot unavailable; inspect and replan");
    }
    if (["testing", "reviewing"].includes(s.phase) || s.step === "deliver") {
      s.step = "verify";
    }
    this.pauseWanted = false;
    s.paused = false;
    s.pauseSnapshot = undefined;
    s.error = undefined;
    this.save();
  }

  async deliver() {
    this.idle();
    const s = this.state;
    const completed = s.phase === "completed";
    if (
      s.active ||
      s.cancelled ||
      s.noChanges ||
      s.step !== "deliver" ||
      (!completed && (s.phase !== "blocked" || !s.deliveryIntent)) ||
      (completed && s.deliveryIntent)
    ) {
      throw new Error(
        "Delivery retry requires a finalized delivery intent or completed receipt and no uncertain child",
      );
    }
    validateRun(s);
    const revision = this.currentRevision(s);
    if (
      !s.candidateSnapshot ||
      revision === s.baseRevision ||
      this.git.git(["rev-list", "--parents", "-n", "1", revision], this.checkout(s)) !==
        `${revision} ${s.baseRevision}`
    ) {
      throw new Error("Missing finalization evidence or invalid final commit parent");
    }
    const verify = () => {
      this.git.unchanged(s, revision);
      if (!this.git.clean(this.checkout(s))) {
        throw new Error("Delivery worktree is dirty");
      }
      this.finalGate(true);
    };
    verify();
    if (s.paused && (!s.pauseSnapshot || this.git.snapshot(s) !== s.pauseSnapshot)) {
      throw new Error("Paused checkout changed or snapshot unavailable; inspect and replan");
    }
    this.pauseWanted = false;
    s.paused = false;
    s.pauseSnapshot = undefined;
    const mode = s.delivery;
    const target = JSON.stringify(s.target);
    const redDeliveryPolicy = s.redDeliveryPolicy;
    this.running = true;
    try {
      if (!completed) {
        s.deliveryIntent = revision;
        this.save();
      }
      const boundary = () => {
        this.boundary();
        verify();
        if (
          s.delivery !== mode ||
          JSON.stringify(s.target) !== target ||
          s.redDeliveryPolicy !== redDeliveryPolicy
        ) {
          throw new Error("Delivery target changed");
        }
      };
      if (mode === "local") {
        if (s.target || s.pr) {
          throw new Error("Invalid local delivery state");
        }
        const receipt = { revision, branch: s.branch, worktree: this.checkout(s) };
        if (s.localReceipt && JSON.stringify(s.localReceipt) !== JSON.stringify(receipt)) {
          throw new Error("Local receipt mismatch");
        }
        s.localReceipt = receipt;
      } else {
        if (!this.delivery.reconcile) {
          throw new Error("Delivery reconciliation unavailable");
        }
        const receipt = await this.delivery.reconcile(s, boundary, completed);
        boundary();
        if (s.pr && (s.pr.url !== receipt.url || s.pr.head !== receipt.head)) {
          throw new Error("PR receipt mismatch");
        }
        if (!completed) {
          s.pr = receipt;
        }
      }
      if (!completed) {
        this.save(); // Persist the receipt while the intent still protects recovery.
        s.deliveryIntent = undefined;
        s.error = undefined;
        this.save("completed");
      }
      writeFileSync(join(this.store.dir, "report.md"), this.report(), { mode: 0o600 });
    } catch (e) {
      if (!completed) {
        s.deliveryIntent = revision;
        s.error = `Delivery retry: ${String(e)}`;
        if (this.cancelWanted) {
          s.cancelled = true;
          s.paused = true;
        } else if (this.pauseWanted) {
          this.recordPause();
          this.pauseWanted = false;
        }
        this.save("blocked");
        writeFileSync(join(this.store.dir, "report.md"), this.report(), { mode: 0o600 });
      }
      throw e;
    } finally {
      this.running = false;
    }
  }

  private get planValue(): Plan {
    const plan = this.state.plans.at(-1);
    if (!plan) {
      throw new Error("No current plan");
    }
    return plan;
  }

  private currentRevision(s: Run): string {
    const revision = s.revision;
    if (!revision) {
      throw new Error("No current revision");
    }
    return revision;
  }

  private checkout(s: Run): string {
    const worktree = s.worktree;
    if (!worktree) {
      throw new Error("No isolated checkout");
    }
    return worktree;
  }

  private boundary() {
    if (this.cancelWanted || this.pauseWanted) {
      throw new StopRequested("Stop requested at safe boundary");
    }
  }

  private async agent(role: Role, task: string, retainActive = false) {
    this.boundary();
    const s = this.state;
    const identity = {
      requestId: randomUUID(),
      ownerRunId: s.id,
      nodeId: `${role}-${s.executions.length}`,
    };
    s.active = { role, requestId: identity.requestId, started: Date.now() };
    this.save();
    this.abort = new AbortController();
    const revision = s.worktree ? this.git.head(s.worktree) : s.baseRevision;
    const readonly = preservesCandidate(role);
    const snapshot = readonly ? this.git.snapshot(s) : undefined;
    let result: unknown;
    try {
      result = await this.agents.run(role, task, this.checkout(s), identity, this.abort.signal);
    } catch (error) {
      if (error instanceof MalformedAgentResponse) {
        if (readonly && this.git.snapshot(s) !== snapshot) {
          throw new Error(`${role} changed the candidate; evidence invalid`, { cause: error });
        }
        this.git.unchanged(s, revision);
        s.active = undefined;
        this.abort = undefined;
        this.save();
      }
      throw error;
    }
    if (readonly && this.git.snapshot(s) !== snapshot) {
      throw new Error(`${role} changed the candidate; evidence invalid`);
    }
    this.git.unchanged(s, revision);
    s.executions.push({ role, revision, round: s.round, result, at: Date.now() });
    if (!retainActive) {
      s.active = undefined;
    }
    this.abort = undefined;
    this.save();
    return result;
  }

  private async mutation(role: Role, task: string) {
    const s = this.state;
    this.git.unchanged(s, this.currentRevision(s));
    const before = this.git.head(this.checkout(s));
    const result = (await this.agent(
      role,
      mutationTask(
        task,
        JSON.stringify(s.planning?.unresolved ?? []),
        s.planRevision,
        JSON.stringify(this.planValue),
      ),
    )) as { summary: string; scopeChange: string };
    if (this.git.head(this.checkout(s)) !== before) {
      throw new Error("Worker changed Git HEAD; inspect before recovery");
    }
    if (!result || typeof result.summary !== "string" || typeof result.scopeChange !== "string") {
      throw new Error("Invalid worker outcome");
    }
    const extra = this.git
      .changed(s)
      .filter(
        (path) =>
          !this.planValue.files.some((f) => (f.endsWith("/") ? path.startsWith(f) : path === f)),
      );
    if (result.scopeChange || extra.length) {
      if (role !== "repair") {
        if (s.repairs >= 5) {
          throw new Error("Five repair cycles exhausted during scope revision");
        }
        s.repairs++;
      }
      const snapshot = this.git.snapshot(s);
      const previous = this.planValue;
      let revised: Plan | undefined;
      let feedback = "";
      const revise = async (attempt: number): Promise<void> => {
        const response = await this.agent(
          "planner",
          scopeRevisionTask(
            s.request,
            JSON.stringify(previous),
            JSON.stringify(this.git.changed(s)),
            result.scopeChange,
            feedback,
          ),
        );
        if (this.git.snapshot(s) !== snapshot) {
          throw new Error("Planner changed the candidate during scope revision");
        }
        this.boundary();
        const candidate = validatePlan(response);
        const missing = previous.verification.filter(
          (old) =>
            !candidate.verification.some(
              (next) =>
                next.command === old.command &&
                next.purpose === old.purpose &&
                next.args.length === old.args.length &&
                next.args.every((arg, index) => arg === old.args[index]),
            ),
        );
        if (!missing.length) {
          revised = candidate;
          return;
        }
        feedback = scopeFeedback(JSON.stringify(missing));
        if (attempt < 2) {
          await revise(attempt + 1);
        }
      };
      await revise(0);
      if (!revised) {
        throw new Error("Scope revision removed an existing verification command");
      }
      revised.tasks = previous.tasks;
      validatePlan(revised);
      this.git.scope(s, revised);
      s.plans.push(revised);
      s.planRevision++;
    }
    this.git.unchanged(s, s.baseRevision);
    this.save();
  }

  private evidence(role: string, result: unknown) {
    this.state.evidence.push({
      role,
      revision: this.currentRevision(this.state),
      round: this.state.round,
      result,
      at: Date.now(),
    });
    this.save();
  }

  private async command(c: Command) {
    this.boundary();
    const s = this.state;
    s.active = { role: "verification-command", requestId: randomUUID(), started: Date.now() };
    this.save();
    this.abort = new AbortController();
    const snapshot = this.git.snapshot(s);
    if (snapshot !== s.candidateSnapshot) {
      throw new Error("Candidate changed before verification command");
    }
    const result = await execute(c.command, c.args, this.checkout(s), this.abort.signal);
    if (this.git.snapshot(s) !== snapshot) {
      throw new Error("Verification command changed the candidate; evidence invalid");
    }
    s.active = undefined;
    this.abort = undefined;
    this.git.unchanged(s, this.currentRevision(s));
    this.evidence("command", { command: c, ...result });
    return result;
  }

  private async tests() {
    const s = this.state;
    this.save("testing");
    this.git.unchanged(s, this.currentRevision(s));
    const outcomes: CommandOutcome[] = [];
    for (const command of this.planValue.verification) {
      outcomes.push({ command, ...(await this.command(command)) });
    }
    const result = (await this.agent(
      "tester",
      testingTask(s.revision, testerOutcomes(outcomes)),
    )) as { passed: boolean; summary: string; commands: Command[] };
    this.git.unchanged(s, this.currentRevision(s));
    validateTesterEvidence(result);
    result.commands.forEach(validateCommand);
    const verification = [...this.planValue.verification];
    const additional: Command[] = [];
    for (const command of result.commands) {
      if (
        !verification.some(
          (c) =>
            c.command === command.command &&
            JSON.stringify(c.args) === JSON.stringify(command.args),
        )
      ) {
        verification.push(command);
        additional.push(command);
      }
    }
    const plan = validatePlan({ ...this.planValue, verification });
    if (additional.length) {
      s.plans.push(plan);
      s.planRevision++;
      this.save();
    }
    const addedOutcomes: CommandOutcome[] = [];
    for (const command of additional) {
      addedOutcomes.push({ command, ...(await this.command(command)) });
    }
    let diagnosis = "";
    if (addedOutcomes.some((outcome) => outcome.code !== 0)) {
      const response = (await this.agent(
        "tester",
        testingDiagnosisTask(s.revision, testerOutcomes(addedOutcomes)),
      )) as { passed: boolean; summary: string; commands: Command[] };
      validateTesterEvidence(response);
      diagnosis = response.summary.slice(0, 4000);
    }
    this.evidence("tester", { ...result, diagnosis });
    return {
      passed:
        result.passed && [...outcomes, ...addedOutcomes].every((outcome) => outcome.code === 0),
      diagnosis,
    };
  }

  private async reviews() {
    const s = this.state;
    this.save("reviewing");
    const findings: Finding[] = [];
    const paths = this.git.changed(s);
    s.reviewPaths = paths;
    this.save();
    const material = join(this.store.dir, `review-${s.id}-${s.round}.md`);
    writeFileSync(material, this.git.reviewText(s), { mode: 0o600 });
    if (this.git.snapshot(s) !== s.candidateSnapshot) {
      throw new Error("Candidate changed while preparing review");
    }
    await reviewRoles.reduce(async (previous, role) => {
      await previous;
      const focus = reviewFocus(role);
      let correction = "";
      let malformedRetry = false;
      const review = async (): Promise<{
        summary: string;
        findings: Finding[];
        coverage: string[];
      }> => {
        let r: { summary: string; findings: Finding[]; coverage: string[] };
        try {
          r = (await this.agent(
            role,
            reviewTask(
              s.worktree,
              s.baseRevision,
              focus,
              material,
              JSON.stringify(paths),
              JSON.stringify(this.planValue),
              JSON.stringify(s.planning?.unresolved ?? []),
              correction,
              JSON.stringify(s.reviewLedger),
            ),
          )) as typeof r;
        } catch (error) {
          if (!(error instanceof MalformedAgentResponse) || malformedRetry) {
            throw error;
          }
          malformedRetry = true;
          correction = "Your previous response was malformed. Return valid findings and summary.";
          return review();
        }
        this.git.unchanged(s, this.currentRevision(s));
        if (this.git.snapshot(s) !== s.candidateSnapshot) {
          throw new Error("Candidate changed during review; evidence invalid");
        }
        try {
          validateFindings(r?.findings);
          if (
            r.findings.some(
              (f) =>
                typeof f.severity !== "string" ||
                !["must-fix", "should-fix", "nice-to-have"].includes(f.severity) ||
                ((f.path !== undefined || f.issue !== undefined) &&
                  (typeof f.path !== "string" ||
                    !f.path.trim() ||
                    typeof f.issue !== "string" ||
                    !f.issue.trim())) ||
                (f.newEvidence !== undefined &&
                  (typeof f.newEvidence !== "string" || !f.newEvidence.trim())),
            ) ||
            typeof r.summary !== "string"
          ) {
            throw new Error("Invalid review response");
          }
        } catch (error) {
          if (malformedRetry) {
            throw error;
          }
          malformedRetry = true;
          correction = "Your previous response was malformed. Return valid findings and summary.";
          return review();
        }
        const diagnostic = reviewCoverage(role, paths, r.coverage);
        if (!diagnostic) {
          return r;
        }
        if ((s.coverageRetries ?? 0) >= 5) {
          throw new Error(`${diagnostic}; five coverage retries exhausted`);
        }
        s.coverageRetries = (s.coverageRetries ?? 0) + 1;
        this.save();
        correction = coverageCorrection(diagnostic);
        return review();
      };
      const r = await review();
      this.evidence(role, r);
      findings.push(...r.findings.map((f) => ({ ...f, id: role + ":" + f.id })));
    }, Promise.resolve());
    return findings;
  }

  private async triage(findings: Finding[], testsPassed: boolean, diagnosis: string) {
    const s = this.state;
    if (!testsPassed) {
      findings.push({
        id: "test-failure",
        blocking: true,
        confirmed: true,
        evidence: "Independent test gate failed",
        severity: "must-fix",
      });
    }
    const evidence = s.evidence
      .filter((e) => e.round === s.round)
      .map((e, index) => {
        const result = isRecord(e.result) ? e.result : {};
        if (e.role === "command") {
          const artifact = join(this.store.dir, `command-${s.id}-${s.round}-${index}.jsonl`);
          const lines: string[] = [];
          for (const stream of ["stdout", "stderr"] as const) {
            const output = typeof result[stream] === "string" ? result[stream] : "";
            for (let offset = 0; offset < output.length || offset === 0; offset += 4000) {
              lines.push(
                JSON.stringify({ stream, offset, text: output.slice(offset, offset + 4000) }),
              );
            }
          }
          writeFileSync(artifact, lines.join("\n") + "\n", { mode: 0o600 });
          return { role: e.role, command: result.command, code: result.code, artifact };
        }
        return { role: e.role, passed: result.passed, changes: result.changes };
      });
    if (!s.reviewLedger || !s.candidateSnapshot) {
      throw new Error("Missing review ledger or candidate snapshot");
    }
    let correction = "";
    let result: {
      findings: Finding[];
      resolutions: Resolution[];
      complete: boolean;
      completionEvidence: string;
      commitSubject: string;
    };
    for (let attempt = 0; ; attempt++) {
      try {
        result = (await this.agent(
          "triage",
          triageTask(
            s.request,
            JSON.stringify(this.planValue),
            JSON.stringify(this.git.changed(s)),
            join(this.store.dir, `review-${s.id}-${s.round}.md`),
            JSON.stringify(evidence),
            JSON.stringify(findings),
            JSON.stringify(this.planValue.verification),
            JSON.stringify({
              ledger: s.reviewLedger,
              candidates: findings.map((finding) => ({
                id: finding.id,
                matches: s.reviewLedger
                  ? findingCandidates(s.reviewLedger, finding).map((entry) => ({
                      round: entry.round,
                      id: entry.original.id,
                    }))
                  : [],
              })),
            }),
            correction,
          ),
        )) as typeof result;
      } catch (error) {
        if (!(error instanceof MalformedAgentResponse) || attempt) {
          throw error;
        }
        correction = "Your previous response was malformed. Return a corrected complete response.";
        continue;
      }
      this.git.unchanged(s, this.currentRevision(s));
      try {
        if (!validCommitSubject(result?.commitSubject)) {
          throw new Error("Invalid final commit subject; gate remains closed");
        }
        validateTriage(result, findings);
        for (const f of result.findings) {
          const original = findings.find((x) => x.id === f.id);
          if (!original) {
            throw new Error("Triage finding has no original");
          }
          if (f.id === "test-failure" || f.id === "docs-audit") {
            f.confirmed = true;
            f.classification = "valid";
            if (f.id === "test-failure" && diagnosis && !f.evidence.includes(diagnosis)) {
              f.evidence += `\nTester diagnosis: ${diagnosis}`;
            }
          }
          f.blocking = !!f.confirmed && original.severity === "must-fix";
          if (
            f.reproduction &&
            !this.planValue.verification.some(
              (candidate) =>
                candidate.command === f.reproduction?.command &&
                JSON.stringify(candidate.args) === JSON.stringify(f.reproduction?.args),
            )
          ) {
            throw new Error("Reproduction command is outside the validated plan");
          }
        }
        advanceLedger(
          s.reviewLedger,
          s.round,
          s.candidateSnapshot,
          findings,
          result.findings,
          result.resolutions,
          verifiedRound(s.evidence, s.round, this.currentRevision(s), this.planValue.verification),
        );
        break;
      } catch (error) {
        if (attempt) {
          throw error;
        }
        correction = `Your previous response was invalid: ${error instanceof Error ? error.message : "invalid response"}. Return a corrected complete response.`;
      }
    }
    for (const f of result.findings) {
      if (f.reproduction) {
        const c = this.planValue.verification.find(
          (candidate) =>
            candidate.command === f.reproduction?.command &&
            JSON.stringify(candidate.args) === JSON.stringify(f.reproduction?.args),
        );
        if (!c) {
          throw new Error("Reproduction command is outside the validated plan");
        }
        this.evidence("reproduction", { id: f.id, result: await this.command(c) });
      }
    }
    s.reviewLedger = advanceLedger(
      s.reviewLedger,
      s.round,
      s.candidateSnapshot,
      findings,
      result.findings,
      result.resolutions,
      verifiedRound(s.evidence, s.round, this.currentRevision(s), this.planValue.verification),
    );
    s.findings = [...result.findings];
    this.evidence("triage", {
      ...result,
      ledgerSnapshot: s.candidateSnapshot,
      ledgerPlanRevision: s.planRevision,
    });
    if (!result.complete) {
      s.findings.push({
        id: "task-incomplete",
        blocking: true,
        confirmed: true,
        evidence: result.completionEvidence,
      });
    }
    return !result.complete || ledgerBlocks(s.reviewLedger);
  }

  private async planningStep() {
    const s = this.state;
    if (!s.planning) {
      if (s.plans.length !== 1) {
        throw new Error("Legacy planning state requires inspection");
      }
      s.planning = { next: "review", reviews: [], unresolved: [] };
      this.save();
    }
    const p = s.planning;
    if (p.next === "approved") {
      this.save("implementing");
      return;
    }
    if (p.next === "exhausted") {
      this.save("blocked");
      return;
    }
    if (p.next === "blocked") {
      this.save("blocked");
      return;
    }
    const snapshot = this.git.snapshot(s);
    if (p.next === "review") {
      const result = await this.agent(
        "challenger",
        planChallengeTask(s.request, JSON.stringify(this.planValue)),
        true,
      );
      this.boundary();
      if (this.git.snapshot(s) !== snapshot) {
        throw new Error("Challenger changed worktree");
      }
      if (
        !result ||
        typeof result !== "object" ||
        !("approved" in result) ||
        typeof result.approved !== "boolean" ||
        !("findings" in result) ||
        !Array.isArray(result.findings) ||
        result.findings.length > MAX_REVIEW_FINDINGS ||
        (!result.approved && result.findings.length === 0) ||
        result.findings.some((f: unknown) => typeof f !== "string" || !f.trim())
      ) {
        throw new Error("Invalid planning review");
      }
      const findings = result.findings as string[];
      const approved = result.approved && findings.length === 0;
      p.reviews.push({ planRevision: s.plans.length, approved, findings });
      p.next = approved ? "approved" : p.reviews.length === 3 ? "exhausted" : "revise";
      if (p.next === "exhausted") {
        p.unresolved = findings;
      }
      s.active = undefined;
      this.save();
      return;
    }
    const previous = this.planValue;
    const candidate = validatePlan(
      await this.agent(
        "planner",
        planRevisionTask(
          s.request,
          JSON.stringify(previous),
          JSON.stringify(p.reviews.at(-1)?.findings),
        ),
        true,
      ),
    );
    this.boundary();
    if (this.git.snapshot(s) !== snapshot) {
      throw new Error("Planner changed worktree");
    }
    const original = s.plans[0]!;
    if (
      candidate.files.some(
        (path) =>
          !original.files.some((allowed) =>
            allowed.endsWith("/") ? path.startsWith(allowed) : path === allowed,
          ),
      ) ||
      previous.verification.some(
        (old) =>
          !candidate.verification.some(
            (next) =>
              next.command === old.command &&
              next.purpose === old.purpose &&
              JSON.stringify(next.args) === JSON.stringify(old.args),
          ),
      )
    ) {
      throw new Error("Planning revision expanded paths or weakened verification");
    }
    s.plans.push(candidate);
    s.planRevision++;
    p.next = "review";
    s.active = undefined;
    this.save();
  }

  async drive() {
    this.idle();
    const s = this.state;
    if (
      s.active ||
      s.cancelled ||
      s.paused ||
      ["completed", "failed", "blocked"].includes(s.phase)
    ) {
      throw new Error("Run is not runnable");
    }
    const delivery = s.delivery;
    const target = JSON.stringify(s.target);
    const redDeliveryPolicy = s.redDeliveryPolicy;
    this.running = true;
    try {
      const step = async (): Promise<boolean> => {
        if (this.cancelWanted) {
          s.cancelled = true;
          s.paused = true;
          this.save("blocked");
          return false;
        }
        if (this.pauseWanted) {
          this.recordPause();
          this.pauseWanted = false;
          this.save();
          return false;
        }
        if (
          s.delivery !== delivery ||
          JSON.stringify(s.target) !== target ||
          s.redDeliveryPolicy !== redDeliveryPolicy
        ) {
          throw new Error("Delivery selection changed during execution");
        }
        this.git.unchanged(s, this.currentRevision(s));
        if (s.phase === "planning") {
          await this.planningStep();
          return this.state.phase !== "blocked";
        }
        if (s.step === "implement") {
          if (s.planning?.next !== "approved") {
            throw new Error("Implementation requires an approved plan");
          }
          this.save("implementing");
          if (s.task < this.planValue.tasks.length) {
            const task = this.planValue.tasks[s.task];
            if (task === undefined) {
              throw new Error("Task index out of range");
            }
            await this.mutation("worker", task);
            s.task++;
            this.save();
            return true;
          }
          s.step = "verify";
          this.save();
        } else if (s.step === "verify") {
          if (!s.reviewLedger) {
            if (s.evidence.some((e) => e.role === "triage")) {
              throw new Error("Cannot safely migrate prior review decisions");
            }
            s.reviewLedger = { rounds: [], entries: [] };
          }
          s.round++;
          s.candidateSnapshot = this.git.snapshot(s);
          this.save();
          const tests = await this.tests();
          const findings = await this.reviews();
          this.save("documenting");
          const docs = (await this.agent("docs", documentationTask(s.request))) as {
            summary: string;
            changes: boolean;
          };
          this.git.unchanged(s, this.currentRevision(s));
          validateDocsEvidence(docs);
          this.evidence("docs", docs);
          s.documented = !docs.changes;
          if (docs.changes) {
            findings.push({
              id: "docs-audit",
              blocking: true,
              confirmed: true,
              evidence: docs.summary,
              severity: "must-fix",
            });
          }
          if (await this.triage(findings, tests.passed, tests.diagnosis)) {
            if (s.repairs >= 5) {
              if (
                s.delivery !== "github" ||
                s.redDeliveryPolicy !== "draft-after-repairs" ||
                (s.completedRepairs ?? 0) < 5
              ) {
                throw new Error("Five repair cycles exhausted");
              }
              s.step = "deliver";
              this.save();
              return true;
            }
            s.step = "repair";
            this.save();
            return true;
          }
          s.step = "deliver";
          this.save();
        } else if (s.step === "repair") {
          this.save("repairing");
          s.repairs++;
          this.save();
          await this.mutation(
            "repair",
            repairTask(
              JSON.stringify({
                findings: s.findings.filter((f) => f.confirmed && f.blocking),
                priorOpen: s.reviewLedger?.entries.filter(
                  (e) =>
                    e.round < s.round &&
                    e.decision.confirmed &&
                    e.decision.blocking &&
                    e.remediation.at(-1)?.status === "open",
                ),
              }),
            ),
          );
          s.completedRepairs = (s.completedRepairs ?? 0) + 1;
          s.step = "verify";
          s.documented = false;
          this.save();
        } else if (s.step === "deliver") {
          this.save("delivering");
          this.finalGate();
          if (this.cancelWanted || this.pauseWanted) {
            return true;
          }
          s.active = { role: "finalize", requestId: randomUUID(), started: Date.now() };
          this.save();
          const snapshot = s.candidateSnapshot;
          if (!snapshot) {
            throw new Error("Missing accepted candidate snapshot");
          }
          const triage = s.evidence.find((e) => e.round === s.round && e.role === "triage")?.result;
          const subject = isRecord(triage) ? triage.commitSubject : undefined;
          if (!validCommitSubject(subject)) {
            throw new Error("Invalid final commit subject; gate remains closed");
          }
          const finalRevision = this.git.finalize(s, snapshot, subject);
          s.active = undefined;
          if (!finalRevision) {
            if (
              !s.documented ||
              (s.reviewLedger && ledgerBlocks(s.reviewLedger)) ||
              s.findings.some((f) => f.blocking && f.confirmed)
            ) {
              s.error = "Verification failed and there are no changes to publish";
              this.save("blocked");
              return false;
            }
            s.noChanges = true;
            this.save("completed");
            writeFileSync(join(this.store.dir, "report.md"), this.report(), { mode: 0o600 });
            return false;
          }
          s.revision = finalRevision;
          for (const evidence of s.evidence.filter((e) => e.round === s.round)) {
            evidence.revision = finalRevision;
          }
          const revision = finalRevision;
          const failed =
            !s.documented ||
            (s.reviewLedger && ledgerBlocks(s.reviewLedger)) ||
            s.findings.some((f) => f.blocking && f.confirmed);
          if (failed) {
            s.verificationVerdict = {
              status: "failed",
              revision,
              reason: "Quality gate failed after five repair cycles",
            };
          }
          s.deliveryIntent = revision;
          this.save();
          if (
            s.delivery !== delivery ||
            JSON.stringify(s.target) !== target ||
            s.redDeliveryPolicy !== redDeliveryPolicy
          ) {
            throw new Error("Delivery selection changed during execution");
          }
          if (s.delivery === "local") {
            this.boundary();
            if (s.pr || s.localReceipt || s.target) {
              throw new Error("Invalid local delivery state");
            }
            this.git.unchanged(s, revision);
            s.localReceipt = { revision, branch: s.branch, worktree: this.checkout(s) };
          } else {
            s.pr = await this.delivery.deliver(s, this.report(), () => {
              this.boundary();
              if (
                s.delivery !== delivery ||
                JSON.stringify(s.target) !== target ||
                s.redDeliveryPolicy !== redDeliveryPolicy
              ) {
                throw new Error("Delivery selection changed during execution");
              }
              this.git.unchanged(s, revision);
            });
            if (!s.pr.draft || s.pr.head !== s.revision || !s.pr.url.startsWith("https://")) {
              throw new Error("Invalid draft PR receipt");
            }
          }
          this.save();
          s.deliveryIntent = undefined;
          try {
            this.save("completed");
          } catch (e) {
            s.deliveryIntent = revision;
            throw e;
          }
          writeFileSync(join(this.store.dir, "report.md"), this.report(), { mode: 0o600 });
          return false;
        } else {
          throw new Error("Unknown controller step");
        }
        return true;
      };
      const runSteps = (): Promise<void> => step().then((more) => (more ? runSteps() : undefined));
      await runSteps();
    } catch (e) {
      if (e instanceof StopRequested && this.pauseWanted && !this.cancelWanted) {
        this.recordPause();
        this.pauseWanted = false;
        this.save(s.deliveryIntent ? "blocked" : undefined);
      } else {
        s.error = `Stage ${s.phase}: ${String(e)}`;
        if (this.cancelWanted) {
          s.cancelled = true;
          s.paused = true;
        }
        this.pauseWanted = false;
        this.save("blocked");
      }
      writeFileSync(join(this.store.dir, "report.md"), this.report(), { mode: 0o600 });
    } finally {
      this.running = false;
    }
  }

  private finalGate(finalized = false) {
    const s = this.state;
    this.git.unchanged(s, this.currentRevision(s));
    const changed = this.git.changed(s);
    validateReviewPaths(s.reviewPaths, changed);
    if (!s.candidateSnapshot || (!finalized && this.git.snapshot(s) !== s.candidateSnapshot)) {
      throw new Error("Candidate changed since verification");
    }
    evaluateFinalGate(s, () => this.planValue, finalized);
  }

  report() {
    const s = this.state;
    const plan = s.plans.at(-1);
    const carriedFindings =
      s.reviewLedger?.entries
        .filter(
          (entry) =>
            !(
              entry.round === s.reviewLedger?.rounds.at(-1) &&
              s.findings.some((finding) => finding.id === entry.decision.id)
            ) &&
            entry.decision.classification === "valid" &&
            entry.remediation.at(-1)?.status === "open",
        )
        .map((entry) => entry.decision) ?? [];
    const findings =
      [...s.findings, ...carriedFindings]
        .map(
          (f) =>
            `- ${f.confirmed === false ? "Rejected" : f.blocking ? "Blocking" : "Minor"}: ${f.evidence}`,
        )
        .join("\n") || (s.error ? "- No accepted findings recorded" : "- None");
    const checks =
      [...new Set(s.evidence.filter((e) => e.round === s.round).map((e) => e.role))].join(", ") ||
      "None completed";
    const missingReviews = ["quality", "security", "ponytail"].filter(
      (role) => !s.evidence.some((e) => e.round === s.round && e.role === role),
    );
    return `# Factory outcome: ${s.phase === "blocked" && s.deliveryIntent ? "delivery failed" : s.phase}${s.noChanges ? " (already satisfied)" : ""}${s.cancelled ? " (cancelled)" : s.paused ? " (paused)" : ""}\n\n## Request\n${s.request}\n\n## Plan/task summary\n${plan?.summary ?? "Not yet planned"}\n\n## Assumptions and risks\n${plan?.risks.map((r) => `- ${r}`).join("\n") || "- None recorded"}\n\n## Checks\n${checks}. Repair rounds: ${s.repairs}/5.\nReviewer evidence absent: ${missingReviews.join(", ") || "none"}.\n\n## Issues\n${s.error ? `- ${s.error}\n` : ""}${findings}\n\n## Delivery\nBranch: ${s.branch}\nRevision (${s.deliveryIntent ? "final" : s.localReceipt || s.pr ? "delivered" : "current/base; not necessarily a final commit"}): ${s.revision ?? s.baseRevision}\nPR: ${s.pr?.url ?? "none"}\nWorktree: ${s.worktree ?? "not created"}\nOriginal checkout changes were excluded. Local artifacts: ${this.store.dir}\n`;
  }
}
