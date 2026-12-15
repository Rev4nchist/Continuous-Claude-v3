"""Tests for the store and index path using the running embedding daemon.

Card embed-store-via-daemon.

Every store or index run (`EmbeddingService("local")`) used to load its own bge-large copy, about
1.3 GB, while the daemon held the first. LocalEmbeddingProvider now tries the daemon first (alive,
ping, model and dimension check, embed) and falls back to the in-process load on any failure.
CCV3_EMBED_VIA_DAEMON=0 keeps the old eager load. The vectors do not change: the daemon returns
what the in-process model returns.

Offline: a fake daemon module and a fake sentence_transformers stand in. No model is loaded, no
socket is opened, no database is used.
"""

from __future__ import annotations

import asyncio
import importlib.abc
import importlib.machinery
import sys
import threading
import time
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from scripts.core.db import embedding_service as es

MODEL = "BAAI/bge-large-en-v1.5"
DIM = 1024
SWITCH = "CCV3_EMBED_VIA_DAEMON"
DAEMON_VEC = [0.25] * DIM
LOCAL_VEC = [0.5] * DIM


class _FakeST(importlib.abc.MetaPathFinder, importlib.abc.Loader):
    """Serves a fake sentence_transformers. Counts imports and model constructions."""

    def __init__(self):
        self.imports = 0
        self.constructed = []
        self.threads = []  # thread id of each model construction
        self.delay = 0.0  # seconds a construction takes (a slow model load)

    def find_spec(self, name, path, target=None):
        if name == "sentence_transformers":
            return importlib.machinery.ModuleSpec(name, self)
        return None

    def create_module(self, spec):
        return None

    def exec_module(self, module):
        self.imports += 1
        owner = self

        class _Model:
            def __init__(self, name, device=None):
                owner.constructed.append((name, device))
                owner.threads.append(threading.get_ident())
                time.sleep(owner.delay)
                self.dim = {"all-MiniLM-L6-v2": 384}.get(name, DIM)

            def get_sentence_embedding_dimension(self):
                return self.dim

            def encode(self, x, convert_to_numpy=True):
                vec = [0.5] * self.dim
                return _Arr(vec if isinstance(x, str) else [vec for _ in x])

        module.SentenceTransformer = _Model


class _Arr:
    def __init__(self, v):
        self.v = v

    def tolist(self):
        return self.v


class _Daemon:
    """A scripted daemon module. Each field is the answer of one daemon call."""

    def __init__(self):
        self.alive = (True, {"port": 1})
        self.ping = {"ready": True, "model": MODEL, "dim": DIM}
        self.embed = {"vector": DAEMON_VEC}
        self.batch = None  # built from the texts when None
        self.calls = []
        self.raise_on = None
        self.fail_on_batch_call = None  # 1-based number of the batch call that answers None
        self.vec_for = None  # text -> vector, to tell the order of the answers

    def daemon_is_alive(self):
        self.calls.append("alive")
        return self.alive

    def ping_daemon(self, timeout_s=2.0):
        self.calls.append(("ping", timeout_s))
        if self.raise_on == "ping":
            raise RuntimeError("boom")
        return self.ping

    def embed_via_daemon(self, text, timeout_s=30.0):
        self.calls.append(("embed", timeout_s))
        if self.raise_on == "embed":
            raise RuntimeError("boom")
        return self.embed

    def embed_batch_via_daemon(self, texts, timeout_s=60.0):
        self.calls.append(("batch", timeout_s, len(texts)))
        n = sum(1 for c in self.calls if isinstance(c, tuple) and c[0] == "batch")
        if self.fail_on_batch_call == n:
            return None
        if self.batch is not None:
            return self.batch
        if self.vec_for is not None:
            return {"vectors": [self.vec_for(t) for t in texts]}
        return {"vectors": [DAEMON_VEC for _ in texts]}


@pytest.fixture(autouse=True)
def _clean(monkeypatch):
    monkeypatch.delenv(SWITCH, raising=False)
    monkeypatch.setattr(es, "_FALLBACK_LOGGED", False, raising=False)


@pytest.fixture
def st(monkeypatch):
    finder = _FakeST()
    monkeypatch.delitem(sys.modules, "sentence_transformers", raising=False)
    monkeypatch.setattr(sys, "meta_path", [finder, *sys.meta_path])
    yield finder
    sys.modules.pop("sentence_transformers", None)


@pytest.fixture
def daemon(monkeypatch):
    d = _Daemon()
    monkeypatch.setattr(es, "_daemon_module", lambda: d, raising=False)
    return d


def _run(coro):
    return asyncio.run(coro)


# ---------- daemon up: no model load in the caller ----------


def test_daemon_up_embed_returns_the_daemon_vector_and_loads_no_model(st, daemon):
    p = es.LocalEmbeddingProvider()
    assert _run(p.embed("hello")) == DAEMON_VEC
    assert st.imports == 0 and st.constructed == []


def test_daemon_up_embed_batch_returns_the_daemon_vectors_in_order(st, daemon):
    daemon.batch = {"vectors": [[float(i)] * DIM for i in range(3)]}
    p = es.LocalEmbeddingProvider()
    assert _run(p.embed_batch(["a", "b", "c"])) == [[0.0] * DIM, [1.0] * DIM, [2.0] * DIM]
    assert st.imports == 0 and st.constructed == []


def test_dimension_is_known_without_a_load(st, daemon):
    assert es.LocalEmbeddingProvider().dimension == DIM
    assert st.imports == 0


def test_ping_timeout_matches_recall_not_a_tight_value(st, daemon):
    # recall_learnings once pinged at 0.2 s; under load the ping timed out, the caller loaded its
    # own model and a hook ran past its budget. 1.5 s is the value recall settled on.
    _run(es.LocalEmbeddingProvider().embed("x"))
    pings = [c for c in daemon.calls if isinstance(c, tuple) and c[0] == "ping"]
    assert pings and 1.0 <= pings[0][1] <= 3.0


def test_empty_batch_asks_nobody(st, daemon):
    assert _run(es.LocalEmbeddingProvider().embed_batch([])) == []
    assert daemon.calls == []


# ---------- one fallback test per reason ----------


def _alive_false(d):
    d.alive = (False, None)


def _ping_none(d):
    d.ping = None


def _not_ready(d):
    d.ping = {"ready": False, "model": MODEL, "dim": DIM}


def _wrong_model(d):
    d.ping = {"ready": True, "model": "BAAI/bge-base-en-v1.5", "dim": 768}


def _wrong_dim(d):
    d.ping = {"ready": True, "model": MODEL, "dim": 768}


def _embed_none(d):
    d.embed = None


def _no_vector(d):
    d.embed = {"error": "x"}


def _bad_length(d):
    d.embed = {"vector": [0.1] * 5}


def _raises(d):
    d.raise_on = "embed"


@pytest.mark.parametrize(
    "reason,setup",
    [
        ("daemon_not_alive", _alive_false),
        ("ping_failed", _ping_none),
        ("model_not_ready", _not_ready),
        ("daemon_model_mismatch", _wrong_model),
        ("daemon_dim_mismatch", _wrong_dim),
        ("embed_failed", _embed_none),
        ("embed_no_vector", _no_vector),
        ("embed_bad_vector", _bad_length),
        ("daemon_error", _raises),
    ],
)
def test_each_fallback_reason_embeds_in_process_with_the_local_vector(st, daemon, reason, setup):
    setup(daemon)
    p = es.LocalEmbeddingProvider()
    assert _run(p.embed("hello")) == LOCAL_VEC
    assert st.constructed == [(MODEL, None)]


def test_batch_with_a_wrong_vector_count_falls_back(st, daemon):
    daemon.batch = {"vectors": [DAEMON_VEC]}
    p = es.LocalEmbeddingProvider()
    assert _run(p.embed_batch(["a", "b"])) == [LOCAL_VEC, LOCAL_VEC]
    assert st.constructed == [(MODEL, None)]


def test_batch_returning_none_falls_back(st, daemon):
    daemon.embed_batch_via_daemon = lambda texts, timeout_s=60.0: None
    p = es.LocalEmbeddingProvider()
    assert _run(p.embed_batch(["a"])) == [LOCAL_VEC]
    assert st.constructed == [(MODEL, None)]


def test_no_daemon_module_falls_back(st, monkeypatch):
    monkeypatch.setattr(es, "_daemon_module", lambda: None, raising=False)
    assert _run(es.LocalEmbeddingProvider().embed("hello")) == LOCAL_VEC
    assert st.constructed == [(MODEL, None)]


def test_the_model_loads_once_across_several_fallback_calls(st, daemon):
    _alive_false(daemon)
    p = es.LocalEmbeddingProvider()
    _run(p.embed("a"))
    _run(p.embed_batch(["b", "c"]))
    assert len(st.constructed) == 1


# ---------- the fallback load runs off the event loop (PR 1086 CLI minor) ----------


def test_the_fallback_model_loads_off_the_event_loop_thread(st, daemon):
    _alive_false(daemon)
    p = es.LocalEmbeddingProvider()

    async def go():
        loop_thread = threading.get_ident()
        await p.embed("a")
        return loop_thread

    loop_thread = asyncio.run(go())
    assert st.threads and loop_thread not in st.threads


def test_the_batch_fallback_model_loads_off_the_event_loop_thread(st, daemon):
    _alive_false(daemon)
    p = es.LocalEmbeddingProvider()

    async def go():
        loop_thread = threading.get_ident()
        await p.embed_batch(["a", "b"])
        return loop_thread

    loop_thread = asyncio.run(go())
    assert st.threads and loop_thread not in st.threads


def test_two_concurrent_fallback_embeds_build_the_model_once(st, daemon):
    _alive_false(daemon)
    st.delay = 0.3  # both calls reach the load while the first one still builds
    p = es.LocalEmbeddingProvider()

    async def go():
        return await asyncio.gather(p.embed("a"), p.embed_batch(["b", "c"]), p.embed("d"))

    got = asyncio.run(go())
    assert len(st.constructed) == 1
    assert got[0] == LOCAL_VEC and got[1] == [LOCAL_VEC, LOCAL_VEC] and got[2] == LOCAL_VEC


def test_the_event_loop_keeps_running_while_the_model_loads(st, daemon):
    _alive_false(daemon)
    st.delay = 0.5
    p = es.LocalEmbeddingProvider()
    stamps = []

    async def ticker():
        stamps.append(time.monotonic())  # the start counts: a load that blocks first shows a gap
        for _ in range(40):
            await asyncio.sleep(0.02)
            stamps.append(time.monotonic())

    async def go():
        await asyncio.gather(p.embed("a"), ticker())

    asyncio.run(go())
    longest_gap = max(b - a for a, b in zip(stamps, stamps[1:]))
    assert longest_gap < 0.25  # a blocked loop shows one gap of about 0.5 s


# ---------- a bulk batch must not hold the daemon (CLI review of this card) ----------
# The daemon encodes one request at a time, first in first out. A recall waits at most 2.5 s for it.
# Measured: 100 short texts hold the daemon 5.4 to 5.8 s, 8 texts 0.5 to 1.0 s. So the daemon batch
# path sends small chunks, and a recall that arrives between two chunks runs between them.


def _batch_sizes(daemon):
    return [c[2] for c in daemon.calls if isinstance(c, tuple) and c[0] == "batch"]


def test_a_bulk_batch_goes_to_the_daemon_in_small_chunks(st, daemon):
    texts = ["x" * (i + 1) for i in range(10)]
    daemon.vec_for = lambda t: [float(len(t))] * DIM
    out = _run(es.LocalEmbeddingProvider().embed_batch(texts))
    sizes = _batch_sizes(daemon)
    assert sum(sizes) == 10 and len(sizes) > 1 and max(sizes) <= 8
    assert out == [[float(i + 1)] * DIM for i in range(10)]  # order kept across chunks
    assert st.imports == 0


def test_the_daemon_is_pinged_once_for_a_whole_batch(st, daemon):
    _run(es.LocalEmbeddingProvider().embed_batch(["t"] * 30))
    pings = [c for c in daemon.calls if isinstance(c, tuple) and c[0] == "ping"]
    assert len(pings) == 1


def test_a_failed_chunk_sends_the_whole_batch_in_process_and_stops_asking(st, daemon):
    daemon.fail_on_batch_call = 2
    texts = ["t"] * 30
    out = _run(es.LocalEmbeddingProvider().embed_batch(texts))
    assert out == [LOCAL_VEC] * 30
    assert len(_batch_sizes(daemon)) == 2  # no third chunk after the failure
    assert st.constructed == [(MODEL, None)]


# ---------- the daemon import is inside the fallback boundary ----------


def test_a_daemon_import_that_raises_is_a_fallback_not_a_failure(st, monkeypatch):
    import builtins

    real_import = builtins.__import__

    def fake_import(name, globals=None, locals=None, fromlist=(), level=0):
        if "embedding_daemon" in (fromlist or ()):
            raise PermissionError("cannot create the run folder")
        return real_import(name, globals, locals, fromlist, level)

    monkeypatch.setattr(builtins, "__import__", fake_import)
    assert es._daemon_module() is None
    assert _run(es.LocalEmbeddingProvider().embed("hello")) == LOCAL_VEC
    assert st.constructed == [(MODEL, None)]


# ---------- the log line ----------


def test_the_fallback_is_logged_once_per_process_with_its_reason(st, daemon, capsys):
    _alive_false(daemon)
    p = es.LocalEmbeddingProvider()
    _run(p.embed("secret text one"))
    _run(p.embed("secret text two"))
    err = capsys.readouterr().err
    assert err.count("daemon_not_alive") == 1
    assert "secret text" not in err


# ---------- the switch and the cases the daemon cannot serve ----------


def test_switch_off_keeps_todays_eager_load_and_never_asks_the_daemon(st, daemon, monkeypatch):
    monkeypatch.setenv(SWITCH, "0")
    p = es.LocalEmbeddingProvider()
    assert st.constructed == [(MODEL, None)]  # loaded at construction, as before
    assert _run(p.embed("hello")) == LOCAL_VEC
    assert daemon.calls == []


@pytest.mark.parametrize("value", ["1", "", "yes"])
def test_any_value_but_zero_leaves_the_daemon_path_on(st, daemon, monkeypatch, value):
    monkeypatch.setenv(SWITCH, value)
    assert _run(es.LocalEmbeddingProvider().embed("hello")) == DAEMON_VEC


def test_a_device_choice_embeds_in_process(st, daemon):
    p = es.LocalEmbeddingProvider(device="cpu")
    assert _run(p.embed("hello")) == LOCAL_VEC
    assert daemon.calls == []
    assert st.constructed == [(MODEL, "cpu")]


def test_a_model_the_daemon_does_not_serve_embeds_in_process(st, daemon):
    p = es.LocalEmbeddingProvider(model="all-MiniLM-L6-v2")
    assert p.dimension == 384
    assert len(_run(p.embed("hello"))) == 384
    assert daemon.calls == []
    assert st.constructed == [("all-MiniLM-L6-v2", None)]


def test_an_unknown_model_loads_at_construction_to_learn_its_dimension(st, daemon):
    p = es.LocalEmbeddingProvider(model="some/new-model")
    assert st.constructed == [("some/new-model", None)]
    assert p.dimension == DIM


def test_embedding_service_local_uses_the_daemon(st, daemon):
    svc = es.EmbeddingService("local")
    assert _run(svc.embed("hello")) == DAEMON_VEC
    assert st.imports == 0
