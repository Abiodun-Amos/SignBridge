// Turns MediaPipe Holistic results into SignBridge samples (layout v1).
//
// Pure logic, no camera, no DOM: tested with `node --test capture/tests/`.
// Mirrors the Python data contract in signbridge/ (layout.py, sample.py,
// validation.py). If you change a rule here, change it there too.

import { NUM_POINTS, GROUPS, BLENDSHAPES, LAYOUT_VERSION } from "./layout.js";

export const FORMAT = "signbridge-capture";
export const FORMAT_VERSION = 1;
export const MIN_FRAMES_DYNAMIC = 8;      // same as validation.py
export const MIN_HAND_PRESENCE = 0.6;     // same as validation.py
export const MIN_FPS_MOVING = 12;         // below this, moving signs lose their motion
const POSE_LEFT_WRIST = 15;               // MediaPipe Pose numbering (the signer's own left)
const POSE_RIGHT_WRIST = 16;
const TRIM_MARGIN = 3;
const DUPLICATE_DIST = 0.12;              // fraction of the frame
export const MIN_DOMINANT_PRESENCE = 0.7; // the signing hand should be visible most of the time                    // frames kept before/after the hands appear

const dist2 = (a, b) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;

// --- left/right hands ---------------------------------------------------------
// Which hand is "left" is easy to get wrong: tracking models label hands
// assuming a mirrored selfie image, and our frames are NOT mirrored. Instead
// of trusting labels, each hand is matched to the nearest wrist of the body
// pose, whose left/right is the signer's own. Labels are only a fallback when
// no body is visible.
export function assignHands(result) {
  const hands = [];
  const pick = (img, world, label) => {
    if (img && img[0] && img[0].length) hands.push({ image: img[0], world: world?.[0] || null, label });
  };
  pick(result.leftHandLandmarks, result.leftHandWorldLandmarks, "left");
  pick(result.rightHandLandmarks, result.rightHandWorldLandmarks, "right");

  const pose = result.poseLandmarks?.[0];
  const out = { left: null, right: null };
  if (!pose || !hands.length) {
    for (const h of hands) out[h.label] = h;
    return out;
  }
  const lw = pose[POSE_LEFT_WRIST], rw = pose[POSE_RIGHT_WRIST];
  if (hands.length === 1) {
    const h = hands[0];
    out[dist2(h.image[0], lw) <= dist2(h.image[0], rw) ? "left" : "right"] = h;
  } else {
    const [a, b] = hands;
    const straight = dist2(a.image[0], lw) + dist2(b.image[0], rw);
    const swapped = dist2(a.image[0], rw) + dist2(b.image[0], lw);
    if (straight <= swapped) { out.left = a; out.right = b; } else { out.left = b; out.right = a; }
  }
  // Duplicate guard (found in the first phone recording, Nov 2026): when the
  // hands come close, the tracker sometimes reports ONE hand twice. A hand
  // that sits far from its own wrist but near the other wrist is that
  // duplicate, so it is dropped. Two hands genuinely touching keep both,
  // because then both wrists are close together too.
  for (const [side, own, other] of [["left", lw, rw], ["right", rw, lw]]) {
    const h = out[side];
    if (h && dist2(h.image[0], own) > DUPLICATE_DIST ** 2 && dist2(h.image[0], other) < dist2(h.image[0], own)) out[side] = null;
  }
  return out;
}

// --- one frame ---------------------------------------------------------------
export function frameFromResult(result) {
  const image = new Float32Array(NUM_POINTS * 3).fill(NaN);
  const world = new Float32Array(NUM_POINTS * 3).fill(NaN);
  const blend = new Float32Array(BLENDSHAPES.length).fill(NaN);
  const present = { left: false, right: false, pose: false, face: false };

  const put = (arr, group, points, worldPoints) => {
    const g = GROUPS[group];
    g.source.forEach((src, k) => {
      const p = points?.[src];
      if (p) {
        const o = (g.start + k) * 3;
        arr.image[o] = p.x; arr.image[o + 1] = p.y; arr.image[o + 2] = p.z;
      }
      const w = worldPoints?.[src];
      if (w) {
        const o = (g.start + k) * 3;
        arr.world[o] = w.x; arr.world[o + 1] = w.y; arr.world[o + 2] = w.z;
      }
    });
  };
  const arrays = { image, world };

  const hands = assignHands(result);
  for (const side of ["left", "right"]) {
    if (hands[side]) {
      put(arrays, `${side}_hand`, hands[side].image, hands[side].world);
      present[side] = true;
    }
  }
  const pose = result.poseLandmarks?.[0];
  if (pose?.length) {
    put(arrays, "pose", pose, result.poseWorldLandmarks?.[0]);
    present.pose = true;
  }
  const face = result.faceLandmarks?.[0];
  if (face?.length) {
    put(arrays, "face", face, null);      // the face has no world coordinates
    present.face = true;
  }
  const cats = result.faceBlendshapes?.[0]?.categories;
  if (cats?.length) {
    const byName = new Map(cats.map(c => [c.categoryName, c.score]));
    BLENDSHAPES.forEach((name, i) => { if (byName.has(name)) blend[i] = byName.get(name); });
  }
  return { image, world, blend, present };
}

// --- a whole recording -------------------------------------------------------
// frames: [{ image, world, blend, present, t }] with t in milliseconds.

export function trimToSigning(frames, margin = TRIM_MARGIN) {
  const hasHand = frames.map(f => f.present.left || f.present.right);
  const first = hasHand.indexOf(true);
  if (first === -1) return frames.slice(0, 0);
  const last = hasHand.lastIndexOf(true);
  return frames.slice(Math.max(0, first - margin), Math.min(frames.length, last + margin + 1));
}

// Friendly checks shown on the review screen, before anything is kept.
// "error" = cannot be kept; "warning" = can be kept, but worth a redo.
export function checkRecording(frames, entry, dominantHand = null) {
  const problems = [];
  const n = frames.length;
  if (!n || !frames.some(f => f.present.left || f.present.right)) {
    problems.push({ level: "error", code: "no_hands", message: "No hands were seen. Keep both hands inside the frame and try again." });
    return problems;
  }
  const share = key => frames.filter(f => (key === "hand" ? f.present.left || f.present.right : f.present[key])).length / n;
  if (entry?.motion === "dynamic" && n < MIN_FRAMES_DYNAMIC) {
    problems.push({ level: "error", code: "motion_too_short", message: `${entry.gloss.replace(/_/g, " ")} is a moving sign, but the recording is too short to show the movement. Sign it at a natural pace.` });
  }
  const fps = n > 1 ? (n - 1) / ((frames[n - 1].t - frames[0].t) / 1000) : 0;
  if (entry?.motion === "dynamic" && n > 1 && fps < MIN_FPS_MOVING) {
    problems.push({ level: "warning", code: "low_fps", message: `This device tracked only ${Math.round(fps)} frames per second, which is too few to capture the movement well. If you can, record moving signs on a newer phone, or close other apps and tabs first.` });
  }
  if (share("hand") < MIN_HAND_PRESENCE) {
    problems.push({ level: "warning", code: "hands_missing", message: "Your hands left the frame for part of the sign. Step back a little." });
  }
  if ((dominantHand === "left" || dominantHand === "right") && share(dominantHand) < MIN_DOMINANT_PRESENCE) {
    problems.push({ level: "warning", code: "signing_hand_missing", message: `Your signing hand (${dominantHand}) was out of view for ${Math.round((1 - share(dominantHand)) * 100)}% of the sign. Step back or move the phone so your whole signing space fits on screen.` });
  }
  if (share("pose") < 0.5) {
    problems.push({ level: "warning", code: "body_missing", message: "Your shoulders were not visible. Step back so your upper body fits on screen." });
  }
  if (share("face") < 0.5) {
    problems.push({ level: "warning", code: "face_missing", message: "Your face was not visible for most of the sign. Face the camera, with good light on your face." });
  }
  return problems;
}

export const hasErrors = problems => problems.some(p => p.level === "error");

// --- packing for storage and export ------------------------------------------
function concat(list, size) {
  const out = new Float32Array(list.length * size);
  list.forEach((a, i) => out.set(a, i * size));
  return out;
}

function toBase64(typedArray) {
  // typed arrays are little-endian on every phone and computer in use
  const bytes = new Uint8Array(typedArray.buffer, typedArray.byteOffset, typedArray.byteLength);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromBase64(b64, Type) {
  const s = atob(b64);
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  return new Type(bytes.buffer);
}

export function estimateFps(times) {
  if (times.length < 2) return 30;
  const span = (times[times.length - 1] - times[0]) / 1000;
  return span > 0 ? Math.round(((times.length - 1) / span) * 10) / 10 : 30;
}

// meta: everything SampleMeta needs except fps/layout_version/review/id/created_at
export function packSample(frames, meta) {
  const t0 = frames[0].t;
  const times = Float64Array.from(frames, f => f.t - t0);
  return {
    meta: {
      ...meta,
      fps: estimateFps(times),
      layout_version: LAYOUT_VERSION,
      review: "pending",
      id: meta.id || crypto.randomUUID().replace(/-/g, ""),
      created_at: meta.created_at || new Date().toISOString(),
    },
    num_frames: frames.length,
    frames: toBase64(concat(frames.map(f => f.image), NUM_POINTS * 3)),
    world: toBase64(concat(frames.map(f => f.world), NUM_POINTS * 3)),
    blendshapes: toBase64(concat(frames.map(f => f.blend), BLENDSHAPES.length)),
    timestamps: toBase64(times),
  };
}

// Unpacks a stored sample back into per-frame image arrays (for replay).
export function unpackImages(packed) {
  const all = fromBase64(packed.frames, Float32Array);
  const size = NUM_POINTS * 3;
  return Array.from({ length: packed.num_frames }, (_, i) => all.subarray(i * size, (i + 1) * size));
}

export function exportDocument(samples) {
  return { format: FORMAT, version: FORMAT_VERSION, layout: LAYOUT_VERSION, samples };
}
