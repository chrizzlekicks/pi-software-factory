import { evidenceRoles, reviewRoles } from "./roles.ts";
import { MAX_REVIEW_FINDINGS, MAX_TRIAGE_FINDINGS, validateFinalFindings } from "./state.ts";
import type { Finding, Plan, Run } from "./state.ts";

export function reviewCoverage(role: string, paths: string[], value: unknown): string | undefined {
  const coverage = Array.isArray(value) ? value : [];
  const missing = paths.filter((p) => !coverage.includes(p));
  const invalid = coverage.filter((p, i) => !paths.includes(p) || coverage.indexOf(p) !== i);
  if (Array.isArray(value) && !missing.length && !invalid.length) {
    return undefined;
  }
  return `Incomplete ${role} review coverage: expected ${JSON.stringify(paths)}; missing ${JSON.stringify(missing)}; invalid or duplicate ${JSON.stringify(invalid)}${Array.isArray(value) ? "" : "; coverage is not an array"}`;
}

export function validateReviewPaths(reviewPaths: string[] | undefined, changed: string[]) {
  if (
    !reviewPaths ||
    reviewPaths.length !== changed.length ||
    changed.some((path) => !reviewPaths.includes(path))
  ) {
    throw new Error("Review coverage does not match changed paths");
  }
}

export function evaluateFinalGate(s: Run, plan: () => Plan, finalized = false) {
  const red =
    s.delivery === "github" &&
    s.redDeliveryPolicy === "draft-after-repairs" &&
    (s.completedRepairs ?? 0) >= 5 &&
    (!finalized ||
      (s.verificationVerdict?.status === "failed" &&
        s.verificationVerdict.revision === s.revision));
  validateFinalFindings(s, red);
  if (!red && (!s.documented || s.findings.some((f) => f.blocking && f.confirmed))) {
    throw new Error("Final quality gate failed");
  }
  const current = s.evidence.filter((e) => e.revision === s.revision && e.round === s.round);
  for (const role of evidenceRoles) {
    if (!current.some((e) => e.role === role)) {
      throw new Error("Missing final evidence: " + role);
    }
  }
  const commands = current.filter((e) => e.role === "command");
  if (
    commands.length !== plan().verification.length ||
    commands.some(
      (e, i) =>
        !isRecord(e.result) ||
        typeof e.result.code !== "number" ||
        (!red && e.result.code !== 0) ||
        JSON.stringify(e.result.command) !== JSON.stringify(plan().verification[i]),
    ) ||
    !current.some(
      (e) =>
        e.role === "tester" &&
        isRecord(e.result) &&
        typeof e.result.passed === "boolean" &&
        (red || e.result.passed === true),
    )
  ) {
    throw new Error("Final verification did not pass");
  }
  for (const role of reviewRoles) {
    const review = current.find((e) => e.role === role)?.result;
    if (!isRecord(review)) {
      throw new Error("Invalid final review");
    }
    validateFindings(review.findings);
    if (typeof review.summary !== "string") {
      throw new Error("Invalid final review");
    }
  }
}

export function validateFindings(
  value: unknown,
  max = MAX_REVIEW_FINDINGS,
): asserts value is Finding[] {
  if (
    !Array.isArray(value) ||
    value.length > max ||
    value.some(
      (f) =>
        !f ||
        typeof f.id !== "string" ||
        !f.id.trim() ||
        typeof f.blocking !== "boolean" ||
        typeof f.evidence !== "string" ||
        !f.evidence.trim(),
    ) ||
    new Set(value.map((f) => f.id)).size !== value.length
  ) {
    throw new Error("Invalid review findings");
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

export function validateTesterEvidence(result: {
  passed: boolean;
  summary: string;
  commands: unknown[];
}) {
  if (
    !result ||
    typeof result.passed !== "boolean" ||
    typeof result.summary !== "string" ||
    !Array.isArray(result.commands)
  ) {
    throw new Error("Invalid tester evidence");
  }
}

export function validateDocsEvidence(docs: { summary: string; changes: boolean }) {
  if (
    !docs ||
    typeof docs.summary !== "string" ||
    typeof docs.changes !== "boolean" ||
    (docs.changes && !docs.summary.trim())
  ) {
    throw new Error("Invalid documentation audit");
  }
}

export function validateTriage(
  result: { findings: Finding[]; complete: boolean; completionEvidence: string },
  findings: Finding[],
) {
  validateFindings(result?.findings, MAX_TRIAGE_FINDINGS);
  if (
    typeof result.complete !== "boolean" ||
    typeof result.completionEvidence !== "string" ||
    !result.completionEvidence.trim() ||
    result.findings.length !== findings.length ||
    new Set(result.findings.map((f) => f.id)).size !== findings.length ||
    findings.some((f) => !result.findings.some((r) => r.id === f.id)) ||
    result.findings.some((f) => typeof f.confirmed !== "boolean")
  ) {
    throw new Error("Incomplete triage; gate remains closed");
  }
}
