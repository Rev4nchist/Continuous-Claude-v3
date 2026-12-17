"""The session guard for database urls (card opc-pytest-core-collect, seat ruling 12-15 16:13 CST).

Why: opc/scripts/core modules call load_dotenv(opc/.env, override=True) when they are imported. A
test that sets a dead
database url for the session (the CI dead url) can find that url replaced by the live memory
database after one import
(measured 12-15: CONTINUOUS_CLAUDE_DB_URL became postgresql://localhost:5432/continuous_claude). The
guard fails the whole
session when a url that the session started with has changed by the end of collection or the end of
the run.

Ways it can fail, and the row that catches it:
  a changed url is not reported                                           -> G1, G2
  the report prints a user name or a password                             -> G3
  a key that was unset at the start counts (a normal local run)           -> G4
  a removed url is not reported                                           -> G5
  the plugin is not wired: a changed url still gives exit 0               -> G6, G7
  a key that no test touched fails a clean session                        -> G7
  the real opc/.env override is not caught -> G8 (needs opc/.env: skipped without it)
"""
from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest
from _db_url_guard import DB_URL_KEYS, drift, redact, snapshot

DEAD = "postgresql://127.0.0.1:1/none"
LIVE = "postgresql://someuser:s3cretpw@localhost:5432/continuous_claude"
TESTS_DIR = Path(__file__).resolve().parent.parent
OPC_ROOT = TESTS_DIR.parent


def dead_env(**extra):
    env = {k: DEAD for k in DB_URL_KEYS}
    env.update(extra)
    return env


def test_g1_no_drift_when_nothing_changed():
    before = snapshot(dead_env())
    assert drift(before, dead_env()) == []


def test_g2_a_changed_url_is_reported_by_key_name():
    before = snapshot(dead_env())
    after = dead_env(CONTINUOUS_CLAUDE_DB_URL=LIVE)
    lines = drift(before, after)
    assert len(lines) == 1
    assert "CONTINUOUS_CLAUDE_DB_URL" in lines[0]
    assert "localhost:5432/continuous_claude" in lines[0]
    assert "127.0.0.1:1/none" in lines[0]


def test_g3_the_report_never_holds_a_user_name_or_a_password():
    before = snapshot(dead_env(DATABASE_URL="postgresql://olduser:oldpw@127.0.0.1:1/none"))
    after = dead_env(CONTINUOUS_CLAUDE_DB_URL=LIVE)
    text = "\n".join(drift(before, after)) + redact(LIVE)
    for secret in ("s3cretpw", "someuser", "oldpw", "olduser"):
        assert secret not in text


def test_g4_a_key_unset_at_the_start_is_not_drift():
    before = snapshot({"DATABASE_URL": DEAD})
    after = {"DATABASE_URL": DEAD, "CONTINUOUS_CLAUDE_DB_URL": LIVE}
    assert drift(before, after) == []


def test_g5_a_url_removed_during_the_session_is_drift():
    before = snapshot(dead_env())
    after = dead_env()
    del after["OPC_POSTGRES_URL"]
    lines = drift(before, after)
    assert len(lines) == 1 and "OPC_POSTGRES_URL" in lines[0] and "removed" in lines[0]


def _inner_session(tmp_path, test_body, env_extra=None):
    """Run a real pytest session in a temp folder with the guard registered as a plugin.

    Returns the finished process.
    """
    test_file = tmp_path / "test_inner.py"
    test_file.write_text(test_body, encoding="utf-8")
    env = {k: v for k, v in os.environ.items() if k not in DB_URL_KEYS}
    env.update({k: DEAD for k in DB_URL_KEYS})
    env["PYTHONPATH"] = str(TESTS_DIR)
    env.update(env_extra or {})
    return subprocess.run(
        [
            sys.executable, "-m", "pytest", "-p", "_db_url_guard", "-p", "no:cacheprovider",
            "-q", "--rootdir", str(tmp_path), str(test_file),
        ],
        capture_output=True, text=True, env=env, cwd=str(tmp_path), timeout=120,
    )


def test_g6_a_session_whose_import_changes_a_url_fails_with_exit_3(tmp_path):
    body = (
        "import os\n"
        f"os.environ['CONTINUOUS_CLAUDE_DB_URL'] = {LIVE!r}\n\n"
        "def test_ok():\n    assert True\n"
    )
    r = _inner_session(tmp_path, body)
    out = r.stdout + r.stderr
    assert r.returncode == 3, out
    assert "CONTINUOUS_CLAUDE_DB_URL" in out
    assert "s3cretpw" not in out and "someuser" not in out


def test_g7_a_clean_session_passes(tmp_path):
    r = _inner_session(tmp_path, "def test_ok():\n    assert True\n")
    assert r.returncode == 0, r.stdout + r.stderr


def _opc_root_with_dotenv():
    """The opc folder that holds an opc/.env: this checkout, else the primary checkout.

    A card worktree has no .env (it is not tracked). None when no machine file exists.
    """
    if (OPC_ROOT / ".env").exists():
        return OPC_ROOT
    try:
        common = subprocess.run(
            ["git", "-C", str(OPC_ROOT), "rev-parse", "--path-format=absolute", "--git-common-dir"],
            capture_output=True, text=True, timeout=30, check=True,
        ).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return None
    candidate = Path(common).parent / "opc"
    return candidate if (candidate / ".env").exists() else None


_DOTENV_OPC = _opc_root_with_dotenv()


@pytest.mark.skipif(
    _DOTENV_OPC is None,
    reason="needs an opc/.env (this checkout or the primary one): "
    "the real override is only there on a machine that has it",
)
def test_g8_the_real_dotenv_override_of_recall_learnings_is_caught(tmp_path):
    body = (
        "import sys\n"
        f"sys.path.insert(0, {str(_DOTENV_OPC / 'scripts' / 'core')!r})\n"
        f"sys.path.insert(0, {str(_DOTENV_OPC)!r})\n"
        "import recall_learnings\n\n"
        "def test_ok():\n    assert True\n"
    )
    r = _inner_session(tmp_path, body)
    out = r.stdout + r.stderr
    assert r.returncode == 3, out
    assert "CONTINUOUS_CLAUDE_DB_URL" in out
    assert "@localhost" not in out, "the report must hold no user name or password part of a url"
