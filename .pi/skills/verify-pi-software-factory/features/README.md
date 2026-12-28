# Factory verification map

The primary user surface is Pi's `/factory` command. Start with the skill's isolated doctor; each helper invocation creates its own empty Git repo and Pi instance. Capture actions, notifications, exit status and side effects; report every unexercised entry point and unmet precondition rather than treating another path as proof. Logs and reports may contain secrets.

- [Status](status.md): `/factory` and `/factory status`.
- [Start a task](start.md): `/factory <description>`.
- [Pause, resume and cancel](controls.md): active-run controls.
- [Quality gate and retries](quality-gate.md): active-run evidence, coverage retries and repair cycles (separately authorized live only).
- [Deliver](delivery.md): offline no-run refusal; separately authorized retry or receipt verification.
