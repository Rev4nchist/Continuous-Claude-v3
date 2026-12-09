"""Headless billing scrub (card unhobble-w0-billing-scrub).

A `claude -p` child that sees an ANTHROPIC_* key bills the API, not the subscription,
and `--bare` never reads the subscription login. These rows check the three runners the
card owns: the rlm client, the pageindex wrapper and claude_spawn.
Nothing here calls the real claude CLI and nothing is billed.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent))

from scripts.claude_spawn import _build_spawn_environment  # noqa: E402
from scripts.core.rlm_claude_cli_client import ClaudeCliClient  # noqa: E402
from scripts.pageindex import claude_llm  # noqa: E402

ANTHROPIC_VARS = {
    "ANTHROPIC_API_KEY": "sk-ant-test-key",
    "ANTHROPIC_AUTH_TOKEN": "test-token",
    "ANTHROPIC_BASE_URL": "http://localhost:9",
}
OPT_IN = "CCV3_ALLOW_API_FALLBACK"


def _anthropic_names(env: dict) -> list[str]:
    return sorted(k for k in env if k.upper().startswith("ANTHROPIC_"))


def _ok(stdout: str = '{"result": "ok"}') -> subprocess.CompletedProcess:
    return subprocess.CompletedProcess(args=["claude"], returncode=0, stdout=stdout, stderr="")


# ---------------------------------------------------------------- the child env


def test_rlm_client_child_env_has_no_anthropic_names():
    client = ClaudeCliClient(model_name="sonnet")
    with (
        patch.dict(os.environ, ANTHROPIC_VARS),
        patch("scripts.core.rlm_claude_cli_client.subprocess.run", return_value=_ok()) as run,
    ):
        client.completion("hi")
        assert _anthropic_names(run.call_args.kwargs["env"]) == []
        assert "PATH" in {k.upper() for k in run.call_args.kwargs["env"]}, (
            "the rest of the env must stay"
        )
        assert os.environ["ANTHROPIC_API_KEY"] == "sk-ant-test-key", (
            "the parent env is not changed: the SDK path still reads it"
        )


def test_pageindex_sync_cli_call_child_env_has_no_anthropic_names():
    with (
        patch.dict(os.environ, ANTHROPIC_VARS),
        patch("scripts.pageindex.claude_llm.subprocess.run", return_value=_ok()) as run,
    ):
        claude_llm._cli_call("hi", "sonnet")
        assert _anthropic_names(run.call_args.kwargs["env"]) == []


def test_pageindex_async_cli_call_child_env_has_no_anthropic_names():
    proc = MagicMock(returncode=0)
    proc.communicate = AsyncMock(return_value=(b'{"result": "ok"}', b""))
    with (
        patch.dict(os.environ, ANTHROPIC_VARS),
        patch(
            "scripts.pageindex.claude_llm.asyncio.create_subprocess_exec",
            AsyncMock(return_value=proc),
        ) as spawn,
    ):
        asyncio.run(claude_llm._cli_call_async("hi", "sonnet"))
        assert _anthropic_names(spawn.call_args.kwargs["env"]) == []


def test_claude_spawn_environment_has_no_anthropic_names():
    with patch.dict(os.environ, ANTHROPIC_VARS):
        env = _build_spawn_environment(0, "agent-1", None)
    assert _anthropic_names(env) == []
    assert env["DEPTH_LEVEL"] == "1", "the spawn variables stay"


# ---------------------------------------------------------------- --bare is replaced


def test_rlm_argv_has_no_bare_flag_and_names_the_isolation():
    argv = ClaudeCliClient(model_name="sonnet")._build_argv("hi", None, None)
    assert "--bare" not in argv, "--bare never reads the subscription login"
    for flag in ("--settings", "--setting-sources", "--strict-mcp-config"):
        assert flag in argv, flag


def test_rlm_settings_file_turns_hooks_off():
    argv = ClaudeCliClient(model_name="sonnet")._build_argv("hi", None, None)
    path = Path(argv[argv.index("--settings") + 1])
    assert path.is_file(), "a file path, not inline JSON: quotes break through a .cmd launcher"
    assert json.loads(path.read_text(encoding="utf-8"))["disableAllHooks"] is True


def test_rlm_bare_false_adds_no_isolation_flags():
    argv = ClaudeCliClient(model_name="sonnet", bare=False)._build_argv("hi", None, None)
    assert not {"--bare", "--settings", "--setting-sources", "--strict-mcp-config"} & set(argv)


# ---------------------------------------------------------------- the API fallback is opt-in


def _no_cli_with_key():
    return patch.multiple(claude_llm, _cli_available=MagicMock(return_value=False))


def test_fallback_to_api_is_refused_without_the_opt_in():
    env = {**ANTHROPIC_VARS}
    with (
        _no_cli_with_key(),
        patch.dict(os.environ, env),
        patch.object(claude_llm, "_anthropic_sdk_call") as api,
    ):
        os.environ.pop(OPT_IN, None)
        with pytest.raises(RuntimeError, match=OPT_IN):
            claude_llm.claude_complete("hi")
    api.assert_not_called()


def test_fallback_to_api_runs_with_the_opt_in():
    with (
        _no_cli_with_key(),
        patch.dict(os.environ, {**ANTHROPIC_VARS, OPT_IN: "1"}),
        patch.object(claude_llm, "_anthropic_sdk_call", return_value="API") as api,
    ):
        assert claude_llm.claude_complete("hi") == "API"
    api.assert_called_once()


def test_async_fallback_to_api_is_refused_without_the_opt_in():
    with (
        _no_cli_with_key(),
        patch.dict(os.environ, ANTHROPIC_VARS),
        patch.object(claude_llm, "_anthropic_sdk_call_async", AsyncMock()) as api,
    ):
        os.environ.pop(OPT_IN, None)
        with pytest.raises(RuntimeError, match=OPT_IN):
            asyncio.run(claude_llm.claude_complete_async("hi"))
    api.assert_not_called()


def test_async_fallback_to_api_runs_with_the_opt_in():
    with (
        _no_cli_with_key(),
        patch.dict(os.environ, {**ANTHROPIC_VARS, OPT_IN: "1"}),
        patch.object(claude_llm, "_anthropic_sdk_call_async", AsyncMock(return_value="API")) as api,
    ):
        assert asyncio.run(claude_llm.claude_complete_async("hi")) == "API"
    api.assert_called_once()


def test_prefer_api_still_works_without_the_opt_in():
    # prefer_api is the caller's explicit choice; only the automatic fallback needs the opt-in.
    with (
        _no_cli_with_key(),
        patch.dict(os.environ, ANTHROPIC_VARS),
        patch.object(claude_llm, "_anthropic_sdk_call", return_value="API") as api,
    ):
        os.environ.pop(OPT_IN, None)
        assert claude_llm.claude_complete("hi", prefer_api=True) == "API"
    api.assert_called_once()


# ---------------------------------------------------------------- a claude shim on a temp PATH


@pytest.mark.skipif(sys.platform != "win32", reason="the shim is a .cmd file")
def test_shim_on_path_sees_no_anthropic_names_and_no_bare(tmp_path, monkeypatch):
    seen = tmp_path / "seen.txt"
    (tmp_path / "claude.cmd").write_text(
        f'@echo off\r\nset > "{seen}"\r\necho %* >> "{seen}"\r\necho {{"result": "shim-ok"}}\r\n',
        encoding="utf-8",
    )
    for k, v in ANTHROPIC_VARS.items():
        monkeypatch.setenv(k, v)
    monkeypatch.setenv("PATH", str(tmp_path) + os.pathsep + os.environ["PATH"])
    result = ClaudeCliClient(model_name="sonnet").completion("hi")
    assert result == "shim-ok"
    text = seen.read_text(encoding="utf-8", errors="replace")
    assert not re.search(r"(?im)^ANTHROPIC_", text), "the shim saw an ANTHROPIC_* name"
    assert "--bare" not in text
    assert "--strict-mcp-config" in text
