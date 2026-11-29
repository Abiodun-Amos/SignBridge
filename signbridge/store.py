"""
Dataset store: where samples live and how to find them.

Layout on disk:
    <root>/samples/<language>/<gloss>/<id>.npz   one file per sample
    <root>/manifest.jsonl                         one line of metadata per sample

The manifest lets you count, filter and split the dataset without opening
thousands of files. This file-based store is for development and small
teams. In production the same interface sits on object storage (S3 or
Cloudflare R2) plus a database; nothing that uses the store needs to know
which backend it is talking to.
"""

import json
from collections import Counter
from pathlib import Path

from .sample import Sample, SampleMeta
from .validation import validate, has_errors


class DatasetStore:
    def __init__(self, root):
        self.root = Path(root)
        self.manifest_path = self.root / "manifest.jsonl"
        (self.root / "samples").mkdir(parents=True, exist_ok=True)

    def path_for(self, meta):
        return self.root / "samples" / meta.language / meta.gloss / f"{meta.id}.npz"

    def add(self, sample, vocabulary=None):
        """Validate, then store. Returns the list of problems found;
        samples with errors are NOT stored."""
        problems = validate(sample, vocabulary)
        if has_errors(problems):
            return problems
        path = self.path_for(sample.meta)
        path.parent.mkdir(parents=True, exist_ok=True)
        sample.save(path)
        with open(self.manifest_path, "a", encoding="utf-8") as f:
            entry = sample.meta.to_dict()
            entry["num_frames"] = sample.num_frames
            entry["channels"] = sample.channels
            entry["warnings"] = [p.code for p in problems]
            f.write(json.dumps(entry) + "\n")
        return problems

    def entries(self, **filters):
        """Manifest entries matching every filter, e.g.
        entries(language='nsl', review='accepted')."""
        if not self.manifest_path.exists():
            return
        with open(self.manifest_path, encoding="utf-8") as f:
            for line in f:
                e = json.loads(line)
                if all(e.get(k) == v for k, v in filters.items()):
                    yield e

    def load(self, entry):
        return Sample.load(self.path_for(SampleMeta.from_dict(
            {k: v for k, v in entry.items() if k not in ("num_frames", "warnings", "channels")})))

    def remove(self, ids):
        """Delete samples by id (files and manifest lines). Returns how many."""
        ids = set(ids)
        if not ids or not self.manifest_path.exists():
            return 0
        keep, removed = [], 0
        with open(self.manifest_path, encoding="utf-8") as f:
            for line in f:
                e = json.loads(line)
                if e["id"] in ids:
                    path = self.root / "samples" / e["language"] / e["gloss"] / f"{e['id']}.npz"
                    path.unlink(missing_ok=True)
                    removed += 1
                else:
                    keep.append(line)
        tmp = self.manifest_path.with_suffix(".tmp")
        tmp.write_text("".join(keep), encoding="utf-8")
        tmp.replace(self.manifest_path)
        return removed

    def stats(self):
        per_lang, per_gloss, signers, review = Counter(), Counter(), {}, Counter()
        for e in self.entries():
            per_lang[e["language"]] += 1
            per_gloss[(e["language"], e["gloss"])] += 1
            signers.setdefault(e["language"], set()).add(e["signer_id"])
            review[e["review"]] += 1
        return {
            "samples": sum(per_lang.values()),
            "per_language": dict(per_lang),
            "signers_per_language": {k: len(v) for k, v in signers.items()},
            "glosses_per_language": dict(Counter(lang for lang, _ in per_gloss)),
            "review": dict(review),
            "animatable": sum(1 for e in self.entries()
                              if {"world", "timestamps"} <= set(e.get("channels", []))),
            "per_gloss": {f"{l}/{g}": n for (l, g), n in sorted(per_gloss.items())},
        }
