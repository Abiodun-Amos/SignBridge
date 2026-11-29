"""
Brings reviewed recordings from Supabase into the local dataset, and carries
contributors' deletions across. Runs on YOUR computer, with the project's
secret (service role) key, which must never be put in the web app or in git.

    $env:SUPABASE_URL = "https://<project>.supabase.co"           # PowerShell
    $env:SUPABASE_SERVICE_KEY = "<service_role / secret key>"
    python -m signbridge sync --data data/
    python -m signbridge delete-signer c_3f9a1b2c4d5e --data data/

sync:
  * downloads every ACCEPTED recording not yet in the local dataset and runs
    the same checks as any import (bad ones are reported and skipped);
  * removes local copies of recordings that were deleted in Supabase (a
    contributor used delete-my-data) or are no longer accepted.
    Only recordings that came from sync are ever removed; files you imported
    by hand are left alone.
delete-signer: deletes everything from one contributor, in Supabase and
  locally, for people who can no longer do it from their phone.

Only the Python standard library is used for the web requests.
"""

import json
import os
import tempfile
import urllib.parse
import urllib.request
from pathlib import Path

from .importers.capture_json import iter_samples
from .validation import has_errors

BUCKET = "recordings"
SYNC_TAG = "supabase"          # meta.capture["synced_from"] on synced samples
PAGE = 1000


class Supabase:
    def __init__(self, url=None, key=None):
        self.url = (url or os.environ.get("SUPABASE_URL", "")).rstrip("/")
        self.key = key or os.environ.get("SUPABASE_SERVICE_KEY", "")
        if not self.url or not self.key:
            raise SystemExit("Set SUPABASE_URL and SUPABASE_SERVICE_KEY first (see docs/SETUP_SUPABASE.md).")

    def _request(self, method, path, body=None, extra_headers=None):
        headers = {"apikey": self.key, "Authorization": f"Bearer {self.key}"}
        data = None
        if body is not None:
            data = json.dumps(body).encode()
            headers["Content-Type"] = "application/json"
        headers.update(extra_headers or {})
        req = urllib.request.Request(self.url + path, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=60) as res:
                return res.read()
        except urllib.error.HTTPError as e:
            raise RuntimeError(f"{method} {path} failed: HTTP {e.code} {e.read()[:300]!r}") from None

    def recordings(self, **filters):
        """All rows matching PostgREST filters, e.g. status='eq.accepted'."""
        rows, offset = [], 0
        while True:
            q = {"select": "id,status,storage_path,signer_id,gloss", "order": "created_at",
                 "limit": PAGE, "offset": offset, **filters}
            page = json.loads(self._request("GET", "/rest/v1/recordings?" + urllib.parse.urlencode(q)))
            rows += page
            if len(page) < PAGE:
                return rows
            offset += PAGE

    def download(self, storage_path):
        return self._request("GET", f"/storage/v1/object/{BUCKET}/{urllib.parse.quote(storage_path)}")

    def delete_files(self, paths):
        if paths:
            self._request("DELETE", f"/storage/v1/object/{BUCKET}", {"prefixes": list(paths)})

    def delete_rows(self, **filters):
        self._request("DELETE", "/rest/v1/recordings?" + urllib.parse.urlencode(filters))


def _synced_entries(store):
    return {e["id"]: e for e in store.entries()
            if e.get("source") == "contribution" and (e.get("capture") or {}).get("synced_from") == SYNC_TAG}


def sync(store, vocab, client, log=print):
    remote = client.recordings()
    accepted = {r["id"]: r for r in remote if r["status"] == "accepted"}
    local_ids = {e["id"] for e in store.entries()}
    report = {"imported": 0, "rejected_by_checks": 0, "removed": 0, "already_had": 0}

    for rid, row in accepted.items():
        if rid in local_ids:
            report["already_had"] += 1
            continue
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "r.json.gz"
            path.write_bytes(client.download(row["storage_path"]))
            for sample in iter_samples(path):
                sample.meta.review = "accepted"
                sample.meta.capture = {**(sample.meta.capture or {}), "synced_from": SYNC_TAG}
                problems = store.add(sample, vocab)
                if has_errors(problems):
                    report["rejected_by_checks"] += 1
                    log(f"  skipped {row['gloss']} {rid[:8]}: "
                        + "; ".join(p.message for p in problems if p.level == "error"))
                else:
                    report["imported"] += 1

    gone = [rid for rid in _synced_entries(store) if rid not in accepted]
    report["removed"] = store.remove(gone)
    return report


def delete_signer(signer_id, store, client):
    rows = client.recordings(signer_id=f"eq.{signer_id}")
    client.delete_files([r["storage_path"] for r in rows])
    client.delete_rows(signer_id=f"eq.{signer_id}")
    local = [e["id"] for e in store.entries() if e.get("signer_id") == signer_id]
    return {"remote_deleted": len(rows), "local_deleted": store.remove(local)}
