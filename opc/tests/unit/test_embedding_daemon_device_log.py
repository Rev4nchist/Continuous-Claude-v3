"""Tests for the device log at model load (card mcp-and-embedding-trim, 2026-12-13).

The daemon log line `[embedding] loaded ...` now names the device the model runs on, so a
session can see at once whether bge-large runs on cpu or on a gpu. Offline: a fake
sentence_transformers module stands in, no model is loaded, no database is used.
"""

from __future__ import annotations

import sys
import types
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from scripts.core import embedding_daemon as ed


def _install_fake_model(monkeypatch, device):
    class _Model:
        def __init__(self, name, device=None):
            if device_attr is not _MISSING:
                self.device = device_attr

        def get_sentence_embedding_dimension(self):
            return ed.EMBEDDING_DIM

    fake = types.ModuleType("sentence_transformers")
    fake.SentenceTransformer = _Model
    monkeypatch.setitem(sys.modules, "sentence_transformers", fake)
    monkeypatch.setattr(ed, "_MODEL", None)
    # No thread cap here: the cap would import the real torch. test_embedding_daemon_threads.py covers it.
    monkeypatch.setenv("CCV3_EMBED_THREADS", "0")
    device_attr = device


_MISSING = object()


@pytest.mark.parametrize("device", ["cpu", "cuda:0"])
def test_loaded_line_names_the_device(monkeypatch, capsys, device):
    _install_fake_model(monkeypatch, device)
    ed.load_model()
    err = capsys.readouterr().err
    assert f"(dim={ed.EMBEDDING_DIM})" in err
    assert err.strip().splitlines()[-1].endswith(f" on {device}")


def test_loaded_line_survives_a_model_with_no_device(monkeypatch, capsys):
    _install_fake_model(monkeypatch, _MISSING)
    ed.load_model()
    assert capsys.readouterr().err.strip().splitlines()[-1].endswith(" on unknown")
