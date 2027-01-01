"""Tests for POST /api/lists creation, validation, duplicate handling, concurrency, and list scoping."""
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
import unicodedata

from fastapi.testclient import TestClient

from backend.app import create_app
from backend.config import Settings


def _post_with_barrier(app, barrier, payload):
    worker = TestClient(app)
    try:
        barrier.wait(timeout=5)
        return worker.post("/api/lists", json=payload)
    finally:
        worker.close()


def test_create_list_persists_validates_rejects_duplicates_and_scopes_tasks(tmp_path):
    db_path = tmp_path / "lists.db"
    app = create_app(db_path, settings=Settings(ai_permissions="standard"))

    with TestClient(app) as client:
        # 1. Create EN & UK lists; Inbox remains untouched as list #1
        r_work = client.post(
            "/api/lists",
            json={"name": "  Work   items  "},
            headers={"Origin": "http://LOCALHOST:15325"},
        )
        assert r_work.status_code == 200
        assert r_work.headers.get("cache-control") == "no-store"
        assert r_work.json() == {"id": 2, "name": "Work items"}

        r_uk = client.post("/api/lists", json={"name": "Робота"})
        assert r_uk.status_code == 200
        assert r_uk.json() == {"id": 3, "name": "Робота"}

        # 2. Case-insensitive and NFC/NFD duplicates rejected with 409 without mutation
        r_nfd = client.post("/api/lists", json={"name": unicodedata.normalize("NFC", "Їжа")})
        assert r_nfd.status_code == 200
        before = client.get("/api/tasks").json()
        for dup in ("inbox", "INBOX", "work items", "WORK ITEMS", "робота", unicodedata.normalize("NFD", "Їжа")):
            res = client.post("/api/lists", json={"name": dup})
            assert res.status_code == 409, dup
            assert res.json()["code"] == "conflict"
        assert client.get("/api/tasks").json() == before

        # 3. Invalid payloads (empty, multiline, controls, surrogates, >80 chars, wrong type, extra keys) -> 422
        for bad in (
            {"name": ""},
            {"name": "   "},
            {"name": "Line 1\nLine 2"},
            {"name": "Bad\u202ename"},
            {"name": "Bad\x00name"},
            {"name": "a" * 81},
            {"name": 123},
            {"name": "Valid", "extra": True},
        ):
            res = client.post("/api/lists", json=bad)
            assert res.status_code == 422, bad
            assert res.json()["code"] == "invalid_request"
        surrogate = client.post(
            "/api/lists",
            content=b'{"name":"Bad\\ud800"}',
            headers={"Content-Type": "application/json"},
        )
        assert surrogate.status_code == 422

        # 4. Cross-site Origin / Sec-Fetch-Site blocked with 403
        for headers in ({"Origin": "https://evil.example"}, {"Sec-Fetch-Site": "cross-site"}):
            blocked = client.post("/api/lists", json={"name": "Blocked"}, headers=headers)
            assert blocked.status_code == 403 and blocked.json()["code"] == "forbidden_origin"
        assert client.get("/api/tasks").json() == before

        # 5. Concurrent duplicate creation race: exactly 1 succeeds (200) and 1 conflicts (409)
        barrier = Barrier(2)
        with ThreadPoolExecutor(max_workers=2) as pool:
            f1 = pool.submit(_post_with_barrier, app, barrier, {"name": "Personal"})
            f2 = pool.submit(_post_with_barrier, app, barrier, {"name": "personal"})
            statuses = sorted([f1.result().status_code, f2.result().status_code])
        assert statuses == [200, 409]

        # 6. Manual and AI commands in the new list stay strictly scoped to list #2 (Inbox untouched)
        manual = client.post(
            "/api/actions",
            json={"list_id": 2, "proposal": {"action": "create_todo", "title": "Manual work task"}},
        )
        assert manual.status_code == 200 and manual.json()["list_id"] == 2
        ai_cmd = client.post("/api/commands", json={"list_id": 2, "text": "Add AI work task"})
        assert ai_cmd.status_code == 200
        assert ai_cmd.json()["action"] == "create_todo" and ai_cmd.json()["list_id"] == 2

        # Limited mode draft also binds to the new list #2
        assert client.put("/api/settings", json={"ai_permissions": "limited"}).status_code == 200
        draft = client.post("/api/commands", json={"list_id": 2, "text": "Add Draft work task"})
        assert draft.status_code == 200 and draft.json() == {
            "kind": "draft", "list_id": 2, "title": "Draft work task",
        }

        # AI commands cannot create lists
        lists_before = client.get("/api/tasks").json()["lists"]
        client.post("/api/commands", json={"list_id": 1, "text": "Create list Secret"})
        assert client.get("/api/tasks").json()["lists"] == lists_before

    # 7. Persists across restart with Inbox intact
    with TestClient(create_app(db_path)) as restarted:
        snap = restarted.get("/api/tasks").json()
        names = [row["name"] for row in snap["lists"]]
        assert names[:4] == ["Inbox", "Work items", "Робота", "Їжа"]
        assert len(names) == 5 and names[4].lower() == "personal"
        assert snap["lists"][0] == {"id": 1, "name": "Inbox"}
        assert [(t["list_id"], t["title"]) for t in snap["todos"]] == [
            (2, "AI work task"),
            (2, "Manual work task"),
        ]
