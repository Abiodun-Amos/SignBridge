"""
Command line tool.

    python -m signbridge stats      --data data/
    python -m signbridge validate   --data data/
    python -m signbridge vocab      --language nsl
    python -m signbridge translate  --language nsl "thank you doctor"
    python -m signbridge import-asl-alphabet path/to/asl_landmarks.csv --data data/
"""

import argparse
import json
import sys
import warnings
from pathlib import Path

from .store import DatasetStore
from .vocabulary import Vocabulary
from .validation import validate

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_VOCAB = ROOT / "vocabulary"


def main(argv=None):
    p = argparse.ArgumentParser(prog="signbridge")
    p.add_argument("--vocab", default=str(DEFAULT_VOCAB))
    sub = p.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("stats"); s.add_argument("--data", default="data")
    s.add_argument("--per-gloss", action="store_true")
    v = sub.add_parser("validate"); v.add_argument("--data", default="data")
    vo = sub.add_parser("vocab"); vo.add_argument("--language", default="nsl")
    t = sub.add_parser("translate"); t.add_argument("--language", default="nsl"); t.add_argument("text")
    i = sub.add_parser("import-asl-alphabet"); i.add_argument("csv"); i.add_argument("--data", default="data")
    i.add_argument("--limit", type=int)

    a = p.parse_args(argv)
    vocab = Vocabulary.load(a.vocab)
    warnings.filterwarnings("ignore", category=RuntimeWarning)

    if a.cmd == "stats":
        st = DatasetStore(a.data).stats()
        if not a.per_gloss:
            st.pop("per_gloss")
        print(json.dumps(st, indent=2))

    elif a.cmd == "validate":
        store, bad = DatasetStore(a.data), 0
        for e in store.entries():
            problems = validate(store.load(e), vocab)
            if problems:
                bad += 1
                print(e["id"], [f"{p.level}:{p.code}" for p in problems])
        print(f"done; {bad} samples with problems")

    elif a.cmd == "vocab":
        lv = vocab.languages[a.language]
        verified = sum(e.verified for e in lv.entries.values())
        print(f"{lv.name}: {len(lv.entries)} signs, {verified} verified")
        for e in lv.entries.values():
            print(f"  {e.gloss:<12} {e.kind:<7} {e.motion:<8} {'verified' if e.verified else '-':<8} {', '.join(e.english)}")

    elif a.cmd == "translate":
        print(json.dumps(vocab.plan_signs(a.language, a.text), indent=2))

    elif a.cmd == "import-asl-alphabet":
        from .importers.asl_alphabet_csv import iter_samples
        store, added, rejected = DatasetStore(a.data), 0, 0
        for sample in iter_samples(a.csv, a.limit):
            problems = store.add(sample, vocab)
            if any(p.level == "error" for p in problems):
                rejected += 1
            else:
                added += 1
            if (added + rejected) % 5000 == 0:
                print(f"  {added + rejected:,} processed...", file=sys.stderr)
        print(f"imported {added:,} samples, rejected {rejected:,}")


if __name__ == "__main__":
    main()
