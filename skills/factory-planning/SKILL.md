---
name: factory-planning
description: Ground a factory implementation plan in repository evidence, risks, scope, and verification.
---

Inspect the affected behavior and callers, including legacy and upgrade paths; do not assume a shared helper change covers them. Map each material invariant and risk to implementation steps and observable verification, including runtime isolation and regression coverage where relevant. Identify required environments and block or obtain approval when they are unavailable; do not present fallback evidence as equivalent. Check that the steps satisfy architectural constraints. Do not implement the plan.
