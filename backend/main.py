import os
from pathlib import Path

from .app import DEFAULT_DB, create_app
from .config import Settings, load_env_file

DEFAULT_ENV = Path(__file__).resolve().parent / ".env"
_raw_env = (os.environ.get("TODO_ENV_PATH") or "").strip()
ENV_FILE = Path(_raw_env) if _raw_env else DEFAULT_ENV
_env_values = load_env_file(ENV_FILE)
_raw_db = (os.environ.get("TODO_DB_PATH") or _env_values.get("TODO_DB_PATH") or "").strip()
_db_path = Path(_raw_db) if _raw_db else DEFAULT_DB
_settings = Settings.from_env(env_file=ENV_FILE)

app = create_app(_db_path, settings=_settings, env_file=ENV_FILE)
