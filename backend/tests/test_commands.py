import pytest
from fastapi.testclient import TestClient

from backend import commands, store
from backend.app import create_app


@pytest.fixture
def api(tmp_path):
    with TestClient(create_app(tmp_path / "demo.db")) as client:
        yield client


def command(api, text, status=200, list_id=1):
    response = api.post("/api/commands", json={"text": text, "list_id": list_id})
    assert response.status_code == status, response.text
    return response.json()


def snapshot(api):
    return api.get("/api/tasks").json()


def test_text_to_shared_executor(api):
    task = command(api, "Додай Купити чай")
    assert task == {"kind": "applied", "action": "create_todo", "id": 1, "list_id": 1}
    assert command(api, "заверши  КУПИТИ чай")["action"] == "complete_todo"
    assert command(api, "complete #1") == {"kind": "unchanged", "id": 1}
    before = snapshot(api)
    assert before["todos"][0]["version"] == 2
    for accept in (False, True):
        preview = command(api, "Видали №1")
        assert preview["kind"] == "preview" and preview["title"] == "Купити чай"
        assert snapshot(api) == before
        body = {"token": preview["token"], "accept": accept}
        assert api.post("/api/confirmations", json=body).status_code == 200
        assert api.post("/api/confirmations", json=body).status_code == 409
    assert snapshot(api)["todos"][0]["deleted_at"]
    command(api, "delete #1", 404)


@pytest.mark.parametrize("raw", [
    None, [], {"action": "clear"}, {"action": "complete_todo"},
    {"action": "complete_todo", "id": True}, {"action": "complete_todo", "id": "1"},
    {"action": "complete_todo", "id": 1.0}, {"action": "complete_todo", "id": 1, "version": 1},
    {"action": "create_todo", "title": " "}, {"action": "create_todo", "title": "Tea", "id": 7},
    {"action": "create_todo", "title": "Tea", "due_date": None},
])
def test_untrusted_output_rejected_before_write(api, monkeypatch, raw):
    command(api, "add Tea")
    before = snapshot(api)
    monkeypatch.setattr(commands, "propose", lambda *_: raw)
    assert command(api, "complete Tea", 502)["code"] == "invalid_provider_response"
    assert snapshot(api) == before


def test_correct_shape_wrong_intent_title_or_id(api, monkeypatch):
    command(api, "add Milk")
    command(api, "add Tea")
    before = snapshot(api)
    for text, proposal in [
        ("complete Tea", {"action": "complete_todo", "id": 1}),
        ("delete #2", {"action": "delete_todo", "id": 1}),
        ("add Tea", {"action": "create_todo", "title": "Coffee"}),
        ("delete Tea", {"action": "complete_todo", "id": 2}),
    ]:
        monkeypatch.setattr(commands, "propose", lambda *_: proposal)
        assert command(api, text)["kind"] == "clarify"
    monkeypatch.setattr(commands, "propose", lambda *_: {"action": "complete_todo", "id": 999})
    command(api, "complete Tea", 404)
    assert snapshot(api) == before


def test_partial_and_duplicate_titles_require_explicit_versioned_selection(api):
    for title in ("Звіт за квітень", "Звіт за травень", "Звіт за травень"):
        command(api, f"Додай {title}")
    before = snapshot(api)
    assert len(command(api, "заверши звіт")["candidates"]) == 3
    reply = command(api, "заверши звіт за травень")
    assert reply["kind"] == "clarify" and len(reply["candidates"]) == 2
    assert snapshot(api) == before
    choice = reply["candidates"][0]
    body = {"proposal": {"action": reply["action"], "id": choice["id"]},
            "list_id": 1, "version": choice["version"]}
    assert api.post("/api/actions", json=body).status_code == 200
    assert api.post("/api/actions", json=body).status_code == 409
    assert [t["id"] for t in snapshot(api)["todos"] if t["status"] == "done"] == [choice["id"]]


def test_provider_scope_and_version_conflict(api, tmp_path, monkeypatch):
    path = tmp_path / "demo.db"
    with store.connection(path) as db:
        db.execute("INSERT INTO lists(name) VALUES ('Work')")
    command(api, "add Secret", list_id=2)
    command(api, "add Tea")
    command(api, "add Trashed")
    store.soft_delete_todo(path, 1, 3, 1)
    command(api, "complete #1", 404)
    command(api, "complete №3", 404)

    def changed(text, candidates):
        assert candidates == [{"id": 2, "title": "Tea"}]
        store.complete_todo(path, 1, 2, 1)
        return {"action": "delete_todo", "id": 2}

    monkeypatch.setattr(commands, "propose", changed)
    command(api, "delete Tea", 409)
    assert store.get_active_todo(path, 1, 2)["version"] == 2


def test_request_boundary_and_unsupported_text(api):
    for body in [{"text": "   "}, {"text": "add Tea", "proposal": {}}, {"text": 1}]:
        assert api.post("/api/commands", json={"list_id": 1, **body}).status_code == 422
    command(api, "add Tea", 404, list_id=999)
    for text in ("yes", "видали", "add Tea tomorrow", "add Tea and delete #2", "add Tea; add Milk"):
        assert command(api, text) == {"kind": "clarify", "candidates": []}
    assert not snapshot(api)["todos"]


def test_completion_distinguishes_open_duplicates_and_finished_retries(api):
    command(api, "add Report")
    command(api, "complete #1")
    command(api, "add Report")
    command(api, "add Report")
    before = snapshot(api)
    for text in ("complete Report", "complete Rep"):
        choices = command(api, text)
        assert choices["kind"] == "clarify"
        assert [row["id"] for row in choices["candidates"]] == [2, 3]
    assert snapshot(api) == before
    command(api, "complete #2")
    assert command(api, "complete #1") == {"kind": "unchanged", "id": 1}
    assert command(api, "complete Report") == {
        "kind": "applied", "action": "complete_todo", "list_id": 1, "id": 3,
    }
    finished = snapshot(api)
    assert command(api, "complete Report")["kind"] == "unchanged"
    assert command(api, "complete Rep")["candidates"] == []
    assert snapshot(api) == finished


def test_delete_keeps_both_deadlines_and_requires_confirmation(api):
    for day, time in [("2027-01-12", "14:23"), ("2027-01-13", "15:37")]:
        response = api.post("/api/actions", json={"list_id": 1, "proposal": {
            "action": "create_todo", "title": "Tea", "due_date": day, "due_time": time,
        }})
        assert response.status_code == 200
    command(api, "complete #1")
    before = snapshot(api)
    result = command(api, "delete Tea")
    assert result["kind"] == "clarify"
    assert [(c["id"], c["version"]) for c in result["candidates"]] == [(1, 2), (2, 1)]
    assert command(api, "delete #1")["kind"] == "preview"
    assert snapshot(api) == before
