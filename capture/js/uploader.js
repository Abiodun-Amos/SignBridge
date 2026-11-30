// Uploads kept recordings in the background (brick 3). Shared by the
// recorder (app.js) and the video importer (import.js). Offline, recordings
// wait on the phone and go up when the connection returns.

import * as store from "./storage.js";
import * as cloud from "./cloud.js";

let syncing = false;

// Returns { sent, failed, lastError }.
export async function syncUploads() {
  const result = { sent: 0, failed: 0, lastError: "" };
  if (!cloud.cloudEnabled() || syncing || !navigator.onLine) return result;
  syncing = true;
  try {
    for (const s of await store.allSamples()) {
      if (s.uploaded_at) continue;
      try {
        await cloud.uploadSample(s);
        s.uploaded_at = new Date().toISOString();
        delete s.upload_error;
        result.sent++;
      } catch (e) {
        s.upload_error = e.message;
        result.lastError = e.message;
        result.failed++;
      }
      await store.saveSample(s);
    }
  } finally {
    syncing = false;
  }
  return result;
}
