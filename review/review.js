// SignBridge review page: reviewers accept or reject uploaded recordings.
// Who may see and change what is enforced by the database
// (platform/supabase/migrations/), not by this page.

import * as cloud from "../capture/js/cloud.js";
import { drawFrame } from "../capture/js/draw.js";
import { unpackImages, fromBase64 } from "../capture/js/frames.js";

const $ = s => document.querySelector(s);
const pretty = g => g.replace(/^LETTER_/, "Letter ").replace(/^NUMBER_/, "Number ").replace(/_/g, " ").toLowerCase();
const LANGUAGE = new URLSearchParams(location.search).get("lang") || "nsl";

let vocab = {};
let items = [];
let selected = null;
let status = "pending";
let replayTimer = null;

function show(name) {
  document.querySelectorAll(".screen").forEach(s => s.classList.toggle("active", s.id === `screen-${name}`));
}
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove("show"), 2600);
}

// --- sign in -----------------------------------------------------------------
$("#signin-form").addEventListener("submit", async e => {
  e.preventDefault();
  const msg = $("#signin-msg");
  try {
    await cloud.sendSignInLink($("#email").value.trim());
    msg.textContent = "Check your email and open the sign-in link on this device.";
  } catch (err) {
    msg.textContent = err.message;
  }
});
document.addEventListener("click", async e => {
  if (e.target.closest("[data-signout]")) { await cloud.signOut(); location.reload(); }
});

// --- queue -------------------------------------------------------------------
document.querySelector(".filters .chips").addEventListener("click", e => {
  const s = e.target.closest("[data-status]")?.dataset.status;
  if (!s) return;
  status = s;
  document.querySelectorAll("[data-status]").forEach(b => b.setAttribute("aria-pressed", b.dataset.status === s));
  loadQueue();
});
let filterTimer;
$("#gloss-filter").addEventListener("input", () => { clearTimeout(filterTimer); filterTimer = setTimeout(loadQueue, 300); });

async function loadCounts() {
  const c = await cloud.countByStatus(LANGUAGE);
  $("#counts").innerHTML = `<span class="count-pill"><b>${c.pending}</b>waiting</span>
    <span class="count-pill"><b>${c.accepted}</b>accepted</span><span class="count-pill"><b>${c.rejected}</b>not accepted</span>`;
}

async function loadQueue(keepId = null) {
  try {
    items = await cloud.listRecordings({ status, language: LANGUAGE, gloss: $("#gloss-filter").value.trim() });
  } catch (err) { toast(err.message); items = []; }
  renderQueue();
  const next = items.find(i => i.id === keepId) || items[0];
  if (next) select(next.id); else { $("#detail").hidden = true; selected = null; }
  loadCounts().catch(() => {});
}

function renderQueue() {
  $("#queue").innerHTML = items.length ? items.map(r => `
    <li><button class="q-item" data-id="${r.id}" aria-current="${r.id === selected?.id}">
      <span class="q-top"><span>${pretty(r.gloss)}</span>${r.warnings?.length ? `<span class="warn-dot">${r.warnings.length} check${r.warnings.length > 1 ? "s" : ""}</span>` : ""}</span>
      <span class="q-sub">${r.num_frames} frames · ${r.fps ? Math.round(r.fps) + "/s" : ""} · ${r.signer_id} · ${new Date(r.created_at).toLocaleString()}</span>
      ${r.status !== "pending" ? `<span class="q-sub">${r.status === "accepted" ? "Accepted" : "Not accepted"}${r.review_note ? ": " + escapeHtml(r.review_note) : ""}</span>` : ""}
    </button></li>`).join("")
    : `<li class="empty">${status === "pending" ? "Nothing waiting for review. 🎉" : "No recordings here."}</li>`;
}
$("#queue").addEventListener("click", e => { const id = e.target.closest("[data-id]")?.dataset.id; if (id) select(id); });

const CHECK_TEXT = {
  hands_missing: "Hands left the frame for part of the sign",
  signing_hand_missing: "The signing hand was out of view for much of the sign",
  body_missing: "Shoulders were not visible",
  face_missing: "Face was not visible for most of the sign",
  low_fps: "Recorded slowly: movement may be under-sampled",
};

async function select(id) {
  selected = items.find(i => i.id === id);
  if (!selected) return;
  renderQueue();
  const r = selected, entry = vocab[r.gloss];
  $("#detail").hidden = false;
  $("#d-gloss").textContent = pretty(r.gloss);
  $("#d-english").textContent = entry?.english?.length ? `"${entry.english.join('", "')}"` : "";
  $("#d-meta").textContent = `${r.num_frames} frames · ${r.fps ? Math.round(r.fps) : "?"} frames per second · contributor ${r.signer_id} · consent ${r.consent_version}: ${r.consent_scopes.join(", ")}`;
  $("#d-checks").innerHTML = (r.warnings || []).map(w => `<li>${CHECK_TEXT[w] || w}</li>`).join("")
    || `<li class="ok">No automatic warnings.</li>`;
  $("#d-note").value = r.review_note || "";
  document.querySelectorAll("[data-reason]").forEach(b => b.setAttribute("aria-pressed", "false"));
  $("#d-status").textContent = r.status === "pending" ? "" : `Currently: ${r.status}`;
  clearTimeout(replayTimer);
  const canvas = $("#d-canvas");
  canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
  try {
    const packed = await cloud.downloadRecording(r.storage_path);
    if (selected?.id !== id) return;                // moved on while loading
    replay(packed);
  } catch (err) { $("#d-status").textContent = err.message; }
}

function replay(packed) {
  const images = unpackImages(packed);
  const times = packed.timestamps ? fromBase64(packed.timestamps, Float64Array) : images.map((_, i) => i * 50);
  const dims = { videoWidth: packed.meta.capture?.video_width, videoHeight: packed.meta.capture?.video_height };
  let i = 0;
  const step = () => {
    drawFrame($("#d-canvas"), images[i], dims, true);
    const wait = i + 1 < images.length ? times[i + 1] - times[i] : 800;
    i = (i + 1) % images.length;
    replayTimer = setTimeout(step, wait);
  };
  step();
}

document.querySelector(".reasons").addEventListener("click", e => {
  const b = e.target.closest("[data-reason]");
  if (!b) return;
  const on = b.getAttribute("aria-pressed") !== "true";
  b.setAttribute("aria-pressed", on);
  const reasons = [...document.querySelectorAll('[data-reason][aria-pressed="true"]')].map(x => x.dataset.reason);
  $("#d-note").value = reasons.join("; ");
});

async function decide(newStatus) {
  if (!selected) return;
  const id = selected.id, idx = items.findIndex(i => i.id === id);
  try {
    await cloud.review(id, newStatus, $("#d-note").value.trim());
    toast(newStatus === "accepted" ? `Accepted: ${pretty(selected.gloss)}` : `Not accepted: ${pretty(selected.gloss)}`);
    const next = items[idx + 1] || items[idx - 1];
    await loadQueue(status === "all" ? id : next?.id);
  } catch (err) { toast(err.message); }
}
$("#d-accept").addEventListener("click", () => decide("accepted"));
$("#d-reject").addEventListener("click", () => decide("rejected"));
document.addEventListener("keydown", e => {
  if (!$("#screen-queue").classList.contains("active") || e.target.closest("input, textarea")) return;
  if (e.key === "a" || e.key === "A") decide("accepted");
  if (e.key === "r" || e.key === "R") decide("rejected");
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    const i = items.findIndex(x => x.id === selected?.id) + (e.key === "ArrowDown" ? 1 : -1);
    if (items[i]) { e.preventDefault(); select(items[i].id); }
  }
});

// --- review team (admins only; the database enforces it) ---------------------
async function loadTeam() {
  let team = [];
  try { team = await cloud.reviewTeam(); } catch (err) { toast(err.message); }
  const me = $("#who").textContent.toLowerCase();
  $("#team-list").innerHTML = team.map(t => `<li><span>${escapeHtml(t.email)}<span class="role role-${t.role}">${
    t.role === "invited" ? "invited, not signed in yet" : t.role}</span></span>${
    t.role === "admin" ? "" : `<button data-remove="${escapeHtml(t.email)}">${t.role === "invited" ? "Cancel" : "Remove"}</button>`}</li>`).join("");
}
$("#invite-form").addEventListener("submit", async e => {
  e.preventDefault();
  const email = $("#invite-email").value.trim();
  try {
    const r = await cloud.inviteReviewer(email);
    toast(r === "added" ? `${email} can review now` : `Invited ${email}. They can review once they sign in here.`);
    $("#invite-email").value = "";
    loadTeam();
  } catch (err) { toast(err.message); }
});
$("#team-list").addEventListener("click", async e => {
  const email = e.target.closest("[data-remove]")?.dataset.remove;
  if (!email || !confirm(`Remove ${email} from the review team?`)) return;
  try { await cloud.removeReviewer(email); toast(`Removed ${email}`); loadTeam(); }
  catch (err) { toast(err.message); }
});

const escapeHtml = t => String(t).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// --- start ---------------------------------------------------------------------
(async function init() {
  if (!cloud.cloudEnabled()) return show("off");
  try {
    const all = await (await fetch("../capture/vocab.json")).json();
    vocab = Object.fromEntries((all[LANGUAGE]?.entries || []).map(e => [e.gloss, e]));
  } catch { /* names still show from the gloss */ }
  let s = null;
  try { s = await cloud.reviewerSession(); } catch (err) { toast(err.message); }
  if (!s) return show("signin");
  if (!s.isReviewer) {
    $("#nr-email").textContent = s.user.email || s.user.id;
    $("#nr-sql").textContent = `insert into public.reviewers (user_id, note, is_admin)\nvalues ('${s.user.id}', '${(s.user.email || "").replace(/'/g, "")}', true)\non conflict (user_id) do update set is_admin = true;`;
    return show("notreviewer");
  }
  $("#who").textContent = s.user.email;
  show("queue");
  if (s.isAdmin) { $("#team").hidden = false; loadTeam(); }
  loadQueue();
})();
