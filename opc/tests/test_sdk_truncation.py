"""SDK truncation (card unhobble-w0-sdk-truncation).

Sonnet and Opus 5.5 think before they answer. A thinking block can come first in `content`,
and thinking counts toward `max_tokens`. These rows send the real entry points to a local
HTTP stub through ANTHROPIC_BASE_URL. The stub returns a thinking block first.
Nothing here reaches api.anthropic.com and nothing is billed.
"""

from __future__ import annotations

import asyncio
import inspect
import json
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest.mock import patch

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent))

from scripts.core import rlm_cli  # noqa: E402
from scripts.core.rlm_client import RLMPolicy, rlm_complete  # noqa: E402
from scripts.pageindex import claude_llm  # noqa: E402

WANT_TOKENS = 16384
SONNET = "claude-sonnet-5-5"
HAIKU = "claude-haiku-4-5-20251001"


def _message(content: list[dict], stop_reason: str = "end_turn") -> dict:
    return {
        "id": "msg_stub",
        "type": "message",
        "role": "assistant",
        "model": "stub",
        "content": content,
        "stop_reason": stop_reason,
        "stop_sequence": None,
        "usage": {"input_tokens": 1, "output_tokens": 1},
    }


THINKING_FIRST = [
    {"type": "thinking", "thinking": "step one", "signature": "sig"},
    {"type": "text", "text": "ANSWER"},
]


class _Stub:
    """A local Messages API stand-in. It records each request body and serves one reply."""

    def __init__(self) -> None:
        self.requests: list[dict] = []
        self.reply = _message(THINKING_FIRST)
        stub = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):  # noqa: N802
                body = self.rfile.read(int(self.headers.get("Content-Length", "0")))
                stub.requests.append(json.loads(body))
                data = json.dumps(stub.reply).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def log_message(self, *args):  # silence the test output
                pass

        self.server = HTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_port}"
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)

    def __enter__(self) -> _Stub:
        self.thread.start()
        return self

    def __exit__(self, *exc) -> None:
        self.server.shutdown()
        self.server.server_close()


@pytest.fixture
def stub(monkeypatch):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test-key-not-real")
    with _Stub() as s:
        monkeypatch.setenv("ANTHROPIC_BASE_URL", s.url)
        yield s


# ------------------------------------------------ rlm_client, the real entry point


def test_rlm_complete_returns_the_text_block_when_a_thinking_block_comes_first(stub):
    result = rlm_complete("q", "short context", policy=RLMPolicy(backend="anthropic"))
    assert result.answer == "ANSWER"
    assert result.path == "vanilla-threshold"
    assert len(stub.requests) == 1, "the stub must see exactly one call"


def test_rlm_complete_sends_16384_max_tokens_and_sonnet_5_5_by_default(stub):
    rlm_complete("q", "short context", policy=RLMPolicy(backend="anthropic"))
    sent = stub.requests[0]
    assert sent["max_tokens"] == WANT_TOKENS
    assert sent["model"] == SONNET


def test_rlm_complete_raises_when_the_reply_stopped_at_max_tokens(stub):
    thought = {"type": "thinking", "thinking": "x" * 50, "signature": "s"}
    stub.reply = _message([thought], "max_tokens")
    with pytest.raises(RuntimeError, match="max_tokens"):
        rlm_complete("q", "short context", policy=RLMPolicy(backend="anthropic"))


def test_rlm_complete_raises_when_the_reply_has_no_text_block(stub):
    stub.reply = _message([{"type": "thinking", "thinking": "only thought", "signature": "s"}])
    with pytest.raises(RuntimeError, match="no text block"):
        rlm_complete("q", "short context", policy=RLMPolicy(backend="anthropic"))


def test_rlm_policy_per_turn_cap_is_16384():
    assert RLMPolicy().max_response_tokens == WANT_TOKENS


def test_rlm_complete_default_model_is_sonnet_5_5():
    default = inspect.signature(rlm_complete).parameters["model"].default
    assert default == SONNET


def test_rlm_cli_default_model_is_sonnet_5_5():
    assert rlm_cli._build_parser().get_default("model") == SONNET


def test_rlm_complete_cli_path_child_env_has_no_anthropic_names(monkeypatch):
    """The rlm entry point on the claude_cli backend: no ANTHROPIC_* name reaches `claude -p`."""
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-test-key")
    ok = subprocess.CompletedProcess(
        args=["claude"], returncode=0, stdout='{"result": "ok"}', stderr=""
    )
    with patch("scripts.core.rlm_claude_cli_client.subprocess.run", return_value=ok) as run:
        result = rlm_complete("q", "short context", policy=RLMPolicy(backend="claude_cli"))
    assert result.answer == "ok"
    names = sorted(k for k in run.call_args.kwargs["env"] if k.upper().startswith("ANTHROPIC_"))
    assert names == []


# ------------------------------------------------ pageindex claude_llm, the real entry points


def test_claude_complete_api_path_sends_16384_max_tokens_and_keeps_haiku(stub):
    out = claude_llm.claude_complete("hi", model="haiku", prefer_api=True)
    assert out == "ANSWER"
    assert stub.requests[0]["max_tokens"] == WANT_TOKENS
    assert stub.requests[0]["model"] == HAIKU


def test_claude_complete_async_api_path_sends_16384_max_tokens(stub):
    out = asyncio.run(claude_llm.claude_complete_async("hi", model="sonnet", prefer_api=True))
    assert out == "ANSWER"
    assert stub.requests[0]["max_tokens"] == WANT_TOKENS
    assert stub.requests[0]["model"] == SONNET


def test_pageindex_api_default_model_stays_haiku():
    """Dave's call 12-09: the API default stays Haiku (no spend change on that path)."""
    assert claude_llm.API_DEFAULT_MODEL == "haiku"
    assert claude_llm.API_MODEL_MAP["haiku"] == HAIKU
