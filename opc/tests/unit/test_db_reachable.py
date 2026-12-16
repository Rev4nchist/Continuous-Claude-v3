"""Reachability skip for database tests (card opc-pytest-core-collect, E2-01, 02, 04 and 20).

Four core test files skip only when a database url is UNSET. CI sets a DEAD url
(postgresql://127.0.0.1:1/none), so once the folder
is collected they would not skip: they would fail with ConnectionRefused (measured 12-15: 7 failures
in 4 files, 09-run-dead-core-tests.txt).
The skip must follow whether the database ANSWERS.

Ways it can fail, and the row that catches it:
  a dead url does not skip (the old env-presence guard)                        -> R1, R6
  no url set does not skip                                                     -> R2
  a database that answers is skipped (a skip that hides a real run)            -> R3
  the skip reason prints a user name or a password                             -> R4
  the helper is not a pytest mark (a test cannot use it as a decorator)        -> R5
  the four real files still fail under the CI dead urls                        -> R6
"""
from __future__ import annotations

import os
import socket
import subprocess
import sys
import threading
from pathlib import Path

from scripts.core.tests.db_reachable import requires_database, unreachable_reason

OPC_ROOT = Path(__file__).resolve().parent.parent.parent
DEAD = "postgresql://127.0.0.1:1/none"
URL_KEYS = (
    "OPC_POSTGRES_URL",
    "CONTINUOUS_CLAUDE_DB_URL",
    "DATABASE_URL",
    "POSTGRES_URL",
    "AGENTIC_OS_DATABASE_URL",
    "AGENTICA_POSTGRES_URL",
)
DB_FILES = (
    "scripts/core/tests/test_recall_project_scope.py",
    "scripts/core/tests/test_dedup_project_scope.py",
    "scripts/core/tests/test_dedup_archival_scope.py",
    "scripts/core/tests/test_lazy_memory.py",
)
# These three read os.environ["DATABASE_URL"] (or skipped on it before this card).
STRICT_FILES = (
    "scripts/core/tests/test_recall_project_scope.py",
    "scripts/core/tests/test_dedup_project_scope.py",
    "scripts/core/tests/test_lazy_memory.py",
)


def test_r1_a_dead_url_is_unreachable_and_the_reason_names_host_and_port():
    reason = unreachable_reason({"DATABASE_URL": DEAD})
    assert reason is not None
    assert "127.0.0.1:1" in reason


def test_r2_no_url_set_is_unreachable():
    reason = unreachable_reason({})
    assert reason is not None
    assert "no database url" in reason.lower()


def test_r3_a_database_that_answers_is_not_skipped():
    server = socket.socket()
    try:
        server.bind(("127.0.0.1", 0))
        server.listen(1)
        port = server.getsockname()[1]
        url = f"postgresql://127.0.0.1:{port}/scratch"
        assert unreachable_reason({"DATABASE_URL": url}) is None
    finally:
        server.close()


def test_r4_the_reason_never_holds_a_user_name_or_a_password():
    reason = unreachable_reason({"DATABASE_URL": "postgresql://someuser:s3cretpw@127.0.0.1:1/none"})
    assert reason is not None
    assert "s3cretpw" not in reason and "someuser" not in reason


def test_r5_requires_database_is_a_skipif_mark():
    assert requires_database.mark.name == "skipif"


def test_r7_files_that_read_database_url_skip_when_only_the_other_url_answers():
    """CLI run 3 major: three files skipped on an unset DATABASE_URL before this card. With only
    OPC_POSTGRES_URL set and answering, they must still skip, not fail with a KeyError."""
    server = socket.socket()
    server.bind(("127.0.0.1", 0))
    server.listen(16)

    def close_each_connection():
        while True:
            try:
                conn, _ = server.accept()
            except OSError:
                return
            conn.close()

    thread = threading.Thread(target=close_each_connection, daemon=True)
    thread.start()
    try:
        port = server.getsockname()[1]
        env = {k: v for k, v in os.environ.items() if k not in URL_KEYS}
        env["OPC_POSTGRES_URL"] = f"postgresql://127.0.0.1:{port}/scratch"
        env.update({"HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1"})
        r = subprocess.run(
            [
                sys.executable, "-m", "pytest", *STRICT_FILES,
                "-q", "-rs", "-p", "no:cacheprovider", "-o", "addopts=",
            ],
            capture_output=True, text=True, env=env, cwd=str(OPC_ROOT), timeout=300,
        )
    finally:
        server.close()
    out = r.stdout + r.stderr
    assert r.returncode == 0, out[-3000:]
    assert "DATABASE_URL is not set" in out, out[-3000:]


def test_r6_the_four_database_test_files_skip_and_never_fail_under_the_ci_dead_urls():
    env = {k: v for k, v in os.environ.items() if k not in URL_KEYS}
    env.update({k: DEAD for k in URL_KEYS})
    env.update(
        {"PGHOST": "127.0.0.1", "PGPORT": "1", "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1"}
    )
    # No --timeout flag: pytest-timeout is in the dev extra only, and the pre-pr gate runs `uv run
    # pytest` without it (exit 4, 12-16 run).
    # The subprocess timeout below is the hard stop.
    r = subprocess.run(
        [
            sys.executable, "-m", "pytest", *DB_FILES,
            "-q", "-rs", "-p", "no:cacheprovider", "-o", "addopts=",
        ],
        capture_output=True, text=True, env=env, cwd=str(OPC_ROOT), timeout=300,
    )
    out = r.stdout + r.stderr
    assert r.returncode == 0, out[-3000:]
    assert " failed" not in out.splitlines()[-1], out[-1500:]
    assert "skipped" in out
