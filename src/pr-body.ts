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
                entry.decision.confirmed &&
                entry.decision.blocking &&
                entry.remediation.at(-1)?.status === "open",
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
  let inComment = false;
  let fence: { marker: string; length: number } | undefined;
  const filled = template
    .split("\n")
    .map((line) => {
      if (fence) {
        const closing = /^ {0,3}(`+|~+)[ \t]*\r?$/.exec(line);
        if (closing && closing[1]![0] === fence.marker && closing[1]!.length >= fence.length) {
          fence = undefined;
        }
        return line;
      }
      let visible = "";
      let remaining = line;
      while (remaining) {
        if (inComment) {
          const end = remaining.indexOf("-->");
          if (end < 0) {
            break;
          }
          inComment = false;
          remaining = remaining.slice(end + 3);
        } else {
          const start = remaining.indexOf("<!--");
          if (start < 0) {
            visible += remaining;
            break;
          }
          visible += remaining.slice(0, start);
          inComment = true;
          remaining = remaining.slice(start + 4);
        }
      }
      const opening = /^ {0,3}(`{3,}|~{3,})/.exec(visible);
      if (opening) {
        fence = { marker: opening[1]![0]!, length: opening[1]!.length };
        return line;
      }
      const heading = /^(#{1,6})[ \t]+([^\n]+)$/.exec(visible);
      const key = heading && keyFor(heading[2]!);
      if (!key || used.has(key) || !sections[key] || inComment) {
        return line;
      }
      used.add(key);
      return `${line}\n\n${sections[key]}`;
    })
    .join("\n")
    .trim();
  const extra = Object.entries(sections)
    .filter(([key, value]) => value && !used.has(key))
    .map(([key, value]) => `## ${names[key]}\n\n${value}`);
  return (
    (inComment || fence ? [...extra, filled] : [filled, ...extra]).filter(Boolean).join("\n\n") +
    "\n"
  );
}
