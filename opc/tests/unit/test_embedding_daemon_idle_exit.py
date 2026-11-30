"""Tests for embedding-daemon-idle-exit (card embedding-daemon-idle-exit, 2026-11-29).

The memory daemon holds about 1.3 GB working set and about 3.3 GB committed memory for days, while
free memory sits near the 5 GB floor that each pre-pr start needs. The daemon now exits by itself
after an idle time (default 60 minutes, CCV3_EMBED_IDLE_MINUTES). The next client starts it again
through the existing path (ensureDaemonRunning), as it does after a commit-ceiling exit.
Only embed, embed_batch and recall count as activity. A ping does not: sessions ping all day.

Offline: the model is never loaded, no database is used, and the discovery file always points at a
temp path, so no test can touch the live daemon's ~/.claude/run file.
"""

from __future__ import annotations

import json
import os
import sys
import threading
import time
import types
from pathlib import Path
from unittest.mock import MagicMock

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from scripts.core import embedding_daemon as ed

ENV = "CCV3_EMBED_IDLE_MINUTES"


class _StopLoop(BaseException):
    """Ends a watchdog loop in a test. Not KeyboardInterrupt: a stray thread cannot stop pytest."""


@pytest.fixture(autouse=True)
def _isolate(tmp_path, monkeypatch):
    """Temp discovery file, clean drain and exit state, no server, no idle stamp."""
    monkeypatch.setattr(ed, "DAEMON_INFO_PATH", tmp_path / "ccv3-embedding.json")
    events = [
        e
        for e in (getattr(ed, "_DRAINING", None), getattr(ed, "_CEILING_EXIT_STARTED", None))
        if e is not None
    ]
    for e in events:
        e.clear()
    monkeypatch.setattr(ed, "_SERVER", None, raising=False)
    monkeypatch.setattr(ed, "_INFLIGHT", 0, raising=False)
    monkeypatch.setattr(ed, "_LAST_REQUEST_MONO", None, raising=False)
    monkeypatch.delenv(ENV, raising=False)
    yield
    for e in events:
        e.clear()


def _patch_daemon_sleep(monkeypatch, sleep) -> None:
    """Give the daemon module its own time namespace: the patched sleep reaches no other module."""
    names = [k for k in dir(time) if not k.startswith("__")]
    fake = types.SimpleNamespace(**{k: getattr(time, k) for k in names})
    fake.sleep = sleep
    monkeypatch.setattr(ed, "time", fake)


def test_the_default_idle_limit_is_sixty_minutes_and_the_env_value_is_used():
    assert ed.IDLE_EXIT_DEFAULT_MIN == 60
    assert ed._idle_limit_min({}) == 60
    assert ed._idle_limit_min({ENV: ""}) == 60
    assert ed._idle_limit_min({ENV: "30"}) == 30
    assert ed._idle_limit_min({ENV: " 5 "}) == 5


def test_zero_turns_the_idle_exit_off_and_the_tick_never_exits():
    assert ed._idle_limit_min({ENV: "0"}) == 0
    begin = MagicMock()
    assert ed._idle_tick(idle_s=10**6, limit_min=0, inflight=0, begin_exit=begin) is False
    assert not begin.called


@pytest.mark.parametrize("raw", ["abc", "-5", "1.5", "1e3", "sixty"])
def test_a_bad_idle_value_falls_back_to_the_default_and_logs_once(raw, capsys):
    assert ed._idle_limit_min({ENV: raw}) == 60
    err = capsys.readouterr().err
    assert err.count(ENV) == 1
    assert "using 60" in err


def test_the_tick_exits_only_when_idle_long_enough_and_no_request_is_in_work():
    begin = MagicMock(return_value=True)
    limit_s = 60 * 60
    assert ed._idle_tick(idle_s=limit_s - 1, limit_min=60, inflight=0, begin_exit=begin) is False
    assert not begin.called
    assert ed._idle_tick(idle_s=limit_s, limit_min=60, inflight=1, begin_exit=begin) is False
    assert not begin.called
    assert ed._idle_tick(idle_s=limit_s, limit_min=60, inflight=0, begin_exit=begin) is True
    begin.assert_called_once()
    assert begin.call_args.args[:2] == (limit_s, 60)


def test_the_tick_never_raises_and_a_missing_idle_clock_never_exits():
    begin = MagicMock(side_effect=RuntimeError("boom"))
    assert ed._idle_tick(idle_s=None, limit_min=60, inflight=0, begin_exit=begin) is False
    assert ed._idle_tick(idle_s=10**6, limit_min=60, inflight=0, begin_exit=begin) is False


def test_an_admitted_request_restarts_the_idle_clock_and_a_ping_does_not(monkeypatch):
    assert ed._idle_seconds() is None  # no stamp yet: the daemon sets it at startup
    old = time.monotonic() - 7200
    monkeypatch.setattr(ed, "_LAST_REQUEST_MONO", old)
    assert ed._idle_seconds() >= 7200 - 1
    # A ping goes through the handler without admission: the clock keeps running.
    ed._build_ping_response()
    assert ed._idle_seconds() >= 7200 - 1
    assert ed._admit_request() is True
    try:
        assert ed._idle_seconds() < 5
    finally:
        ed._end_request()


def test_a_long_request_is_not_idle_time_the_clock_restarts_when_it_ends(monkeypatch):
    assert ed._admit_request() is True
    # The request ran two hours.
    monkeypatch.setattr(ed, "_LAST_REQUEST_MONO", time.monotonic() - 7200)
    ed._end_request()
    assert ed._idle_seconds() < 5


def test_the_idle_exit_removes_its_own_discovery_file_and_stops():
    ed.DAEMON_INFO_PATH.write_text(json.dumps({"pid": os.getpid(), "port": 2}), encoding="utf-8")
    stop = MagicMock()
    assert ed._begin_idle_exit(3700.0, 60, shutdown=stop, drain_s=0.1) is True
    assert stop.called
    assert not ed.DAEMON_INFO_PATH.exists()


def test_the_idle_exit_keeps_a_discovery_file_of_another_daemon():
    ed.DAEMON_INFO_PATH.write_text(
        json.dumps({"pid": os.getpid() + 100000, "port": 2}), encoding="utf-8"
    )
    assert ed._begin_idle_exit(3700.0, 60, shutdown=MagicMock(), drain_s=0.1) is True
    assert ed.DAEMON_INFO_PATH.exists()


def test_one_exit_at_a_time_idle_and_ceiling_share_the_once_guard():
    stop = MagicMock()
    assert ed._begin_idle_exit(3700.0, 60, shutdown=stop, drain_s=0.1) is True
    assert ed._begin_idle_exit(3800.0, 60, shutdown=stop, drain_s=0.1) is False
    assert ed._begin_ceiling_exit(9000, 8192, shutdown=stop, drain_s=0.1) is False
    assert stop.call_count == 1


def test_a_started_ceiling_exit_blocks_the_idle_exit():
    stop = MagicMock()
    assert ed._begin_ceiling_exit(9000, 8192, shutdown=stop, drain_s=0.1) is True
    assert ed._begin_idle_exit(3700.0, 60, shutdown=stop, drain_s=0.1) is False


def test_an_idle_exit_whose_log_fails_still_stops(monkeypatch):
    def broken_print(*_a, **_k):
        raise OSError("stderr is gone")

    monkeypatch.setattr("builtins.print", broken_print)
    stop = MagicMock()
    assert ed._begin_idle_exit(3700.0, 60, shutdown=stop, drain_s=0.1) is True
    assert stop.called


def test_the_idle_log_line_holds_minutes_only(capsys):
    ed._begin_idle_exit(3725.0, 60, shutdown=MagicMock(), drain_s=0.1)
    err = capsys.readouterr().err
    assert "idle exit" in err
    assert "no request for 62 minutes" in err
    assert "limit 60" in err


def test_the_idle_exit_waits_for_a_request_in_work_then_stops():
    """A request admitted before the drain ends (reply sent) before the stop: the exit cuts none."""
    assert ed._admit_request() is True
    stop = MagicMock()
    t = threading.Thread(
        target=ed._begin_idle_exit, args=(3700.0, 60), kwargs={"shutdown": stop, "drain_s": 5.0}
    )
    t.start()
    time.sleep(0.3)
    assert not stop.called  # still draining: one request in work
    ed._end_request()
    t.join(3)
    assert stop.called


def test_the_watchdog_reads_the_idle_limit_once_and_checks_it_each_tick(monkeypatch):
    ticks = {"n": 0}

    def sleep(_s):
        ticks["n"] += 1
        if ticks["n"] > 3:
            raise _StopLoop

    _patch_daemon_sleep(monkeypatch, sleep)
    monkeypatch.setattr(ed, "_SERVER", object())
    monkeypatch.setattr(ed, "_LAST_REQUEST_MONO", time.monotonic() - 100)
    read = MagicMock(return_value=45)
    tick = MagicMock(return_value=False)
    monkeypatch.setattr(ed, "_idle_limit_min", read)
    monkeypatch.setattr(ed, "_idle_tick", tick)
    monkeypatch.setattr(ed, "_ceiling_tick", MagicMock(return_value=False))
    monkeypatch.setattr(ed, "_recall_watchdog_tick", lambda was: True)
    with pytest.raises(_StopLoop):
        ed._recall_watchdog(interval_s=0)
    assert read.call_count == 1
    assert tick.call_count == 3
    kwargs = tick.call_args.kwargs
    assert kwargs["limit_min"] == 45
    assert 99 <= kwargs["idle_s"] < 200


def test_an_idle_check_that_raises_does_not_stop_the_ceiling_check(monkeypatch):
    ticks = {"n": 0}

    def sleep(_s):
        ticks["n"] += 1
        if ticks["n"] > 2:
            raise _StopLoop

    _patch_daemon_sleep(monkeypatch, sleep)
    monkeypatch.setattr(ed, "_SERVER", object())
    monkeypatch.setattr(ed, "_idle_tick", MagicMock(side_effect=RuntimeError("boom")))
    ceiling = MagicMock(return_value=False)
    monkeypatch.setattr(ed, "_ceiling_tick", ceiling)
    monkeypatch.setattr(ed, "_recall_watchdog_tick", lambda was: True)
    with pytest.raises(_StopLoop):
        ed._recall_watchdog(interval_s=0)
    assert ceiling.call_count == 2
