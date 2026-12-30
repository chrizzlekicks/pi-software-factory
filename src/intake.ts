import { execute } from "./git.ts";

export type IntakeOptions = {
  start?: string;
  base?: string;
  redDeliveryPolicy?: "block" | "draft-after-repairs";
};

export function parseIntake(input: string): { request: string; options: IntakeOptions } {
  let rest = input.trim();
  const options: IntakeOptions = {};
  while (rest.startsWith("--")) {
    const token = /^(\S+)(?:\s+|$)/.exec(rest);
    if (!token) {
      break;
    }
    if (
      token[1] !== "--" &&
      token[1] !== "--start" &&
      token[1] !== "--base" &&
      token[1] !== "--failed-draft"
    ) {
      break;
    }
    rest = rest.slice(token[0].length);
    if (token[1] === "--") {
      break;
    }
    if (token[1] === "--failed-draft") {
      if (options.redDeliveryPolicy !== undefined) {
        throw new Error("Invalid or duplicate --failed-draft option");
      }
      options.redDeliveryPolicy = "draft-after-repairs";
      continue;
    }
    const key = token[1].slice(2) as "start" | "base";
    const value = /^(\S+)(?:\s+|$)/.exec(rest);
    if (!value?.[1] || value[1].startsWith("--") || options[key] !== undefined) {
      throw new Error(`Invalid or duplicate ${token[1]} option`);
    }
    options[key] = value[1];
    rest = rest.slice(value[0].length);
  }
  if (!rest.trim()) {
    throw new Error("A development request is required");
  }
  return { request: rest.trim(), options };
}

export function canonicalIssueUrl(input: string): string | undefined {
  const match =
    /^https:\/\/github\.com\/([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+)\/issues\/([1-9][0-9]*)\/?$/i.exec(
      input,
    );
  return match ? `https://github.com/${match[1]}/${match[2]}/issues/${match[3]}` : undefined;
}

export async function retrieveIssue(url: string, cwd: string): Promise<string> {
  const result = await execute("gh", ["issue", "view", url, "--json", "title,body,comments"], cwd);
  if (result.code !== 0) {
    throw new Error(`GitHub issue retrieval failed: ${result.stderr}`);
  }
  let issue: unknown;
  try {
    issue = JSON.parse(result.stdout);
  } catch {
    throw new Error("Invalid GitHub issue response");
  }
  if (
    !issue ||
    typeof issue !== "object" ||
    typeof (issue as Record<string, unknown>).title !== "string" ||
    typeof (issue as Record<string, unknown>).body !== "string" ||
    !Array.isArray((issue as Record<string, unknown>).comments)
  ) {
    throw new Error("Invalid GitHub issue response");
  }
  const data = issue as { title: string; body: string; comments: unknown[] };
  if (
    !data.comments.every(
      (comment) =>
        comment &&
        typeof comment === "object" &&
        typeof (comment as Record<string, unknown>).body === "string",
    )
  ) {
    throw new Error("Invalid GitHub issue comments");
  }
  return JSON.stringify({
    title: data.title,
    body: data.body,
    comments: data.comments.map((comment) => (comment as { body: string }).body),
  }).replaceAll("<", "\\u003c");
}
