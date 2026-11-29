// Run: node --test capture/tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync } from "node:fs";

import { NUM_POINTS, GROUPS, BLENDSHAPES } from "../js/layout.js";
import {
  assignHands, frameFromResult, trimToSigning, checkRecording, hasErrors,
  packSample, unpackImages, fromBase64, exportDocument, estimateFps,
} from "../js/frames.js";

// A fake Holistic result: hand wrists placed at given image positions.
const pt = (x, y, z = 0) => ({ x, y, z });
const handAt = (x, y) => Array.from({ length: 21 }, (_, i) => pt(x + i * 0.001, y + i * 0.001, -0.01));
const worldHand = () => Array.from({ length: 21 }, (_, i) => pt(i * 0.001, i * 0.002, 0.003));
function pose(leftWrist, rightWrist) {
  const p = Array.from({ length: 33 }, () => pt(0.5, 0.5));
  p[15] = pt(...leftWrist);   // signer's left wrist
  p[16] = pt(...rightWrist);  // signer's right wrist
  return p;
}
function result({ labeledLeft, labeledRight, poseWrists, face = true } = {}) {
  return {
    leftHandLandmarks: labeledLeft ? [handAt(...labeledLeft)] : [],
    leftHandWorldLandmarks: labeledLeft ? [worldHand()] : [],
    rightHandLandmarks: labeledRight ? [handAt(...labeledRight)] : [],
    rightHandWorldLandmarks: labeledRight ? [worldHand()] : [],
    poseLandmarks: poseWrists ? [pose(...poseWrists)] : [],
    poseWorldLandmarks: poseWrists ? [Array.from({ length: 33 }, () => pt(0.1, 0.2, 0.3))] : [],
    faceLandmarks: face ? [Array.from({ length: 478 }, (_, i) => pt(0.5, 0.3 + i / 10000))] : [],
    faceBlendshapes: face ? [{ categories: BLENDSHAPES.map((n, i) => ({ categoryName: n, score: i / 100 })) }] : [],
  };
}

test("generated layout matches the Python contract", () => {
  assert.equal(NUM_POINTS, 98);
  assert.equal(BLENDSHAPES.length, 52);
  assert.equal(GROUPS.face.size, 31);
});

test("hands are matched to the body's wrists, not to the model's labels", () => {
  // the model labelled them the wrong way round; the body pose says otherwise
  const r = result({ labeledLeft: [0.7, 0.5], labeledRight: [0.3, 0.5], poseWrists: [[0.3, 0.5], [0.7, 0.5]] });
  const h = assignHands(r);
  assert.equal(h.left.image[0].x, 0.3);
  assert.equal(h.right.image[0].x, 0.7);
});

test("one hand reported twice is caught (real phone glitch, Good Morning frame 50)", () => {
  // numbers from the real recording: both "hands" near the signer's left wrist
  const r = result({ labeledLeft: [0.68, 0.5], labeledRight: [0.67, 0.52], poseWrists: [[0.59, 0.5], [0.44, 0.5]] });
  const h = assignHands(r);
  assert.ok(h.left);
  assert.equal(h.right, null);
});

test("two hands genuinely touching are both kept", () => {
  const r = result({ labeledLeft: [0.52, 0.5], labeledRight: [0.48, 0.5], poseWrists: [[0.53, 0.5], [0.47, 0.5]] });
  const h = assignHands(r);
  assert.ok(h.left && h.right);
});

test("a single hand goes to the nearer wrist", () => {
  const r = result({ labeledLeft: [0.68, 0.5], poseWrists: [[0.3, 0.5], [0.7, 0.5]] });
  const h = assignHands(r);
  assert.equal(h.left, null);
  assert.ok(h.right);
});

test("without a body, the model's labels are used", () => {
  const h = assignHands(result({ labeledRight: [0.5, 0.5] }));
  assert.ok(h.right && !h.left);
});

test("a frame fills the right slots and leaves the rest empty", () => {
  const f = frameFromResult(result({ labeledRight: [0.6, 0.5], poseWrists: [[0.3, 0.5], [0.6, 0.5]] }));
  const rh = GROUPS.right_hand.start * 3, lh = GROUPS.left_hand.start * 3;
  assert.equal(f.image[rh], Math.fround(0.6));
  assert.ok(Number.isNaN(f.image[lh]));
  assert.ok(!Number.isNaN(f.world[rh]));                          // hand world coords present
  assert.ok(Number.isNaN(f.world[GROUPS.face.start * 3]));         // face has no world coords
  assert.equal(f.blend[BLENDSHAPES.indexOf("jawOpen")], Math.fround(BLENDSHAPES.indexOf("jawOpen") / 100));
  assert.deepEqual(f.present, { left: false, right: true, pose: true, face: true });
});

const withHands = (n, t0 = 0) => Array.from({ length: n }, (_, i) =>
  ({ ...frameFromResult(result({ labeledRight: [0.6, 0.5], poseWrists: [[0.3, 0.5], [0.6, 0.5]] })), t: t0 + i * 33 }));
const empty = (n, t0 = 0) => Array.from({ length: n }, (_, i) => ({ ...frameFromResult(result({ face: false })), t: t0 + i * 33 }));

test("silence before and after the sign is trimmed, keeping a small margin", () => {
  const frames = [...empty(20), ...withHands(30, 660), ...empty(20, 1650)];
  const trimmed = trimToSigning(frames);
  assert.equal(trimmed.length, 3 + 30 + 3);
});

test("quality checks: no hands is an error", () => {
  assert.ok(hasErrors(checkRecording(empty(30), { gloss: "HELLO", motion: "dynamic" })));
});

test("quality checks: a moving sign that is too short is an error", () => {
  const p = checkRecording(withHands(4), { gloss: "GOOD_MORNING", motion: "dynamic" });
  assert.ok(p.some(x => x.code === "motion_too_short" && x.level === "error"));
});

test("quality checks: a slow device gets a speed warning for moving signs only", () => {
  const slow = withHands(10).map((f, i) => ({ ...f, t: i * 250 }));      // 4 frames per second
  assert.ok(checkRecording(slow, { gloss: "GOOD_MORNING", motion: "dynamic" }).some(p => p.code === "low_fps" && p.level === "warning"));
  assert.ok(!checkRecording(slow, { gloss: "LETTER_A", motion: "static" }).some(p => p.code === "low_fps"));
});

test("quality checks: signing hand out of view is flagged", () => {
  const frames = withHands(20).map((f, i) => i < 10 ? f : { ...f, present: { ...f.present, right: false, left: true } });
  assert.ok(checkRecording(frames, { gloss: "HELLO", motion: "dynamic" }, "right").some(p => p.code === "signing_hand_missing"));
  assert.ok(!checkRecording(withHands(20), { gloss: "HELLO", motion: "dynamic" }, "right").some(p => p.code === "signing_hand_missing"));
});

test("quality checks: a good recording passes", () => {
  assert.deepEqual(checkRecording(withHands(40), { gloss: "HELLO", motion: "dynamic" }), []);
});

test("packing round-trips the numbers exactly", () => {
  const frames = withHands(12, 1000);
  const packed = packSample(frames, { language: "nsl", gloss: "HELLO" });
  assert.equal(packed.num_frames, 12);
  assert.equal(packed.meta.layout_version, "v1");
  assert.equal(packed.meta.review, "pending");
  const imgs = unpackImages(packed);
  assert.deepEqual(Array.from(imgs[5]).map(String), Array.from(frames[5].image).map(String));
  const t = fromBase64(packed.timestamps, Float64Array);
  assert.equal(t[0], 0);
  assert.equal(t[11], 11 * 33);
});

test("fps is estimated from real timing", () => {
  assert.equal(estimateFps(Float64Array.from([0, 50, 100, 150])), 20);
});

// Writes a sample export for the Python importer test to read.
test("writes a fixture export for the Python side", () => {
  const packed = packSample(withHands(12, 0), {
    id: "fixture000000000", created_at: "2026-11-28T00:00:00.000Z",
    language: "nsl", gloss: "GOOD_MORNING", signer_id: "c_test", source: "contribution",
    consent: { version: "v1", scopes: ["train", "evaluate"] }, license: "CC-BY-4.0",
    dominant_hand: "right", capture: { app: "signbridge-capture", test: true },
  });
  mkdirSync(new URL("./fixtures/", import.meta.url), { recursive: true });
  writeFileSync(new URL("./fixtures/export.json", import.meta.url), JSON.stringify(exportDocument([packed])));
});
