from concurrent.futures import ThreadPoolExecutor
import sqlite3

import pytest
from fastapi.testclient import TestClient

from backend.main import create_app


def create_task(api, title="Tea"):
    response = api.post("/api/actions", json={
        "list_id": 1,
        "proposal": {"action": "create_todo", "title": title},
    })
    assert response.status_code == 200
    return response.json()["id"]


def select(action, task_id=1, list_id=1, version=1):
    return {
        "list_id": list_id,
        "version": version,
        "proposal": {"action": action, "id": task_id},
    }


@pytest.fixture
def client(tmp_path):
    with TestClient(create_app(tmp_path / "tasks.sqlite3")) as api:
        yield api


def test_complete_increments_version_and_is_idempotent_with_fresh_version(client):
    task_id = create_task(client)
    first = client.post("/api/actions", json=select("complete_todo", task_id))
    assert first.json() == {
        "kind": "applied", "action": "complete_todo", "list_id": 1, "id": task_id
    }
    row = client.get("/api/tasks").json()["todos"][0]
    assert (row["status"], row["version"]) == ("done", 2)
    repeated = client.post("/api/actions", json=select("complete_todo", task_id, version=2))
    assert repeated.json() == {"kind": "unchanged", "id": task_id}
    assert client.get("/api/tasks").json()["todos"][0]["version"] == 2


def test_complete_rejects_stale_missing_trashed_and_wrong_list(client):
    task_id = create_task(client)
    assert client.post("/api/actions", json=select("complete_todo", task_id, version=2)).status_code == 409
    for payload in (select("complete_todo", 999), select("complete_todo", task_id, list_id=999)):
        response = client.post("/api/actions", json=payload)
        assert response.status_code == 404
        assert response.json()["code"] == "not_found"
    preview = client.post("/api/actions", json=select("delete_todo", task_id)).json()
    assert client.post("/api/confirmations", json={"token": preview["token"], "accept": True}).status_code == 200
    response = client.post("/api/actions", json=select("complete_todo", task_id, version=1))
    assert response.status_code == 404


def test_selection_contract_rejects_wrong_shapes_without_mutation(client):
    task_id = create_task(client)
    before = client.get("/api/tasks").json()
    invalid = [
        select("complete_todo", task_id) | {"extra": True},
        select("complete_todo", task_id) | {"version": True},
        select("complete_todo", task_id) | {"version": "1"},
        select("complete_todo", task_id) | {"version": 1.0},
        {"list_id": 1, "proposal": {"action": "complete_todo", "id": task_id}},
        select("complete_todo", task_id) | {"proposal": {"action": "delete_todo", "id": "1"}},
        select("complete_todo", task_id) | {"proposal": {"action": "restore_todo", "id": task_id}},
    ]
    for payload in invalid:
        response = client.post("/api/actions", json=payload)
        assert response.status_code == 422
        assert response.json()["code"] == "invalid_request"
    assert client.get("/api/tasks").json() == before


def test_delete_preview_is_bound_cancelled_and_single_use(client):
    task_id = create_task(client, "Pay rent")
    preview = client.post("/api/actions", json=select("delete_todo", task_id)).json()
    assert preview["kind"] == "preview" and preview["title"] == "Pay rent"
    assert client.get("/api/tasks").json()["todos"][0]["deleted_at"] is None
    wrong = client.post("/api/confirmations", json={"token": "wrong", "accept": True})
    assert wrong.status_code == 409
    assert client.post("/api/confirmations", json={"token": preview["token"], "accept": False}).json() == {"kind": "cancelled"}
    reused = client.post("/api/confirmations", json={"token": preview["token"], "accept": True})
    assert reused.status_code == 409
    assert client.get("/api/tasks").json()["todos"][0]["deleted_at"] is None


def test_new_preview_replaces_old_and_confirmation_is_exactly_bound(client):
    one = create_task(client, "One")
    two = create_task(client, "Two")
    old = client.post("/api/actions", json=select("delete_todo", one)).json()
    new = client.post("/api/actions", json=select("delete_todo", two)).json()
    assert client.post("/api/confirmations", json={"token": old["token"], "accept": True}).status_code == 409
    applied = client.post("/api/confirmations", json={"token": new["token"], "accept": True})
    assert applied.json() == {"kind": "applied", "action": "delete_todo", "list_id": 1, "id": two}
    todos = {row["id"]: row for row in client.get("/api/tasks").json()["todos"]}
    assert todos[one]["deleted_at"] is None
    assert todos[two]["deleted_at"].endswith("Z") and todos[two]["version"] == 2


def test_confirmation_stale_expired_non_ascii_and_restart(tmp_path, monkeypatch):
    path = tmp_path / "tasks.sqlite3"
    now = [0.0]
    monkeypatch.setattr("backend.main.monotonic", lambda: now[0])
    with TestClient(create_app(path)) as api:
        task_id = create_task(api)
        stale = api.post("/api/actions", json=select("delete_todo", task_id)).json()
        with sqlite3.connect(path) as db:
            db.execute("UPDATE todos SET version = 2 WHERE id = ?", (task_id,))
        result = api.post("/api/confirmations", json={"token": stale["token"], "accept": True})
        assert result.status_code == 409
        assert api.get("/api/tasks").json()["todos"][0]["deleted_at"] is None

        valid = api.post("/api/actions", json=select("delete_todo", task_id, version=2)).json()
        non_ascii = api.post("/api/confirmations", json={"token": "невідомий", "accept": True})
        assert non_ascii.status_code == 409
        assert api.post("/api/confirmations", json={"token": valid["token"], "accept": False}).json() == {"kind": "cancelled"}

        expired = api.post("/api/actions", json=select("delete_todo", task_id, version=2)).json()
        now[0] = 121.0
        result = api.post("/api/confirmations", json={"token": expired["token"], "accept": True})
        assert result.status_code == 409
        assert api.get("/api/tasks").json()["todos"][0]["deleted_at"] is None

    with TestClient(create_app(path)) as restarted:
        token = restarted.post("/api/actions", json=select("delete_todo", task_id, version=2)).json()["token"]
    with TestClient(create_app(path)) as restarted_again:
        response = restarted_again.post("/api/confirmations", json={"token": token, "accept": True})
        assert response.status_code == 409


def test_delete_update_failure_rolls_back_and_consumes_confirmation(client, tmp_path):
    task_id = create_task(client)
    preview = client.post("/api/actions", json=select("delete_todo", task_id)).json()
    with sqlite3.connect(tmp_path / "tasks.sqlite3") as db:
        db.execute("""CREATE TRIGGER fail_soft_delete AFTER UPDATE OF deleted_at ON todos
                      BEGIN SELECT RAISE(FAIL, 'blocked'); END""")
    response = client.post("/api/confirmations", json={"token": preview["token"], "accept": True})
    assert response.status_code == 500
    assert response.json()["code"] == "storage_error"
    row = client.get("/api/tasks").json()["todos"][0]
    assert row["deleted_at"] is None and row["version"] == 1
    assert client.post("/api/confirmations", json={"token": preview["token"], "accept": True}).status_code == 409


def test_complete_update_failure_rolls_back(client, tmp_path):
    task_id = create_task(client)
    with sqlite3.connect(tmp_path / "tasks.sqlite3") as db:
        db.execute("""CREATE TRIGGER fail_complete AFTER UPDATE OF status ON todos
                      BEGIN SELECT RAISE(FAIL, 'blocked'); END""")
    response = client.post("/api/actions", json=select("complete_todo", task_id))
    assert response.status_code == 500
    assert response.json()["code"] == "storage_error"
    row = client.get("/api/tasks").json()["todos"][0]
    assert row["status"] == "open" and row["version"] == 1


def test_concurrent_complete_with_same_version_only_applies_once(client):
    task_id = create_task(client)
    payload = select("complete_todo", task_id)

    def send_action(_):
        with TestClient(client.app) as concurrent_client:
            return concurrent_client.post("/api/actions", json=payload)

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(send_action, range(2)))
    assert sorted(response.status_code for response in results) == [200, 409]
    assert client.get("/api/tasks").json()["todos"][0]["version"] == 2


def test_confirmation_validation_and_concurrent_single_use(client):
    task_id = create_task(client)
    preview = client.post("/api/actions", json=select("delete_todo", task_id)).json()
    for payload in (
        {"token": preview["token"], "accept": "true"},
        {"token": preview["token"], "accept": True, "extra": 1},
        {"token": preview["token"], "accept": 1},
    ):
        response = client.post("/api/confirmations", json=payload)
        assert response.status_code == 422
        assert response.json()["code"] == "invalid_request"

    payload = {"token": preview["token"], "accept": True}

    def confirm(_):
        with TestClient(client.app) as concurrent_client:
            return concurrent_client.post("/api/confirmations", json=payload)

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(confirm, range(2)))
    assert sorted(response.status_code for response in results) == [200, 409]
    row = client.get("/api/tasks").json()["todos"][0]
    assert row["deleted_at"] is not None and row["version"] == 2


def test_preview_rejects_wrong_list_missing_stale_and_trashed_targets(client, tmp_path):
    task_id = create_task(client)
    with sqlite3.connect(tmp_path / "tasks.sqlite3") as db:
        db.execute("INSERT INTO lists (name) VALUES (?)", ("Other",))
    before = client.get("/api/tasks").json()
    for proposal, expected in [
        (select("delete_todo", task_id, list_id=2), 404),
        (select("delete_todo", 999), 404),
        (select("delete_todo", task_id, version=2), 409),
    ]:
        assert client.post("/api/actions", json=proposal).status_code == expected
    assert client.get("/api/tasks").json() == before

    preview = client.post("/api/actions", json=select("delete_todo", task_id)).json()
    assert client.post("/api/confirmations", json={"token": preview["token"], "accept": True}).status_code == 200
    assert client.post("/api/actions", json=select("delete_todo", task_id, version=2)).status_code == 404
