"""Headless billing scrub, the callers (card billing-scrub-callers).

A `claude -p` child that sees an ANTHROPIC_* key bills the API, not the subscription,
and `--bare` never reads the subscription login. PR 1003 fixed the three runners. These
rows check four more callers: health_check, distill_learning, eval_extraction and
memory_daemon. incremental_extract spawns nothing: it calls distill_learning.
rlm_client.py belongs to card unhobble-w0-sdk-truncation (seat ruling 10:59 CST 12-09).
Nothing here calls the real claude CLI and nothing is billed.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from pathlib import Path
from unittest.mock import MagicMock, patch

sys.path.insert(0, str(Path(__file__).parent.parent))

from scripts import health_check  # noqa: E402
from scripts.core import distill_learning, eval_extraction  # noqa: E402

ANTHROPIC_VARS = {
    "ANTHROPIC_API_KEY": "sk-ant-test-key",
    "ANTHROPIC_AUTH_TOKEN": "test-token",
    "ANTHROPIC_BASE_URL": "http://localhost:9",
}
ISOLATION_FLAGS = ("--settings", "--setting-sources", "--strict-mcp-config")


def _anthropic_names(env: dict) -> list[str]:
    return sorted(k for k in env if k.upper().startswith("ANTHROPIC_"))


def _ok(stdout: str = "[]") -> subprocess.CompletedProcess:
    return subprocess.CompletedProcess(args=["claude"], returncode=0, stdout=stdout, stderr="")


# ---------------------------------------------------------------- distill_learning


def test_distill_child_env_has_no_anthropic_names():
    with (
        patch.dict(os.environ, ANTHROPIC_VARS),
        patch.object(distill_learning.shutil, "which", return_value="claude"),
        patch.object(distill_learning.subprocess, "run", return_value=_ok()) as run,
    ):
        distill_learning.distill(["a harmless lesson candidate"])
        env = run.call_args.kwargs["env"]
    assert _anthropic_names(env) == [], "the old code removed only ANTHROPIC_API_KEY"
    assert env["CCV3_DISTILL_CHILD"] == "1", "the recursion sentinel stays"
    assert "PATH" in {k.upper() for k in env}, "the rest of the env stays"


# ---------------------------------------------------------------- health_check


def test_health_ping_argv_has_no_bare_flag_and_names_the_isolation():
    with patch.object(health_check.subprocess, "run", return_value=_ok('{"result": "ok"}')) as run:
        health_check.check_claude_cli_responsive()
    cmd = run.call_args.args[0]
    argv = cmd if isinstance(cmd, list) else cmd.split()
    assert "--bare" not in argv, "--bare never reads the subscription login"
    for flag in ISOLATION_FLAGS:
        assert flag in argv, flag


def test_health_ping_settings_file_turns_hooks_off():
    with patch.object(health_check.subprocess, "run", return_value=_ok('{"result": "ok"}')) as run:
        health_check.check_claude_cli_responsive()
    cmd = run.call_args.args[0]
    path = Path(cmd[cmd.index("--settings") + 1])
    assert path.is_file(), "a file path, not inline JSON: quotes break through a .cmd launcher"
    assert json.loads(path.read_text(encoding="utf-8"))["disableAllHooks"] is True


def test_health_ping_child_env_has_no_anthropic_names():
    with (
        patch.dict(os.environ, ANTHROPIC_VARS),
        patch.object(health_check.subprocess, "run", return_value=_ok('{"result": "ok"}')) as run,
    ):
        health_check.check_claude_cli_responsive()
        assert _anthropic_names(run.call_args.kwargs["env"]) == []
        assert os.environ["ANTHROPIC_API_KEY"] == "sk-ant-test-key", (
            "the parent env is not changed: the API ping check still reads it"
        )


# ---------------------------------------------------------------- eval_extraction


def test_eval_arm_child_env_has_no_anthropic_names():
    args = argparse.Namespace(
        sample="s.json",
        distill="off",
        no_prefilter=False,
        user_tool_results=False,
    )
    with (
        patch.dict(os.environ, ANTHROPIC_VARS),
        patch.object(eval_extraction.subprocess, "run", return_value=_ok("{}")) as run,
    ):
        eval_extraction.run_arm(args, "opc-dir")
        env = run.call_args.kwargs["env"]
    assert _anthropic_names(env) == []
    assert env["CCV3_DISTILL"] == "0", "the arm variables stay"


# ---------------------------------------------------------------- memory_daemon


def test_memory_daemon_extraction_child_env_has_no_anthropic_names(tmp_path, monkeypatch):
    from scripts.archive import memory_daemon

    projects = tmp_path / ".claude" / "projects" / "C--proj"
    projects.mkdir(parents=True)
    (projects / "session.jsonl").write_text("{}\n", encoding="utf-8")
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: tmp_path))
    proc = MagicMock(pid=4242)
    with (
        patch.dict(os.environ, ANTHROPIC_VARS),
        patch.object(memory_daemon, "log"),
        patch.object(memory_daemon.subprocess, "Popen", return_value=proc) as popen,
    ):
        memory_daemon.extract_memories("sess-1", "C:/proj")
        assert popen.called, "the test must reach the spawn"
        assert _anthropic_names(popen.call_args.kwargs["env"]) == []
    memory_daemon.active_extractions.pop(4242, None)
