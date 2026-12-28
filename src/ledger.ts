import { isDeepStrictEqual } from "node:util";

import type { Command, Evidence, Finding } from "./state.ts";

export type Severity = "must-fix" | "should-fix" | "nice-to-have";
export type Classification = "valid" | "false-positive" | "intentional";
export type Resolution = {
  round: number;
  id: string;
  status: "open" | "fixed" | "deferred";
  evidence?: string;
};
export type LedgerEntry = {
  round: number;
  snapshot: string;
  original: Finding;
  decision: Finding;
  remediation: {
    status: "open" | "fixed" | "deferred";
    snapshot: string;
    evidence: string;
    verificationRound?: number;
  }[];
};
export type ReviewLedger = { rounds: number[]; entries: LedgerEntry[] };

const nonempty = (value: unknown): value is string => typeof value === "string" && !!value.trim();
const normalize = (value: string) => value.trim().replace(/\s+/g, " ");
const severity = (value: unknown): value is Severity =>
  typeof value === "string" && ["must-fix", "should-fix", "nice-to-have"].includes(value);
const classification = (value: unknown): value is Classification =>
  typeof value === "string" && ["valid", "false-positive", "intentional"].includes(value);

export function verifiedRound(
  evidence: Evidence[],
  round: number,
  revision: string,
  commands: Command[],
): boolean {
  const current = evidence.filter((e) => e.round === round && e.revision === revision);
  const testers = current.filter((e) => e.role === "tester");
  const checks = current.filter((e) => e.role === "command");
  const record = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === "object" && !Array.isArray(value);
  return (
    testers.length === 1 &&
    record(testers[0]?.result) &&
    testers[0].result.passed === true &&
    commands.length > 0 &&
    checks.length >= commands.length &&
    checks.every((e) => record(e.result) && e.result.code === 0) &&
    commands.every(
      (command, i) =>
        record(checks[i]?.result) && isDeepStrictEqual(checks[i].result.command, command),
    )
  );
}

// A match is only a candidate, never identity or grounds to suppress a finding.
export function findingCandidates(ledger: ReviewLedger, finding: Finding): LedgerEntry[] {
  return ledger.entries.filter(({ original }) => {
    const matchingIssue =
      nonempty(finding.path) &&
      nonempty(finding.issue) &&
      nonempty(original.path) &&
      nonempty(original.issue) &&
      finding.path.trim() === original.path.trim() &&
      normalize(finding.issue).toLowerCase() === normalize(original.issue).toLowerCase();
    return matchingIssue || normalize(original.evidence) === normalize(finding.evidence);
  });
}

export function advanceLedger(
  ledger: ReviewLedger,
  round: number,
  snapshot: string,
  originals: Finding[],
  decisions: Finding[],
  resolutions: Resolution[],
  verified = false,
): ReviewLedger {
  if (
    !Number.isSafeInteger(round) ||
    round < 1 ||
    !nonempty(snapshot) ||
    ledger.rounds.some((r) => r >= round) ||
    !Array.isArray(resolutions)
  ) {
    throw new Error("Invalid review ledger round");
  }
  const pending = ledger.entries.filter(
    (e) => e.decision.classification === "valid" && e.remediation.at(-1)?.status === "open",
  );
  if (
    resolutions.some(
      (r) =>
        !r ||
        !Number.isSafeInteger(r.round) ||
        !nonempty(r.id) ||
        !["open", "fixed", "deferred"].includes(r.status) ||
        (r.evidence !== undefined && typeof r.evidence !== "string") ||
        !pending.some((entry) => entry.round === r.round && entry.original.id === r.id),
    ) ||
    new Set(resolutions.map((r) => `${r.round}:${r.id}`)).size !== resolutions.length
  ) {
    throw new Error("Invalid review ledger resolutions");
  }
  const entries = ledger.entries.map((entry) => {
    if (!pending.includes(entry)) {
      return entry;
    }
    const matching = resolutions.filter(
      (r) => r.round === entry.round && r.id === entry.original.id,
    );
    const r = matching[0];
    if (
      !r ||
      !nonempty(r.evidence) ||
      (r.status === "fixed" && (snapshot === entry.snapshot || !verified)) ||
      (r.status === "deferred" && entry.decision.blocking)
    ) {
      return entry;
    }
    return {
      ...entry,
      remediation: [
        ...entry.remediation,
        {
          status: r.status,
          snapshot,
          evidence: r.evidence,
          ...(r.status === "fixed" ? { verificationRound: round } : {}),
        },
      ],
    };
  });
  if (
    originals.length !== decisions.length ||
    new Set(originals.map((f) => f.id)).size !== originals.length
  ) {
    throw new Error("Invalid review ledger observations");
  }
  for (const original of originals) {
    const matches = decisions.filter((f) => f.id === original.id);
    const decision = matches[0];
    if (
      !severity(original.severity) ||
      !decision ||
      matches.length !== 1 ||
      !classification(decision.classification) ||
      decision.confirmed !== (decision.classification === "valid") ||
      ((original.path !== undefined || original.issue !== undefined) &&
        (!nonempty(original.path) || !nonempty(original.issue))) ||
      (original.newEvidence !== undefined && !nonempty(original.newEvidence)) ||
      (decision.newEvidence !== undefined && !nonempty(decision.newEvidence)) ||
      !nonempty(decision.evidence)
    ) {
      throw new Error("Invalid review ledger decision");
    }
    const candidates = findingCandidates(ledger, original);
    if (
      (decision.identity !== undefined && !["distinct", "uncertain"].includes(decision.identity)) ||
      (decision.identity !== undefined && !nonempty(decision.identityEvidence)) ||
      (decision.identity === undefined &&
        decision.equivalent === undefined &&
        decision.identityEvidence !== undefined)
    ) {
      throw new Error("Invalid candidate identity evidence");
    }
    if (decision.equivalent !== undefined) {
      const prior = candidates.find(
        (entry) =>
          entry.round === decision.equivalent?.round &&
          entry.original.id === decision.equivalent?.id &&
          entry.decision.classification !== "valid",
      );
      if (
        !prior ||
        decision.identity !== undefined ||
        !nonempty(decision.identityEvidence) ||
        nonempty(original.newEvidence) ||
        decision.classification !== prior.decision.classification
      ) {
        throw new Error("Invalid equivalent rejected finding");
      }
    }
    if (original.severity === "must-fix" && decision.confirmed && !decision.blocking) {
      throw new Error("Must-fix finding cannot be non-blocking");
    }
    entries.push({
      round,
      snapshot,
      original: { ...original },
      decision: { ...decision },
      remediation: [{ status: "open", snapshot, evidence: decision.evidence }],
    });
  }
  return { rounds: [...ledger.rounds, round], entries };
}

export function ledgerBlocks(ledger: ReviewLedger): boolean {
  return ledger.entries.some(
    (e) =>
      e.decision.classification === "valid" &&
      e.decision.blocking &&
      e.remediation.at(-1)?.status === "open",
  );
}

export function validateLedger(value: unknown): asserts value is ReviewLedger {
  if (!value || typeof value !== "object") {
    throw new Error("Invalid review ledger");
  }
  const ledger = value as ReviewLedger;
  if (
    !Array.isArray(ledger.rounds) ||
    !Array.isArray(ledger.entries) ||
    ledger.rounds.some(
      (r, i) => !Number.isSafeInteger(r) || r < 1 || (i > 0 && r <= ledger.rounds[i - 1]!),
    )
  ) {
    throw new Error("Invalid review ledger");
  }
  const seen = new Set<string>();
  for (const e of ledger.entries) {
    if (
      !e ||
      !ledger.rounds.includes(e.round) ||
      !nonempty(e.snapshot) ||
      !e.original ||
      !nonempty(e.original.id) ||
      !nonempty(e.original.evidence) ||
      typeof e.original.blocking !== "boolean" ||
      !severity(e.original.severity) ||
      !e.decision ||
      e.decision.id !== e.original.id ||
      typeof e.decision.blocking !== "boolean" ||
      !classification(e.decision.classification) ||
      e.decision.confirmed !== (e.decision.classification === "valid") ||
      !nonempty(e.decision.evidence) ||
      !Array.isArray(e.remediation) ||
      !e.remediation.length
    ) {
      throw new Error("Invalid review ledger entry");
    }
    const key = `${e.round}:${e.original.id}`;
    if (seen.has(key)) {
      throw new Error("Duplicate review ledger entry");
    }
    seen.add(key);
    if (e.original.severity === "must-fix" && e.decision.confirmed && !e.decision.blocking) {
      throw new Error("Invalid review ledger gate");
    }
    for (const [i, r] of e.remediation.entries()) {
      if (
        !r ||
        typeof r.status !== "string" ||
        !["open", "fixed", "deferred"].includes(r.status) ||
        !nonempty(r.snapshot) ||
        !nonempty(r.evidence) ||
        (i === 0 && (r.snapshot !== e.snapshot || r.status !== "open")) ||
        (i > 0 && e.remediation[i - 1]?.status !== "open") ||
        (i > 0 &&
          r.status === "fixed" &&
          (r.snapshot === e.snapshot ||
            !ledger.rounds.includes(r.verificationRound ?? 0) ||
            (r.verificationRound ?? 0) <= e.round)) ||
        (r.status !== "fixed" && r.verificationRound !== undefined) ||
        (i > 0 && r.status === "deferred" && e.decision.blocking)
      ) {
        throw new Error("Invalid review ledger remediation");
      }
    }
  }
}
