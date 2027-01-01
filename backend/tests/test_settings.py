"""Stage 5 tests: server-only local Settings API, 0600 persistence, CSRF origin guard, and config hardening."""
import stat

from fastapi.testclient import TestClient
import httpx2
import pytest

from backend.app import create_app
from backend.config import Settings, load_env_file
from backend.providers import OpenAITranscriber
from backend.tests.test_providers_and_voice import make_pcm_wav


def test_settings_lifecycle_persistence_0600_no_key_echo_and_runtime_reload(tmp_path, caplog):
    env_file = tmp_path / ".env"
    env_file.write_text("# Keep unrelated value\nTODO_DB_PATH=custom.sqlite3\n", encoding="utf-8")
    db_path = tmp_path / "settings.db"
    dummy_key = "sk-dummy-settings-secret-424242"

    initial = Settings.from_env(environ={}, env_file=env_file)
    with TestClient(create_app(db_path, settings=initial, env_file=env_file)) as client:
        # 1. Default state is Demo with zero keys and no-store cache header
        r_init = client.get("/api/settings")
        assert r_init.status_code == 200
        assert r_init.headers.get("cache-control") == "no-store"
        assert r_init.json() == {
            "action_mode": "mock",
            "ai_permissions": "limited",
            "has_model_api_key": False,
            "has_stt_api_key": False,
            "model_name": None,
            "stt_model": None,
            "speech_language": "auto",
            "llm_ready": False,
            "stt_ready": False,
            "storage": "backend/.env",
            "env_overrides": [],
            "instructions": "",
        }
        assert client.get("/api/tasks").json()["mode"] == "mock"

        # 2. Save dummy key + Live mode + models + Ukrainian speech language
        r_put = client.put(
            "/api/settings",
            json={
                "action_mode": "live",
                "api_key": dummy_key,
                "model_name": "configured-llm-v5",
                "stt_model": "configured-stt-v5",
                "speech_language": "uk",
            },
        )
        assert r_put.status_code == 200
        assert r_put.headers.get("cache-control") == "no-store"
        assert r_put.json() == {
            "action_mode": "live",
            "ai_permissions": "limited",
            "has_model_api_key": True,
            "has_stt_api_key": True,
            "model_name": "configured-llm-v5",
            "stt_model": "configured-stt-v5",
            "speech_language": "uk",
            "llm_ready": True,
            "stt_ready": True,
            "storage": "backend/.env",
            "env_overrides": [],
            "instructions": "",
        }
        assert dummy_key not in r_put.text

        # 3. GET /api/settings and GET /api/tasks reflect live immediately and NEVER expose key
        r_after = client.get("/api/settings")
        assert r_after.status_code == 200 and dummy_key not in r_after.text
        r_tasks = client.get("/api/tasks")
        assert r_tasks.status_code == 200 and r_tasks.json()["mode"] == "live"
        assert dummy_key not in r_tasks.text

        # 4. File on disk has owner-only 0600 permissions and preserved unrelated TODO_DB_PATH
        assert stat.S_IMODE(env_file.stat().st_mode) == 0o600
        saved_env = load_env_file(env_file)
        assert saved_env["TODO_DB_PATH"] == "custom.sqlite3"
        assert saved_env["ACTION_MODE"] == "live"
        assert saved_env["MODEL_API_KEY"] == dummy_key
        assert saved_env["MODEL_NAME"] == "configured-llm-v5"
        assert saved_env["STT_MODEL"] == "configured-stt-v5"
        assert saved_env["SPEECH_LANGUAGE"] == "uk"

        # 5. Switching back to Demo keeps key stored on server, disables live readiness, switches snapshot mode
        r_demo = client.put("/api/settings", json={"action_mode": "mock"})
        assert r_demo.status_code == 200
        assert r_demo.json()["action_mode"] == "mock"
        assert r_demo.json()["has_model_api_key"] is True
        assert r_demo.json()["llm_ready"] is False
        assert r_demo.json()["stt_ready"] is False
        assert client.get("/api/tasks").json()["mode"] == "mock"
        # Demo transcribe fails cleanly without external call even though key is saved
        r_demo_stt = client.post("/api/transcribe", files={"audio": ("a.wav", make_pcm_wav(), "audio/wav")})
        assert r_demo_stt.status_code == 503 and r_demo_stt.json()["code"] == "stt_unavailable"

        # Switch back to live so restart persistence is verified in live mode
        assert client.put("/api/settings", json={"action_mode": "live"}).status_code == 200

    # 6. Simulate backend restart: fresh Settings + fresh app loads persisted values
    reloaded = Settings.from_env(environ={}, env_file=env_file)
    assert reloaded.action_mode == "live"
    assert reloaded.model_api_key == dummy_key
    assert reloaded.stt_api_key == dummy_key
    assert reloaded.model_name == "configured-llm-v5"
    assert reloaded.stt_model == "configured-stt-v5"
    assert reloaded.speech_language == "uk"

    with TestClient(create_app(db_path, settings=reloaded, env_file=env_file)) as client2:
        r_reloaded = client2.get("/api/settings")
        assert r_reloaded.status_code == 200
        assert r_reloaded.json()["llm_ready"] is True
        assert dummy_key not in r_reloaded.text

        # 7. Clear saved key removes it from disk and memory; live endpoints return clean 503
        r_clear = client2.put("/api/settings", json={"clear_api_key": True})
        assert r_clear.status_code == 200
        assert r_clear.json()["has_model_api_key"] is False
        assert r_clear.json()["has_stt_api_key"] is False
        assert r_clear.json()["llm_ready"] is False
        assert r_clear.json()["stt_ready"] is False
        assert "MODEL_API_KEY" not in load_env_file(env_file)
        assert "STT_API_KEY" not in load_env_file(env_file)
        assert client2.post("/api/commands", json={"list_id": 1, "text": "Add Tea"}).status_code == 503
        assert client2.post("/api/transcribe", files={"audio": ("a.wav", make_pcm_wav(), "audio/wav")}).status_code == 503

    assert dummy_key not in caplog.text


def test_settings_speech_language_default_applied_to_transcribe(tmp_path):
    seen_bodies: list[bytes] = []

    def stt_handler(request: httpx2.Request) -> httpx2.Response:
        seen_bodies.append(request.content)
        return httpx2.Response(200, json={"text": "Додай Купити чай"})

    transcriber = OpenAITranscriber(
        api_key="sk-dummy",
        model="stt-model",
        transport=httpx2.MockTransport(stt_handler),
    )
    app = create_app(
        tmp_path / "lang.db",
        settings=Settings(action_mode="live", speech_language="auto"),
        transcriber=transcriber,
    )
    with TestClient(app) as client:
        # auto -> language omitted
        assert client.post("/api/transcribe", files={"audio": ("a.wav", make_pcm_wav(), "audio/wav")}).status_code == 200
        assert b'name="language"' not in seen_bodies[-1]

        # uk saved in settings -> applied when upload does not specify language
        assert client.put("/api/settings", json={"speech_language": "uk"}).status_code == 200
        assert client.post("/api/transcribe", files={"audio": ("a.wav", make_pcm_wav(), "audio/wav")}).status_code == 200
        assert b'name="language"' in seen_bodies[-1] and b"\r\n\r\nuk\r\n" in seen_bodies[-1]


def test_settings_validation_csrf_origin_guard_and_config_hardening(tmp_path):
    env_file = tmp_path / ".env"
    app = create_app(tmp_path / "sec.db", env_file=env_file)
    bad_secret = "sk-secret\nINJECTED=1"

    with TestClient(app) as client:
        # Cross-site Origin and Sec-Fetch-Site blocked on settings, actions, confirmations
        for headers in ({"Origin": "https://evil.example"}, {"Sec-Fetch-Site": "cross-site"}):
            assert client.get("/api/settings", headers=headers).status_code == 403
            r_put = client.put("/api/settings", json={"action_mode": "live"}, headers=headers)
            assert r_put.status_code == 403 and r_put.json()["code"] == "forbidden_origin"
            r_act = client.post(
                "/api/actions",
                json={"list_id": 1, "proposal": {"action": "create_todo", "title": "Bad"}},
                headers=headers,
            )
            assert r_act.status_code == 403
            r_conf = client.post("/api/confirmations", json={"token": "x", "accept": True}, headers=headers)
            assert r_conf.status_code == 403

        # Localhost / 127.0.0.1 origin succeeds
        assert client.get("/api/settings", headers={"Origin": "http://127.0.0.1:5173"}).status_code == 200

        # Invalid settings payloads rejected with 422 and NEVER echo submitted key
        for payload in (
            {"api_key": bad_secret},
            {"api_key": "   "},
            {"api_key": "sk-with space"},
            {"api_key": "sk-кирилиця"},
            {"api_key": "sk-valid-key", "clear_api_key": True},
            {"model_name": "bad model\nLINE=1"},
            {"stt_model": "bad;model"},
            {"action_mode": "prod"},
            {"ai_permissions": "admin"},
            {"ai_permissions": None},
            {"speech_language": "fr"},
            {"extra_field": True},
        ):
            r = client.put("/api/settings", json=payload)
            assert r.status_code == 422
            assert r.json()["code"] == "invalid_request"
            assert "sk-secret" not in r.text
            assert "sk-valid-key" not in r.text

        # Nothing written to env_file on rejected requests
        assert not env_file.exists()

    # Config hardening: NaN/Inf timeouts, URL query/fragment, and export prefix in .env
    for bad_env in (
        {"MODEL_TIMEOUT_SECONDS": "nan"},
        {"MODEL_TIMEOUT_SECONDS": "inf"},
        {"STT_TIMEOUT_SECONDS": "-inf"},
        {"OPENAI_BASE_URL": "https://api.openai.com/v1?x=1"},
        {"OPENAI_BASE_URL": "https://api.openai.com/v1#frag"},
        {"SPEECH_LANGUAGE": "de"},
        {"AI_PERMISSIONS": "root"},
    ):
        with pytest.raises(ValueError):
            Settings.from_env(environ=bad_env)

    export_env = tmp_path / "export.env"
    export_env.write_text("export ACTION_MODE=live\nexport SPEECH_LANGUAGE=en\n", encoding="utf-8")
    loaded = Settings.from_env(environ={}, env_file=export_env)
    assert loaded.action_mode == "live" and loaded.speech_language == "en"


def test_transcribe_rejects_excessive_multipart_boundaries_before_full_parse(tmp_path):
    app = create_app(tmp_path / "flood.db", settings=Settings(action_mode="live"))
    boundary = "floodbound"
    flood_body = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"x\"\r\n\r\n1\r\n" * 20 + f"--{boundary}--\r\n").encode("latin-1")
    with TestClient(app) as client:
        res = client.post(
            "/api/transcribe",
            content=flood_body,
            headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
        )
        assert res.status_code == 422 and res.json()["code"] == "invalid_request"


def test_env_file_roundtrip_special_chars_no_backslash_growth_and_env_overrides(tmp_path):
    env_file = tmp_path / ".env"
    env_file.write_text('OTHER_PATH="dir with space/a\\"b\\\\c"\n', encoding="utf-8")
    special_key = 'sk-a"b\\c\'d#e$f'

    initial = Settings.from_env(environ={}, env_file=env_file)
    with TestClient(create_app(tmp_path / "rt.db", settings=initial, env_file=env_file)) as client:
        r1 = client.put("/api/settings", json={"action_mode": "live", "api_key": special_key})
        assert r1.status_code == 200 and special_key not in r1.text
        # Repeated unrelated saves must NOT duplicate backslashes or corrupt quotes
        assert client.put("/api/settings", json={"speech_language": "uk"}).status_code == 200
        assert client.put("/api/settings", json={"speech_language": "en"}).status_code == 200

    loaded = load_env_file(env_file)
    assert loaded["MODEL_API_KEY"] == special_key
    assert loaded["OTHER_PATH"] == 'dir with space/a"b\\c'
    reloaded = Settings.from_env(environ={}, env_file=env_file)
    assert reloaded.model_api_key == special_key

    # Process environment overrides are reported by name ONLY (never values), and empty env vars do not wipe .env
    overridden = Settings.from_env(
        environ={"ACTION_MODE": "live", "MODEL_API_KEY": "sk-env-secret-999", "STT_MODEL": ""},
        env_file=env_file,
    )
    assert overridden.env_overrides == ("ACTION_MODE", "MODEL_API_KEY")
    with TestClient(create_app(tmp_path / "ovr.db", settings=overridden, env_file=tmp_path / "ovr.env")) as c2:
        r_get = c2.get("/api/settings")
        assert r_get.status_code == 200
        assert r_get.json()["env_overrides"] == ["ACTION_MODE", "MODEL_API_KEY"]
        assert "sk-env-secret-999" not in r_get.text
        # Unrelated update does not persist process-env-only secret into ovr.env
        assert c2.put("/api/settings", json={"speech_language": "uk"}).status_code == 200
        assert "MODEL_API_KEY" not in load_env_file(tmp_path / "ovr.env")
        # Error responses on /api/settings also carry Cache-Control: no-store
        r_err = c2.put("/api/settings", json={"extra": 1})
        assert r_err.status_code == 422 and r_err.headers.get("cache-control") == "no-store"
        r_403 = c2.get("/api/settings", headers={"Origin": "https://evil.example"})
        assert r_403.status_code == 403 and r_403.headers.get("cache-control") == "no-store"


@pytest.mark.parametrize(
    "saved,upload,expected",
    [("auto", None, None), ("uk", None, "uk"), ("en", None, "en"), ("uk", "en-US", "en"), ("auto", "uk-UA", "uk")],
)
def test_file_transcription_language_array_and_response(tmp_path, saved, upload, expected):
    requests = []

    def transcribe(request):
        requests.append(request.content)
        return httpx2.Response(200, json={
            "text": "  Додай   чай ",
            "languages": [{"code": expected}] if expected else [],
            "usage": {"type": "tokens", "total_tokens": 10},
        })

    app = create_app(
        tmp_path / "voice.db",
        settings=Settings(action_mode="live", speech_language=saved),
        transcriber=OpenAITranscriber("dummy", "gpt-transcribe", transport=httpx2.MockTransport(transcribe)),
    )
    with TestClient(app) as client:
        res = client.post("/api/transcribe", files={"audio": ("a.wav", make_pcm_wav(), "audio/wav")},
                          data={"language": upload} if upload else {})
        assert res.json() == {"text": "Додай чай"}
        assert client.get("/api/tasks").json()["todos"] == []
    raw, = requests
    assert b'name="model"\r\n\r\ngpt-transcribe\r\n' in raw
    assert b'name="response_format"\r\n\r\njson\r\n' in raw
    assert b'name="language"' not in raw and b'name="languages"' not in raw
    assert raw.count(b'name="languages[]"') == int(expected is not None)
    if expected:
        assert b'name="languages[]"\r\n\r\n' + expected.encode() + b'\r\n' in raw
