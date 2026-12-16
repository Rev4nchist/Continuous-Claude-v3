"""Session guard for database urls (card opc-pytest-core-collect, seat ruling 12-15 16:13 CST).

A pytest plugin. It records the database urls the session starts with (the CI dead urls, or a
scratch database a builder set) and fails the whole
session when one of them has changed by the end of collection or by the end of the run. Why:
opc/scripts/core modules call
load_dotenv(opc/.env, override=True) when they are imported. Under the CI dead urls, one import of
recall_learnings turned CONTINUOUS_CLAUDE_DB_URL into
the live memory database (measured 12-15). The load order belongs to card
memory-db-url-one-resolver; this guard keeps any test from reaching the live
database in the meantime.

Rules:
- Only a url that was SET at the start counts. A url unset at the start is the normal local run, and
  nothing here claims it.
- The report holds scheme, host, port and database only. Never a user name or a password.
- A change at collection stops the session at once (exit 3). A change that happens during a test (a
  lazy import) fails the run at the end (exit 3).
"""
from __future__ import annotations

import os
import sys
from urllib.parse import urlsplit

import pytest

DB_URL_KEYS = (
    "OPC_POSTGRES_URL",
    "CONTINUOUS_CLAUDE_DB_URL",
    "DATABASE_URL",
    "POSTGRES_URL",
    "AGENTIC_OS_DATABASE_URL",
    "AGENTICA_POSTGRES_URL",
)
EXIT_CODE = 3

_BEFORE: dict[str, str] = {}


def redact(url: str | None) -> str:
    """scheme://host:port/database, with no user name and no password.

    A url that cannot be read prints no part of itself.
    """
    if not url:
        return "(unset)"
    try:
        parts = urlsplit(url)
        port = f":{parts.port}" if parts.port else ""
        return f"{parts.scheme}://{parts.hostname or ''}{port}{parts.path}"
    except ValueError:
        return "(unreadable url)"


def snapshot(environ=None) -> dict[str, str]:
    """The database urls that are set now."""
    env = os.environ if environ is None else environ
    return {key: env[key] for key in DB_URL_KEYS if env.get(key)}


def drift(before: dict[str, str], environ=None) -> list[str]:
    """One line per url that was set in `before` and is different or gone now."""
    env = os.environ if environ is None else environ
    lines = []
    for key, was in before.items():
        now = env.get(key)
        if now == was:
            continue
        if not now:
            lines.append(f"{key}: removed during the session (it was {redact(was)})")
        else:
            lines.append(f"{key}: changed from {redact(was)} to {redact(now)}")
    return lines


def _message(lines: list[str]) -> str:
    return (
        "database url guard: a url the session started with changed after import "
        "(a load_dotenv override in opc/.env is the known cause). "
        "No test may run against a database the session did not choose.\n  "
        + "\n  ".join(lines)
    )


def pytest_sessionstart(session):  # noqa: ARG001
    _BEFORE.clear()
    _BEFORE.update(snapshot())


def pytest_collection_finish(session):  # noqa: ARG001
    lines = drift(_BEFORE)
    if lines:
        pytest.exit(_message(lines), returncode=EXIT_CODE)


def pytest_sessionfinish(session, exitstatus):
    lines = drift(_BEFORE)
    if lines and exitstatus != EXIT_CODE:
        sys.stderr.write(_message(lines) + "\n")
        session.exitstatus = EXIT_CODE
