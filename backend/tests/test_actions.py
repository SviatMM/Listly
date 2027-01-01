from concurrent.futures import ThreadPoolExecutor
import sqlite3
from threading import Barrier

import pytest
from fastapi.testclient import TestClient

from backend.main import create_app


def create_task(api, title="Tea", description=None):
    proposal = {"action": "create_todo", "title": title}
    if description is not None:
        proposal["description"] = description
    response = api.post("/api/actions", json={
        "list_id": 1,
        "proposal": proposal,
    })
    assert response.status_code == 200
    return response.json()["id"]


def select(action, task_id=1, list_id=1, version=1):
    return {
        "list_id": list_id,
        "version": version,
        "proposal": {"action": action, "id": task_id},
    }


def post_with_barrier(app, barrier, url, payload):
    # Separate TestClient per worker without `with`, so lifespan is not rerun concurrently.
    worker = TestClient(app)
    try:
        barrier.wait(timeout=5)
        return worker.post(url, json=payload)
    finally:
        worker.close()


@pytest.fixture
def client(tmp_path):
    with TestClient(create_app(tmp_path / "tasks.sqlite3")) as api:
        yield api


def test_complete_increments_version_and_is_idempotent_with_fresh_version(client):
    id_one = create_task(client, title="Звіт", description="Квітень")
    id_two = create_task(client, title="Звіт", description="Травень")

    first = client.post("/api/actions", json=select("complete_todo", id_one))
    assert first.status_code == 200
    assert first.json() == {
        "kind": "applied", "action": "complete_todo", "list_id": 1, "id": id_one
    }
    todos = {row["id"]: row for row in client.get("/api/tasks").json()["todos"]}
    assert (todos[id_one]["status"], todos[id_one]["version"], todos[id_one]["deleted_at"]) == ("done", 2, None)
    assert (todos[id_two]["status"], todos[id_two]["version"], todos[id_two]["deleted_at"]) == ("open", 1, None)

    repeated = client.post("/api/actions", json=select("complete_todo", id_one, version=2))
    assert repeated.status_code == 200
    assert repeated.json() == {"kind": "unchanged", "id": id_one}
    todos = {row["id"]: row for row in client.get("/api/tasks").json()["todos"]}
    assert (todos[id_one]["status"], todos[id_one]["version"], todos[id_one]["deleted_at"]) == ("done", 2, None)
    assert (todos[id_two]["status"], todos[id_two]["version"], todos[id_two]["deleted_at"]) == ("open", 1, None)


def test_complete_rejects_stale_missing_trashed_and_wrong_list(client, tmp_path):
    task_id = create_task(client, "First")
    done_id = create_task(client, "Second")
    with sqlite3.connect(tmp_path / "tasks.sqlite3") as db:
        other_list_id = db.execute("INSERT INTO lists (name) VALUES (?)", ("Other",)).lastrowid
    assert other_list_id == 2
    before = client.get("/api/tasks").json()

    stale_open = client.post("/api/actions", json=select("complete_todo", task_id, version=2))
    assert stale_open.status_code == 409
    assert stale_open.json()["code"] == "conflict"
    for payload in (
        select("complete_todo", 999),
        select("complete_todo", task_id, list_id=other_list_id),
        select("complete_todo", task_id, list_id=999),
    ):
        response = client.post("/api/actions", json=payload)
        assert response.status_code == 404
        assert response.json()["code"] == "not_found"
    assert client.get("/api/tasks").json() == before

    # P4: stale version on an already done task must return 409 conflict, not unchanged.
    completed = client.post("/api/actions", json=select("complete_todo", done_id, version=1))
    assert completed.status_code == 200
    assert completed.json()["kind"] == "applied"
    after_done = client.get("/api/tasks").json()
    stale_done = client.post("/api/actions", json=select("complete_todo", done_id, version=1))
    assert stale_done.status_code == 409
    assert stale_done.json()["code"] == "conflict"
    assert client.get("/api/tasks").json() == after_done

    preview = client.post("/api/actions", json=select("delete_todo", task_id)).json()
    assert client.post("/api/confirmations", json={"token": preview["token"], "accept": True}).status_code == 200
    after_trash = client.get("/api/tasks").json()
    for version in (1, 2):
        response = client.post("/api/actions", json=select("complete_todo", task_id, version=version))
        assert response.status_code == 404
        assert response.json()["code"] == "not_found"
    assert client.get("/api/tasks").json() == after_trash


def test_selection_contract_rejects_wrong_shapes_without_mutation(client):
    task_id = create_task(client)
    before = client.get("/api/tasks").json()
    invalid = [
        select("complete_todo", task_id) | {"extra": True},
        select("complete_todo", task_id) | {"list_id": True},
        select("complete_todo", task_id) | {"list_id": 0},
        select("complete_todo", task_id) | {"list_id": 2**63},
        select("complete_todo", task_id) | {"version": True},
        select("complete_todo", task_id) | {"version": "1"},
        select("complete_todo", task_id) | {"version": 1.0},
        select("complete_todo", task_id) | {"version": 1.5},
        select("complete_todo", task_id) | {"version": 0},
        select("complete_todo", task_id) | {"version": 2**63},
        {"list_id": 1, "proposal": {"action": "complete_todo", "id": task_id}},
        select("complete_todo", task_id) | {"proposal": {"action": "complete_todo", "id": True}},
        select("complete_todo", task_id) | {"proposal": {"action": "complete_todo", "id": 1.5}},
        select("complete_todo", task_id) | {"proposal": {"action": "complete_todo", "id": 0}},
        select("complete_todo", task_id) | {"proposal": {"action": "complete_todo", "id": 2**63}},
        select("complete_todo", task_id) | {"proposal": {"action": "complete_todo", "id": task_id, "extra": 1}},
        select("complete_todo", task_id) | {"proposal": {"action": "delete_todo", "id": "1"}},
        select("complete_todo", task_id) | {"proposal": {"action": "hard_delete", "id": task_id}},
        select("complete_todo", task_id) | {"proposal": {"action": "set_permissions", "id": task_id}},
    ]
    for payload in invalid:
        response = client.post("/api/actions", json=payload)
        assert response.status_code == 422
        assert response.json()["code"] == "invalid_request"
    assert client.get("/api/tasks").json() == before


def test_malformed_json_returns_422_without_mutation_or_consuming_preview(client):
    task_id = create_task(client)
    preview = client.post("/api/actions", json=select("delete_todo", task_id)).json()
    before = client.get("/api/tasks").json()
    for url in ("/api/actions", "/api/confirmations"):
        response = client.post(
            url,
            content=b"{bad",
            headers={"Content-Type": "application/json"},
        )
        assert response.status_code == 422
        assert response.json()["code"] == "invalid_request"
    assert client.get("/api/tasks").json() == before
    applied = client.post("/api/confirmations", json={"token": preview["token"], "accept": True})
    assert applied.status_code == 200
    assert applied.json() == {"kind": "applied", "action": "delete_todo", "list_id": 1, "id": task_id}


def test_delete_preview_is_bound_cancelled_and_single_use(client):
    task_id = create_task(client, "Pay rent")
    preview = client.post("/api/actions", json=select("delete_todo", task_id)).json()
    assert preview["kind"] == "preview" and preview["title"] == "Pay rent"
    assert client.get("/api/tasks").json()["todos"][0]["deleted_at"] is None
    wrong = client.post("/api/confirmations", json={"token": "wrong", "accept": True})
    assert wrong.status_code == 409
    assert wrong.json()["code"] == "conflict"
    assert client.post("/api/confirmations", json={"token": preview["token"], "accept": False}).json() == {"kind": "cancelled"}
    reused = client.post("/api/confirmations", json={"token": preview["token"], "accept": True})
    assert reused.status_code == 409
    assert reused.json()["code"] == "conflict"
    assert client.get("/api/tasks").json()["todos"][0]["deleted_at"] is None


def test_new_preview_replaces_old_and_confirmation_is_exactly_bound(client):
    one = create_task(client, "One")
    two = create_task(client, "Two")
    old = client.post("/api/actions", json=select("delete_todo", one)).json()
    new = client.post("/api/actions", json=select("delete_todo", two)).json()
    old_response = client.post("/api/confirmations", json={"token": old["token"], "accept": True})
    assert old_response.status_code == 409
    assert old_response.json()["code"] == "conflict"
    applied = client.post("/api/confirmations", json={"token": new["token"], "accept": True})
    assert applied.json() == {"kind": "applied", "action": "delete_todo", "list_id": 1, "id": two}
    todos = {row["id"]: row for row in client.get("/api/tasks").json()["todos"]}
    assert todos[one]["deleted_at"] is None
    assert todos[two]["deleted_at"].endswith("Z") and todos[two]["version"] == 2


def test_confirmation_stale_non_ascii_and_ttl_boundaries(tmp_path, monkeypatch):
    path = tmp_path / "tasks.sqlite3"
    now = [0.0]
    monkeypatch.setattr("backend.actions.monotonic", lambda: now[0])
    with TestClient(create_app(path)) as api:
        task_id = create_task(api)
        stale = api.post("/api/actions", json=select("delete_todo", task_id)).json()
        with sqlite3.connect(path) as db:
            db.execute("UPDATE todos SET version = 2 WHERE id = ?", (task_id,))
        result = api.post("/api/confirmations", json={"token": stale["token"], "accept": True})
        assert result.status_code == 409
        assert result.json()["code"] == "conflict"
        assert api.get("/api/tasks").json()["todos"][0]["deleted_at"] is None

        valid = api.post("/api/actions", json=select("delete_todo", task_id, version=2)).json()
        non_ascii = api.post("/api/confirmations", json={"token": "невідомий", "accept": True})
        assert non_ascii.status_code == 409
        assert non_ascii.json()["code"] == "conflict"
        cancelled = api.post("/api/confirmations", json={"token": valid["token"], "accept": False})
        assert cancelled.status_code == 200
        assert cancelled.json() == {"kind": "cancelled"}

        edge_id = create_task(api, "Edge")
        now[0] = 10.0
        still_valid = api.post("/api/actions", json=select("delete_todo", edge_id)).json()
        now[0] = 10.0 + 119.9
        applied = api.post("/api/confirmations", json={"token": still_valid["token"], "accept": True})
        assert applied.status_code == 200
        assert applied.json() == {"kind": "applied", "action": "delete_todo", "list_id": 1, "id": edge_id}

        now[0] = 200.0
        expired = api.post("/api/actions", json=select("delete_todo", task_id, version=2)).json()
        now[0] = 200.0 + 120.0
        expired_accept = api.post("/api/confirmations", json={"token": expired["token"], "accept": True})
        assert expired_accept.status_code == 409
        assert expired_accept.json()["code"] == "conflict"

        now[0] = 400.0
        expired_for_cancel = api.post("/api/actions", json=select("delete_todo", task_id, version=2)).json()
        now[0] = 400.0 + 120.0
        expired_cancel = api.post("/api/confirmations", json={"token": expired_for_cancel["token"], "accept": False})
        assert expired_cancel.status_code == 409
        assert expired_cancel.json()["code"] == "conflict"

        todos = {row["id"]: row for row in api.get("/api/tasks").json()["todos"]}
        assert todos[edge_id]["deleted_at"].endswith("Z")
        assert todos[task_id]["deleted_at"] is None
        assert todos[task_id]["version"] == 2


def test_restart_preserves_state_without_reseeding_and_invalidates_preview(tmp_path):
    path = tmp_path / "tasks.sqlite3"
    with TestClient(create_app(path)) as api:
        open_id = create_task(api, "Open task")
        done_id = create_task(api, "Done task")
        trashed_id = create_task(api, "Trashed task")

        assert api.post("/api/actions", json=select("complete_todo", done_id)).status_code == 200
        trash_preview = api.post("/api/actions", json=select("delete_todo", trashed_id)).json()
        assert api.post("/api/confirmations", json={"token": trash_preview["token"], "accept": True}).status_code == 200
        open_preview = api.post("/api/actions", json=select("delete_todo", open_id)).json()
        before = api.get("/api/tasks").json()

    with TestClient(create_app(path)) as restarted:
        after = restarted.get("/api/tasks").json()
        assert after == before
        assert len(after["lists"]) == 1
        todos = {row["id"]: row for row in after["todos"]}
        assert (todos[open_id]["status"], todos[open_id]["version"], todos[open_id]["deleted_at"]) == ("open", 1, None)
        assert (todos[done_id]["status"], todos[done_id]["version"], todos[done_id]["deleted_at"]) == ("done", 2, None)
        assert todos[trashed_id]["status"] == "open"
        assert todos[trashed_id]["version"] == 2
        assert todos[trashed_id]["deleted_at"].endswith("Z")

        stale = restarted.post("/api/confirmations", json={"token": open_preview["token"], "accept": True})
        assert stale.status_code == 409
        assert stale.json()["code"] == "conflict"
        assert restarted.get("/api/tasks").json() == before


def test_delete_update_failure_rolls_back_and_consumes_confirmation(client, tmp_path):
    task_id = create_task(client)
    preview = client.post("/api/actions", json=select("delete_todo", task_id)).json()
    with sqlite3.connect(tmp_path / "tasks.sqlite3") as db:
        db.execute("""CREATE TRIGGER fail_soft_delete AFTER UPDATE OF deleted_at ON todos
                      BEGIN SELECT RAISE(FAIL, 'blocked'); END""")
    response = client.post("/api/confirmations", json={"token": preview["token"], "accept": True})
    assert response.status_code == 500
    assert response.json() == {"code": "storage_error", "message": "Could not access local tasks."}
    row = client.get("/api/tasks").json()["todos"][0]
    assert row["deleted_at"] is None and row["version"] == 1
    reused = client.post("/api/confirmations", json={"token": preview["token"], "accept": True})
    assert reused.status_code == 409
    assert reused.json()["code"] == "conflict"


def test_complete_update_failure_rolls_back(client, tmp_path):
    task_id = create_task(client)
    with sqlite3.connect(tmp_path / "tasks.sqlite3") as db:
        db.execute("""CREATE TRIGGER fail_complete AFTER UPDATE OF status ON todos
                      BEGIN SELECT RAISE(FAIL, 'blocked'); END""")
    response = client.post("/api/actions", json=select("complete_todo", task_id))
    assert response.status_code == 500
    assert response.json() == {"code": "storage_error", "message": "Could not access local tasks."}
    row = client.get("/api/tasks").json()["todos"][0]
    assert row["status"] == "open" and row["version"] == 1


def test_concurrent_complete_with_same_version_only_applies_once(client):
    task_id = create_task(client)
    payload = select("complete_todo", task_id)
    barrier = Barrier(2)

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(
            lambda _: post_with_barrier(client.app, barrier, "/api/actions", payload),
            range(2),
        ))
    assert sorted(response.status_code for response in results) == [200, 409]
    by_status = {response.status_code: response.json() for response in results}
    assert by_status[200] == {"kind": "applied", "action": "complete_todo", "list_id": 1, "id": task_id}
    assert by_status[409]["code"] == "conflict"
    row = client.get("/api/tasks").json()["todos"][0]
    assert (row["status"], row["version"], row["deleted_at"]) == ("done", 2, None)


def test_confirmation_validation_and_concurrent_single_use(client):
    task_id = create_task(client)
    preview = client.post("/api/actions", json=select("delete_todo", task_id)).json()
    for payload in (
        {"token": "", "accept": True},
        {"token": "a" * 129, "accept": True},
        {"token": "bad\x00token", "accept": True},
        {"token": preview["token"], "accept": "true"},
        {"token": preview["token"], "accept": True, "extra": 1},
        {"token": preview["token"], "accept": 1},
    ):
        response = client.post("/api/confirmations", json=payload)
        assert response.status_code == 422
        assert response.json()["code"] == "invalid_request"

    # The 422 checks above must not consume the active preview.
    payload = {"token": preview["token"], "accept": True}
    barrier = Barrier(2)
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(
            lambda _: post_with_barrier(client.app, barrier, "/api/confirmations", payload),
            range(2),
        ))
    assert sorted(response.status_code for response in results) == [200, 409]
    by_status = {response.status_code: response.json() for response in results}
    assert by_status[200] == {"kind": "applied", "action": "delete_todo", "list_id": 1, "id": task_id}
    assert by_status[409]["code"] == "conflict"
    row = client.get("/api/tasks").json()["todos"][0]
    assert row["deleted_at"] is not None and row["deleted_at"].endswith("Z") and row["version"] == 2


def test_concurrent_complete_and_delete_confirmation_only_applies_once(client):
    task_id = create_task(client)
    preview = client.post("/api/actions", json=select("delete_todo", task_id)).json()
    barrier = Barrier(2)
    requests = [
        ("/api/actions", select("complete_todo", task_id, version=1)),
        ("/api/confirmations", {"token": preview["token"], "accept": True}),
    ]

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(
            lambda item: post_with_barrier(client.app, barrier, item[0], item[1]),
            requests,
        ))
    assert all(response.status_code != 500 for response in results)
    statuses = sorted(response.status_code for response in results)
    assert statuses in ([200, 409], [200, 404])
    by_status = {response.status_code: response.json() for response in results}
    assert by_status[200]["kind"] == "applied"
    assert by_status[200]["id"] == task_id
    row = client.get("/api/tasks").json()["todos"][0]
    assert row["version"] == 2
    if by_status[200]["action"] == "complete_todo":
        assert statuses == [200, 409]
        assert by_status[409]["code"] == "conflict"
        assert row["status"] == "done" and row["deleted_at"] is None
    else:
        assert statuses == [200, 404]
        assert by_status[200]["action"] == "delete_todo"
        assert by_status[404]["code"] == "not_found"
        assert row["status"] == "open" and row["deleted_at"] is not None


def test_preview_rejects_wrong_list_missing_stale_and_trashed_targets(client, tmp_path):
    task_id = create_task(client)
    with sqlite3.connect(tmp_path / "tasks.sqlite3") as db:
        other_list_id = db.execute("INSERT INTO lists (name) VALUES (?)", ("Other",)).lastrowid
    assert other_list_id == 2
    before = client.get("/api/tasks").json()
    for proposal, expected_status, expected_code in [
        (select("delete_todo", task_id, list_id=other_list_id), 404, "not_found"),
        (select("delete_todo", 999), 404, "not_found"),
        (select("delete_todo", task_id, version=2), 409, "conflict"),
    ]:
        response = client.post("/api/actions", json=proposal)
        assert response.status_code == expected_status
        assert response.json()["code"] == expected_code
    assert client.get("/api/tasks").json() == before

    preview = client.post("/api/actions", json=select("delete_todo", task_id)).json()
    assert client.post("/api/confirmations", json={"token": preview["token"], "accept": True}).status_code == 200
    trashed = client.post("/api/actions", json=select("delete_todo", task_id, version=2))
    assert trashed.status_code == 404
    assert trashed.json()["code"] == "not_found"
