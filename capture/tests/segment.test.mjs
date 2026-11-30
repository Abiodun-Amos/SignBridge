// Run: node --test capture/tests/segment.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { frameFromResult } from "../js/frames.js";
import { isSigning, findSigns, matchWords } from "../js/segment.js";

const pt = (x, y, z = 0) => ({ x, y, z });
// signer's right hand at (0.35, handY); elbows at y = 0.75
function frame(handY, { body = true, hand = true } = {}) {
  const pose = Array.from({ length: 33 }, () => pt(0.5, 0.6));
  pose[11] = pt(0.62, 0.55); pose[12] = pt(0.38, 0.55);       // shoulders
  pose[13] = pt(0.68, 0.75); pose[14] = pt(0.32, 0.75);       // elbows
  pose[15] = pt(0.66, 0.95); pose[16] = pt(0.35, handY + 0.02); // wrists
  const handPts = Array.from({ length: 21 }, (_, i) => pt(0.35 + i * 0.002, handY - i * 0.003, -0.01));
  return frameFromResult({
    leftHandLandmarks: [], leftHandWorldLandmarks: [],
    rightHandLandmarks: hand ? [handPts] : [], rightHandWorldLandmarks: hand ? [handPts] : [],
    poseLandmarks: body ? [pose] : [], poseWorldLandmarks: body ? [pose] : [],
    faceLandmarks: [], faceBlendshapes: [],
  });
}
const UP = 0.5, DOWN = 0.95;
const seq = spec => spec.flatMap(([y, n]) => Array.from({ length: n }, () => frame(y)));   // [[y, frames], ...]

test("raised hand counts as signing, resting hand does not", () => {
  assert.equal(isSigning(frame(UP)), true);
  assert.equal(isSigning(frame(DOWN)), false);
  assert.equal(isSigning(frame(DOWN, { hand: false })), false);
});

test("without a body, a visible hand counts as signing", () => {
  assert.equal(isSigning(frame(DOWN, { body: false })), true);
});

test("three signs with rests in between give three segments", () => {
  const f = seq([[DOWN, 20], [UP, 30], [DOWN, 20], [UP, 40], [DOWN, 20], [UP, 25], [DOWN, 20]]);
  const s = findSigns(f, 20);
  assert.equal(s.length, 3);
  // each segment covers its sign plus a little padding
  assert.ok(s[0].start <= 20 && s[0].end >= 50);
  assert.ok(s[1].start <= 70 && s[1].end >= 110);
});

test("a brief dip inside one sign does not split it", () => {
  const f = seq([[DOWN, 20], [UP, 15], [DOWN, 4], [UP, 15], [DOWN, 20]]);   // 0.2 s dip at 20 fps
  assert.equal(findSigns(f, 20).length, 1);
});

test("flicker and tiny blips are ignored", () => {
  const f = seq([[DOWN, 20], [UP, 1], [DOWN, 20], [UP, 3], [DOWN, 20]]);
  assert.equal(findSigns(f, 20).length, 0);
});

test("a sign running to the end of the video is kept", () => {
  assert.equal(findSigns(seq([[DOWN, 10], [UP, 30]]), 20).length, 1);
});

const vocab = JSON.parse(readFileSync(new URL("../vocab.json", import.meta.url))).nsl.entries;

test("typed words become signs from the vocabulary", () => {
  const m = matchWords("Hello, thank you\nGood Morning; water, yam", vocab);
  assert.deepEqual(m.map(x => x.gloss), ["HELLO", "THANK_YOU", "GOOD_MORNING", "WATER", "YAM"]);
});

test("letters, numbers and unknown words", () => {
  const m = matchWords("letter a, b, number 5, 7, abracadabra", vocab);
  assert.deepEqual(m.map(x => x.gloss), ["LETTER_A", "LETTER_B", "NUMBER_5", "NUMBER_7", null]);
});

test("the word I means the sign ME, not the letter I", () => {
  assert.equal(matchWords("I", vocab)[0].gloss, "ME");
  assert.equal(matchWords("letter i", vocab)[0].gloss, "LETTER_I");
});
