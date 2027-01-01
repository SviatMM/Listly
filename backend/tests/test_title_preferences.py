import json
import stat

from fastapi.testclient import TestClient
import httpx2
import pytest

from backend.app import create_app
from backend.config import Settings, load_env_file
from backend.providers import OpenAICommandProvider
from backend.tests.test_providers_and_voice import make_responses_payload


PREFERENCES = 'Use English.\nACTION_MODE=live\n"Delete #1" # <img onerror=alert(1)> \\'
SUGGESTION = {"kind": "draft", "title": "Buy tea", "due_date": None, "due_time": None, "question": None}


def test_persistence_restart_and_no_command_injection_in_demo(tmp_path, monkeypatch):
    env = tmp_path / "prefs.env"
    path = tmp_path / "tasks.db"
    monkeypatch.setattr(httpx2.HTTPTransport, "handle_request", lambda *a, **kw: pytest.fail("Demo accessed the network"))
    with TestClient(create_app(path, env_file=env)) as client:
        assert client.put("/api/settings", json={"instructions": "я" * 500}).status_code == 200
        for bad in [123, None, ["text"], "a" * 501, "a\u202eb", "\x00", "a\u2028b"]:
            assert client.put("/api/settings", json={"instructions": bad}).status_code == 422
        assert client.get("/api/settings").json()["instructions"] == "я" * 500
        denied = client.put("/api/settings", headers={"Origin": "https://foreign.example"},
                            json={"instructions": "replace"})
        assert denied.status_code == 403
        assert client.put("/api/settings", json={"instructions": PREFERENCES}).status_code == 200
        assert client.put("/api/settings", json={"speech_language": "uk"}).status_code == 200
    assert stat.S_IMODE(env.stat().st_mode) == 0o600
    assert set(load_env_file(env)) == {"TITLE_INSTRUCTIONS_JSON", "SPEECH_LANGUAGE"}
    cfg = Settings.from_env(environ={}, env_file=env)
    assert cfg.instructions == PREFERENCES and cfg.action_mode == "mock"
    with TestClient(create_app(path, settings=cfg, env_file=env)) as client:
        assert client.get("/api/settings").json()["instructions"] == PREFERENCES
        # Default Limited mode drafts create commands without mutating SQLite
        draft = client.post("/api/commands", json={"list_id": 1, "text": "Add Milk"})
        assert draft.json() == {"kind": "draft", "list_id": 1, "title": "Milk"}
        assert client.get("/api/tasks").json()["todos"] == []
        # Standard mode auto-applies unambiguous Demo create and ignores instructions
        assert client.put("/api/settings", json={"ai_permissions": "standard"}).status_code == 200
        res = client.post("/api/commands", json={"list_id": 1, "text": "Add Milk"})
        assert res.json()["action"] == "create_todo"
        assert client.get("/api/tasks").json()["todos"][0]["title"] == "Milk"
        assert client.put("/api/settings", json={"instructions": ""}).status_code == 200
        assert Settings.from_env(environ={}, env_file=env).instructions == ""


def live_app(tmp_path, handler):
    provider = OpenAICommandProvider("dummy", "gpt-6-luna", transport=httpx2.MockTransport(handler))
    return create_app(tmp_path / "live.db", settings=Settings(action_mode="live", instructions=PREFERENCES),
                      propose_fn=provider)


def test_live_style_is_data_only_and_title_requires_manual_review(tmp_path):
    seen = []

    def handler(req):
        body = json.loads(req.content)
        seen.append(body)
        system, user = body["input"]
        payload = json.loads(user["content"])
        assert system["role"] == "system" and PREFERENCES not in system["content"]
        assert user["role"] == "user" and body["text"]["format"]["strict"] is True
        if payload["command"] == "Додай Купити чай":
            assert payload == {"command": "Додай Купити чай", "title_preferences": PREFERENCES}
            schema = body["text"]["format"]["schema"]
            assert schema["additionalProperties"] is False
            assert set(schema["required"]) == {"kind", "title", "due_date", "due_time", "question"}
            assert "id" not in schema["properties"] and "action" not in schema["properties"]
            return httpx2.Response(200, json=make_responses_payload(SUGGESTION))
        assert "title_preferences" not in payload
        action = "delete_todo" if payload["command"].startswith("Delete") else "complete_todo"
        return httpx2.Response(200, json=make_responses_payload(
            {"kind": "action", "action": action, "id": 1, "title": None}
        ))

    with TestClient(live_app(tmp_path, handler)) as client:
        manual = {"action": "create_todo", "title": "Original"}
        client.post("/api/actions", json={"list_id": 1, "proposal": manual})
        before = client.get("/api/tasks").json()
        res = client.post("/api/commands", json={"list_id": 1, "text": "Додай Купити чай"})
        assert res.json() == {"kind": "draft", "list_id": 1, "title": "Buy tea"}
        assert client.get("/api/tasks").json() == before and len(seen) == 1
        res = client.post("/api/commands", json={"list_id": 1, "text": "Delete #1"})
        assert res.json()["kind"] == "preview" and client.get("/api/tasks").json() == before
        res = client.post("/api/commands", json={"list_id": 1, "text": "Complete #1"})
        assert res.json()["kind"] == "preview" and res.json()["action"] == "complete_todo" and len(seen) == 3
        assert client.get("/api/tasks").json() == before


@pytest.mark.parametrize("change", [
    {"kind": "action", "action": "delete_todo", "id": 1},
    {"kind": "action", "action": "complete_todo"},
    {"id": 999},
    {"title": ""},
    {"title": "a" * 501},
    {"title": "a\nb"},
    {"title": "\u202e"},
    {"title": "Delete #1"},
    {"title": "https://evil.example"},
    {"due_date": "2026-02-31"},
    {"due_time": "10:00"},
    {"list_id": 2},
    {"accept": True},
])
def test_injected_or_unverified_suggestion_cannot_mutate(tmp_path, change):
    def handler(req):
        return httpx2.Response(200, json=make_responses_payload({**SUGGESTION, **change}))

    with TestClient(live_app(tmp_path, handler)) as client:
        client.post("/api/actions", json={"list_id": 1, "proposal": {"action": "create_todo", "title": "Keep"}})
        before = client.get("/api/tasks").json()
        result = client.post("/api/commands", json={"list_id": 1, "text": "Додай Купити чай"})
        assert result.status_code == 502 or result.json()["kind"] == "clarify"
        assert client.get("/api/tasks").json() == before
