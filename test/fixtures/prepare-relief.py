#!/usr/bin/env python3
"""Publish synthetic terrain at a known QLD tile for the native smoke test."""
import importlib.util
from pathlib import Path
import tempfile
import sys
spec=importlib.util.spec_from_file_location('tests',Path(__file__).resolve().parents[1]/'relief-preparation.test.py')
tests=importlib.util.module_from_spec(spec); spec.loader.exec_module(tests)
for provider, tile in [('qld', (15, 30258, 19054)), ('nsw', (15, 30065, 19647))]:
    with tempfile.TemporaryDirectory() as tmp:
        source, _, _=tests.fixture(Path(tmp), tile=tile, provider=provider)
        tests.relief.prepare(tests.args(source, Path(sys.argv[1] if len(sys.argv)>1 else '/data/relief')))
