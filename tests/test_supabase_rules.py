"""Tests for the Supabase access rules (platform/supabase/migrations/).

Runs the real migration on a throwaway PostgreSQL database with a small
stand-in for Supabase's auth and storage (tests/supabase_shim.sql), then acts
as different people and checks what the database allows.

Needs a PostgreSQL server you can create databases on. Set
    SIGNBRIDGE_TEST_PG="host=/tmp/pgsock port=55432 user=postgres"
Without it these tests are skipped.
"""
import os
import uuid
from pathlib import Path

import pytest

psycopg2 = pytest.importorskip("psycopg2")
DSN = os.environ.get("SIGNBRIDGE_TEST_PG")
pytestmark = pytest.mark.skipif(not DSN, reason="SIGNBRIDGE_TEST_PG not set")

ROOT = Path(__file__).resolve().parent.parent
MIGRATIONS = sorted((ROOT / "platform" / "supabase" / "migrations").glob("*.sql"))
SHIM = ROOT / "tests" / "supabase_shim.sql"


@pytest.fixture(scope="module")
def db():
    name = "sb_test_" + uuid.uuid4().hex[:8]
    admin = psycopg2.connect(DSN + " dbname=postgres")
    admin.autocommit = True
    admin.cursor().execute(f"create database {name}")
    conn = psycopg2.connect(DSN + f" dbname={name}")
    conn.autocommit = True
    cur = conn.cursor()
    cur.execute(SHIM.read_text())
    for m in MIGRATIONS:
        cur.execute(m.read_text())
    yield conn
    conn.close()
    admin.cursor().execute(f"drop database {name} with (force)")
    admin.close()


def user(db, email=None, anonymous=True, confirmed=True):
    cur = db.cursor()
    cur.execute("insert into auth.users (email, is_anonymous, email_confirmed_at) values (%s, %s, %s) returning id",
                (email, anonymous, "now()" if (email and confirmed) else None))
    return str(cur.fetchone()[0])


class As:
    """Run statements as a given user (or as nobody), like Supabase's API would."""
    def __init__(self, db, uid=None):
        self.db, self.uid = db, uid

    def run(self, sql, args=None, fetch=False):
        cur = self.db.cursor()
        cur.execute("begin")
        try:
            if self.uid:
                cur.execute("set local role authenticated")
                cur.execute("select set_config('request.jwt.claim.sub', %s, true)", (self.uid,))
            else:
                cur.execute("set local role anon")
                cur.execute("select set_config('request.jwt.claim.sub', '', true)")
            cur.execute(sql, args)
            out = cur.fetchall() if fetch else cur.rowcount
            cur.execute("commit")
            return out
        except Exception:
            cur.execute("rollback")
            raise


def recording(uid, rid=None, **over):
    rid = rid or uuid.uuid4().hex
    row = dict(id=rid, owner=uid, signer_id="c_" + "a" * 12, language="nsl", gloss="HELLO",
               consent_version="v2", consent_scopes=["train", "evaluate"], num_frames=40, fps=19.5,
               warnings=[], app_version="0.4.0", storage_path=f"{uid}/{rid}.json.gz")
    row.update(over)
    return row


INSERT = """insert into public.recordings (id, owner, signer_id, language, gloss, consent_version,
            consent_scopes, num_frames, fps, warnings, app_version, storage_path{extra_cols})
            values (%(id)s, %(owner)s, %(signer_id)s, %(language)s, %(gloss)s, %(consent_version)s,
            %(consent_scopes)s, %(num_frames)s, %(fps)s, %(warnings)s, %(app_version)s, %(storage_path)s{extra_vals})"""


def insert(who, row, **extra):
    cols = "".join(f", {k}" for k in extra)
    vals = "".join(f", %({k})s" for k in extra)
    return who.run(INSERT.format(extra_cols=cols, extra_vals=vals), {**row, **extra})


@pytest.fixture(scope="module")
def people(db):
    a, b = user(db), user(db)
    rev = user(db, email="reviewer@example.com", anonymous=False)
    admin = user(db, email="amos@example.com", anonymous=False)
    cur = db.cursor()
    cur.execute("insert into public.reviewers (user_id) values (%s)", (rev,))
    cur.execute("insert into public.reviewers (user_id, is_admin) values (%s, true)", (admin,))
    return {"a": a, "b": b, "rev": rev, "admin": admin}


# --- contributors ------------------------------------------------------------
def test_contributor_can_upload_and_see_own(db, people):
    A = As(db, people["a"])
    row = recording(people["a"])
    assert insert(A, row) == 1
    mine = A.run("select id, status from public.recordings", fetch=True)
    assert (row["id"], "pending") in mine


def test_contributor_cannot_see_others(db, people):
    insert(As(db, people["a"]), recording(people["a"]))
    seen_by_b = As(db, people["b"]).run("select owner from public.recordings", fetch=True)
    assert all(str(o) == people["b"] for (o,) in seen_by_b)


def test_contributor_cannot_upload_as_someone_else(db, people):
    with pytest.raises(psycopg2.Error):
        insert(As(db, people["b"]), recording(people["a"]))


def test_contributor_cannot_self_accept(db, people):
    with pytest.raises(psycopg2.Error):
        insert(As(db, people["a"]), recording(people["a"]), status="accepted")


def test_contributor_cannot_change_status_after_upload(db, people):
    A = As(db, people["a"])
    row = recording(people["a"])
    insert(A, row)
    changed = A.run("update public.recordings set status = 'accepted' where id = %s", (row["id"],))
    assert changed == 0          # no update policy for contributors: silently nothing


def test_file_must_sit_in_own_folder(db, people):
    with pytest.raises(psycopg2.Error):
        insert(As(db, people["a"]), recording(people["a"], storage_path=f"{people['b']}/x.json.gz"))


def test_training_consent_is_required(db, people):
    with pytest.raises(psycopg2.Error):
        insert(As(db, people["a"]), recording(people["a"], consent_scopes=["publish"]))


def test_delete_my_data(db, people):
    A = As(db, people["a"])
    row = recording(people["a"])
    insert(A, row)
    assert A.run("delete from public.recordings where owner = auth.uid()") >= 1
    assert A.run("select count(*) from public.recordings", fetch=True) == [(0,)]


def test_contributor_cannot_delete_others(db, people):
    row = recording(people["a"])
    insert(As(db, people["a"]), row)
    assert As(db, people["b"]).run("delete from public.recordings where id = %s", (row["id"],)) == 0


def test_signed_out_visitor_sees_nothing(db, people):
    insert(As(db, people["a"]), recording(people["a"]))
    with pytest.raises(psycopg2.Error):
        As(db, None).run("select * from public.recordings", fetch=True)


# --- reviewers ---------------------------------------------------------------
def test_reviewer_sees_everything_and_reviews(db, people):
    row = recording(people["a"])
    insert(As(db, people["a"]), row)
    R = As(db, people["rev"])
    assert R.run("select count(*) from public.recordings where id = %s", (row["id"],), fetch=True) == [(1,)]
    assert R.run("update public.recordings set status = 'accepted', review_note = 'clear' where id = %s",
                 (row["id"],)) == 1
    by, at = db.cursor(), None
    by.execute("select reviewed_by, reviewed_at from public.recordings where id = %s", (row["id"],))
    reviewed_by, reviewed_at = by.fetchone()
    assert str(reviewed_by) == people["rev"] and reviewed_at is not None   # stamped by the database


def test_reviewer_cannot_edit_the_recording_itself(db, people):
    row = recording(people["a"])
    insert(As(db, people["a"]), row)
    with pytest.raises(psycopg2.Error):
        As(db, people["rev"]).run("update public.recordings set gloss = 'WATER' where id = %s", (row["id"],))


def test_nobody_can_make_themselves_reviewer(db, people):
    with pytest.raises(psycopg2.Error):
        As(db, people["b"]).run("insert into public.reviewers (user_id) values (auth.uid())")
    assert As(db, people["b"]).run("select public.is_reviewer()", fetch=True) == [(False,)]


# --- storage -----------------------------------------------------------------
def put_file(who, path):
    return who.run("insert into storage.objects (bucket_id, name) values ('recordings', %s)", (path,))


def test_upload_only_into_own_folder(db, people):
    A = As(db, people["a"])
    assert put_file(A, f"{people['a']}/{uuid.uuid4().hex}.json.gz") == 1
    with pytest.raises(psycopg2.Error):
        put_file(A, f"{people['b']}/{uuid.uuid4().hex}.json.gz")


def test_files_private_except_to_reviewers(db, people):
    path = f"{people['a']}/{uuid.uuid4().hex}.json.gz"
    put_file(As(db, people["a"]), path)
    q = "select count(*) from storage.objects where name = %s"
    assert As(db, people["b"]).run(q, (path,), fetch=True) == [(0,)]
    assert As(db, people["rev"]).run(q, (path,), fetch=True) == [(1,)]
    assert As(db, people["a"]).run(q, (path,), fetch=True) == [(1,)]


def test_contributor_deletes_own_files_only(db, people):
    pa = f"{people['a']}/{uuid.uuid4().hex}.json.gz"
    put_file(As(db, people["a"]), pa)
    assert As(db, people["b"]).run("delete from storage.objects where name = %s", (pa,)) == 0
    assert As(db, people["a"]).run("delete from storage.objects where name = %s", (pa,)) == 1


def test_bucket_is_private_with_size_limit(db):
    cur = db.cursor()
    cur.execute("select public, file_size_limit from storage.buckets where id = 'recordings'")
    assert cur.fetchone() == (False, 2097152)


# --- public progress ---------------------------------------------------------
def test_public_progress_gives_counts_only(db, people):
    row = recording(people["a"], gloss="WATER")
    insert(As(db, people["a"]), row)
    As(db, people["rev"]).run("update public.recordings set status = 'accepted' where id = %s", (row["id"],))
    rows = As(db, None).run("select * from public.progress('nsl') where gloss = 'WATER'", fetch=True)
    assert rows and rows[0][1] >= 1 and len(rows[0]) == 4


def test_migration_can_run_twice(db):
    for m in MIGRATIONS:
        db.cursor().execute(m.read_text())


# --- adding reviewers from the review page -------------------------------------
def rpc(who, call, *args):
    return who.run(f"select {call}", args, fetch=True)[0][0]


def test_admin_invites_someone_new_who_then_claims(db, people):
    A = As(db, people["admin"])
    assert rpc(A, "public.invite_reviewer(%s)", "  New.Person@Example.com ") == "invited"
    newbie = user(db, email="new.person@example.com", anonymous=False)     # signs in later
    N = As(db, newbie)
    assert rpc(N, "public.is_reviewer()") is False
    assert rpc(N, "public.claim_reviewer_invite()") is True
    assert rpc(N, "public.is_reviewer()") is True
    assert rpc(N, "public.claim_reviewer_invite()") is False                 # invite used up


def test_admin_adds_existing_user_at_once(db, people):
    existing = user(db, email="existing@example.com", anonymous=False)
    assert rpc(As(db, people["admin"]), "public.invite_reviewer(%s)", "existing@example.com") == "added"
    assert rpc(As(db, existing), "public.is_reviewer()") is True


def test_unconfirmed_email_cannot_claim(db, people):
    rpc(As(db, people["admin"]), "public.invite_reviewer(%s)", "pretender@example.com")
    fake = user(db, email="pretender@example.com", anonymous=False, confirmed=False)
    assert rpc(As(db, fake), "public.claim_reviewer_invite()") is False
    assert rpc(As(db, fake), "public.is_reviewer()") is False


def test_uninvited_user_cannot_claim(db, people):
    stranger = user(db, email="stranger@example.com", anonymous=False)
    assert rpc(As(db, stranger), "public.claim_reviewer_invite()") is False


def test_ordinary_reviewer_cannot_invite_or_remove(db, people):
    R = As(db, people["rev"])
    with pytest.raises(psycopg2.Error, match="Only an admin"):
        rpc(R, "public.invite_reviewer(%s)", "friend@example.com")
    with pytest.raises(psycopg2.Error, match="Only an admin"):
        rpc(R, "public.remove_reviewer(%s)", "amos@example.com")
    with pytest.raises(psycopg2.Error, match="Only an admin"):
        R.run("select * from public.review_team()", fetch=True)


def test_contributor_cannot_invite(db, people):
    with pytest.raises(psycopg2.Error, match="Only an admin"):
        rpc(As(db, people["a"]), "public.invite_reviewer(%s)", "me@example.com")


def test_admin_sees_team_and_removes_reviewer(db, people):
    A = As(db, people["admin"])
    temp = user(db, email="temp@example.com", anonymous=False)
    rpc(A, "public.invite_reviewer(%s)", "temp@example.com")
    rpc(A, "public.invite_reviewer(%s)", "later@example.com")
    team = {e: r for e, r, _ in A.run("select * from public.review_team()", fetch=True)}
    assert team["amos@example.com"] == "admin" and team["temp@example.com"] == "reviewer"
    assert team["later@example.com"] == "invited"
    assert rpc(A, "public.remove_reviewer(%s)", "temp@example.com") == "removed"
    assert rpc(As(db, temp), "public.is_reviewer()") is False
    assert rpc(A, "public.remove_reviewer(%s)", "later@example.com") == "not found"   # invite cancelled, no account
    team = {e for e, _, _ in A.run("select * from public.review_team()", fetch=True)}
    assert "later@example.com" not in team


def test_admin_cannot_remove_self(db, people):
    with pytest.raises(psycopg2.Error, match="cannot remove yourself"):
        rpc(As(db, people["admin"]), "public.remove_reviewer(%s)", "amos@example.com")


def test_bad_email_refused(db, people):
    with pytest.raises(psycopg2.Error, match="email"):
        rpc(As(db, people["admin"]), "public.invite_reviewer(%s)", "not-an-email")


def test_invites_table_hidden_from_apps(db, people):
    with pytest.raises(psycopg2.Error):
        As(db, people["rev"]).run("select * from public.reviewer_invites", fetch=True)
