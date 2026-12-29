import { strict as assert } from "node:assert";
import { test } from "node:test";

import { evidenceRoles, getRole, preservesCandidate, rolePolicy, roles } from "../src/roles.ts";
import type { Role } from "../src/roles.ts";

test("role policies preserve ceilings and candidate classifications", () => {
  for (const role of Object.keys(roles) as Role[]) {
    const policy = rolePolicy(role);
    assert.equal(preservesCandidate(role), (evidenceRoles as readonly string[]).includes(role));
    assert.deepEqual(
      policy.allowedAgents,
      role === "planner" ? ["architect", "scout", "researcher"] : [roles[role].agent],
    );
    assert.equal(policy.denyExtensions, role !== "planner");
    if (roles[role].readOnly) {
      assert.deepEqual(policy.allowedTools, ["read", "grep", "find", "ls"]);
    }
  }
  assert.deepEqual(rolePolicy("tester").allowedTools, ["read", "grep", "find", "ls"]);
  assert.equal(preservesCandidate("tester"), true);
  assert.equal(preservesCandidate("challenger"), false);
  assert.throws(() => getRole("toString" as Role), /Unknown factory role/);
});
