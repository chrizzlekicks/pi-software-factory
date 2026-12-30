import { execute } from "./git.ts";
import type { Run } from "./state.ts";

export async function prBody(run: Run, subject: string): Promise<string> {
  const root = run.worktree ?? run.repo;
  if (!run.revision) {
    throw new Error("Missing final revision");
  }
  const diff = await execute(
    "git",
    ["diff", "--name-only", "-z", run.baseRevision, run.revision, "--"],
    root,
  );
  if (diff.code !== 0) {
    throw new Error("Cannot determine changed files");
  }
  const files = diff.stdout.split("\0").filter(Boolean);
  const issue = run.sourceIssue;
  const plan = run.plans.at(-1);
  const verdict = run.verificationVerdict;
  const sections: Record<string, string> = {
    changes: `${subject}\n\n${files.length ? files.map((file) => `- ${JSON.stringify(file)}`).join("\n") : "No changed files."}`,
    why: plan?.summary?.trim() ?? "",
    verification:
      verdict && verdict.revision === run.revision
        ? `${verdict.status}: ${verdict.reason}`
        : "Verification status unavailable.",
    concerns: [
      ...new Set(
        [
          ...run.findings
            .filter(
              (finding) =>
                finding.confirmed &&
                finding.blocking &&
                finding.classification !== "false-positive" &&
                finding.classification !== "intentional",
            )
            .map((finding) => finding.evidence.trim()),
          ...(run.reviewLedger?.entries ?? [])
            .filter(
              (entry) =>
                entry.decision.classification === "valid" &&
                entry.remediation.at(-1)?.status !== "fixed",
            )
            .map((entry) => entry.decision.evidence.trim()),
        ].filter(Boolean),
      ),
    ]
      .map((evidence) => `- ${evidence}`)
      .join("\n"),
    issue: issue ? `Source issue: ${issue}` : "",
  };
  let template = "";
  const listTree = async (tree: string) => {
    try {
      const result = await execute("git", ["ls-tree", "-z", tree], root);
      return result.code === 0
        ? result.stdout
            .split("\0")
            .map((entry) =>
              /^(100644|100755|040000) (blob|tree) ([0-9a-f]+)\t([^\n]+)$/.exec(entry),
            )
            .filter((entry) => entry !== null)
        : [];
    } catch {
      return [];
    }
  };
  const rootEntries = await listTree(run.revision);
  for (const directory of [".github", "", "docs"]) {
    const trees = directory
      ? rootEntries.filter(
          (entry) =>
            entry[1] === "040000" && entry[2] === "tree" && entry[4]?.toLowerCase() === directory,
        )
      : [];
    const candidates = directory
      ? (await Promise.all(trees.map((tree) => listTree(tree[3] ?? "")))).flat()
      : rootEntries;
    for (const entry of candidates.filter(
      (candidate) =>
        (candidate[1] === "100644" || candidate[1] === "100755") &&
        candidate[2] === "blob" &&
        candidate[4]?.toLowerCase() === "pull_request_template.md",
    )) {
      try {
        const blob = await execute("git", ["cat-file", "blob", entry[3] ?? ""], root);
        if (blob.code === 0) {
          template = blob.stdout;
          break;
        }
      } catch {
        /* Optional template is unavailable. */
      }
    }
    if (template) {
      break;
    }
  }
  const names: Record<string, string> = {
    changes: "Changes",
    why: "Why",
    verification: "Verification",
    concerns: "Concerns",
    issue: "Source issue",
  };
  const used = new Set<string>();
  const keyFor = (heading: string) => {
    const name = heading
      .trim()
      .toLowerCase()
      .replace(/[:?]+$/, "");
    if (["changes", "summary", "description", "what changed"].includes(name)) {
      return "changes";
    }
    if (["why", "motivation", "context", "reason"].includes(name)) {
      return "why";
    }
    if (["verification", "testing", "tests", "test plan", "how to test"].includes(name)) {
      return "verification";
    }
    if (["concerns", "risks", "notes"].includes(name)) {
      return "concerns";
    }
    if (["issue", "related issue", "source issue"].includes(name)) {
      return "issue";
    }
    return undefined;
  };
  const filled = template
    .replace(/^(#{1,6})[ \t]+([^\n]+)$/gm, (heading, _marks: string, title: string) => {
      const key = keyFor(title);
      if (!key || used.has(key) || !sections[key]) {
        return heading;
      }
      used.add(key);
      return `${heading}\n\n${sections[key]}`;
    })
    .trim();
  const extra = Object.entries(sections)
    .filter(([key, value]) => value && !used.has(key))
    .map(([key, value]) => `## ${names[key]}\n\n${value}`);
  return [filled, ...extra].filter(Boolean).join("\n\n") + "\n";
}
