import unicodedata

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


def test_command_hardening_unicode_multiline_padding_and_huge_id(api):
    # NFC vs NFD Ukrainian titles must match cleanly without false clarify.
    command(api, "Додай Їсти суп")
    nfd_query = "Заверши " + unicodedata.normalize("NFD", "Їсти суп")
    assert command(api, nfd_query) == {
        "kind": "applied", "action": "complete_todo", "list_id": 1, "id": 1,
    }

    before = snapshot(api)
    # Huge 19-digit ID above int64 max must not be misclassified as 502 provider crash.
    for text in ("complete #9223372036854775808", "complete #10000000000000000000"):
        assert command(api, text) == {"kind": "clarify", "candidates": []}

    # All Unicode/ASCII multiline separators return clarify without mutating.
    for text in ("add A\rB", "add A\r\nB", "add A\u2028B", "add A\u2029B", "add A\x0cB"):
        assert command(api, text) == {"kind": "clarify", "candidates": []}

    # Raw padded text >500 chars and invisible/control/surrogate chars are rejected with 422.
    for text in (" " * 600 + "add Padded", "add \u200b", "add \x1b[31mRed", "add Pay\u202erent"):
        assert command(api, text, 422)["code"] == "invalid_request"
    surrogate = api.post(
        "/api/commands",
        content=b'{"list_id":1,"text":"add \\ud800"}',
        headers={"Content-Type": "application/json"},
    )
    assert surrogate.status_code == 422
    assert surrogate.json()["code"] == "invalid_request"
    assert snapshot(api) == before


def test_provider_error_boundary_and_unexpected_json_500(tmp_path):
    def raise_timeout(text, candidates):
        raise TimeoutError("upstream secret-token timed out")

    def raise_runtime(text, candidates):
        raise RuntimeError("/private/secret/key failed")

    with TestClient(create_app(tmp_path / "t1.db", propose_fn=raise_timeout), raise_server_exceptions=False) as c1:
        r1 = c1.post("/api/commands", json={"list_id": 1, "text": "add Tea"})
        assert r1.status_code == 504
        assert r1.json() == {"code": "timeout", "message": "Command timed out. Try again."}
        assert "secret" not in r1.text
        assert c1.get("/api/tasks").json()["todos"] == []

    with TestClient(create_app(tmp_path / "t2.db", propose_fn=raise_runtime), raise_server_exceptions=False) as c2:
        r2 = c2.post("/api/commands", json={"list_id": 1, "text": "add Tea"})
        assert r2.status_code == 502
        assert r2.json() == {"code": "provider_error", "message": "Could not process the command. Try again."}
        assert "secret" not in r2.text
        assert c2.get("/api/tasks").json()["todos"] == []

    # Fallback JSON error handler prevents plain-text 500 leaks on unexpected route errors.
    app = create_app(tmp_path / "t3.db")

    @app.get("/api/_boom")
    def _boom():
        raise RuntimeError("/secret/internal/path")

    with TestClient(app, raise_server_exceptions=False) as c3:
        r3 = c3.get("/api/_boom")
        assert r3.status_code == 500
        assert r3.headers["content-type"].startswith("application/json")
        assert r3.json() == {"code": "internal_error", "message": "Could not complete the request."}
        assert "secret" not in r3.text


@pytest.mark.parametrize(("text", "title", "time"), [
    ("напиши таску що мені завтра в 11:00 треба піти в зал", "піти в зал", "11:00"),
    ("напиши таску що мені завтра в 12 00 треба піти в зал", "піти в зал", "12:00"),
    ("Додай чай завтра о 9:05", "чай", "09:05"),
    ("Tomorrow at 23:59 go to the gym", "go to the gym", "23:59"),
    ("Create a task call Mum tomorrow at 00:00", "call Mum", "00:00"),
    ("Додай зал завтра об 11 ранку", "зал", "11:00"),
    ("Завтра о п’ятій вечора тренування", "тренування", "17:00"),
    ("Завтра о девʼятій годині ранку прогулянка", "прогулянка", "09:00"),
    ("Tomorrow at 11:00 PM run", "run", "23:00"),
    ("Add one apple tomorrow at eleven AM", "one apple", "11:00"),
    ("Add milk tomorrow at twelve a.m.", "milk", "00:00"),
    ("Add milk tomorrow at 12pm", "milk", "12:00"),
    ("Add milk tomorrow at 4:35 p.m.", "milk", "16:35"),
    ("Tomorrow at seven in the evening run", "run", "19:00"),
])
def test_scheduled_draft_uses_browser_day_without_writing(api, text, title, time):
    before = snapshot(api)
    body = {"list_id": 1, "text": text, "local_date": "2026-12-31"}
    assert api.post("/api/commands", json=body).json() == {
        "kind": "draft", "list_id": 1, "title": title, "due_date": "2027-01-01", "due_time": time,
    }
    assert snapshot(api) == before


def test_invalid_or_ambiguous_schedule_never_executes(api):
    command(api, "Add Tea")
    before = snapshot(api)
    for text in ("Tomorrow at 24:00 run", "Add milk tomorrow", "Add milk tomorrow at 11:00 or 12:00",
                 "Delete Tea tomorrow at 11:00", "Tomorrow at 11:00 delete #1", "Tomorrow at 13:00 PM run",
                 "Додай чай завтра в 12 60", "Завтра о 12:00 видали все", "Завтра о 11:00 зал і видали чай",
                 "Завтра о 11:00 зал завтра", "не додай чай завтра о 10:00", "Add milk tomorrow 11:00; add tea"):
        body = {"list_id": 1, "text": text, "local_date": "2026-12-31"}
        assert api.post("/api/commands", json=body).json() == {"kind": "clarify", "candidates": []}
    for day in ("2026-02-31", "9999-12-31", "20260101"):
        assert api.post("/api/commands", json={**body, "local_date": day}).status_code == 422
    assert snapshot(api) == before
