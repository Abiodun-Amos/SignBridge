import numpy as np
import pytest

from signbridge.layout import get_layout, mirror_permutation
from signbridge.sample import Sample, SampleMeta, Consent
from signbridge.validation import validate, has_errors
from signbridge.vocabulary import Vocabulary
from signbridge.store import DatasetStore

VOCAB = Vocabulary.load("vocabulary")
LAYOUT = get_layout("v1")


def make_sample(frames=10, gloss="HELLO", dominant="right", hands=True, **meta):
    arr = np.full((frames, LAYOUT.num_points, 3), np.nan, dtype=np.float32)
    if hands:
        g = LAYOUT.group("right_hand")
        arr[:, g.slice(), :] = np.random.default_rng(0).uniform(0.3, 0.7, (frames, g.size, 3))
    m = SampleMeta(language="nsl", gloss=gloss, signer_id="s1", source="test",
                   consent=Consent("v1", ["train"]), license="CC-BY-4.0",
                   dominant_hand=dominant, **meta)
    return Sample(arr, m)


# --- layout ------------------------------------------------------------------
def test_layout_v1_size():
    assert LAYOUT.num_points == 21 + 21 + 25 + 31

def test_layout_groups_do_not_overlap():
    taken = []
    for g in LAYOUT.groups:
        taken += list(range(g.start, g.stop))
    assert sorted(taken) == list(range(LAYOUT.num_points))

def test_mirror_is_its_own_inverse():
    perm = np.array(mirror_permutation(LAYOUT))
    assert (perm[perm] == np.arange(LAYOUT.num_points)).all()


# --- sample ------------------------------------------------------------------
def test_save_load_roundtrip(tmp_path):
    s = make_sample()
    s.save(tmp_path / "x.npz")
    back = Sample.load(tmp_path / "x.npz")
    assert back.meta == s.meta
    np.testing.assert_array_equal(back.frames, s.frames)

def test_canonical_mirrors_left_handed_signer():
    s = make_sample(dominant="left")
    c = s.canonical()
    assert c.meta.dominant_hand == "right"
    # the right-hand data moved into the left-hand slot, x flipped
    np.testing.assert_allclose(c.group("left_hand")[..., 0], 1 - s.group("right_hand")[..., 0])
    assert np.isnan(c.group("right_hand")).all()

def test_canonical_leaves_right_handed_alone():
    s = make_sample(dominant="right")
    np.testing.assert_array_equal(s.canonical().frames, s.frames)


# --- validation --------------------------------------------------------------
def test_good_sample_passes():
    assert not has_errors(validate(make_sample(), VOCAB))

def test_no_hands_rejected():
    codes = [p.code for p in validate(make_sample(hands=False), VOCAB)]
    assert "no_hands" in codes

def test_unknown_gloss_rejected():
    codes = [p.code for p in validate(make_sample(gloss="NOT_A_SIGN"), VOCAB)]
    assert "gloss" in codes

def test_missing_consent_rejected():
    s = make_sample()
    s.meta.consent = Consent("v1", [])
    assert has_errors(validate(s, VOCAB))

def test_wrong_shape_rejected():
    s = make_sample()
    s.frames = s.frames[:, :10, :]
    assert "shape" in [p.code for p in validate(s, VOCAB)]


# --- vocabulary --------------------------------------------------------------
def test_phrases_win_over_single_words():
    plan = VOCAB.plan_signs("nsl", "thank you")
    assert plan == [{"type": "sign", "gloss": "THANK_YOU", "word": "thank you"}]

def test_unknown_words_are_fingerspelled():
    plan = VOCAB.plan_signs("nsl", "Ada")
    assert plan[0]["type"] == "fingerspell"
    assert plan[0]["glosses"] == ["LETTER_A", "LETTER_D", "LETTER_A"]

def test_letters_do_not_hijack_words():
    # the word "I" is the sign ME (a point), not the fingerspelled letter I
    assert VOCAB.english_index("nsl")["i"] == "ME"
    assert all(not e.english for e in VOCAB.languages["nsl"].entries.values() if e.kind == "letter")

@pytest.mark.parametrize("language", ["nsl", "asl"])
def test_no_spoken_word_maps_to_two_signs(language):
    seen = {}
    for e in VOCAB.languages[language].entries.values():
        for w in e.english:
            assert w.lower() not in seen, f"'{w}' maps to both {seen[w.lower()]} and {e.gloss}"
            seen[w.lower()] = e.gloss

def test_yam_and_nigerian_foods_present():
    for g in ("YAM", "GARRI", "EBA", "AMALA", "PLANTAIN"):
        assert VOCAB.has("nsl", g)

def test_numbers_prefer_longest_phrase():
    plan = VOCAB.plan_signs("nsl", "one hundred")
    assert [p["gloss"] for p in plan] == ["NUMBER_100"]


# --- store -------------------------------------------------------------------
def test_store_add_and_filter(tmp_path):
    store = DatasetStore(tmp_path)
    store.add(make_sample(gloss="HELLO"), VOCAB)
    store.add(make_sample(gloss="WATER"), VOCAB)
    store.add(make_sample(hands=False), VOCAB)          # rejected, not stored
    assert store.stats()["samples"] == 2
    water = list(store.entries(gloss="WATER"))
    assert len(water) == 1
    assert store.load(water[0]).meta.gloss == "WATER"


# --- motion signs ------------------------------------------------------------
@pytest.mark.parametrize("gloss", ["LETTER_J", "LETTER_Z", "HAPPY", "GOOD_MORNING",
                                   "GOOD_AFTERNOON", "GOOD_EVENING"])
def test_motion_signs_are_registered_as_dynamic(gloss):
    assert VOCAB.languages["nsl"].entries[gloss].motion == "dynamic"

def test_single_frame_motion_contribution_rejected():
    s = make_sample(frames=1, gloss="HAPPY")
    s.meta.source = "contribution"
    assert "motion_too_short" in [p.code for p in validate(s, VOCAB) if p.level == "error"]

def test_full_length_motion_contribution_accepted():
    s = make_sample(frames=45, gloss="GOOD_MORNING")
    s.meta.source = "contribution"
    assert not has_errors(validate(s, VOCAB))

def test_greetings_map_to_their_own_sign():
    plan = VOCAB.plan_signs("nsl", "Good morning, I am happy")
    assert plan[0] == {"type": "sign", "gloss": "GOOD_MORNING", "word": "good morning"}
    assert {"type": "sign", "gloss": "HAPPY", "word": "happy"} in plan


# --- animation channels (world, blendshapes, timestamps) ----------------------
from signbridge.layout import BLENDSHAPES_V1, blendshape_mirror_permutation


def make_animatable(frames=30, dominant="right"):
    s = make_sample(frames=frames, dominant=dominant)
    rng = np.random.default_rng(1)
    s.world = rng.normal(0, 0.05, s.frames.shape).astype(np.float32)
    s.blendshapes = rng.uniform(0, 1, (frames, 52)).astype(np.float32)
    s.timestamps = np.cumsum(rng.uniform(30, 40, frames))
    return s

def test_blendshape_list_is_mediapipes_52():
    assert len(BLENDSHAPES_V1) == 52 and BLENDSHAPES_V1[0] == "_neutral"

def test_blendshape_mirror_swaps_left_and_right():
    perm = blendshape_mirror_permutation()
    i, j = BLENDSHAPES_V1.index("mouthSmileLeft"), BLENDSHAPES_V1.index("mouthSmileRight")
    assert perm[i] == j and perm[j] == i
    k = BLENDSHAPES_V1.index("jawOpen")
    assert perm[k] == k                      # centre controls stay put

def test_animation_channels_roundtrip(tmp_path):
    s = make_animatable()
    s.save(tmp_path / "a.npz")
    back = Sample.load(tmp_path / "a.npz")
    assert back.animatable and back.channels == ["world", "blendshapes", "timestamps"]
    np.testing.assert_array_equal(back.world, s.world)
    np.testing.assert_array_equal(back.blendshapes, s.blendshapes)
    np.testing.assert_array_equal(back.timestamps, s.timestamps)

def test_old_samples_still_load(tmp_path):
    s = make_sample()
    s.save(tmp_path / "old.npz")
    back = Sample.load(tmp_path / "old.npz")
    assert back.channels == [] and not back.animatable

def test_mirroring_covers_world_and_face():
    s = make_animatable(dominant="left")
    c = s.canonical()
    g_l, g_r = LAYOUT.group("left_hand"), LAYOUT.group("right_hand")
    np.testing.assert_allclose(c.world[:, g_l.slice(), 0], -s.world[:, g_r.slice(), 0])
    i, j = BLENDSHAPES_V1.index("eyeBlinkLeft"), BLENDSHAPES_V1.index("eyeBlinkRight")
    np.testing.assert_array_equal(c.blendshapes[:, i], s.blendshapes[:, j])

def test_good_animatable_sample_passes():
    assert not has_errors(validate(make_animatable(), VOCAB))

def test_mismatched_channel_lengths_rejected():
    s = make_animatable()
    s.timestamps = s.timestamps[:-1]
    assert "timestamps" in [p.code for p in validate(s, VOCAB)]

def test_timestamps_must_increase():
    s = make_animatable()
    s.timestamps[5] = s.timestamps[4]
    assert "timestamps" in [p.code for p in validate(s, VOCAB)]

def test_contribution_without_3d_is_flagged():
    s = make_sample(frames=30)
    s.meta.source = "contribution"
    problems = validate(s, VOCAB)
    assert not has_errors(problems)
    assert "not_animatable" in [p.code for p in problems]

def test_store_counts_animatable(tmp_path):
    store = DatasetStore(tmp_path)
    store.add(make_animatable(), VOCAB)
    store.add(make_sample(), VOCAB)
    assert store.stats()["animatable"] == 1


# --- range check (found with the first real recordings, Nov 2026) --------------
def test_body_points_below_the_picture_are_normal():
    s = make_sample(frames=10)
    g = LAYOUT.group("pose")
    s.frames[:, g.slice(), :] = 0.5
    s.frames[:, g.start + 23, 1] = 2.1        # hips well below the bottom edge
    assert "range" not in [p.code for p in validate(s, VOCAB)]

def test_hands_far_outside_the_picture_are_flagged():
    s = make_sample(frames=10)
    s.frames[:, LAYOUT.group("right_hand").start, 0] = 2.5
    assert "range" in [p.code for p in validate(s, VOCAB)]


def test_slow_motion_recording_is_flagged():
    s = make_animatable(frames=10)
    s.timestamps = np.arange(10) * 500.0          # 2 frames per second, like the first phone test
    s.meta.source = "contribution"
    assert "low_fps" in [p.code for p in validate(s, VOCAB) if p.level == "warning"]

def test_slow_still_sign_is_fine():
    s = make_animatable(frames=10)
    s.meta.gloss = "LETTER_A"
    s.timestamps = np.arange(10) * 500.0
    assert "low_fps" not in [p.code for p in validate(s, VOCAB)]


def test_signing_hand_mostly_out_of_view_is_flagged():
    s = make_sample(frames=20, dominant="right")
    s.frames[10:, LAYOUT.group("right_hand").slice(), :] = np.nan
    s.frames[10:, LAYOUT.group("left_hand").slice(), :] = 0.5
    assert "signing_hand_missing" in [p.code for p in validate(s, VOCAB)]
