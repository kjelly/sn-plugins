#!/usr/bin/env python3
"""Build the Planner Editor browser runtime with Vite."""

from pathlib import Path
import shutil
import subprocess


ROOT = Path(__file__).resolve().parent
DIST = ROOT / "dist"

if DIST.exists():
    shutil.rmtree(DIST)
DIST.mkdir(parents=True, exist_ok=True)
subprocess.run(["npm", "run", "build"], cwd=ROOT, check=True)
