import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { prBody } from "../src/pr-body.ts";
import type { Run } from "../src/state.ts";

test("prBody reports actual files and failed verification without publishing issue request", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pr-body-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  try {
    git("init", "-q");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    writeFileSync(join(dir, "file"), "before");
    git("add", ".");
    git("commit", "-qm", "base");
    const baseRevision = git("rev-parse", "HEAD");
    writeFileSync(join(dir, "file"), "after");
    git("commit", "-qam", "change");
    const revision = git("rev-parse", "HEAD");
    const run = {
      repo: dir,
      baseRevision,
      revision,
      request: "SECRET ISSUE BODY",
      sourceIssue: "https://github.com/acme/repo/issues/42",
      plans: [{ summary: "Improve behavior" }],
      findings: [],
      verificationVerdict: { status: "failed", revision, reason: "Tests failed" },
    } as unknown as Run;
    const body = await prBody(run, "change");
    assert.match(body, /"file"/);
    assert.match(body, /failed: Tests failed/);
    assert.match(body, /Source issue: https:\/\/github\.com\/acme\/repo\/issues\/42/);
    assert.doesNotMatch(body, /SECRET ISSUE BODY|\b(?:fixes|closes|resolves)\b/i);
    assert.doesNotMatch(body, /## Concerns/);
    for (const status of ["verified", "incomplete"] as const) {
      run.verificationVerdict = { status, revision, reason: "Evidence" };
      assert.match(await prBody(run, "change"), new RegExp(`${status}: Evidence`));
    }
    run.verificationVerdict = { status: "failed", revision, reason: "Tests failed" };
    run.findings = [{ id: "risk", blocking: true, confirmed: true, evidence: "Known concern" }];
    assert.match(await prBody(run, "change"), /## Concerns\n\n- Known concern/);
    mkdirSync(join(dir, ".github"));
    writeFileSync(
      join(dir, ".github", "pull_request_template.md"),
      "## Summary\n<!-- Explain -->\n\n## Testing\n- [ ] checked\n\n## Custom\nKeep this\n",
    );
    git("add", ".github");
    git("commit", "-qm", "template");
    run.revision = git("rev-parse", "HEAD");
    run.verificationVerdict!.revision = run.revision;
    const templated = await prBody(run, "change");
    assert.match(templated, /## Summary\n\nchange\n\n- /);
    assert.match(templated, /## Testing\n\nfailed: Tests failed\n- \[ \] checked/);
    assert.match(templated, /## Custom\nKeep this/);
    assert.equal((templated.match(/failed: Tests failed/g) ?? []).length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("prBody uses only regular committed templates and reports unresolved concerns", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pr-body-tree-"));
  const outside = mkdtempSync(join(tmpdir(), "pr-body-outside-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  try {
    git("init", "-q");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    writeFileSync(join(dir, "file"), "base");
    git("add", ".");
    git("commit", "-qm", "base");
    const baseRevision = git("rev-parse", "HEAD");
    writeFileSync(join(outside, "PULL_REQUEST_TEMPLATE.md"), "## Summary\nEXTERNAL SECRET\n");
    execFileSync("ln", ["-s", outside, join(dir, ".github")]);
    mkdirSync(join(dir, "docs"));
    execFileSync("ln", [
      "-s",
      join(outside, "PULL_REQUEST_TEMPLATE.md"),
      join(dir, "docs", "pull_request_template.md"),
    ]);
    writeFileSync(join(dir, "PULL_REQUEST_TEMPLATE.md"), "## Summary\nCommitted template\n");
    git("add", ".");
    git("commit", "-qm", "final subject");
    const revision = git("rev-parse", "HEAD");
    writeFileSync(join(dir, "PULL_REQUEST_TEMPLATE.md"), "UNCOMMITTED SECRET");
    const entry = (
      evidence: string,
      classification: string,
      status: string,
      severity = "must-fix",
    ) => ({
      original: { severity },
      decision: {
        evidence,
        classification,
        confirmed: classification === "valid",
        blocking: severity === "must-fix",
      },
      remediation: [{ status }],
    });
    const run = {
      repo: dir,
      baseRevision,
      revision,
      plans: [{ summary: "Plan context" }],
      findings: [{ confirmed: true, blocking: true, evidence: "Synthetic blocker" }],
      reviewLedger: {
        entries: [
          entry("Synthetic blocker", "valid", "open"),
          entry("Deferred concern", "valid", "deferred", "nice-to-have"),
          entry("Open optional concern", "valid", "open", "nice-to-have"),
          entry("Open blocker", "valid", "open"),
          entry("Fixed concern", "valid", "fixed"),
          entry("Rejected concern", "false-positive", "open"),
        ],
      },
    } as unknown as Run;
    const body = await prBody(run, "final subject");
    assert.match(body, /## Summary\n\nfinal subject/);
    assert.match(body, /Committed template/);
    assert.match(body, /## Why\n\nPlan context/);
    assert.equal((body.match(/Synthetic blocker/g) ?? []).length, 1);
    assert.match(body, /Open blocker/);
    assert.doesNotMatch(body, /Deferred concern|Open optional concern/);
    assert.doesNotMatch(body, /EXTERNAL SECRET|UNCOMMITTED SECRET|Fixed concern|Rejected concern/);
    git("rm", "-f", "PULL_REQUEST_TEMPLATE.md");
    git("commit", "-qm", "symlinks only");
    run.revision = git("rev-parse", "HEAD");
    const fallback = await prBody(run, "final subject");
    assert.match(fallback, /## Changes/);
    assert.doesNotMatch(fallback, /EXTERNAL SECRET/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("prBody discovers templates without recursively listing unrelated large trees", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pr-body-large-tree-"));
  const git = (args: string[], input?: string) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8", input }).trim();
  try {
    git(["init", "-q"]);
    git(["config", "user.email", "test@example.com"]);
    git(["config", "user.name", "Test"]);
    const blob = git(["hash-object", "-w", "--stdin"], "content");
    const largeTree = git(
      ["mktree"],
      Array.from(
        { length: 55_000 },
        (_, i) => `100644 blob ${blob}\tfile-${String(i).padStart(6, "0")}-${"x".repeat(25)}\n`,
      ).join(""),
    );
    const baseTree = git(["mktree"], `040000 tree ${largeTree}\tunrelated\n`);
    const baseRevision = git(["commit-tree", baseTree], "base\n");
    const template = git(["hash-object", "-w", "--stdin"], "## Summary\nLarge tree template\n");
    const github = git(["mktree"], `100644 blob ${template}\tPULL_REQUEST_TEMPLATE.md\n`);
    const finalTree = git(
      ["mktree"],
      `040000 tree ${github}\t.GITHUB\n040000 tree ${largeTree}\tunrelated\n`,
    );
    const revision = git(["commit-tree", finalTree, "-p", baseRevision], "final\n");
    const run = { repo: dir, baseRevision, revision, plans: [], findings: [] } as unknown as Run;
    assert.match(await prBody(run, "final subject"), /Large tree template/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("prBody appends sections hidden in comments and fenced code", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pr-body-hidden-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  try {
    git("init", "-q");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    writeFileSync(join(dir, "file"), "base");
    git("add", ".");
    git("commit", "-qm", "base");
    const baseRevision = git("rev-parse", "HEAD");
    const template = "<!--\n## Summary\n-->\n\n```md\n## Testing\n```\n\n~~~md\n## Why\n~~~\n";
    writeFileSync(join(dir, "pull_request_template.md"), template);
    git("add", ".");
    git("commit", "-qm", "template");
    const revision = git("rev-parse", "HEAD");
    const run = {
      repo: dir,
      baseRevision,
      revision,
      plans: [{ summary: "Context" }],
      findings: [],
    } as unknown as Run;
    const body = await prBody(run, "Subject");
    assert.ok(body.startsWith(template.trim()));
    assert.match(body, /## Changes\n\nSubject/);
    assert.match(body, /## Why\n\nContext/);
    assert.match(body, /## Verification\n\nVerification status unavailable/);

    for (const ending of ["## Summary <!-- heading", "```md\nunfinished", "~~~md\nunfinished"]) {
      writeFileSync(join(dir, "pull_request_template.md"), `${ending}\n`);
      git("add", ".");
      git("commit", "-qm", "unclosed template");
      run.revision = git("rev-parse", "HEAD");
      const unclosed = await prBody(run, "Subject");
      assert.match(unclosed, /^## Changes\n\nSubject/);
      assert.ok(unclosed.indexOf("## Verification") < unclosed.indexOf(ending));
    }

    writeFileSync(join(dir, "pull_request_template.md"), "## Summary <!-- heading\n-->\n");
    git("add", ".");
    git("commit", "-qm", "closed heading comment");
    run.revision = git("rev-parse", "HEAD");
    const closed = await prBody(run, "Subject");
    assert.match(closed, /## Summary <!-- heading\n-->\n\n## Changes\n\nSubject/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
