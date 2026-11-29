// Talks to SignBridge's Supabase project: upload, status, delete-my-data,
// reviewer sign-in and review. Shared by the capture app and review/.
// Access rules live in the database (platform/supabase/migrations/), not here.

import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js";
import { exportDocument } from "./frames.js";

const LIB = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.2/+esm";  // pinned
const BUCKET = "recordings";

export const cloudEnabled = () => Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);

let client = null;
export async function getClient() {
  if (!cloudEnabled()) throw new Error("Upload is not set up for this copy of SignBridge.");
  if (!client) {
    const { createClient } = await import(LIB);
    client = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: true, storageKey: "signbridge-auth", detectSessionInUrl: true },
    });
  }
  return client;
}

const fail = (res, what) => { if (res.error) throw new Error(`${what}: ${res.error.message}`); return res.data; };

export async function gzipJson(obj) {
  const text = JSON.stringify(obj);
  if (!("CompressionStream" in globalThis)) return new Blob([text], { type: "application/json" });
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Blob([await new Response(stream).arrayBuffer()], { type: "application/gzip" });
}

export async function gunzipJson(blob) {
  const head = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
  const plain = head[0] === 0x1f && head[1] === 0x8b
    ? new Response(blob.stream().pipeThrough(new DecompressionStream("gzip")))
    : new Response(blob);
  return JSON.parse(await plain.text());
}

// --- contributors --------------------------------------------------------------
// Each phone gets an anonymous account: no name, email or phone number.
export async function contributor() {
  const sb = await getClient();
  const { data } = await sb.auth.getSession();
  if (data?.session?.user) return data.session.user;
  return fail(await sb.auth.signInAnonymously(), "Could not start an anonymous session").user;
}

export const pathFor = (user, packed) => `${user.id}/${packed.meta.id}.json.gz`;

// Upload one kept recording. Safe to retry: an upload that already went
// through is treated as done.
export async function uploadSample(packed) {
  const sb = await getClient();
  const user = await contributor();
  const path = pathFor(user, packed);
  const up = await sb.storage.from(BUCKET).upload(path, await gzipJson(exportDocument([packed])),
                                                 { contentType: "application/gzip", upsert: false });
  if (up.error && !/exist|duplicate/i.test(up.error.message)) throw new Error(`Upload failed: ${up.error.message}`);
  const m = packed.meta;
  const ins = await sb.from("recordings").insert({
    id: m.id, signer_id: m.signer_id, language: m.language, gloss: m.gloss,
    consent_version: m.consent.version, consent_scopes: m.consent.scopes,
    num_frames: packed.num_frames, fps: m.fps, warnings: packed.checks || [],
    app_version: m.capture?.app_version || null, storage_path: path,
  });
  if (ins.error && ins.error.code !== "23505") throw new Error(`Saving failed: ${ins.error.message}`);  // 23505 = already saved
  return path;
}

// Status of everything this phone has uploaded: { id: {status, review_note} }
export async function myStatuses() {
  const sb = await getClient();
  const { data } = await sb.auth.getSession();
  if (!data?.session) return {};
  const rows = fail(await sb.from("recordings").select("id, status, review_note"), "Could not check uploads");
  return Object.fromEntries(rows.map(r => [r.id, r]));
}

export async function deleteUpload(id) {
  const sb = await getClient();
  const { data } = await sb.auth.getSession();
  if (!data?.session) return;
  const path = `${data.session.user.id}/${id}.json.gz`;
  fail(await sb.storage.from(BUCKET).remove([path]), "Could not delete the file");
  fail(await sb.from("recordings").delete().eq("id", id), "Could not delete the record");
}

// Delete-my-data: every file and record this phone uploaded.
export async function deleteAllMyUploads() {
  const sb = await getClient();
  const { data } = await sb.auth.getSession();
  if (!data?.session) return 0;
  const uid = data.session.user.id;
  const files = fail(await sb.storage.from(BUCKET).list(uid, { limit: 1000 }), "Could not list files") || [];
  if (files.length) fail(await sb.storage.from(BUCKET).remove(files.map(f => `${uid}/${f.name}`)), "Could not delete files");
  const rows = fail(await sb.from("recordings").delete().eq("owner", uid).select("id"), "Could not delete records") || [];
  return rows.length;
}

export async function progress(language) {
  const sb = await getClient();
  const rows = fail(await sb.rpc("progress", { lang: language }), "Could not load progress") || [];
  return Object.fromEntries(rows.map(r => [r.gloss, r]));
}

// --- reviewers -----------------------------------------------------------------
export async function reviewerSession() {
  const sb = await getClient();
  const { data } = await sb.auth.getSession();
  const user = data?.session?.user;
  if (!user || user.is_anonymous) return null;
  let isReviewer = fail(await sb.rpc("is_reviewer"), "Could not check reviewer access");
  if (!isReviewer) {
    // someone may have invited this email: turn the invite into access
    const claim = await sb.rpc("claim_reviewer_invite");
    if (!claim.error && claim.data) isReviewer = true;
  }
  const isAdmin = isReviewer ? Boolean((await sb.rpc("is_admin")).data) : false;
  return { user, isReviewer, isAdmin };
}

// --- admins: the review team -------------------------------------------------
export async function inviteReviewer(email) {
  const sb = await getClient();
  return fail(await sb.rpc("invite_reviewer", { invite_email: email }), "Could not add the reviewer");
}
export async function reviewTeam() {
  const sb = await getClient();
  return fail(await sb.rpc("review_team"), "Could not load the review team") || [];
}
export async function removeReviewer(email) {
  const sb = await getClient();
  return fail(await sb.rpc("remove_reviewer", { target_email: email }), "Could not remove");
}

export async function sendSignInLink(email) {
  const sb = await getClient();
  fail(await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: location.href.split("#")[0].split("?")[0] } }),
       "Could not send the sign-in link");
}

export async function signOut() { await (await getClient()).auth.signOut(); }

export async function listRecordings({ status = "pending", language = "nsl", gloss = "" } = {}) {
  const sb = await getClient();
  let q = sb.from("recordings").select("*").eq("language", language).order("created_at", { ascending: true }).limit(200);
  if (status !== "all") q = q.eq("status", status);
  if (gloss) q = q.ilike("gloss", `%${gloss.toUpperCase().replace(/\s+/g, "_")}%`);
  return fail(await q, "Could not load recordings");
}

export async function countByStatus(language = "nsl") {
  const sb = await getClient();
  const out = {};
  for (const status of ["pending", "accepted", "rejected"]) {
    const r = await sb.from("recordings").select("id", { count: "exact", head: true }).eq("language", language).eq("status", status);
    out[status] = r.count ?? 0;
  }
  return out;
}

export async function downloadRecording(path) {
  const sb = await getClient();
  const blob = fail(await sb.storage.from(BUCKET).download(path), "Could not open the recording");
  const doc = await gunzipJson(blob);
  return doc.samples[0];
}

export async function review(id, status, note = null) {
  const sb = await getClient();
  fail(await sb.from("recordings").update({ status, review_note: note || null }).eq("id", id), "Could not save the review");
}
