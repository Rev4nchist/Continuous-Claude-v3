"""E2-03 of card opc-pytest-core-collect.

Importing the two project-memory test files must not drop unrelated sys.path entries.

opc/scripts/core/test_project_memory.py and test_project_memory_thorough.py ran, at import,
    sys.path = [p for p in sys.path if 'core' not in p or ...]
That removes every sys.path entry whose text holds the letters "core": the opc/scripts/core entry
that opc/tests/conftest.py adds, and also a repo or
worktree folder such as ".../opc-pytest-core-collect/opc" and any other folder with "core" in its
name. Both files sit outside testpaths today, so a shared
run never imports them. Moving them into testpaths would, and every later bare import would then
depend on what they dropped.

Ways it can fail, and the row that catches it:
  an unrelated sys.path entry with "core" in its name is dropped at import      -> P1 (both files)
  the file does not import at all in the probe (a missing dependency) -> P1 (it asserts imported
  first)
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

OPC_ROOT = Path(__file__).resolve().parent.parent.parent
CORE_DIR = OPC_ROOT / "scripts" / "core"
DEAD = "postgresql://127.0.0.1:1/none"
URL_KEYS = (
    "OPC_POSTGRES_URL",
    "CONTINUOUS_CLAUDE_DB_URL",
    "DATABASE_URL",
    "POSTGRES_URL",
    "AGENTIC_OS_DATABASE_URL",
    "AGENTICA_POSTGRES_URL",
)

PROBE = r"""
import importlib.util, json, sys, tempfile
from pathlib import Path
path = Path(sys.argv[1])
sentinel = tempfile.mkdtemp(prefix="zz-core-sentinel-")
other = tempfile.mkdtemp(prefix="zz-other-")
sys.path.insert(0, sentinel)
sys.path.insert(0, other)
out = {"imported": False, "error": ""}
try:
    spec = importlib.util.spec_from_file_location("probe_" + path.stem, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    out["imported"] = True
except Exception as exc:  # noqa: BLE001
    out["error"] = type(exc).__name__ + ": " + str(exc)[:200]
out["sentinel_kept"] = sentinel in sys.path
out["other_kept"] = other in sys.path
print("PROBE " + json.dumps(out))
"""


def _run_probe(tmp_path, filename):
    script = tmp_path / "probe.py"
    script.write_text(PROBE, encoding="utf-8")
    env = {k: v for k, v in os.environ.items() if k not in URL_KEYS}
    env.update({k: DEAD for k in URL_KEYS})
    env.update({"HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1"})
    r = subprocess.run(
        [sys.executable, str(script), str(CORE_DIR / filename)],
        capture_output=True, text=True, env=env, cwd=str(tmp_path), timeout=180,
    )
    lines = [ln for ln in r.stdout.splitlines() if ln.startswith("PROBE ")]
    assert lines, f"the probe printed no result: {r.stdout}{r.stderr}"
    return json.loads(lines[-1][len("PROBE "):])


@pytest.mark.parametrize("filename", ["test_project_memory.py", "test_project_memory_thorough.py"])
def test_p1_importing_a_project_memory_test_file_keeps_unrelated_sys_path_entries(
    tmp_path, filename
):
    got = _run_probe(tmp_path, filename)
    assert got["imported"], f"{filename} did not import in the probe: {got['error']}"
    assert got["other_kept"], "an entry with no 'core' in its name was dropped"
    assert got["sentinel_kept"], (
        f"{filename} dropped a sys.path entry whose folder name holds 'core'"
    )
