"""
Sample: one recording of one sign by one person.

Every sample is a SEQUENCE of frames, even for a still handshape like the
letter A (that is just a sequence of near-identical frames). Storing
sequences from the start removes the July prototype's biggest limit:
motion signs (J, Z and most real words) were impossible to learn from
single frames.

What is stored: landmark coordinates only, never video. A contributor's
face and room are never uploaded or kept. That is a privacy promise and
also keeps uploads tiny (about 1 KB per frame) on Nigerian mobile data.

File format: one compressed .npz per sample holding
    frames : float32 array [T, num_points, 3]   (x, y, z; NaN = not detected)
    meta   : JSON string with everything else
"""

import json
import uuid
from dataclasses import dataclass, field, asdict
from datetime import datetime, timezone

import numpy as np

from .layout import get_layout, mirror_permutation, CURRENT

REVIEW_STATES = ("pending", "accepted", "rejected")
DOMINANT_HANDS = ("right", "left", "unknown")
CONSENT_SCOPES = ("train", "evaluate", "publish")


@dataclass
class Consent:
    """What the contributor agreed to, captured at recording time.

    version: which consent text they saw (texts live in docs/consent/).
    scopes:  "train"    - may be used to train SignBridge models
             "evaluate" - may be used to test models
             "publish"  - may be released in a public open dataset
    """
    version: str
    scopes: list

    def allows(self, scope):
        return scope in self.scopes


@dataclass
class SampleMeta:
    language: str            # e.g. "nsl", "asl", "hsl" (Hausa Sign Language)
    gloss: str               # vocabulary id, e.g. "HELLO", "LETTER_A"
    signer_id: str           # pseudonymous id, never a real name
    source: str              # "contribution" or "import:<dataset>"
    consent: Consent
    license: str             # license this sample may be used under
    fps: float = 30.0
    dominant_hand: str = "unknown"
    layout_version: str = CURRENT
    review: str = "pending"
    capture: dict = field(default_factory=dict)   # device, app version, ...
    id: str = field(default_factory=lambda: uuid.uuid4().hex)
    created_at: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat())

    def to_dict(self):
        return asdict(self)

    @classmethod
    def from_dict(cls, d):
        d = dict(d)
        d["consent"] = Consent(**d["consent"])
        return cls(**d)


class Sample:
    def __init__(self, frames, meta: SampleMeta):
        self.frames = np.asarray(frames, dtype=np.float32)
        self.meta = meta

    @property
    def num_frames(self):
        return self.frames.shape[0]

    # --- persistence -------------------------------------------------------
    def save(self, path):
        np.savez_compressed(path, frames=self.frames,
                            meta=np.array(json.dumps(self.meta.to_dict())))

    @classmethod
    def load(cls, path):
        with np.load(path, allow_pickle=False) as z:
            meta = SampleMeta.from_dict(json.loads(str(z["meta"])))
            return cls(z["frames"], meta)

    # --- transforms --------------------------------------------------------
    def canonical(self):
        """Copy mirrored so the dominant hand is always 'right'. Left-handed
        signers' samples then line up with everyone else's for training."""
        if self.meta.dominant_hand != "left":
            return Sample(self.frames.copy(), self.meta)
        layout = get_layout(self.meta.layout_version)
        frames = self.frames[:, mirror_permutation(layout), :].copy()
        frames[..., 0] = 1.0 - frames[..., 0]
        meta = SampleMeta.from_dict(self.meta.to_dict())
        meta.dominant_hand = "right"
        return Sample(frames, meta)

    def group(self, name):
        """Frames for one body part, e.g. sample.group('right_hand')."""
        g = get_layout(self.meta.layout_version).group(name)
        return self.frames[:, g.slice(), :]

    def presence(self, name):
        """Per-frame True/False: was this body part detected?"""
        return ~np.isnan(self.group(name)).any(axis=(1, 2))
