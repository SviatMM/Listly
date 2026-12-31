import os
from pathlib import Path

from .app import DEFAULT_DB, create_app

app = create_app(Path(os.environ.get("TODO_DB_PATH", DEFAULT_DB)))
