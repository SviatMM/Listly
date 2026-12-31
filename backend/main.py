import os
from pathlib import Path

from .app import DEFAULT_DB, create_app
from .config import Settings, load_env_file

ENV_FILE = Path(__file__).resolve().parent / ".env"
_env_values = load_env_file(ENV_FILE)
_db_path = Path(os.environ.get("TODO_DB_PATH") or _env_values.get("TODO_DB_PATH") or DEFAULT_DB)
_settings = Settings.from_env(env_file=ENV_FILE)

app = create_app(_db_path, settings=_settings)
