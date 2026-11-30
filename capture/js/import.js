// Video importer: one video of several signs -> one recording per sign.
// Same tracker, same format, same checks and upload as the live recorder.
// The video file stays on the device; only tracked points are kept.

import { frameFromResult, checkRecording, hasErrors, packSample } from "./frames.js";
import { findSigns, matchWords } from "./segment.js";
import { createTracker } from "./tracker.js";
import { drawFrame } from "./draw.js";
import * as store from "./storage.js";
import * as uploader from "./uploader.js";

const APP_VERSION = "0.5.0";
const CONSENT_VERSION = "v2";
const IMPORT_FPS = 20;               // frames read per second of video
const MAX_SECONDS = 180;

const $ = s => document.querySelector(s);
const LANGUAGE = new URLSearchParams(location.search).get("lang") || "nsl";
const settings = store.loadSettings();
const pretty = g => g.replace(/^LETTER_/, "Letter ").replace(/^NUMBER_/, "Number ").replace(/_/g, " ").toLowerCase();

let vocab = [];
let tracker = null;
let job = null;
let result = null;   // { frames, dims, segments: [{ start, end, gloss, keep }] }

function show(name) {
  document.querySelectorAll(".screen").forEach(s => s.classList.toggle("active", s.id === `imp-${name}`));
  window.scrollTo({ top: 0, behavior: "smooth" });
}
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove("show"), 3000);
}

// --- 1. words ----------------------------------------------------------------
function renderMatches() {
  const m = matchWords($("#imp-words").value, vocab);
  $("#imp-matches").innerHTML = m.map((x, i) =>
    `<span class="chip ${x.gloss ? "chip-ok" : "chip-bad"}">${i + 1}. ${x.gloss ? pretty(x.gloss) : `"${x.text}" not in the sign list`}</span>`).join("");
  return m;
}
$("#imp-words").addEventListener("input", renderMatches);

$("#imp-form").addEventListener("submit", async e => {
  e.preventDefault();
  const err = $("#imp-error");
  const file = $("#imp-file").files[0];
  const words = renderMatches();
  const problem = !file ? "Choose a video first."
    : !words.length ? "Type the signs you made, in order."
    : words.some(w => !w.gloss) ? "Some words aren't in the sign list (shown in red). Fix or remove them."
    : "";
  err.textContent = problem;
  err.hidden = !problem;
  if (problem) return;
  try {
    await importVideo(file, words.map(w => w.gloss));
  } catch (ex) {
    show("start");
    err.textContent = ex.message;
    err.hidden = false;
  }
});

// --- 2. read the video frame by frame ----------------------------------------
const seeked = v => new Promise(res => {
  const done = () => { v.removeEventListener("seeked", done); res(); };
  v.addEventListener("seeked", done);
  setTimeout(done, 2000);                        // never hang on an odd file
});

async function importVideo(file, glosses) {
  show("reading");
  $("#imp-reading-title").textContent = "Loading the tracker…";
  if (!tracker) tracker = await createTracker(msg => ($("#imp-reading-title").textContent = msg));

  const video = document.createElement("video");
  video.muted = true; video.playsInline = true; video.preload = "auto";
  video.src = URL.createObjectURL(file);
  try {
    await new Promise((res, rej) => {
      video.onloadeddata = res;
      video.onerror = () => rej(new Error("This browser can't open that video. Try an MP4 from your phone's camera, or record it again in standard (not HEVC / high-efficiency) format."));
    });
    if (video.duration > MAX_SECONDS + 1) throw new Error(`That video is ${Math.round(video.duration)} seconds long. Please keep it under ${MAX_SECONDS / 60} minutes, or split it.`);

    const my = job = { cancelled: false };
    const frames = [];
    const total = Math.floor(video.duration * IMPORT_FPS);
    const base = tracker.lastT + 1000, started = performance.now();
    $("#imp-reading-title").textContent = file.name.replace(/\.[^.]+$/, "");
    for (let i = 0; i < total; i++) {
      if (my.cancelled) return;
      const t = i / IMPORT_FPS;
      video.currentTime = t;
      await seeked(video);
      const frame = frameFromResult(tracker.detectAt(video, base + t * 1000));
      frame.t = t * 1000;
      frames.push(frame);
      if (i % 3 === 0) {
        drawFrame($("#imp-canvas"), frame.image, video, false, video);
        $("#imp-bar").style.width = `${((i + 1) / total) * 100}%`;
        const perFrame = (performance.now() - started) / (i + 1);
        if (i > 10) $("#imp-eta").textContent = `About ${Math.ceil(((total - i) * perFrame) / 1000)} seconds left`;
        await new Promise(r => setTimeout(r, 0));
      }
    }
    const segments = findSigns(frames, IMPORT_FPS).map((s, i) => ({ ...s, gloss: glosses[i] || "", keep: true }));
    result = { frames, glosses, dims: { video_width: video.videoWidth, video_height: video.videoHeight }, segments };
    showReview();
  } finally {
    URL.revokeObjectURL(video.src);              // the video is released; only points remain
  }
}
$("#imp-cancel").addEventListener("click", () => { if (job) job.cancelled = true; show("start"); });

// --- 3. review ---------------------------------------------------------------
const entryFor = g => vocab.find(v => v.gloss === g);
const dominant = () => {
  const d = settings.dominant_hand || "unknown";
  // a mirrored video shows the signer's right hand as their left; recording the
  // opposite hand lets the pipeline's canonical mirroring put it right
  if (!$("#imp-mirrored").checked || d === "unknown") return d;
  return d === "right" ? "left" : "right";
};

function showReview() {
  const { segments, glosses } = result;
  $("#imp-found").textContent = `Found ${segments.length} sign${segments.length === 1 ? "" : "s"}`;
  $("#imp-found-note").textContent = segments.length === glosses.length
    ? "Each one is labelled in the order you typed. Play them to check, then save."
    : `You listed ${glosses.length}. Check each label below: a pause inside a sign can split it in two, and signs without a rest in between can merge.`;
  const options = `<option value="">Choose a sign…</option>` + vocab.map(v => `<option value="${v.gloss}">${pretty(v.gloss)}</option>`).join("");
  $("#imp-list").innerHTML = segments.map((s, i) => `
    <li class="seg card" data-i="${i}">
      <div class="seg-top"><span class="seg-num">${i + 1}</span>
        <span class="small">${((s.end - s.start) / IMPORT_FPS).toFixed(1)} s · from ${(s.start / IMPORT_FPS).toFixed(1)} s</span>
        <label class="seg-keep"><input type="checkbox" data-keep ${s.keep ? "checked" : ""}> Keep</label></div>
      <div class="stage stage-replay seg-stage"><canvas></canvas><button class="seg-play" data-play aria-label="Play sign ${i + 1}">▶</button></div>
      <label class="visually-hidden" for="seg-g-${i}">Sign ${i + 1}</label>
      <select id="seg-g-${i}" class="field" data-gloss>${options}</select>
      <ul class="problems" data-checks></ul>
    </li>`).join("") || `<li class="empty">No signs found. Make sure your hands rest below your elbows between signs, and that your upper body is in view.</li>`;
  show("review");                                // visible first: canvases need their real size
  document.querySelectorAll(".seg").forEach(li => {
    const i = Number(li.dataset.i);
    li.querySelector("[data-gloss]").value = segments[i].gloss;
    renderChecks(li, i);
  });
  updateSave();
  requestAnimationFrame(() => document.querySelectorAll(".seg").forEach(li => paintStill(li, Number(li.dataset.i))));
}

function segFrames(i) { const s = result.segments[i]; return result.frames.slice(s.start, s.end); }

function paintStill(li, i) {
  const f = segFrames(i);
  if (f.length) drawFrame(li.querySelector("canvas"), f[Math.floor(f.length / 2)].image,
                          { videoWidth: result.dims.video_width, videoHeight: result.dims.video_height }, true);
}

function renderChecks(li, i) {
  const g = result.segments[i].gloss;
  const problems = g ? checkRecording(segFrames(i), entryFor(g), dominant()) : [{ level: "error", message: "Choose which sign this is." }];
  result.segments[i].problems = problems;
  li.querySelector("[data-checks]").innerHTML = problems.map(p => `<li class="${p.level}">${p.message}</li>`).join("")
    || `<li class="ok">Looks good.</li>`;
  const keep = li.querySelector("[data-keep]");
  if (hasErrors(problems)) { keep.checked = false; keep.disabled = true; result.segments[i].keep = false; }
  else { keep.disabled = false; }
}

function updateSave() {
  const n = result.segments.filter(s => s.keep && s.gloss && !hasErrors(s.problems || [])).length;
  $("#imp-save").textContent = n ? `Save ${n} recording${n === 1 ? "" : "s"}` : "Nothing to save yet";
  $("#imp-save").disabled = !n;
}

let playing = null;
$("#imp-list").addEventListener("click", e => {
  const li = e.target.closest(".seg");
  if (!li || !e.target.closest("[data-play]")) return;
  const i = Number(li.dataset.i), frames = segFrames(i), canvas = li.querySelector("canvas");
  clearTimeout(playing);
  let k = 0;
  const dims = { videoWidth: result.dims.video_width, videoHeight: result.dims.video_height };
  const step = () => {
    if (!canvas.isConnected) return;               // list was replaced or saved
    drawFrame(canvas, frames[k].image, dims, true);
    k++;
    if (k < frames.length) playing = setTimeout(step, 1000 / IMPORT_FPS);
  };
  step();
});
$("#imp-list").addEventListener("change", e => {
  const li = e.target.closest(".seg");
  if (!li) return;
  const i = Number(li.dataset.i);
  if (e.target.matches("[data-gloss]")) { result.segments[i].gloss = e.target.value; result.segments[i].keep = true; li.querySelector("[data-keep]").checked = true; renderChecks(li, i); }
  if (e.target.matches("[data-keep]")) result.segments[i].keep = e.target.checked;
  updateSave();
});
$("#imp-mirrored").addEventListener("change", () => result && document.querySelectorAll(".seg").forEach(li => renderChecks(li, Number(li.dataset.i))));

$("#imp-save").addEventListener("click", async () => {
  clearTimeout(playing);
  $("#imp-save").disabled = true;
  let saved = 0;
  for (const [i, s] of result.segments.entries()) {
    if (!s.keep || !s.gloss || hasErrors(s.problems || [])) continue;
    const packed = packSample(segFrames(i), {
      language: LANGUAGE, gloss: s.gloss, signer_id: settings.signer_id, source: "contribution",
      consent: settings.consent, license: "CC-BY-4.0", dominant_hand: dominant(),
      capture: { app: "signbridge-capture", app_version: APP_VERSION, model: "holistic_landmarker",
                 capture_mode: "video-import", capture_fps: IMPORT_FPS, mirrored: $("#imp-mirrored").checked, ...result.dims },
    });
    packed.checks = (s.problems || []).map(p => p.code).filter(Boolean);
    await store.saveSample(packed);
    saved++;
  }
  result = null;
  toast(`Saved ${saved} recording${saved === 1 ? "" : "s"}. Uploading…`);
  await uploader.syncUploads();
  location.href = "index.html#mine";
});
$("#imp-again").addEventListener("click", () => { clearTimeout(playing); result = null; $("#imp-file").value = ""; show("start"); });

// --- start -------------------------------------------------------------------
(async function init() {
  if (settings.consent?.version !== CONSENT_VERSION) return show("noconsent");
  try {
    vocab = (await (await fetch("vocab.json")).json())[LANGUAGE].entries;
  } catch { toast("Could not load the sign list. Check your connection."); }
  show("start");
})();
