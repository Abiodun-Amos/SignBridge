"""
Keypoint layout: which body points a SignBridge sample contains, in what order.

This is the single most important contract in the project. The capture
tool, the importers, the dataset store, training and inference all read
this file. If two parts of the system disagree about point order, the
model silently learns garbage, so nobody hard-codes indices anywhere else.

Why more than hands
-------------------
The July prototype tracked one hand per frame. Real signing also uses:
  * both hands (many signs are two-handed),
  * where the hands are relative to the body (same handshape near the
    chin vs. the chest can mean different things),
  * the face (eyebrows mark questions, mouth shapes modify meaning).
So layout v1 stores hands + upper body + a compact face subset from day
one. Collecting it now costs nothing extra; not collecting it means
re-recording every contributor later.

Versioning
----------
Each sample records the layout version it was captured with. To change
the layout, add a new version below; never edit an existing one, because
stored samples depend on it.
"""

from dataclasses import dataclass

# MediaPipe Face Mesh indices. v1 keeps eyebrows, outer lips and nose tip:
# the parts linked to sign-language grammar (questions, negation, mouthing).
# Proposed by engineering, still to be reviewed with Deaf signers and
# linguists; if they ask for more (eyes, cheeks), that becomes layout v2.
FACE_EYEBROW_LEFT = [70, 63, 105, 66, 107]
FACE_EYEBROW_RIGHT = [300, 293, 334, 296, 336]
FACE_LIPS_OUTER = [61, 146, 91, 181, 84, 17, 314, 405, 321, 375,
                   291, 409, 270, 269, 267, 0, 37, 39, 40, 185]
FACE_NOSE_TIP = [1]
FACE_V1 = FACE_EYEBROW_LEFT + FACE_EYEBROW_RIGHT + FACE_LIPS_OUTER + FACE_NOSE_TIP

# MediaPipe Pose indices 0-24: head, shoulders, arms, hands, hips. Legs are
# dropped; signing happens above the waist.
POSE_V1 = list(range(25))


@dataclass(frozen=True)
class Group:
    name: str
    source: str          # which MediaPipe model produces it
    source_indices: tuple  # indices in that model's own output
    start: int           # offset in the flattened SignBridge layout

    @property
    def size(self):
        return len(self.source_indices)

    @property
    def stop(self):
        return self.start + self.size

    def slice(self):
        return slice(self.start, self.stop)


@dataclass(frozen=True)
class Layout:
    version: str
    groups: tuple

    @property
    def num_points(self):
        return sum(g.size for g in self.groups)

    def group(self, name):
        for g in self.groups:
            if g.name == name:
                return g
        raise KeyError(f"layout {self.version} has no group '{name}'")


def _build(version, spec):
    groups, offset = [], 0
    for name, source, indices in spec:
        groups.append(Group(name, source, tuple(indices), offset))
        offset += len(indices)
    return Layout(version, tuple(groups))


LAYOUTS = {
    "v1": _build("v1", [
        ("left_hand", "hand_landmarker", range(21)),
        ("right_hand", "hand_landmarker", range(21)),
        ("pose", "pose_landmarker", POSE_V1),
        ("face", "face_landmarker", FACE_V1),
    ]),
}

CURRENT = "v1"


def get_layout(version=CURRENT):
    try:
        return LAYOUTS[version]
    except KeyError:
        raise ValueError(f"unknown layout version '{version}'; known: {sorted(LAYOUTS)}")


# --- Mirroring --------------------------------------------------------------
# Sign languages are symmetric: a left-handed signer performs the mirror
# image of a right-handed one. Training mirrors left-dominant samples so the
# model learns one canonical form. These pairs say which points swap.

# Pose landmark left/right pairs (MediaPipe Pose numbering).
POSE_MIRROR_PAIRS = [(1, 4), (2, 5), (3, 6), (7, 8), (9, 10), (11, 12),
                     (13, 14), (15, 16), (17, 18), (19, 20), (21, 22), (23, 24)]

# Face pairs, in MediaPipe Face Mesh numbering.
FACE_MIRROR_PAIRS = list(zip(FACE_EYEBROW_LEFT, FACE_EYEBROW_RIGHT)) + [
    (61, 291), (146, 375), (91, 321), (181, 405), (84, 314),
    (185, 409), (40, 270), (39, 269), (37, 267),
]


def mirror_permutation(layout):
    """Index permutation that maps a sample onto its mirror image
    (applied together with x -> 1 - x)."""
    perm = list(range(layout.num_points))

    lh, rh = layout.group("left_hand"), layout.group("right_hand")
    for i in range(lh.size):
        perm[lh.start + i], perm[rh.start + i] = rh.start + i, lh.start + i

    for group_name, pairs in (("pose", POSE_MIRROR_PAIRS), ("face", FACE_MIRROR_PAIRS)):
        g = layout.group(group_name)
        pos = {src: g.start + k for k, src in enumerate(g.source_indices)}
        for a, b in pairs:
            if a in pos and b in pos:
                perm[pos[a]], perm[pos[b]] = pos[b], pos[a]
    return perm


# --- Extra channels for avatar animation ------------------------------------
# Image coordinates (the main `frames` array) are enough to RECOGNISE signs.
# To ANIMATE a realistic 3D avatar from a recording, three more things help:
#
#   world        [T, num_points, 3]  same points, in metres in real 3D space.
#                Hands: origin at the hand's centre. Pose: origin between the
#                hips. Face points have no world version (left NaN).
#   blendshapes  [T, 52]  face expression scores, 0 to 1, in MediaPipe's
#                order below. These are the same 52 controls realistic avatar
#                faces use, so they can drive the avatar's face directly.
#   timestamps   [T]  milliseconds since recording start. Phone cameras do not
#                deliver frames at a perfectly steady rate; animation needs
#                the real timing.
#
# All three are optional: imported datasets and older samples simply lack them.

BLENDSHAPES_V1 = [
    '_neutral', 'browDownLeft', 'browDownRight', 'browInnerUp',
    'browOuterUpLeft', 'browOuterUpRight', 'cheekPuff', 'cheekSquintLeft',
    'cheekSquintRight', 'eyeBlinkLeft', 'eyeBlinkRight', 'eyeLookDownLeft',
    'eyeLookDownRight', 'eyeLookInLeft', 'eyeLookInRight', 'eyeLookOutLeft',
    'eyeLookOutRight', 'eyeLookUpLeft', 'eyeLookUpRight', 'eyeSquintLeft',
    'eyeSquintRight', 'eyeWideLeft', 'eyeWideRight', 'jawForward',
    'jawLeft', 'jawOpen', 'jawRight', 'mouthClose',
    'mouthDimpleLeft', 'mouthDimpleRight', 'mouthFrownLeft', 'mouthFrownRight',
    'mouthFunnel', 'mouthLeft', 'mouthLowerDownLeft', 'mouthLowerDownRight',
    'mouthPressLeft', 'mouthPressRight', 'mouthPucker', 'mouthRight',
    'mouthRollLower', 'mouthRollUpper', 'mouthShrugLower', 'mouthShrugUpper',
    'mouthSmileLeft', 'mouthSmileRight', 'mouthStretchLeft', 'mouthStretchRight',
    'mouthUpperUpLeft', 'mouthUpperUpRight', 'noseSneerLeft', 'noseSneerRight',
]


def blendshape_mirror_permutation(names=BLENDSHAPES_V1):
    """Swap every ...Left score with its ...Right partner."""
    pos = {n: i for i, n in enumerate(names)}
    perm = list(range(len(names)))
    for i, n in enumerate(names):
        for a, b in (("Left", "Right"), ("Right", "Left")):
            if n.endswith(a) and n[: -len(a)] + b in pos:
                perm[i] = pos[n[: -len(a)] + b]
    return perm
