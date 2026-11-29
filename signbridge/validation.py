"""
Automatic quality checks for a sample.

Runs on every sample before it enters the dataset: on upload from the
contribution app, and on bulk imports. Catches broken recordings early
(no hand visible, too short, coordinates out of range) so human
reviewers only spend time on samples that might be good.

Problems come in two levels:
  error   - the sample is unusable and is rejected automatically
  warning - usable, but a reviewer should look at it
"""

from dataclasses import dataclass

import numpy as np

from .layout import get_layout, LAYOUTS, BLENDSHAPES_V1
from .sample import Sample, REVIEW_STATES, DOMINANT_HANDS, CONSENT_SCOPES

MIN_FRAMES = 1
MAX_FRAMES = 30 * 10          # 10 seconds at 30 fps; isolated signs are short
MIN_FRAMES_DYNAMIC = 8      # ~0.25 s at 30 fps: below this, motion cannot be seen
MIN_FPS_DYNAMIC = 12          # same as capture/js/frames.js MIN_FPS_MOVING
MIN_HAND_PRESENCE = 0.6
MIN_DOMINANT_PRESENCE = 0.7  # same as capture/js/frames.js       # a hand must be visible in 60% of frames
COORD_RANGE = (-0.5, 1.5)     # MediaPipe x/y are ~0-1; allow some overshoot


@dataclass
class Problem:
    level: str   # "error" or "warning"
    code: str
    message: str


def validate(sample: Sample, vocabulary=None):
    problems = []
    err = lambda c, m: problems.append(Problem("error", c, m))
    warn = lambda c, m: problems.append(Problem("warning", c, m))
    meta, frames = sample.meta, sample.frames

    # metadata
    if meta.layout_version not in LAYOUTS:
        err("layout", f"unknown layout '{meta.layout_version}'")
        return problems
    if meta.review not in REVIEW_STATES:
        err("review", f"review must be one of {REVIEW_STATES}")
    if meta.dominant_hand not in DOMINANT_HANDS:
        err("dominant_hand", f"dominant_hand must be one of {DOMINANT_HANDS}")
    if not meta.consent.scopes:
        err("consent", "no consent scopes: sample cannot be used for anything")
    bad = [s for s in meta.consent.scopes if s not in CONSENT_SCOPES]
    if bad:
        err("consent", f"unknown consent scopes {bad}")
    if not meta.signer_id:
        err("signer_id", "signer_id is required (pseudonymous)")
    if vocabulary is not None and not vocabulary.has(meta.language, meta.gloss):
        err("gloss", f"'{meta.gloss}' is not in the {meta.language} vocabulary")
    elif vocabulary is not None:
        # Motion signs (J, Z, HAPPY, GOOD_MORNING, ...) are defined by their
        # movement. A recording too short to contain the movement teaches the
        # model the wrong thing, so new contributions are rejected; old
        # imported single-frame data is kept but flagged.
        entry = vocabulary.languages[meta.language].entries[meta.gloss]
        if entry.motion == "dynamic" and len(frames) < MIN_FRAMES_DYNAMIC:
            msg = (f"{meta.gloss} is a motion sign; {len(frames)} frame(s) cannot "
                   f"capture its movement (need {MIN_FRAMES_DYNAMIC}+)")
            (err if meta.source == "contribution" else warn)("motion_too_short", msg)
        if (entry.motion == "dynamic" and sample.timestamps is not None and len(frames) > 1
                and sample.timestamps.shape == (len(frames),)):
            span = (sample.timestamps[-1] - sample.timestamps[0]) / 1000
            fps = (len(frames) - 1) / span if span > 0 else 0
            if fps < MIN_FPS_DYNAMIC:
                warn("low_fps", f"{meta.gloss} is a motion sign tracked at only {fps:.1f} frames "
                                f"per second; the movement is under-sampled (want {MIN_FPS_DYNAMIC}+)")

    # array shape
    layout = get_layout(meta.layout_version)
    if frames.ndim != 3 or frames.shape[1:] != (layout.num_points, 3):
        err("shape", f"frames must be [T, {layout.num_points}, 3], got {frames.shape}")
        return problems
    if not (MIN_FRAMES <= len(frames) <= MAX_FRAMES):
        err("length", f"{len(frames)} frames; allowed {MIN_FRAMES}-{MAX_FRAMES}")
    if np.isinf(frames).any():
        err("values", "infinite coordinates")

    # optional animation channels: if present, they must line up with frames
    T, K = frames.shape[0], layout.num_points
    if sample.world is not None and sample.world.shape != (T, K, 3):
        err("world", f"world must be [{T}, {K}, 3], got {sample.world.shape}")
    if sample.blendshapes is not None:
        if sample.blendshapes.shape != (T, len(BLENDSHAPES_V1)):
            err("blendshapes", f"blendshapes must be [{T}, {len(BLENDSHAPES_V1)}], got {sample.blendshapes.shape}")
        else:
            b = sample.blendshapes[~np.isnan(sample.blendshapes)]
            if b.size and (b.min() < -0.01 or b.max() > 1.01):
                err("blendshapes", "blendshape scores must be between 0 and 1")
    if sample.timestamps is not None:
        if sample.timestamps.shape != (T,):
            err("timestamps", f"timestamps must have {T} values, got {sample.timestamps.shape}")
        elif T > 1 and (np.diff(sample.timestamps) <= 0).any():
            err("timestamps", "timestamps must strictly increase")
    if meta.source == "contribution" and not sample.animatable:
        warn("not_animatable", "no world coordinates or timestamps: usable for recognition, not for avatar animation")

    # content
    hands = np.stack([sample.presence("left_hand"), sample.presence("right_hand")])
    any_hand = hands.any(axis=0).mean()
    if any_hand == 0:
        err("no_hands", "no hand detected in any frame")
    elif any_hand < MIN_HAND_PRESENCE:
        warn("hands_missing", f"a hand is visible in only {any_hand:.0%} of frames")

    # Only hands and face must stay in view. Body points such as the hips are
    # often below the picture when someone sits close to a phone or laptop,
    # and MediaPipe still estimates them far outside the frame; that is normal.
    if meta.dominant_hand in ("left", "right") and any_hand > 0:
        dom = sample.presence(f"{meta.dominant_hand}_hand").mean()
        if dom < MIN_DOMINANT_PRESENCE:
            warn("signing_hand_missing", f"signing hand ({meta.dominant_hand}) visible in only {dom:.0%} of frames")

    xy = np.concatenate([sample.group(g)[..., :2].ravel() for g in ("left_hand", "right_hand", "face")])
    xy = xy[~np.isnan(xy)]
    if xy.size and (xy.min() < COORD_RANGE[0] or xy.max() > COORD_RANGE[1]):
        warn("range", "hand or face coordinates far outside the camera frame")

    if len(frames) > 1:
        moving = np.nanmax(np.abs(np.diff(frames[..., :2], axis=0))) if np.isfinite(frames).any() else 0
        if moving > 0.5:
            warn("jump", "a point jumps more than half the frame between frames (tracking glitch?)")

    return problems


def has_errors(problems):
    return any(p.level == "error" for p in problems)
