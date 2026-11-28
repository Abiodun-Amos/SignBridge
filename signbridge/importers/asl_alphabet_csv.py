"""
Importer for the July 2026 bootstrap dataset: 59,801 single-frame
fingerspelling samples (ASL A-Z + space + del), one hand, 63 columns.

Source: github.com/JaspreetSingh-exe/Sign-Language-Recognition-System
(asl_mediapipe_keypoints_dataset.csv), MIT licence. Credit it wherever
models trained on it are described.

Each row becomes a 1-frame SignBridge sample with only the right_hand
group filled in. Signer identities are unknown, so every row gets the same
placeholder signer id. That matters for evaluation: you cannot do a
proper "unseen signer" test split on this data, which is one more reason
real contributions are the long-term dataset.
"""

import csv

import numpy as np

from ..layout import get_layout
from ..sample import Sample, SampleMeta, Consent

SOURCE = "import:asl_alphabet_v1"
LICENSE = "MIT (JaspreetSingh-exe/Sign-Language-Recognition-System)"
LABEL_TO_GLOSS = {**{c: f"LETTER_{c}" for c in "ABCDEFGHIJKLMNOPQRSTUVWXYZ"},
                  "space": "SPACE", "del": "DEL"}


def iter_samples(csv_path, limit=None):
    layout = get_layout("v1")
    hand = layout.group("right_hand")
    with open(csv_path, newline="", encoding="utf-8") as f:
        reader = csv.reader(f)
        header = next(reader)
        label_col = header.index("label")
        for n, row in enumerate(reader):
            if limit is not None and n >= limit:
                return
            gloss = LABEL_TO_GLOSS.get(row[label_col])
            if gloss is None:
                continue
            frames = np.full((1, layout.num_points, 3), np.nan, dtype=np.float32)
            frames[0, hand.slice(), :] = np.array(row[:63], dtype=np.float32).reshape(21, 3)
            meta = SampleMeta(
                language="asl", gloss=gloss,
                signer_id="asl_alphabet_v1:unknown",
                source=SOURCE,
                consent=Consent(version="imported-public-dataset", scopes=["train", "evaluate"]),
                license=LICENSE,
                dominant_hand="unknown",
                review="accepted",   # already curated by the original author
                capture={"note": "single frame, one hand, from images"},
            )
            yield Sample(frames, meta)
