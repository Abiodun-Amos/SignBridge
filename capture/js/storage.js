// Keeps recordings on the phone (IndexedDB) until the contributor exports
// them. Nothing leaves the device in brick 2: the contributor downloads a
// file and chooses who to send it to. Brick 3 adds upload.

import { exportDocument } from "./frames.js";

const DB = "signbridge-capture";
const STORE = "samples";

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "meta.id" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const out = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(out?.result ?? out);
    t.onerror = () => reject(t.error);
  });
}

export const saveSample = sample => tx("readwrite", s => s.put(sample));
export const getSample = id => tx("readonly", s => s.get(id));
export const allSamples = () => tx("readonly", s => s.getAll());
export const deleteSample = id => tx("readwrite", s => s.delete(id));
export const deleteAll = () => tx("readwrite", s => s.clear());

export async function countsByGloss(language) {
  const counts = {};
  for (const s of await allSamples()) {
    if (s.meta.language === language) counts[s.meta.gloss] = (counts[s.meta.gloss] || 0) + 1;
  }
  return counts;
}

// Downloads every recording as one file, gzip-compressed where the browser
// supports it (smaller on mobile data). Import with:
//   python -m signbridge import-capture <file> --data data/
export async function exportAll() {
  const samples = await allSamples();
  if (!samples.length) return 0;
  const text = JSON.stringify(exportDocument(samples));
  const day = new Date().toISOString().slice(0, 10);
  let blob, name;
  if ("CompressionStream" in window) {
    const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
    blob = await new Response(stream).blob();
    name = `signbridge-recordings-${day}.json.gz`;
  } else {
    blob = new Blob([text], { type: "application/json" });
    name = `signbridge-recordings-${day}.json`;
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  return samples.length;
}

// --- settings (consent, signer id, dominant hand) -----------------------------
const KEY = "signbridge-capture-settings";
export const loadSettings = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
export const saveSettings = s => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch {} };
export const clearSettings = () => { try { localStorage.removeItem(KEY); } catch {} };
