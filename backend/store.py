import sqlite3
from contextlib import closing, contextmanager
from datetime import datetime, timezone
from pathlib import Path
import unicodedata


@contextmanager
def connection(path: Path):
    with closing(sqlite3.connect(path, timeout=5.0)) as db:
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA busy_timeout = 5000")
        db.execute("PRAGMA foreign_keys = ON")
        with db:
            yield db


def initialize(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with connection(path) as db:
        db.executescript("""
            CREATE TABLE IF NOT EXISTS lists (
                id INTEGER PRIMARY KEY,
                name TEXT NOT NULL CHECK (length(trim(name)) > 0)
            );
            CREATE TABLE IF NOT EXISTS todos (
                id INTEGER PRIMARY KEY,
                list_id INTEGER NOT NULL REFERENCES lists(id),
                title TEXT NOT NULL CHECK (length(trim(title)) > 0),
                description TEXT,
                status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
                due_date TEXT,
                due_time TEXT CHECK (due_time IS NULL OR due_date IS NOT NULL),
                deleted_at TEXT,
                version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)
            );
            INSERT INTO lists (name)
            SELECT 'Inbox' WHERE NOT EXISTS (SELECT 1 FROM lists);
        """)


def read_snapshot(path: Path, mode: str = "mock") -> dict:
    with connection(path) as db:
        db.execute("BEGIN")
        return {
            "mode": mode,
            "lists": [dict(row) for row in db.execute("SELECT * FROM lists ORDER BY id")],
            "todos": [dict(row) for row in db.execute("SELECT * FROM todos ORDER BY id DESC")],
        }


def create_list(path: Path, name: str) -> dict | None:
    """Create a new list atomically unless a case-insensitive duplicate already exists."""
    normalized = unicodedata.normalize("NFC", name)
    target = normalized.casefold()
    with connection(path) as db:
        db.execute("BEGIN IMMEDIATE")
        rows = db.execute("SELECT name FROM lists").fetchall()
        if any(unicodedata.normalize("NFC", row["name"]).casefold() == target for row in rows):
            return None
        cursor = db.execute("INSERT INTO lists (name) VALUES (?)", (normalized,))
        return {"id": cursor.lastrowid, "name": normalized}


def create_todo(
    path: Path, list_id: int, title: str, description: str | None,
    due_date: str | None, due_time: str | None,
) -> int | None:
    with connection(path) as db:
        cursor = db.execute(
            """INSERT INTO todos (list_id, title, description, due_date, due_time)
               SELECT id, ?, ?, ?, ? FROM lists WHERE id = ?""",
            (title, description, due_date, due_time, list_id),
        )
        return cursor.lastrowid if cursor.rowcount == 1 else None


def get_active_todo(path: Path, list_id: int, task_id: int) -> dict | None:
    with connection(path) as db:
        row = db.execute(
            "SELECT id, list_id, title, status, version FROM todos "
            "WHERE id = ? AND list_id = ? AND deleted_at IS NULL",
            (task_id, list_id),
        ).fetchone()
        return dict(row) if row else None


def complete_todo(path: Path, list_id: int, task_id: int, version: int) -> str:
    """Return applied, unchanged, not_found, or conflict after an atomic check/update."""
    with connection(path) as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute(
            "SELECT status, version FROM todos WHERE id = ? AND list_id = ? "
            "AND deleted_at IS NULL",
            (task_id, list_id),
        ).fetchone()
        if row is None:
            return "not_found"
        if row["version"] != version:
            return "conflict"
        if row["status"] == "done":
            return "unchanged"
        changed = db.execute(
            "UPDATE todos SET status = 'done', version = version + 1 "
            "WHERE id = ? AND list_id = ? AND version = ? "
            "AND status = 'open' AND deleted_at IS NULL",
            (task_id, list_id, version),
        ).rowcount
        return "applied" if changed == 1 else "conflict"


def reopen_todo(path: Path, list_id: int, task_id: int, version: int) -> str:
    """Return a completed non-trashed task to open while preserving id, list, deadline, and description."""
    with connection(path) as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute(
            "SELECT status, version FROM todos WHERE id = ? AND list_id = ? "
            "AND deleted_at IS NULL",
            (task_id, list_id),
        ).fetchone()
        if row is None:
            return "not_found"
        if row["version"] != version:
            return "conflict"
        if row["status"] == "open":
            return "unchanged"
        changed = db.execute(
            "UPDATE todos SET status = 'open', version = version + 1 "
            "WHERE id = ? AND list_id = ? AND version = ? "
            "AND status = 'done' AND deleted_at IS NULL",
            (task_id, list_id, version),
        ).rowcount
        return "applied" if changed == 1 else "conflict"


def soft_delete_todo(path: Path, list_id: int, task_id: int, version: int) -> str:
    """A stale or missing preview target is a conflict, never a different task."""
    deleted_at = datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
    with connection(path) as db:
        changed = db.execute(
            "UPDATE todos SET deleted_at = ?, version = version + 1 "
            "WHERE id = ? AND list_id = ? AND version = ? AND deleted_at IS NULL",
            (deleted_at, task_id, list_id, version),
        ).rowcount
        return "applied" if changed == 1 else "conflict"


def trash_todo(path: Path, list_id: int, task_id: int, version: int) -> str:
    """Move one task to recoverable Trash atomically with version and list binding."""
    deleted_at = datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
    with connection(path) as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute(
            "SELECT deleted_at, version FROM todos WHERE id = ? AND list_id = ?",
            (task_id, list_id),
        ).fetchone()
        if row is None:
            return "not_found"
        if row["version"] != version:
            return "conflict"
        if row["deleted_at"] is not None:
            return "unchanged"
        changed = db.execute(
            "UPDATE todos SET deleted_at = ?, version = version + 1 "
            "WHERE id = ? AND list_id = ? AND version = ? AND deleted_at IS NULL",
            (deleted_at, task_id, list_id, version),
        ).rowcount
        return "applied" if changed == 1 else "conflict"


def restore_todo(path: Path, list_id: int, task_id: int, version: int) -> str:
    """Restore a trashed task by clearing deleted_at, preserving id, list, status, deadline, and description."""
    with connection(path) as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute(
            "SELECT deleted_at, version FROM todos WHERE id = ? AND list_id = ?",
            (task_id, list_id),
        ).fetchone()
        if row is None:
            return "not_found"
        if row["version"] != version:
            return "conflict"
        if row["deleted_at"] is None:
            return "unchanged"
        changed = db.execute(
            "UPDATE todos SET deleted_at = NULL, version = version + 1 "
            "WHERE id = ? AND list_id = ? AND version = ? AND deleted_at IS NOT NULL",
            (task_id, list_id, version),
        ).rowcount
        return "applied" if changed == 1 else "conflict"


def list_exists(path: Path, list_id: int) -> bool:
    with connection(path) as db:
        return db.execute("SELECT 1 FROM lists WHERE id = ?", (list_id,)).fetchone() is not None


def command_candidates(path: Path, list_id: int) -> list[dict] | None:
    with connection(path) as db:
        db.execute("BEGIN")
        if not db.execute("SELECT 1 FROM lists WHERE id = ?", (list_id,)).fetchone():
            return None
        return [dict(row) for row in db.execute(
            "SELECT id, title, version, status FROM todos WHERE list_id = ? "
            "AND deleted_at IS NULL ORDER BY id", (list_id,)
        )]
