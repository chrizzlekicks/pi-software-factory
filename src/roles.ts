import { MAX_TRIAGE_FINDINGS } from "./state.ts";

const object = (properties: Record<string, unknown>, required = Object.keys(properties)) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const text = { type: "string" },
  flag = { type: "boolean" };
const texts = { type: "array", items: text, maxItems: 64 };
const coverage = {
  type: "array",
  items: text,
  description:
    "Only exact repository-relative changed paths fully reviewed; no descriptions or context paths.",
};
const command = object({ command: text, args: texts, purpose: text });
const severity = { type: "string", enum: ["must-fix", "should-fix", "nice-to-have"] };
const classification = { type: "string", enum: ["valid", "false-positive", "intentional"] };
const finding = object(
  {
    id: text,
    blocking: flag,
    evidence: text,
    severity,
    path: text,
    issue: text,
    newEvidence: text,
  },
  ["id", "blocking", "evidence", "severity", "path", "issue"],
);
const decision = object(
  {
    id: text,
    blocking: flag,
    evidence: text,
    confirmed: flag,
    classification,
    newEvidence: text,
    identity: { type: "string", enum: ["distinct", "uncertain"] },
    identityEvidence: text,
    equivalent: object({ round: { type: "integer" }, id: text }),
    reproduction: command,
  },
  ["id", "blocking", "evidence", "confirmed", "classification"],
);
const findings = { type: "array", items: finding, maxItems: 64 };
type RoleDefinition = { agent: string; readOnly: boolean; schema: unknown; skill?: string };

const worker = {
  agent: "worker",
  readOnly: false,
  schema: object({ summary: text, scopeChange: text }),
};
const reviewBase = { agent: "reviewer", readOnly: true };
const reviewSchema = object({ summary: text, findings, coverage });
const review = { ...reviewBase, skill: "factory-adversarial", schema: reviewSchema };

export const roles = {
  planner: {
    agent: "architect",
    skill: "factory-planning",
    readOnly: false,
    schema: object({
      summary: text,
      tasks: { ...texts, minItems: 1 },
      files: { ...texts, minItems: 1 },
      risks: texts,
      dependencies: texts,
      verification: { type: "array", items: command, minItems: 1, maxItems: 16 },
    }),
  },
  challenger: {
    agent: "oracle",
    skill: "factory-challenge",
    readOnly: true,
    schema: object({ approved: flag, findings: texts }),
  },
  worker,
  repair: worker,
  tester: {
    agent: "test-runner",
    readOnly: false,
    schema: object({ passed: flag, summary: text, commands: { type: "array", items: command } }),
  },
  quality: review,
  security: review,
  ponytail: {
    ...reviewBase,
    skill: "ponytail-review",
    schema: reviewSchema,
  },
  triage: {
    agent: "reviewer",
    skill: "factory-triage",
    readOnly: true,
    schema: object({
      findings: { type: "array", items: decision, maxItems: MAX_TRIAGE_FINDINGS },
      resolutions: {
        type: "array",
        items: object(
          {
            round: { type: "integer" },
            id: text,
            status: { type: "string", enum: ["open", "fixed", "deferred"] },
            evidence: text,
          },
          ["round", "id", "status"],
        ),
      },
      complete: flag,
      completionEvidence: text,
      commitSubject: text,
    }),
  },
  docs: { agent: "docs-auditor", readOnly: true, schema: object({ summary: text, changes: flag }) },
} satisfies Record<string, RoleDefinition>;

export type Role = keyof typeof roles;

export const reviewRoles = ["quality", "security", "ponytail"] as const;
export const evidenceRoles = ["tester", ...reviewRoles, "docs", "triage"] as const;

export function preservesCandidate(role: Role): boolean {
  return (evidenceRoles as readonly Role[]).includes(role);
}

export function rolePolicy(role: Role) {
  const r: RoleDefinition = roles[role];
  return {
    allowedAgents: role === "planner" ? ["architect", "scout", "researcher"] : [r.agent],
    allowedTools:
      role === "planner"
        ? [
            "read",
            "grep",
            "find",
            "ls",
            "bash",
            "write",
            "subagent",
            "web_enable",
            "web_search",
            "source_check",
            "fetch_content",
            "get_search_content",
          ]
        : r.readOnly
          ? ["read", "grep", "find", "ls"]
          : role === "tester"
            ? ["read", "bash"]
            : ["read", "grep", "find", "ls", "bash", "edit", "write"],
    denyExtensions: role !== "planner",
  };
}

export function getRole(role: Role) {
  if (!Object.hasOwn(roles, role)) {
    throw new Error("Unknown factory role");
  }
  return roles[role] as RoleDefinition;
}
