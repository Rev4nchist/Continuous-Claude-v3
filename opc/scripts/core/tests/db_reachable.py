"""Reachability skip for database tests (card opc-pytest-core-collect, E2-01, 02, 04 and 20).

The old guard skipped a database test only when a url was UNSET. CI sets a DEAD url
(postgresql://127.0.0.1:1/none), so a test that sits in testpaths
would not skip: it would fail with ConnectionRefused. `requires_database` skips when no url is set
or when a set url does not answer a TCP connect.

- It checks the urls these files read: OPC_POSTGRES_URL and DATABASE_URL. Every one that is set must
  answer.
- A file that reads os.environ["DATABASE_URL"] uses `requires_database_url`: it also skips when that
  key is unset, although the other url answers (those files skipped on it before this card).
- It opens a TCP connection only (no login, no query), with a 1 second limit, once when the module
  is imported.
- The reason names scheme-less host and port only. Never a user name or a password.
"""
from __future__ import annotations

import os
import socket
from urllib.parse import urlsplit

import pytest

URL_KEYS = ("OPC_POSTGRES_URL", "DATABASE_URL")


def _host_port(url: str) -> tuple[str | None, int]:
    try:
        parts = urlsplit(url)
        return parts.hostname, parts.port or 5432
    except ValueError:
        return None, 0


def unreachable_reason(
    environ=None, timeout: float = 1.0, required: tuple[str, ...] = ()
) -> str | None:
    """None when every set database url answers a TCP connect (and one is set). Else the reason.

    `required` names keys that must be set, for a file that reads one key directly.
    """
    env = os.environ if environ is None else environ
    for key in required:
        if not env.get(key):
            return f"{key} is not set (this file reads it directly)"
    urls = {key: env[key] for key in URL_KEYS if env.get(key)}
    if not urls:
        return "no database url is set (OPC_POSTGRES_URL, DATABASE_URL)"
    for key, url in urls.items():
        host, port = _host_port(url)
        if not host:
            return f"{key} holds no readable host"
        try:
            socket.create_connection((host, port), timeout=timeout).close()
        except OSError:
            return f"the database in {key} does not answer at {host}:{port}"
    return None


_REASON = unreachable_reason()
requires_database = pytest.mark.skipif(
    _REASON is not None, reason=_REASON or "the database answers"
)
_URL_REASON = unreachable_reason(required=("DATABASE_URL",))
requires_database_url = pytest.mark.skipif(
    _URL_REASON is not None, reason=_URL_REASON or "DATABASE_URL answers"
)
