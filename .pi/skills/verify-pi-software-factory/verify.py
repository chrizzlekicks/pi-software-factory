#!/usr/bin/env python3
"""Run the no-model factory command journeys against a disposable Git repository."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

if len(sys.argv) != 4 or sys.argv[1] not in ("doctor", "status", "deliver-empty"):
    sys.exit("usage: verify.py doctor|status|deliver-empty /absolute/factory/repo /absolute/evidence-dir")
mode, source, evidence = sys.argv[1], Path(sys.argv[2]).resolve(), Path(sys.argv[3]).resolve()
if not (source / "src/index.ts").is_file() or not evidence.is_absolute():
    sys.exit("invalid factory source or evidence directory")
package = json.loads((source / "package.json").read_text())
skills = []
for resource in package.get("pi", {}).get("skills", []):
    directory = source / resource
    if not directory.is_dir():
        sys.exit(f"package skill directory missing: {directory}")
    skill_files = sorted(directory.glob("*/SKILL.md"))
    if not skill_files:
        sys.exit(f"package skill directory is empty: {directory}")
    for skill_file in skill_files:
        match = re.search(r"\A---\s*\nname:\s*([^\s]+)\s*\n", skill_file.read_text())
        if not match:
            sys.exit(f"invalid skill name: {skill_file}")
        skills.append((match.group(1), skill_file))
if len({name for name, _ in skills}) != len(skills):
    sys.exit("duplicate package skill names")
pi = shutil.which("pi")
if not pi:
    sys.exit("pi is not on PATH")
evidence.mkdir(parents=True, exist_ok=True)
with tempfile.TemporaryDirectory(prefix="factory-verify-") as temp:
    root = Path(temp)
    repo, home, agent = (root / name for name in ("repo", "home", "agent"))
    for directory in (repo, home, agent):
        directory.mkdir()
    env = {"PATH": os.environ["PATH"], "HOME": str(home), "LC_ALL": "C", "PI_OFFLINE": "1"}
    def git(*args):
        return subprocess.check_output(["git", "-C", str(repo), *args], env=env, text=True).strip()
    git("init", "-q")
    git("-c", "user.name=Verifier", "-c", "user.email=verify@example.invalid", "commit", "--allow-empty", "-qm", "initial")
    def snapshot():
        state = repo / ".git/pi-factory"
        return {"head": git("rev-parse", "HEAD"), "refs": git("show-ref"),
                "worktrees": git("worktree", "list", "--porcelain"), "status": git("status", "--porcelain"),
                "remotes": git("remote"), "factory_files": sorted(str(p.relative_to(state)) for p in state.rglob("*") if p.is_file()) if state.exists() else []}
    before = snapshot()
    command = [pi, "--mode", "rpc", "--offline", "--agent-dir", str(agent), "--no-session", "--no-extensions", "--no-mcp", "--no-prompt-templates", "--no-context-files", "-e", str(source / "src/index.ts")]
    for _, skill_file in skills:
        command.extend(["--skill", str(skill_file.parent)])
    requests = [{"id": "doctor", "type": "get_commands"}]
    if mode in ("status", "deliver-empty"):
        action = "status" if mode == "status" else "deliver"
        requests.append({"id": mode, "type": "prompt", "message": f"/factory {action}"})
    (evidence / f"{mode}-request.jsonl").write_text("".join(json.dumps(r) + "\n" for r in requests))
    (evidence / f"{mode}-launch.json").write_text(json.dumps({"argv": command, "cwd": str(repo), "env": env}, indent=2) + "\n")
    try:
        result = subprocess.run(command, input="".join(json.dumps(r) + "\n" for r in requests), cwd=repo, env=env, text=True, capture_output=True, timeout=30)
    except subprocess.TimeoutExpired as error:
        for suffix, output in (("stdout.jsonl", error.stdout), ("stderr.txt", error.stderr)):
            (evidence / f"{mode}-{suffix}").write_bytes(output.encode() if isinstance(output, str) else output or b"")
        after = snapshot()
        (evidence / f"{mode}-state.json").write_text(json.dumps({"before": before, "after": after, "exit_code": None, "timed_out": True}, indent=2) + "\n")
        raise
    (evidence / f"{mode}-stdout.jsonl").write_text(result.stdout)
    (evidence / f"{mode}-stderr.txt").write_text(result.stderr)
    after = snapshot()
    (evidence / f"{mode}-state.json").write_text(json.dumps({"before": before, "after": after, "exit_code": result.returncode}, indent=2) + "\n")
    assert result.returncode == 0, f"Pi exited {result.returncode}"
    records = [json.loads(line) for line in result.stdout.splitlines()]
    response = next(r for r in records if r.get("id") == "doctor" and r.get("type") == "response")
    assert response["success"]
    commands = {c["name"]: c for c in response["data"]["commands"]}
    assert Path(commands["factory"]["sourceInfo"]["path"]).resolve() == source / "src/index.ts"
    for name, skill_file in skills:
        assert Path(commands["skill:" + name]["sourceInfo"]["path"]).resolve() == skill_file.resolve()
    assert before == after, "repository, refs, worktrees or factory files changed"
    if mode in ("status", "deliver-empty"):
        assert any(r.get("method") == "notify" and r.get("message") == "Error: No factory run" for r in records)
        assert any(r.get("id") == mode and r.get("type") == "response" and r.get("success") and r.get("data", {}).get("disposition") == "handled" for r in records)
    print(f"{mode}: passed; evidence: {evidence}")
