"""Tests for the embedding thread cap (card mcp-and-embedding-trim, 2026-12-13).

Measured in the 11:01 CST slot: one 20-text batch used 8.98 CPU-s with no cap and 2.69 CPU-s with
6 threads and a passive OpenMP wait, with the same vectors (max difference 0.0). The daemon now sets
the cap before torch loads. CCV3_EMBED_THREADS sets the count; 0 turns the cap off.

Offline: fake sentence_transformers and torch modules stand in, no model is loaded, no database is
used. The finder in _FakeImports records the environment at the moment sentence_transformers is
imported, because the OpenMP runtime reads OMP_* when torch loads, not later.
"""

from __future__ import annotations

import importlib.abc
import importlib.machinery
import os
import sys
import types
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from scripts.core import embedding_daemon as ed

ENV = "CCV3_EMBED_THREADS"


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch):
    for name in (ENV, "OMP_WAIT_POLICY", "OMP_NUM_THREADS"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(ed, "_THREADS_WARNED", False, raising=False)
    monkeypatch.setattr(ed, "_MODEL", None)


class _FakeImports(importlib.abc.MetaPathFinder, importlib.abc.Loader):
    """Serves a fake sentence_transformers and records os.environ at the moment it is imported."""

    def __init__(self):
        self.env_at_import = None

    def find_spec(self, name, path, target=None):
        if name == "sentence_transformers":
            return importlib.machinery.ModuleSpec(name, self)
        return None

    def create_module(self, spec):
        return None

    def exec_module(self, module):
        self.env_at_import = {
            "OMP_WAIT_POLICY": os.environ.get("OMP_WAIT_POLICY"),
            "OMP_NUM_THREADS": os.environ.get("OMP_NUM_THREADS"),
        }

        class _Model:
            device = "cpu"

            def __init__(self, name, device=None):
                pass

            def get_sentence_embedding_dimension(self):
                return ed.EMBEDDING_DIM

        module.SentenceTransformer = _Model


@pytest.fixture
def fakes(monkeypatch):
    finder = _FakeImports()
    monkeypatch.delitem(sys.modules, "sentence_transformers", raising=False)
    monkeypatch.setattr(sys, "meta_path", [finder, *sys.meta_path])
    calls = []
    torch = types.ModuleType("torch")
    torch.set_num_threads = calls.append
    monkeypatch.setitem(sys.modules, "torch", torch)
    yield types.SimpleNamespace(finder=finder, set_num_threads_calls=calls)
    sys.modules.pop("sentence_transformers", None)


# ---------- _embed_threads ----------


def test_default_is_six_when_unset():
    assert ed._embed_threads({}) == 6


@pytest.mark.parametrize("raw,want", [("4", 4), (" 2 ", 2), ("0", 0), ("", 6), ("   ", 6)])
def test_env_value_is_read(raw, want, monkeypatch):
    # The cap must not depend on the host: pretend it has many cores.
    monkeypatch.setattr(ed, "_cpu_count", lambda: 64, raising=False)
    assert ed._embed_threads({ENV: raw}) == want


@pytest.mark.parametrize("raw", ["abc", "-2", "3.5", "6 threads", "٣"])
def test_bad_value_uses_default_and_logs_once(raw, capsys):
    assert ed._embed_threads({ENV: raw}) == 6
    assert ed._embed_threads({ENV: raw}) == 6
    err = capsys.readouterr().err
    assert err.count(ENV) == 1
    assert raw not in err  # the bad value itself is never echoed


@pytest.mark.parametrize("raw", ["9999", "1000000000", "99999999999999999999"])
def test_a_value_above_the_core_count_is_capped_and_logged_once(raw, monkeypatch, capsys):
    monkeypatch.setattr(ed, "_cpu_count", lambda: 8, raising=False)
    assert ed._embed_threads({ENV: raw}) == 8
    assert ed._embed_threads({ENV: raw}) == 8
    err = capsys.readouterr().err
    assert err.count(ENV) == 1
    assert raw not in err  # the value itself is never echoed


def test_a_value_at_or_below_the_core_count_is_not_capped_and_logs_nothing(monkeypatch, capsys):
    monkeypatch.setattr(ed, "_cpu_count", lambda: 8, raising=False)
    assert ed._embed_threads({ENV: "8"}) == 8
    assert ed._embed_threads({ENV: "3"}) == 3
    assert capsys.readouterr().err == ""


def test_zero_stays_zero_whatever_the_core_count(monkeypatch):
    monkeypatch.setattr(ed, "_cpu_count", lambda: 2, raising=False)
    assert ed._embed_threads({ENV: "0"}) == 0


def test_the_core_count_is_at_least_one():
    assert ed._cpu_count() >= 1


def test_reads_process_env_when_no_mapping_given(monkeypatch):
    # The cap must not depend on the host: pretend it has many cores.
    monkeypatch.setattr(ed, "_cpu_count", lambda: 64, raising=False)
    monkeypatch.setenv(ENV, "3")
    assert ed._embed_threads() == 3


# ---------- load_model ----------


def test_cap_is_set_before_sentence_transformers_is_imported(fakes):
    ed.load_model()
    assert fakes.finder.env_at_import == {"OMP_WAIT_POLICY": "PASSIVE", "OMP_NUM_THREADS": "6"}


def test_torch_thread_count_is_set_after_import(fakes):
    ed.load_model()
    assert fakes.set_num_threads_calls == [6]


def test_env_value_sets_the_count(fakes, monkeypatch):
    # The cap must not depend on the host: pretend it has many cores.
    monkeypatch.setattr(ed, "_cpu_count", lambda: 64, raising=False)
    monkeypatch.setenv(ENV, "4")
    ed.load_model()
    assert fakes.finder.env_at_import["OMP_NUM_THREADS"] == "4"
    assert fakes.set_num_threads_calls == [4]


def test_zero_means_no_cap_at_all(fakes, monkeypatch):
    monkeypatch.setenv(ENV, "0")
    ed.load_model()
    assert fakes.finder.env_at_import == {"OMP_WAIT_POLICY": None, "OMP_NUM_THREADS": None}
    assert fakes.set_num_threads_calls == []


def test_a_value_the_user_already_set_is_kept(fakes, monkeypatch):
    monkeypatch.setenv("OMP_NUM_THREADS", "3")
    monkeypatch.setenv("OMP_WAIT_POLICY", "ACTIVE")
    ed.load_model()
    assert fakes.finder.env_at_import == {"OMP_WAIT_POLICY": "ACTIVE", "OMP_NUM_THREADS": "3"}
