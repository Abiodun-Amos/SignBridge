"""The capture web app (capture/) and the Python pipeline must agree.

These tests read an export produced by the browser code itself
(capture/tests/fixtures/export.json, written by `node --test
capture/tests/frames.test.mjs`) and check the generated web files are up to date.
"""
import gzip
import shutil
from pathlib import Path

import numpy as np

from signbridge.importers.capture_json import iter_samples, read_export
from signbridge.store import DatasetStore
from signbridge.validation import validate, has_errors
from signbridge.vocabulary import Vocabulary
from signbridge.web_export import layout_js, vocab_json

ROOT = Path(__file__).resolve().parent.parent
FIXTURE = ROOT / "capture" / "tests" / "fixtures" / "export.json"
VOCAB = Vocabulary.load(ROOT / "vocabulary")


def test_browser_export_imports_as_valid_animatable_sample():
    samples = list(iter_samples(FIXTURE))
    assert len(samples) == 1
    s = samples[0]
    assert s.meta.gloss == "GOOD_MORNING" and s.meta.source == "contribution"
    assert s.frames.shape == (12, 98, 3)
    assert s.animatable and s.blendshapes.shape == (12, 52)
    assert s.timestamps[0] == 0 and np.all(np.diff(s.timestamps) > 0)
    assert not has_errors(validate(s, VOCAB))


def test_gzipped_export_also_imports(tmp_path):
    gz = tmp_path / "rec.json.gz"
    gz.write_bytes(gzip.compress(FIXTURE.read_bytes()))
    assert read_export(gz)["format"] == "signbridge-capture"
    assert len(list(iter_samples(gz))) == 1


def test_import_into_store(tmp_path):
    store = DatasetStore(tmp_path)
    for s in iter_samples(FIXTURE):
        assert not has_errors(store.add(s, VOCAB))
    st = store.stats()
    assert st["samples"] == 1 and st["animatable"] == 1 and st["review"] == {"pending": 1}


def test_generated_web_files_are_up_to_date():
    # If this fails: run `python -m signbridge export-web` and commit the result.
    assert (ROOT / "capture" / "js" / "layout.js").read_text(encoding="utf-8") == layout_js()
    assert (ROOT / "capture" / "vocab.json").read_text(encoding="utf-8") == vocab_json(VOCAB)
