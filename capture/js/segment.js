// Splits a long video of several signs into one segment per sign.
//
// Pure logic (no camera, no DOM), tested with `node --test capture/tests/`.
//
// The signer rests their hands (on the lap / down by their sides) for about a
// second between signs. A frame counts as "signing" when a hand is raised:
// its wrist is above the elbow on the same side. Resting hands hang below the
// elbows, signing hands are almost always above them. Without a visible body,
// any visible hand counts as signing.

import { GROUPS } from "./layout.js";

const POSE_ELBOW = { left_hand: 13, right_hand: 14 };   // MediaPipe Pose numbering
export const DEFAULTS = {
  smooth: 5,          // frames: majority vote to remove flicker
  mergeGap: 0.4,      // seconds: a dip shorter than this stays inside one sign
  minSign: 0.3,       // seconds: anything shorter is not a sign
  pad: 0.15,          // seconds kept before and after each sign
  elbowMargin: 0.02,  // fraction of frame height
};

function point(image, slot) {
  const x = image[slot * 3], y = image[slot * 3 + 1];
  return Number.isNaN(x) ? null : { x, y };
}

// Is this frame part of a sign?
export function isSigning(frame, opts = DEFAULTS) {
  const poseSlot = src => GROUPS.pose.start + GROUPS.pose.source.indexOf(src);
  for (const hand of ["left_hand", "right_hand"]) {
    const wrist = point(frame.image, GROUPS[hand].start);
    if (!wrist) continue;
    const elbow = point(frame.image, poseSlot(POSE_ELBOW[hand]));
    if (!elbow) return true;                            // no body to compare with
    if (wrist.y < elbow.y + opts.elbowMargin) return true;
  }
  return false;
}

function smooth(flags, win) {
  const half = Math.floor(win / 2);
  return flags.map((_, i) => {
    let on = 0, n = 0;
    for (let j = Math.max(0, i - half); j <= Math.min(flags.length - 1, i + half); j++) { on += flags[j]; n++; }
    return on * 2 > n;
  });
}

// frames: [{ image, present, t }] at a steady rate (fps). Returns [{ start, end }]
// as frame indices, end exclusive, one per sign, in order.
export function findSigns(frames, fps, options = {}) {
  const o = { ...DEFAULTS, ...options };
  const active = smooth(frames.map(f => isSigning(f, o)), o.smooth);
  let runs = [];
  let start = -1;
  active.forEach((on, i) => {
    if (on && start < 0) start = i;
    if (!on && start >= 0) { runs.push({ start, end: i }); start = -1; }
  });
  if (start >= 0) runs.push({ start, end: active.length });

  const merged = [];
  for (const r of runs) {
    const prev = merged[merged.length - 1];
    if (prev && (r.start - prev.end) / fps < o.mergeGap) prev.end = r.end;
    else merged.push({ ...r });
  }
  const pad = Math.round(o.pad * fps);
  return merged
    .filter(r => (r.end - r.start) / fps >= o.minSign)
    .map(r => ({ start: Math.max(0, r.start - pad), end: Math.min(frames.length, r.end + pad) }));
}

// "hello, thank you\nwater" -> [{ text, gloss }] using the vocabulary's spoken
// words and sign names. Unknown words get gloss null.
export function matchWords(text, entries) {
  // priority: spoken words ("i" -> ME), then sign names ("letter i"), then
  // bare letters and numbers ("b" -> LETTER_B, "7" -> NUMBER_7)
  const byWord = new Map();
  const add = (k, g) => { if (!byWord.has(k)) byWord.set(k, g); };
  for (const e of entries) for (const w of e.english) add(w.toLowerCase(), e.gloss);
  for (const e of entries) add(e.gloss.toLowerCase().replace(/_/g, " "), e.gloss);
  for (const e of entries) add(e.gloss.toLowerCase().replace(/_/g, " ").replace(/^(letter|number) /, ""), e.gloss);
  return text.split(/[,\n;]+/).map(s => s.trim()).filter(Boolean).map(s => {
    const key = s.toLowerCase().replace(/[.!?]/g, "").replace(/\s+/g, " ");
    return { text: s, gloss: byWord.get(key) || null };
  });
}
