"""Atomic write of .claude/knowledge-tree.json (card lazy-tree-atomic-write).

Before the fix, lazy_tree wrote the file with Path.write_text. That call
truncates the file, then writes. A crash or a second writer in the gap leaves a
partial file. After the fix the file is always whole JSON: the writer fills a
temp file in the same folder, then swaps it in with os.replace.
"""
from __future__ import annotations

import json
import os
import sys
import threading
from pathlib import Path
from unittest import mock

import pytest

_CORE_DIR = Path(__file__).resolve().parent.parent / "scripts" / "core"
sys.path.insert(0, str(_CORE_DIR))

import lazy_tree  # noqa: E402

OLD_TREE = {"marker": "old", "children": [{"name": "a"}]}


def _new_tree(tag: str = "new", size: int = 50) -> dict:
    return {"marker": tag, "children": [{"name": f"n{i}", "pad": "x" * 40} for i in range(size)]}


@pytest.fixture
def project(tmp_path):
    tree_path = lazy_tree.get_tree_path(str(tmp_path))
    tree_path.parent.mkdir(parents=True)
    tree_path.write_text(json.dumps(OLD_TREE), encoding="utf-8")
    return tmp_path, tree_path


def _folder_files(tree_path: Path) -> list[str]:
    return sorted(p.name for p in tree_path.parent.iterdir())


def test_interrupted_write_leaves_old_tree_whole(project):
    """Row a: a write cut off half way must not touch the live file."""
    tmp, tree_path = project
    real_write_text = Path.write_text

    def cut_off(self, data, *args, **kwargs):
        real_write_text(self, data[: len(data) // 2], *args, **kwargs)
        raise OSError("disk went away")

    # The crash hits wherever the writer fills its file: write_text on the old
    # code, the flush to disk on the new code.
    with mock.patch.object(lazy_tree, "generate_tree", return_value=_new_tree()):
        with mock.patch.object(Path, "write_text", cut_off):
            with mock.patch.object(os, "fsync", side_effect=OSError("disk went away")):
                lazy_tree.regenerate_tree(str(tmp))

    assert json.loads(tree_path.read_text(encoding="utf-8")) == OLD_TREE
    assert _folder_files(tree_path) == ["knowledge-tree.json"]


def test_failed_swap_leaves_old_tree_and_no_temp_file(project):
    """Rows a and b: a failed os.replace keeps the old file and leaves no temp file."""
    tmp, tree_path = project
    before = _folder_files(tree_path)

    with mock.patch.object(lazy_tree, "generate_tree", return_value=_new_tree()):
        with mock.patch.object(os, "replace", side_effect=OSError("swap failed")):
            lazy_tree.regenerate_tree(str(tmp))

    assert json.loads(tree_path.read_text(encoding="utf-8")) == OLD_TREE
    assert _folder_files(tree_path) == before


def test_successful_write_replaces_tree_and_leaves_no_temp_file(project):
    tmp, tree_path = project
    before = _folder_files(tree_path)

    with mock.patch.object(lazy_tree, "generate_tree", return_value=_new_tree()):
        result = lazy_tree.regenerate_tree(str(tmp))

    assert result["marker"] == "new"
    assert json.loads(tree_path.read_text(encoding="utf-8"))["marker"] == "new"
    assert _folder_files(tree_path) == before


def test_invalidate_marker_reads_back_as_valid_json(project):
    """Row c: the stale marker is whole JSON and keeps the tree body."""
    tmp, tree_path = project

    assert lazy_tree.invalidate_tree(str(tmp)) is True

    data = json.loads(tree_path.read_text(encoding="utf-8"))
    assert data["_stale"] is True
    assert data["marker"] == "old"
    assert "_invalidated_at" in data


def test_interrupted_invalidate_leaves_old_tree_whole(project):
    tmp, tree_path = project
    real_write_text = Path.write_text

    def cut_off(self, data, *args, **kwargs):
        real_write_text(self, data[: len(data) // 2], *args, **kwargs)
        raise OSError("disk went away")

    with mock.patch.object(Path, "write_text", cut_off):
        with mock.patch.object(os, "replace", side_effect=OSError("swap failed")):
            assert lazy_tree.invalidate_tree(str(tmp)) is False

    assert json.loads(tree_path.read_text(encoding="utf-8")) == OLD_TREE


def test_two_writers_never_expose_a_partial_file(project):
    """Two writers plus one reader: every read parses as whole JSON."""
    tmp, tree_path = project
    bad_reads: list[str] = []
    stop = threading.Event()

    def reader():
        while not stop.is_set():
            try:
                text = tree_path.read_text(encoding="utf-8")
            except OSError:
                continue
            try:
                json.loads(text)
            except json.JSONDecodeError:
                bad_reads.append(text[:40])

    def writer(tag: str):
        for _ in range(40):
            lazy_tree.regenerate_tree(str(tmp))

    big_a, big_b = _new_tree("a", 6000), _new_tree("b", 4000)

    def fake_generate(path):
        return big_a if threading.current_thread().name == "wa" else big_b

    with mock.patch.object(lazy_tree, "generate_tree", side_effect=fake_generate):
        r = threading.Thread(target=reader)
        wa = threading.Thread(target=writer, args=("a",), name="wa")
        wb = threading.Thread(target=writer, args=("b",), name="wb")
        r.start()
        wa.start()
        wb.start()
        wa.join()
        wb.join()
        stop.set()
        r.join()

    assert bad_reads == []
    assert json.loads(tree_path.read_text(encoding="utf-8"))["marker"] in {"a", "b"}
    assert _folder_files(tree_path) == ["knowledge-tree.json"]
