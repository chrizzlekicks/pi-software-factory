import { strict as assert } from "node:assert";
import { test } from "node:test";

import type { Evidence, Plan, Run } from "../src/state.ts";
import {
  evaluateFinalGate,
  reviewCoverage,
  validateFindings,
  validateReviewPaths,
} from "../src/verification.ts";

const plan: Plan = {
  summary: "",
  tasks: [],
  files: [],
  risks: [],
  dependencies: [],
  verification: [],
};
function run(): Run {
  const evidence: Evidence[] = ["quality", "security", "ponytail"].map((role) => ({
    role,
    revision: "rev",
    round: 1,
    at: 0,
    result: { summary: "", findings: [], coverage: ["a"] },
  }));
  evidence.push(
    {
      role: "tester",
      revision: "rev",
      round: 1,
      at: 0,
      result: { passed: true, summary: "", commands: [] },
    },
    {
      role: "docs",
      revision: "rev",
      round: 1,
      at: 0,
      result: { summary: "", changes: false },
    },
    {
      role: "triage",
      revision: "rev",
      round: 1,
      at: 0,
      result: { findings: [], complete: true, completionEvidence: "done" },
    },
  );
  return {
    revision: "rev",
    round: 1,
    evidence,
    findings: [],
    reviewPaths: ["a"],
    candidateSnapshot: "snapshot",
    reviewLedger: { rounds: [1], entries: [] },
    documented: true,
  } as unknown as Run;
}

test("coverage identifies missing, duplicate and non-array responses", () => {
  assert.equal(reviewCoverage("quality", ["a"], ["a"]), undefined);
  const incomplete = reviewCoverage("quality", ["a", "b"], ["a", "a", "c"]);
  assert.ok(incomplete);
  assert.match(incomplete, /missing \["b"\]; invalid or duplicate \["a","c"\]/);
  const nonArray = reviewCoverage("quality", [], null);
  assert.ok(nonArray);
  assert.match(nonArray, /coverage is not an array/);
  assert.throws(() => validateReviewPaths(["a"], ["b"]), /Review coverage/);
});

test("finding validation enforces uniqueness and configured limit", () => {
  const f = { id: "x", blocking: true, evidence: "e" };
  assert.doesNotThrow(() => validateFindings([f]));
  assert.throws(() => validateFindings([f, f]), /Invalid review findings/);
  assert.throws(() => validateFindings([f], 0), /Invalid review findings/);
});

test("final gate uses current revision and round and fails closed", () => {
  const s = run();
  assert.doesNotThrow(() => evaluateFinalGate(s, () => plan));
  const tester = s.evidence.find((e) => e.role === "tester");
  assert.ok(tester);
  tester.round = 0;
  assert.throws(() => evaluateFinalGate(s, () => plan), /Missing final evidence: tester/);
});

test("red final gate requires five repairs and finalized verdict", () => {
  const s = run();
  s.delivery = "github";
  s.redDeliveryPolicy = "draft-after-repairs";
  s.completedRepairs = 5;
  const tester = s.evidence.find((e) => e.role === "tester");
  assert.ok(tester);
  tester.result = { passed: false };
  const triage = s.evidence.find((e) => e.role === "triage");
  assert.ok(triage);
  const finding = {
    id: "test-failure",
    blocking: true,
    confirmed: true,
    classification: "valid" as const,
    evidence: "Independent test gate failed",
  };
  s.reviewLedger = {
    rounds: [1],
    entries: [
      {
        round: 1,
        snapshot: "snapshot",
        original: {
          id: finding.id,
          blocking: true,
          severity: "must-fix",
          confirmed: true,
          evidence: finding.evidence,
        },
        decision: finding,
        remediation: [{ status: "open", snapshot: "snapshot", evidence: finding.evidence }],
      },
    ],
  };
  triage.result = { findings: [finding], complete: true, completionEvidence: "done" };
  s.findings = [finding];
  assert.doesNotThrow(() => evaluateFinalGate(s, () => plan));
  assert.throws(() => evaluateFinalGate(s, () => plan, true), /Invalid final findings/);
  s.verificationVerdict = { status: "failed", revision: "other", reason: "failed" };
  assert.throws(() => evaluateFinalGate(s, () => plan, true), /Invalid final findings/);
  s.verificationVerdict = { status: "failed", revision: "rev", reason: "failed" };
  assert.doesNotThrow(() => evaluateFinalGate(s, () => plan, true));
  s.repairs = 5;
  s.completedRepairs = 4;
  assert.throws(() => evaluateFinalGate(s, () => plan), /Invalid final findings/);
  s.completedRepairs = 5;
  for (const policy of [undefined, "block"] as const) {
    if (policy === undefined) {
      delete s.redDeliveryPolicy;
    } else {
      s.redDeliveryPolicy = policy;
    }
    assert.throws(() => evaluateFinalGate(s, () => plan, true), /Invalid final findings/);
  }
});
