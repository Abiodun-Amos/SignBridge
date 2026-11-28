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
    frames      : float32 [T, num_points, 3]  image coordinates (x, y, z); NaN = not detected
    meta        : JSON string with everything else
  and, when the recording has them (see layout.py, "Extra channels"):
    world       : float32 [T, num_points, 3]  same points in metres, for avatar animation
    blendshapes : float32 [T, 52]             face expression scores, 0-1
    timestamps  : float64 [T]                 ms since recording start
"""

import json
import uuid
from dataclasses import dataclass, field, asdict
from datetime import datetime, timezone

import numpy as np

from .layout import get_layout, mirror_permutation, blendshape_mirror_permutation, CURRENT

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


OPTIONAL_CHANNELS = ("world", "blendshapes", "timestamps")


class Sample:
    def __init__(self, frames, meta: SampleMeta, world=None, blendshapes=None, timestamps=None):
        self.frames = np.asarray(frames, dtype=np.float32)
        self.meta = meta
        self.world = None if world is None else np.asarray(world, dtype=np.float32)
        self.blendshapes = None if blendshapes is None else np.asarray(blendshapes, dtype=np.float32)
        self.timestamps = None if timestamps is None else np.asarray(timestamps, dtype=np.float64)

    @property
    def channels(self):
        """Which optional channels this sample has, e.g. ['world', 'timestamps']."""
        return [c for c in OPTIONAL_CHANNELS if getattr(self, c) is not None]

    @property
    def animatable(self):
        """True if the recording carries what avatar animation needs."""
        return self.world is not None and self.timestamps is not None

    @property
    def num_frames(self):
        return self.frames.shape[0]

    # --- persistence -------------------------------------------------------
    def save(self, path):
        extra = {c: getattr(self, c) for c in self.channels}
        np.savez_compressed(path, frames=self.frames,
                            meta=np.array(json.dumps(self.meta.to_dict())), **extra)

    @classmethod
    def load(cls, path):
        with np.load(path, allow_pickle=False) as z:
            meta = SampleMeta.from_dict(json.loads(str(z["meta"])))
            extra = {c: z[c] for c in OPTIONAL_CHANNELS if c in z.files}
            return cls(z["frames"], meta, **extra)

    def _copy(self, frames=None, meta=None, **changes):
        kw = {c: (None if getattr(self, c) is None else getattr(self, c).copy())
              for c in OPTIONAL_CHANNELS}
        kw.update(changes)
        return Sample(self.frames.copy() if frames is None else frames,
                      meta or self.meta, **kw)

    # --- transforms --------------------------------------------------------
    def canonical(self):
        """Copy mirrored so the dominant hand is always 'right'. Left-handed
        signers' samples then line up with everyone else's for training."""
        if self.meta.dominant_hand != "left":
            return self._copy()
        layout = get_layout(self.meta.layout_version)
        perm = mirror_permutation(layout)
        frames = self.frames[:, perm, :].copy()
        frames[..., 0] = 1.0 - frames[..., 0]          # image x runs 0..1
        changes = {}
        if self.world is not None:
            world = self.world[:, perm, :].copy()
            world[..., 0] = -world[..., 0]             # world x is centred on 0
            changes["world"] = world
        if self.blendshapes is not None:
            changes["blendshapes"] = self.blendshapes[:, blendshape_mirror_permutation()].copy()
        meta = SampleMeta.from_dict(self.meta.to_dict())
        meta.dominant_hand = "right"
        return self._copy(frames=frames, meta=meta, **changes)

    def group(self, name):
        """Frames for one body part, e.g. sample.group('right_hand')."""
        g = get_layout(self.meta.layout_version).group(name)
        return self.frames[:, g.slice(), :]

    def presence(self, name):
        """Per-frame True/False: was this body part detected?"""
        return ~np.isnan(self.group(name)).any(axis=(1, 2))
