import sqlite3

import pytest
from fastapi.testclient import TestClient

from backend.main import create_app


def create(**fields):
    return {"list_id": 1, "proposal": {"action": "create_todo", "title": "Tea", **fields}}


@pytest.fixture
def client(tmp_path):
    with TestClient(create_app(tmp_path / "tasks.sqlite3")) as api:
        yield api


def test_create_and_restart(tmp_path):
    path = tmp_path / "tasks.sqlite3"
    with TestClient(create_app(path)) as api:
        initial = api.get("/api/tasks").json()
        assert initial == {"mode": "mock", "lists": [{"id": 1, "name": "Inbox"}], "todos": []}
        fields = dict(title="Купити чай", description="Mia's list", due_date="2028-02-29", due_time="09:05")
        response = api.post("/api/actions", json=create(**fields))
        assert response.status_code == 200
        assert response.json() == {"kind": "applied", "action": "create_todo", "id": 1, "list_id": 1}
        snapshot = api.get("/api/tasks").json()
        assert snapshot["todos"] == [
            {**fields, "id": 1, "list_id": 1, "status": "open", "version": 1, "deleted_at": None}
        ]

    with TestClient(create_app(path)) as restarted:
        assert restarted.get("/api/tasks").json() == snapshot


def test_parameterized_titles_and_duplicates(client):
    title = "Mia's task'); DROP TABLE todos; --"
    for task_id in (1, 2):
        result = client.post("/api/actions", json=create(title=f"  {title}  "))
        assert result.json()["id"] == task_id
    rows = client.get("/api/tasks").json()["todos"]
    assert [row["title"] for row in rows] == [title, title]
    assert all(row["due_date"] is None and row["due_time"] is None for row in rows)


@pytest.mark.parametrize("payload", [
    create(title=""), create(title="  \t"), create(title=42), create(title=None),
    create(description=12), create(action="delete_todo"), create(id=7),
    create(status="done"), create(version=2), create() | {"version": 1},
    create() | {"list_id": True}, create() | {"list_id": "1"},
    create() | {"list_id": 0}, create() | {"list_id": 2**63},
    create() | {"proposal": []}, create(due_date="2027-02-29"),
    create(due_date="2026-2-01"), create(due_date="2026-13-01"),
    create(due_time="10:00"), create(due_date="2026-01-01", due_time="24:00"),
    create(due_date="2026-01-01", due_time="11:60"),
    create(due_date="2026-01-01", due_time="09:30:00"),
    create(title="a" * 501),
    create(description="b" * 4001),
    create(description="abc\x00def"),
    create(title="\u200b"),
    create(title="Pay\u202erent"),
    create(title="Bad\x1b[31mTitle"),
    create(description="Bad\x1b[31mDesc"),
])
def test_invalid_requests_never_write(client, payload):
    before = client.get("/api/tasks").json()
    response = client.post("/api/actions", json=payload)
    assert response.status_code == 422
    assert response.json()["code"] == "invalid_request"
    assert client.get("/api/tasks").json() == before


def test_whitespace_description_normalizes_to_none_and_surrogates_return_422_json(tmp_path):
    with TestClient(create_app(tmp_path / "tasks.sqlite3"), raise_server_exceptions=False) as api:
        ok = api.post("/api/actions", json=create(description="   \n\t  "))
        assert ok.status_code == 200
        assert api.get("/api/tasks").json()["todos"][0]["description"] is None

        before = api.get("/api/tasks").json()
        for raw in (
            b'{"list_id":1,"proposal":{"action":"create_todo","title":"\\ud800"}}',
            b'{"list_id":1,"proposal":{"action":"create_todo","title":"Ok","description":"\\ud800"}}',
        ):
            response = api.post("/api/actions", content=raw, headers={"Content-Type": "application/json"})
            assert response.status_code == 422
            assert response.headers["content-type"].startswith("application/json")
            assert response.json()["code"] == "invalid_request"
        assert api.get("/api/tasks").json() == before


def test_unknown_list(client):
    before = client.get("/api/tasks").json()
    response = client.post("/api/actions", json=create() | {"list_id": 999})
    assert response.status_code == 404
    assert response.json()["code"] == "not_found"
    assert client.get("/api/tasks").json() == before


def test_storage_error_rolls_back(tmp_path):
    path = tmp_path / "tasks.sqlite3"
    with TestClient(create_app(path)) as api:
        with sqlite3.connect(path) as db:
            db.execute("""CREATE TRIGGER fail_insert AFTER INSERT ON todos
                          BEGIN SELECT RAISE(FAIL, 'internal failure'); END""")
        response = api.post("/api/actions", json=create())
        assert response.status_code == 500
        assert response.json() == {"code": "storage_error", "message": "Could not access local tasks."}
        assert api.get("/api/tasks").json()["todos"] == []
