"""sync / delete-signer against a small fake of Supabase's web API
(PostgREST for rows, Storage for files), running on localhost."""
import copy
import gzip
import json
import threading
import urllib.parse
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import pytest

from signbridge.cloud_sync import Supabase, sync, delete_signer
from signbridge.store import DatasetStore
from signbridge.vocabulary import Vocabulary

ROOT = Path(__file__).resolve().parent.parent
FIXTURE = json.loads((ROOT / "capture" / "tests" / "fixtures" / "export.json").read_text())
VOCAB = Vocabulary.load(ROOT / "vocabulary")
KEY = "test-service-key"


def export_bytes(rid, signer="c_test", gloss="GOOD_MORNING"):
    doc = copy.deepcopy(FIXTURE)
    doc["samples"][0]["meta"].update(id=rid, signer_id=signer, gloss=gloss)
    return gzip.compress(json.dumps(doc).encode())


class FakeSupabase:
    def __init__(self):
        self.rows, self.files, self.calls = [], {}, []

    def add(self, rid, status, signer="c_" + "a" * 12, gloss="GOOD_MORNING", file=True):
        path = f"owner-1/{rid}.json.gz"
        self.rows.append({"id": rid, "status": status, "storage_path": path, "signer_id": signer, "gloss": gloss})
        if file:
            self.files[path] = export_bytes(rid, signer, gloss)


@pytest.fixture
def fake():
    state = FakeSupabase()

    class H(BaseHTTPRequestHandler):
        def log_message(self, *a): pass

        def _auth_ok(self):
            ok = self.headers.get("apikey") == KEY and self.headers.get("Authorization") == f"Bearer {KEY}"
            if not ok:
                self.send_response(401); self.end_headers()
            return ok

        def _send(self, code, body=b"", ctype="application/json"):
            self.send_response(code); self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)

        def _filtered(self, q):
            rows = state.rows
            for k, v in q.items():
                if k in ("select", "order", "limit", "offset"):
                    continue
                rows = [r for r in rows if str(r.get(k)) == v[0].removeprefix("eq.")]
            return rows

        def do_GET(self):
            if not self._auth_ok(): return
            u = urllib.parse.urlparse(self.path)
            state.calls.append(("GET", u.path))
            if u.path == "/rest/v1/recordings":
                q = urllib.parse.parse_qs(u.query)
                rows = self._filtered(q)
                off, lim = int(q.get("offset", ["0"])[0]), int(q.get("limit", ["1000"])[0])
                return self._send(200, json.dumps(rows[off:off + lim]).encode())
            prefix = "/storage/v1/object/recordings/"
            if u.path.startswith(prefix):
                f = state.files.get(urllib.parse.unquote(u.path[len(prefix):]))
                return self._send(200, f, "application/gzip") if f else self._send(404)
            self._send(404)

        def do_DELETE(self):
            if not self._auth_ok(): return
            u = urllib.parse.urlparse(self.path)
            state.calls.append(("DELETE", u.path))
            if u.path == "/storage/v1/object/recordings":
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                for p in body["prefixes"]:
                    state.files.pop(p, None)
                return self._send(200, b"[]")
            if u.path == "/rest/v1/recordings":
                gone = self._filtered(urllib.parse.parse_qs(u.query))
                state.rows = [r for r in state.rows if r not in gone]
                return self._send(204)
            self._send(404)

    server = HTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    state.client = Supabase(f"http://127.0.0.1:{server.server_port}", KEY)
    yield state
    server.shutdown()


def test_sync_imports_only_accepted(fake, tmp_path):
    fake.add("a" * 16, "accepted")
    fake.add("b" * 16, "pending")
    fake.add("c" * 16, "rejected")
    store = DatasetStore(tmp_path)
    r = sync(store, VOCAB, fake.client, log=lambda *_: None)
    assert r["imported"] == 1
    entries = list(store.entries())
    assert [e["id"] for e in entries] == ["a" * 16]
    assert entries[0]["review"] == "accepted"
    assert entries[0]["capture"]["synced_from"] == "supabase"
    assert store.load(entries[0]).animatable


def test_sync_is_repeatable(fake, tmp_path):
    fake.add("a" * 16, "accepted")
    store = DatasetStore(tmp_path)
    sync(store, VOCAB, fake.client, log=lambda *_: None)
    r = sync(store, VOCAB, fake.client, log=lambda *_: None)
    assert r == {"imported": 0, "rejected_by_checks": 0, "removed": 0, "already_had": 1}
    assert store.stats()["samples"] == 1


def test_contributor_deletion_reaches_the_local_dataset(fake, tmp_path):
    fake.add("a" * 16, "accepted")
    fake.add("d" * 16, "accepted")
    store = DatasetStore(tmp_path)
    sync(store, VOCAB, fake.client, log=lambda *_: None)
    fake.rows = [r for r in fake.rows if r["id"] != "d" * 16]      # contributor deleted it in the app
    r = sync(store, VOCAB, fake.client, log=lambda *_: None)
    assert r["removed"] == 1
    assert [e["id"] for e in store.entries()] == ["a" * 16]
    assert not list((tmp_path / "samples").rglob(f"{'d' * 16}.npz"))  # file gone too


def test_unaccepted_after_review_is_removed(fake, tmp_path):
    fake.add("a" * 16, "accepted")
    store = DatasetStore(tmp_path)
    sync(store, VOCAB, fake.client, log=lambda *_: None)
    fake.rows[0]["status"] = "rejected"                              # reviewer changed their mind
    assert sync(store, VOCAB, fake.client, log=lambda *_: None)["removed"] == 1


def test_sync_never_removes_hand_imported_data(fake, tmp_path):
    from signbridge.importers.capture_json import iter_samples
    store = DatasetStore(tmp_path)
    for s in iter_samples(ROOT / "capture" / "tests" / "fixtures" / "export.json"):
        store.add(s, VOCAB)                                          # imported by hand, not from Supabase
    sync(store, VOCAB, fake.client, log=lambda *_: None)
    assert store.stats()["samples"] == 1


def test_sync_rechecks_every_recording(fake, tmp_path):
    fake.add("e" * 16, "accepted", gloss="NOT_A_REAL_SIGN")
    store = DatasetStore(tmp_path)
    r = sync(store, VOCAB, fake.client, log=lambda *_: None)
    assert r["imported"] == 0 and r["rejected_by_checks"] == 1


def test_delete_signer_everywhere(fake, tmp_path):
    gone, stays = "c_" + "1" * 12, "c_" + "2" * 12
    fake.add("a" * 16, "accepted", signer=gone)
    fake.add("b" * 16, "pending", signer=gone)
    fake.add("c" * 16, "accepted", signer=stays)
    store = DatasetStore(tmp_path)
    sync(store, VOCAB, fake.client, log=lambda *_: None)
    r = delete_signer(gone, store, fake.client)
    assert r == {"remote_deleted": 2, "local_deleted": 1}
    assert [x["signer_id"] for x in fake.rows] == [stays]
    assert list(fake.files) == ["owner-1/" + "c" * 16 + ".json.gz"]
    assert [e["id"] for e in store.entries()] == ["c" * 16]


def test_wrong_key_is_refused(fake):
    bad = Supabase(fake.client.url, "wrong")
    with pytest.raises(RuntimeError, match="401"):
        bad.recordings()


def test_missing_settings_explain_themselves(monkeypatch):
    monkeypatch.delenv("SUPABASE_URL", raising=False)
    monkeypatch.delenv("SUPABASE_SERVICE_KEY", raising=False)
    with pytest.raises(SystemExit, match="SETUP_SUPABASE"):
        Supabase()
