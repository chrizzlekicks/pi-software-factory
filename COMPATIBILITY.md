# Compatibility

The extension targets Pi coding agent 1.5.2 slash commands and pi-subagents 0.88.0 structured owned-leaf delegation, launch preflight and capability ceilings. The Pi host packages are wildcard peers (`*`) per Pi's package convention; Pi 1.5.2 is the tested compatibility baseline, not a peer-version pin. pi-subagents is an optional npm peer because it may be loaded from a separate global installation, but remains operationally required and must be installed and loaded separately; set `PI_FACTORY_SUBAGENTS_PATH` if package resolution cannot find it. Runtime preflight requires the configured architect, worker, test-runner, reviewer and docs-auditor agents, authenticated models, the installed factory package skills, and the separately installed ponytail-review skill. Availability depends on the user's Pi configuration. The architect is trusted, not strictly read-only: during planning it can delegate to `scout`, whose permitted `bash` and `write` can run host commands and write output, and web extensions may have side effects or send data externally. Ceilings are inherited by scouts but are not a sandbox. Plan validation and quality gates precede delivery, but planning and implementation run automatically without human approval.

Configure the separately installed architect agent to prioritize the factory structured plan schema. Its resolved tools must provide repository inspection through `read` or `bash`, or include `subagent` with fanout authorized for nested delegation. Web access and nested delegation are optional. The shared launch preflight validates configured extension requirements; the factory does not verify web activation, provider identity, live access, or descendant configuration. If using web research, configure a trusted provider and its tools independently; network or credentials can still fail at runtime. Other planner extensions are trusted too; avoid loading untrusted extensions. The planner ceiling permits only architect, scout and researcher descendants; scout tools remain subject to their own configuration and the inherited ceiling.

Node 24 provides native TypeScript stripping. Git and a configured author/committer identity are required. Requests with a github.com origin use GitHub delivery; requests without an origin use local delivery, and other origins are rejected. GitHub delivery requires authenticated GitHub CLI, a supported github.com origin, a current branch published at its exact local HEAD, and write permissions; it creates a new factory branch and draft PR. Local delivery needs no origin or GitHub CLI. Model authentication remains necessary in either mode. No real GitHub integration has been verified by the local tests. Capability ceilings are not an OS sandbox. Berger is optional and display-only: a best-effort coarse lifecycle display is emitted when its executable is available. The local `pi-factory:phase` event carries exact persisted phases and run ID; state and reports remain authoritative. Pi 1.5.2 uses its host module instances through Jiti virtual modules to load the installed pi-subagents APIs; bundled and unbundled host loading outside the tested CLI remains unverified.

New runs create a retained isolated worktree and factory branch from committed HEAD, leaving original checkout changes untouched. Interrupted or uncertain operations require inspection and are not automatically replayed. `/factory deliver` explicitly reconciles only finalized delivery intent or verifies a completed receipt; it does not resume implementation. GitHub retry requires authentication, an unchanged original remote base and an absent or exact final-SHA task branch; conflicting or closed/merged PRs are refused. Local retry does not use GitHub. Legacy v1 state is not automatically resumed.

For test-rig instructions and validation results, see [Docker test rig](docker/README.md).

For optional delegated web research, configure the built-in pi-subagents `researcher` through `~/.pi/agent/settings.json` (merge into existing settings; replace the path with your installed provider):

```json
{
  "subagents": {
    "agentOverrides": {
      "researcher": {
        "tools": [
          "read",
          "write",
          "web_enable",
          "web_search",
          "source_check",
          "fetch_content",
          "get_search_content"
        ],
        "subagentOnlyExtensions": ["/absolute/path/to/pi-web-access/dist/index.js"]
      }
    }
  }
}
```

This changes fields on the built-in agent, not its research prompt; do not create a researcher agent file. When using this provider, instruct researcher to call `web_enable` first and configure `toolActivation: dynamic` in its `web-search.json`. Architect delegation must allow the descendants it uses (including any `allowedAgents` restriction). Researcher launch and web availability are not checked by factory preflight; project agent overrides can change the resolved configuration.

Factory role schemas and capability policy live in `src/roles.ts`; `roles` remains re-exported from `src/agents.ts` for existing consumers. Role typing does not replace runtime role validation. Candidate-preservation checks are separate from tool ceilings: the tester is read-only and must not change the candidate, while the read-only challenger is not part of that evidence-stage check.
