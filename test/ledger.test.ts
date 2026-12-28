import { strict as assert } from "node:assert";
import { test } from "node:test";

import { Value } from "typebox/value";

import {
  advanceLedger,
  findingCandidates,
  ledgerBlocks,
  validateLedger,
  verifiedRound,
} from "../src/ledger.ts";
import { roles } from "../src/roles.ts";
import type { Evidence, Finding } from "../src/state.ts";

const original = (id = "quality:1"): Finding => ({
  id,
  blocking: true,
  severity: "must-fix",
  path: "src/a.ts",
  issue: "unsafe call",
  evidence: "src/a.ts: unsafe call",
});
const decision = (id = "quality:1"): Finding => ({
  id,
  blocking: true,
  confirmed: true,
  classification: "valid",
  evidence: "Call can fail",
});
const empty = () => ({ rounds: [], entries: [] });

test("recurrence is only a source-independent candidate and does not merge", () => {
  const first = advanceLedger(empty(), 1, "a", [original()], [decision()], []);
  assert.equal(findingCandidates(first, original("security:other")).length, 1);
  assert.equal(
    findingCandidates(first, {
      ...original("external:other"),
      issue: "Unsafe   call",
      evidence: "src/a.ts:43 unsafe call after line moved",
    }).length,
    1,
  );
  assert.equal(
    findingCandidates(first, { ...original(), path: "src/b.ts", evidence: "other" }).length,
    0,
  );
  const legacy = advanceLedger(
    empty(),
    1,
    "a",
    [{ id: "quality:1", blocking: true, severity: "must-fix", evidence: original().evidence }],
    [decision()],
    [],
  );
  assert.equal(findingCandidates(legacy, original("external:other")).length, 1);
  const second = advanceLedger(
    first,
    2,
    "b",
    [original("security:other")],
    [decision("security:other")],
    [{ round: 1, id: "quality:1", status: "open", evidence: "Still present" }],
  );
  assert.equal(second.entries.length, 2);
  assert.equal(ledgerBlocks(second), true);
  validateLedger(second);
});

test("rejected matches stay separate unless explicitly confirmed equivalent", () => {
  const rejected: Finding = {
    ...decision(),
    confirmed: false,
    classification: "false-positive",
    evidence: "Guard prevents the call",
  };
  const first = advanceLedger(empty(), 1, "a", [original()], [rejected], []);
  const uncertain = advanceLedger(first, 2, "b", [original()], [decision()], []);
  assert.equal(uncertain.entries.length, 2);
  assert.equal(ledgerBlocks(uncertain), true);
  const equivalent = {
    ...rejected,
    equivalent: { round: 1, id: "quality:1" },
    identityEvidence: "Same guarded call and input",
  };
  const retained = advanceLedger(first, 2, "b", [original()], [equivalent], []);
  assert.equal(retained.entries[1]?.decision.classification, "false-positive");
  assert.equal(ledgerBlocks(retained), false);
  assert.throws(
    () =>
      advanceLedger(
        first,
        2,
        "b",
        [{ ...original(), newEvidence: "Guard bypassed" }],
        [equivalent],
        [],
      ),
    /equivalent/,
  );
  assert.throws(
    () =>
      advanceLedger(
        first,
        2,
        "b",
        [original()],
        [{ ...equivalent, equivalent: { round: 1, id: "other" } }],
        [],
      ),
    /equivalent/,
  );
  const second = advanceLedger(
    first,
    2,
    "b",
    [{ ...original(), newEvidence: "Guard is bypassed by input X" }],
    [decision()],
    [],
  );
  assert.equal(ledgerBlocks(second), true);
});

test("triage schema accepts fixed claims without evidence", () => {
  const schema = roles.triage.schema as Parameters<typeof Value.Check>[0];
  const result = {
    findings: [],
    resolutions: [{ round: 1, id: "quality:1", status: "fixed" }],
    complete: true,
    completionEvidence: "Complete",
    commitSubject: "fix: repair issue",
  };
  assert.equal(Value.Check(schema, result), true);
  assert.equal(
    Value.Check(schema, { ...result, resolutions: [{ ...result.resolutions[0], evidence: "" }] }),
    true,
  );
  assert.equal(
    Value.Check(schema, { ...result, resolutions: [{ ...result.resolutions[0], evidence: null }] }),
    false,
  );
});

test("fixes require a changed candidate and evidence; recovery validates ledger", () => {
  const first = advanceLedger(empty(), 1, "a", [original()], [decision()], []);
  const resolution = [
    {
      round: 1,
      id: "quality:1",
      status: "fixed" as const,
      evidence: "Test now passes on changed code",
    },
  ];
  assert.equal(ledgerBlocks(advanceLedger(first, 2, "a", [], [], resolution, true)), true);
  assert.equal(ledgerBlocks(advanceLedger(first, 2, "b", [], [], [])), true);
  assert.equal(ledgerBlocks(advanceLedger(first, 2, "b", [], [], resolution)), true);
  for (const evidence of [undefined, "", "  "]) {
    const unsupported = advanceLedger(
      first,
      2,
      "b",
      [],
      [],
      [
        {
          round: 1,
          id: "quality:1",
          status: "fixed",
          ...(evidence === undefined ? {} : { evidence }),
        },
      ],
      true,
    );
    assert.equal(ledgerBlocks(unsupported), true);
    assert.equal(unsupported.entries[0]?.remediation.length, 1);
    validateLedger(unsupported);
  }
  assert.throws(
    () =>
      advanceLedger(first, 2, "b", [], [], [{ ...resolution[0]!, evidence: null as never }], true),
    /resolutions/,
  );
  const second = advanceLedger(first, 2, "b", [], [], resolution, true);
  assert.equal(second.entries[0]?.remediation[1]?.verificationRound, 2);
  assert.equal(ledgerBlocks(second), false);
  validateLedger(JSON.parse(JSON.stringify(second)));
  const corrupt = structuredClone(second);
  corrupt.entries[0]!.remediation[1]!.snapshot = "a";
  assert.throws(() => validateLedger(corrupt), /remediation/);
  const regression = advanceLedger(second, 3, "c", [original()], [decision()], []);
  assert.equal(ledgerBlocks(regression), true);
});

test("candidate identity is optional but explicit identity requires evidence", () => {
  const rejected: Finding = {
    ...decision(),
    confirmed: false,
    classification: "intentional",
    evidence: "Protected by guard",
  };
  const first = advanceLedger(empty(), 1, "a", [original()], [rejected], []);
  assert.throws(
    () =>
      advanceLedger(first, 2, "b", [original()], [{ ...decision(), identity: "uncertain" }], []),
    /identity/,
  );
  const collision = advanceLedger(
    first,
    2,
    "b",
    [original()],
    [{ ...decision(), identity: "distinct", identityEvidence: "Different call site" }],
    [],
  );
  assert.equal(collision.entries.length, 2);
  const uncertain = advanceLedger(
    first,
    2,
    "b",
    [original()],
    [{ ...decision(), identity: "uncertain", identityEvidence: "Cannot identify the call site" }],
    [],
  );
  assert.equal(uncertain.entries.length, 2);
  const next = advanceLedger(
    first,
    2,
    "b",
    [{ ...original(), newEvidence: "A new call site bypasses guard" }],
    [{ ...rejected, newEvidence: "A new call site bypasses guard" }],
    [],
  );
  const recurring = advanceLedger(
    next,
    3,
    "c",
    [{ ...original(), newEvidence: "A new call site bypasses guard" }],
    [decision()],
    [],
  );
  assert.equal(ledgerBlocks(recurring), true);
});

test("fix verification binds all planned commands and tester to the current revision and round", () => {
  const command = { command: "npm", args: ["test"], purpose: "tests" };
  const e = (role: string, result: unknown, round = 2): Evidence => ({
    role,
    result,
    round,
    revision: "revision",
    at: 1,
  });
  const passing = [e("tester", { passed: true }), e("command", { command, code: 0 })];
  assert.equal(verifiedRound(passing, 2, "revision", [command]), true);
  assert.equal(verifiedRound(passing, 3, "revision", [command]), false);
  assert.equal(verifiedRound(passing, 2, "other", [command]), false);
  const withFailure = [...passing, e("command", { command, code: 1 })];
  assert.equal(verifiedRound(withFailure, 2, "revision", [command]), false);
  const failedTest = { ...original("test-failure"), evidence: "Independent test gate failed" };
  const first = advanceLedger(empty(), 1, "a", [failedTest], [decision("test-failure")], []);
  const fixed = [
    { round: 1, id: "test-failure", status: "fixed" as const, evidence: "Tests passed" },
  ];
  assert.equal(
    ledgerBlocks(
      advanceLedger(
        first,
        2,
        "b",
        [],
        [],
        fixed,
        verifiedRound(withFailure, 2, "revision", [command]),
      ),
    ),
    true,
  );
  const repaired = advanceLedger(
    first,
    2,
    "b",
    [],
    [],
    fixed,
    verifiedRound(passing, 2, "revision", [command]),
  );
  assert.equal(repaired.entries[0]?.remediation[1]?.verificationRound, 2);
  assert.equal(
    verifiedRound([e("tester", { passed: false }), passing[1]!], 2, "revision", [command]),
    false,
  );
  assert.equal(
    verifiedRound(
      [passing[0]!, e("command", { command: { ...command, args: ["other"] }, code: 0 })],
      2,
      "revision",
      [command],
    ),
    false,
  );
});

test("optional original blocking does not force a blocker and enums reject arrays", () => {
  const optional = advanceLedger(
    empty(),
    1,
    "a",
    [{ ...original(), severity: "nice-to-have" }],
    [{ ...decision(), blocking: false }],
    [],
  );
  assert.equal(ledgerBlocks(optional), false);
  validateLedger(optional);
  assert.throws(
    () =>
      advanceLedger(
        empty(),
        1,
        "a",
        [{ ...original(), severity: ["must-fix"] as never }],
        [decision()],
        [],
      ),
    /decision/,
  );
  assert.throws(
    () =>
      advanceLedger(
        empty(),
        1,
        "a",
        [original()],
        [{ ...decision(), classification: ["valid"] as never }],
        [],
      ),
    /decision/,
  );
});

test("omitted optional resolutions stay open and invalid references fail closed", () => {
  const first = advanceLedger(
    empty(),
    1,
    "a",
    [{ ...original(), severity: "should-fix" }],
    [{ ...decision(), blocking: false }],
    [],
  );
  const next = advanceLedger(first, 2, "b", [], [], []);
  assert.equal(ledgerBlocks(next), false);
  assert.equal(next.entries[0]?.remediation.at(-1)?.status, "open");
  const invalid = { round: 1, id: "missing", status: "deferred" as const, evidence: "Later" };
  assert.throws(() => advanceLedger(first, 2, "b", [], [], [invalid]), /resolutions/);
  const duplicate = { ...invalid, id: "quality:1" };
  assert.throws(() => advanceLedger(first, 2, "b", [], [], [duplicate, duplicate]), /resolutions/);
  validateLedger(next);
});

test("blocking findings cannot be deferred", () => {
  const first = advanceLedger(empty(), 1, "a", [original()], [decision()], []);
  const next = advanceLedger(
    first,
    2,
    "b",
    [],
    [],
    [{ round: 1, id: "quality:1", status: "deferred", evidence: "Later" }],
  );
  assert.equal(ledgerBlocks(next), true);
  assert.equal(next.entries[0]?.remediation.at(-1)?.status, "open");
});
