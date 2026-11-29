// SignBridge capture tool: consent → pick a sign → record → review → keep.
// Recordings are saved on the phone and exported as one file.

import { drawFrame } from "./draw.js";
import { frameFromResult, trimToSigning, checkRecording, hasErrors, packSample, unpackImages } from "./frames.js";
import { createTracker, openCamera } from "./tracker.js";
import * as store from "./storage.js";
import * as cloud from "./cloud.js";
import { DATA_REGION, CONTACT } from "./config.js";

const APP_VERSION = "0.4.0";
const CONSENT_VERSION = "v2";   // docs/consent/v2.md
const DURATION_MS = { static: 2000, dynamic: 3500, phrase: 4500 };   // max recording length
const COUNTDOWN = 3;

const $ = s => document.querySelector(s);
const params = new URLSearchParams(location.search);
const LANGUAGE = params.get("lang") || "nsl";

let settings = store.loadSettings();
let vocab = null;           // entries for LANGUAGE
let tracker = null;
let current = null;         // vocabulary entry being recorded
let lastFrames = null;      // trimmed frames awaiting review
let replayTimer = null;

// --- screens ---------------------------------------------------------------
function show(name) {
  document.querySelectorAll(".screen").forEach(s => s.classList.toggle("active", s.id === `screen-${name}`));
  document.querySelectorAll(".nav-item").forEach(b => b.setAttribute("aria-current", b.dataset.go === name ? "page" : "false"));
  $("#bottom-nav").hidden = name === "welcome" || name === "record" || name === "review";
  if (name !== "record") stopCamera();
  if (name !== "review") clearTimeout(replayTimer);
  if (name === "signs") renderSigns();
  if (name === "mine") renderMine();
  window.scrollTo({ top: 0, behavior: "smooth" });
}
document.addEventListener("click", e => {
  const go = e.target.closest("[data-go]")?.dataset.go;
  if (go) show(go);
});

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove("show"), 2600);
}

const pretty = gloss => gloss.replace(/^LETTER_/, "Letter ").replace(/^NUMBER_/, "Number ").replace(/_/g, " ").toLowerCase();

// --- consent ---------------------------------------------------------------
$("#consent-form").addEventListener("submit", e => {
  e.preventDefault();
  const f = e.target;
  const err = $("#consent-error");
  if (!f.train.checked || !f.adult.checked) {
    err.textContent = !f.adult.checked ? "You need to be 18 or older to contribute." : "Training consent is needed to take part.";
    err.hidden = false;
    return;
  }
  err.hidden = true;
  const scopes = ["train"];
  if (f.evaluate.checked) scopes.push("evaluate");
  if (f.publish.checked) scopes.push("publish");
  settings = {
    signer_id: settings.signer_id || "c_" + crypto.randomUUID().replace(/-/g, "").slice(0, 12),
    consent: { version: CONSENT_VERSION, scopes },
    consented_at: new Date().toISOString(),
    dominant_hand: f.hand.value,
  };
  store.saveSettings(settings);
  show("signs");
});

// --- sign list -------------------------------------------------------------
let activeCategory = "all";

async function loadVocab() {
  const res = await fetch("vocab.json");
  const all = await res.json();
  if (!all[LANGUAGE]) throw new Error(`No vocabulary for language "${LANGUAGE}"`);
  vocab = all[LANGUAGE].entries;
  const cats = ["all", ...new Set(vocab.map(v => v.category))];
  $("#category-chips").innerHTML = cats.map(c =>
    `<button class="chip" data-cat="${c}" aria-pressed="${c === activeCategory}">${c.replace(/_/g, " ")}</button>`).join("");
}

$("#category-chips").addEventListener("click", e => {
  const c = e.target.closest(".chip")?.dataset.cat;
  if (!c) return;
  activeCategory = c;
  document.querySelectorAll(".chip").forEach(b => b.setAttribute("aria-pressed", b.dataset.cat === c));
  renderSigns();
});
$("#sign-search").addEventListener("input", () => renderSigns());

async function renderSigns() {
  if (!vocab) return;
  const counts = await store.countsByGloss(LANGUAGE);
  const community = renderSigns.community || {};
  const q = $("#sign-search").value.trim().toLowerCase();
  const items = vocab.filter(v =>
    (activeCategory === "all" || v.category === activeCategory) &&
    (!q || pretty(v.gloss).includes(q) || v.english.some(w => w.includes(q))));
  const recorded = Object.keys(counts).length;
  $("#signs-progress").textContent = `${recorded} of ${vocab.length} signs recorded on this phone`;
  $("#sign-list").innerHTML = items.map((v, i) => {
    const n = counts[v.gloss] || 0;
    return `<li><button class="sign-item" data-gloss="${v.gloss}" style="--i:${Math.min(i, 20)}">
      <span class="sign-text"><span class="sign-name">${pretty(v.gloss)}</span>
      <span class="sign-words">${v.english.join(", ") || (v.kind === "letter" ? "fingerspelling" : "")}${
        community[v.gloss] ? ` · ${community[v.gloss].accepted} accepted from ${community[v.gloss].signers} ${community[v.gloss].signers == 1 ? "person" : "people"}` : ""}</span></span>
      ${v.motion === "dynamic" ? '<span class="badge badge-moving">Moving</span>' : '<span class="badge">Still</span>'}
      <span class="count ${n ? "" : "count-zero"}" aria-label="${n} recordings">${n}</span></button></li>`;
  }).join("") || `<li class="muted">No signs match "${q}".</li>`;
}

$("#sign-list").addEventListener("click", e => {
  const g = e.target.closest(".sign-item")?.dataset.gloss;
  if (g) startRecordScreen(vocab.find(v => v.gloss === g));
});

// --- camera + tracking -------------------------------------------------------
// Two stages, so slow phones still capture smooth motion:
//   1. while the person signs, the camera only CAPTURES frames (cheap, full speed);
//   2. afterwards the tracker READS each captured frame, at whatever speed the
//      phone manages, with a progress bar. Each frame is discarded as soon as
//      it has been read: no video is ever stored or sent.
const CAPTURE_FPS = { static: 10, dynamic: 20 };   // frames captured per second
const CAPTURE_LONG_SIDE = 480;                      // px; plenty for tracking, light on memory
const MAX_CAPTURE_FRAMES = 100;

let stream = null;
let capture = null;      // frames being captured right now
let processing = null;   // the read-after-recording job, if running
let lastDims = {};

function stopCamera() {
  tracker?.stop();
  stream?.getTracks().forEach(t => t.stop());
  stream = null;
  if (capture) { capture.done = true; capture.bitmaps.forEach(b => b?.close()); capture = null; }
  if (processing) processing.cancelled = true;
  document.body.classList.remove("recording");
}

async function startRecordScreen(entry) {
  current = entry;
  $("#record-title").textContent = pretty(entry.gloss);
  $("#record-english").textContent = entry.english.length ? `"${entry.english.join('", "')}"` : "";
  $("#record-hint").textContent = entry.motion === "dynamic"
    ? "This sign moves. Sign it at your normal pace, the way you would in a conversation."
    : "Hold the handshape steady until the bar fills.";
  $("#btn-record").disabled = true;
  $("#btn-record").hidden = false;
  $("#btn-stop").hidden = true;
  $("#speed").textContent = "";
  show("record");

  const status = $("#stage-status");
  try {
    // camera first: people can get into position while the model downloads
    status.textContent = "Opening the camera…";
    stream = await openCamera($("#video"));
    if (!tracker) tracker = await createTracker(msg => (status.textContent = msg));
    if (!stream) return;                         // left the screen while loading
    status.textContent = "Step back until your hands, shoulders and face are all on screen.";
    $("#btn-record").disabled = false;
    tracker.start($("#video"), onTrackedFrame);  // live preview, only to help with framing
  } catch (err) {
    status.textContent = "";
    $("#record-hint").textContent = err.name === "NotAllowedError"
      ? "Camera permission was refused. Allow the camera for this site in your browser settings, then try again."
      : err.message || "Something went wrong starting the camera.";
  }
}

const kindOf = entry => (entry.kind === "phrase" ? "phrase" : entry.motion);

function onTrackedFrame(result, t) {
  const frame = frameFromResult(result);
  drawFrame($("#overlay"), frame.image, $("#video"));
  $("#see-hands").classList.toggle("on", frame.present.left || frame.present.right);
  $("#see-body").classList.toggle("on", frame.present.pose);
  $("#see-face").classList.toggle("on", frame.present.face);
  if (tracker?.fps && (!onTrackedFrame.last || t - onTrackedFrame.last > 500)) {
    onTrackedFrame.last = t;
    const fps = Math.max(1, Math.round(tracker.fps));
    const frames = (DURATION_MS[kindOf(current)] / 1000) * CAPTURE_FPS[current.motion];
    const wait = Math.ceil(frames / fps);
    $("#speed").textContent = `Tracking speed: ${fps} frames per second (${tracker.delegate === "GPU" ? "graphics chip" : "processor only"}).`
      + (wait > 3 ? ` Your sign is captured at full speed, then read: about ${wait} seconds on this device.` : "");
  }
}

// --- record ----------------------------------------------------------------
$("#btn-record").addEventListener("click", async () => {
  $("#btn-record").disabled = true;
  const cd = $("#countdown");
  for (let n = COUNTDOWN; n > 0; n--) {
    cd.textContent = n;
    cd.classList.remove("pop"); void cd.offsetWidth; cd.classList.add("pop");
    await new Promise(r => setTimeout(r, 900));
  }
  cd.textContent = "";
  if (!stream || !$("#screen-record").classList.contains("active")) return;   // left during the countdown
  tracker.stop();                                 // free the phone for capturing
  $("#overlay").getContext("2d").clearRect(0, 0, $("#overlay").width, $("#overlay").height);
  $("#stage-status").textContent = "Sign now";
  document.body.classList.add("recording");
  $("#btn-record").hidden = true;
  $("#btn-stop").hidden = false;
  startCapture();
});

$("#btn-stop").addEventListener("click", () => capture && finishCapture());

async function grabFrame(video) {
  const w = video.videoWidth, h = video.videoHeight;
  const k = Math.min(1, CAPTURE_LONG_SIDE / Math.max(w, h));
  try {
    return await createImageBitmap(video, { resizeWidth: Math.round(w * k), resizeHeight: Math.round(h * k), resizeQuality: "medium" });
  } catch {
    return createImageBitmap(video);              // browsers without resize support
  }
}

function startCapture() {
  const v = $("#video");
  const c = capture = {
    bitmaps: [], times: [], pending: 0, done: false, last: -Infinity,
    startedAt: performance.now(),
    max: DURATION_MS[kindOf(current)],
    fps: CAPTURE_FPS[current.motion],
    dims: { video_width: v.videoWidth || null, video_height: v.videoHeight || null },
    delegate: tracker.delegate,
  };
  const interval = 1000 / c.fps;
  const hasRVFC = "requestVideoFrameCallback" in HTMLVideoElement.prototype;
  const tick = () => {
    if (c.done) return;
    const now = performance.now();
    if (now - c.last >= interval * 0.85 && c.bitmaps.length < MAX_CAPTURE_FRAMES) {
      c.last = now;
      const i = c.bitmaps.push(null) - 1;
      c.times.push(now);
      c.pending++;
      grabFrame(v).then(b => { if (c.done && !c.finishing) b.close(); else c.bitmaps[i] = b; })
                  .catch(() => {}).finally(() => c.pending--);
    }
    const elapsed = now - c.startedAt;
    $("#progress-bar").style.width = `${Math.min(100, (elapsed / c.max) * 100)}%`;
    if (elapsed >= c.max) { finishCapture(); return; }
    hasRVFC ? v.requestVideoFrameCallback(tick) : requestAnimationFrame(tick);
  };
  tick();
}

async function finishCapture() {
  const c = capture;
  if (!c || c.done) return;
  c.done = true;
  c.finishing = true;
  capture = null;
  document.body.classList.remove("recording");
  $("#btn-stop").hidden = true;
  while (c.pending > 0) await new Promise(r => setTimeout(r, 10));
  stream?.getTracks().forEach(t => t.stop());    // camera off; frames are in memory
  stream = null;
  const frames = await readCapturedFrames(c);
  if (!frames) return;                           // cancelled (left the screen)
  lastDims = { ...c.dims, delegate: c.delegate, capture_mode: "record-then-track", capture_fps: c.fps };
  lastFrames = trimToSigning(frames);
  showReview();
}

async function readCapturedFrames(c) {
  const job = processing = { cancelled: false };
  const items = c.bitmaps.map((b, i) => ({ b, t: c.times[i] })).filter(x => x.b);
  const status = $("#stage-status"), canvas = $("#overlay"), bar = $("#progress-bar");
  const frames = [];
  const base = tracker.lastT + 1000, t0 = items[0]?.t ?? 0;
  for (let i = 0; i < items.length; i++) {
    if (job.cancelled) { items.slice(i).forEach(x => x.b.close()); return null; }
    const { b, t } = items[i];
    const frame = frameFromResult(tracker.detectAt(b, base + (t - t0)));
    frame.t = t;                                 // real capture time, for animation
    frames.push(frame);
    drawFrame(canvas, frame.image, { videoWidth: b.width, videoHeight: b.height }, false, b);
    b.close();                                   // this frame is gone for good
    status.textContent = `Reading your signing… ${Math.round(((i + 1) / items.length) * 100)}%`;
    bar.style.width = `${((i + 1) / items.length) * 100}%`;
    await new Promise(r => setTimeout(r, 0));    // let the screen update
  }
  bar.style.width = "0";
  processing = null;
  return frames;
}

// --- review ----------------------------------------------------------------
function showReview() {
  $("#review-title").textContent = pretty(current.gloss);
  const problems = checkRecording(lastFrames, current, settings.dominant_hand);
  $("#review-problems").innerHTML = problems.length
    ? problems.map(p => `<li class="${p.level}">${p.message}</li>`).join("")
    : `<li class="ok">Looks good: hands, shoulders and face were all tracked.</li>`;
  $("#btn-keep").disabled = hasErrors(problems);
  show("review");
  replay(lastFrames.map(f => f.image), lastFrames.map(f => f.t));
}

function replay(images, times) {
  clearTimeout(replayTimer);
  if (!images.length) return;
  const canvas = $("#replay");
  let i = 0;
  const step = () => {
    drawFrame(canvas, images[i], { videoWidth: lastDims.video_width, videoHeight: lastDims.video_height }, true);   // lastDims also carries delegate
    const wait = i + 1 < images.length ? times[i + 1] - times[i] : 700;   // real timing, pause at the end
    i = (i + 1) % images.length;
    replayTimer = setTimeout(step, wait);
  };
  step();
}

$("#btn-redo").addEventListener("click", () => startRecordScreen(current));
$("#btn-keep").addEventListener("click", async () => {
  const packed = packSample(lastFrames, {
    language: LANGUAGE,
    gloss: current.gloss,
    signer_id: settings.signer_id,
    source: "contribution",
    consent: settings.consent,
    license: "CC-BY-4.0",
    dominant_hand: settings.dominant_hand,
    capture: {
      app: "signbridge-capture", app_version: APP_VERSION, model: "holistic_landmarker", ...lastDims,
    },
  });
  packed.checks = checkRecording(lastFrames, current, settings.dominant_hand).map(p => p.code);
  await store.saveSample(packed);
  toast(`Saved: ${pretty(current.gloss)}. Thank you!`);
  show("signs");
  syncUploads();                                  // in the background; waits if offline
});

// --- upload (brick 3) ----------------------------------------------------------
// Kept recordings upload in the background. Offline, they wait on the phone
// and go up when the connection returns.
let syncing = false;
async function syncUploads({ quiet = true } = {}) {
  if (!cloud.cloudEnabled() || syncing || !navigator.onLine) return;
  syncing = true;
  let sent = 0, failed = 0, lastError = "";
  try {
    for (const s of await store.allSamples()) {
      if (s.uploaded_at) continue;
      try {
        await cloud.uploadSample(s);
        s.uploaded_at = new Date().toISOString();
        delete s.upload_error;
        sent++;
      } catch (e) {
        s.upload_error = e.message;
        lastError = e.message;
        failed++;
      }
      await store.saveSample(s);
    }
  } finally {
    syncing = false;
  }
  if (sent) toast(`Uploaded ${sent} recording${sent === 1 ? "" : "s"}. Thank you!`);
  else if (failed && !quiet) toast(`Upload failed: ${lastError}`);
  if ($("#screen-mine").classList.contains("active")) renderMine();
}
window.addEventListener("online", () => syncUploads());

// --- my recordings -----------------------------------------------------------
async function renderMine() {
  $("#signer-id").textContent = settings.signer_id || "–";
  const all = await store.allSamples();
  $("#mine-count").textContent = all.length;
  const signs = new Set(all.map(s => s.meta.gloss)).size;
  $("#mine-summary").textContent = `${all.length === 1 ? "recording" : "recordings"} on this phone, ${signs} ${signs === 1 ? "sign" : "different signs"}`;
  $("#btn-export").disabled = !all.length;
  const waiting = all.filter(s => !s.uploaded_at).length;
  $("#cloud-box").hidden = !cloud.cloudEnabled();
  $("#btn-upload").hidden = !waiting;
  $("#btn-upload").textContent = `Upload ${waiting} waiting recording${waiting === 1 ? "" : "s"}`;
  let statuses = {};
  if (cloud.cloudEnabled() && navigator.onLine && all.some(s => s.uploaded_at)) {
    try { statuses = await cloud.myStatuses(); } catch { /* offline or not signed in yet */ }
  }
  const label = s => {
    if (!cloud.cloudEnabled()) return "";
    if (!s.uploaded_at) return s.upload_error ? '<span class="status status-wait">Not sent yet, will retry</span>' : '<span class="status status-wait">Waiting to upload</span>';
    const r = statuses[s.meta.id];
    if (r?.status === "accepted") return '<span class="status status-ok">Accepted</span>';
    if (r?.status === "rejected") return `<span class="status status-no">Not accepted${r.review_note ? `: ${escapeHtml(r.review_note)}` : ""}</span>`;
    return '<span class="status">Uploaded, waiting for review</span>';
  };
  $("#mine-list").innerHTML = all.slice().reverse().map(s =>
    `<li><span><strong>${pretty(s.meta.gloss)}</strong> · ${s.num_frames} frames ${label(s)}</span>
     <button data-delete="${s.meta.id}" aria-label="Delete this recording of ${pretty(s.meta.gloss)}">Delete</button></li>`).join("");
}

const escapeHtml = t => String(t).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

$("#mine-list").addEventListener("click", async e => {
  const id = e.target.closest("[data-delete]")?.dataset.delete;
  if (!id) return;
  const s = await store.getSample(id);
  if (s?.uploaded_at) {
    try { await cloud.deleteUpload(id); }
    catch (err) { toast(`Could not delete the uploaded copy: ${err.message}. Try again when online.`); return; }
  }
  await store.deleteSample(id);
  toast(s?.uploaded_at ? "Deleted from this phone and from SignBridge" : "Recording deleted");
  renderMine();
});
$("#btn-upload").addEventListener("click", () => syncUploads({ quiet: false }));
$("#btn-delete-cloud").addEventListener("click", async () => {
  if (!confirm("Delete every recording you uploaded from SignBridge's storage? Recordings on this phone stay.")) return;
  try {
    const n = await cloud.deleteAllMyUploads();
    for (const s of await store.allSamples()) { delete s.uploaded_at; await store.saveSample(s); }
    toast(`Deleted ${n} uploaded recording${n === 1 ? "" : "s"} from SignBridge`);
    renderMine();
  } catch (err) { toast(`Could not delete: ${err.message}`); }
});
$("#btn-export").addEventListener("click", async () => {
  const n = await store.exportAll();
  toast(n ? `Downloaded ${n} recordings` : "Nothing to download yet");
});
$("#btn-delete-all").addEventListener("click", async () => {
  if (!confirm("Delete every recording on this phone? This cannot be undone.")) return;
  await store.deleteAll();
  toast("All recordings deleted");
  renderMine();
});
$("#btn-reset").addEventListener("click", async () => {
  if (!confirm("Withdraw consent? This deletes all your recordings, on this phone and any you uploaded to SignBridge, and resets the app.")) return;
  if (cloud.cloudEnabled()) {
    try { await cloud.deleteAllMyUploads(); }
    catch (err) { toast(`Could not delete your uploads (${err.message}). Connect to the internet and try again.`); return; }
  }
  await store.deleteAll();
  store.clearSettings();
  settings = {};
  show("welcome");
});

// --- start -------------------------------------------------------------------
(async function init() {
  fillConsentDetails();
  try { await loadVocab(); } catch (e) { toast("Could not load the sign list. Check your connection."); }
  show(settings.consent?.version === CONSENT_VERSION ? "signs" : "welcome");
  if (cloud.cloudEnabled()) {
    syncUploads();
    cloud.progress(LANGUAGE).then(p => { renderSigns.community = p; renderSigns(); }).catch(() => {});
  }
})();

// Consent text depends on how this copy of SignBridge is set up (config.js).
function fillConsentDetails() {
  const on = cloud.cloudEnabled();
  document.querySelectorAll("[data-if-cloud]").forEach(el => (el.hidden = !on));
  document.querySelectorAll("[data-if-local]").forEach(el => (el.hidden = on));
  document.querySelectorAll("[data-region]").forEach(el => (el.textContent = DATA_REGION || "a region still to be confirmed"));
  document.querySelectorAll("[data-contact]").forEach(el => (el.textContent = CONTACT || "the SignBridge team (contact details coming soon)"));
}
