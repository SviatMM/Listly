import secrets
from pathlib import Path
from threading import Lock
from time import monotonic

from . import store
from .schemas import ConfirmationRequest, CreateRequest, SelectionRequest


class ActionError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status = status
        self.code = code


class Actions:
    def __init__(self, path: Path):
        self.path = path
        self.pending_preview: dict | None = None
        self.preview_lock = Lock()

    def execute(self, body: CreateRequest | SelectionRequest):
        if isinstance(body, CreateRequest):
            task = body.proposal
            task_id = store.create_todo(
                self.path, body.list_id, task.title, task.description, task.due_date, task.due_time
            )
            if task_id is None:
                raise ActionError(404, "not_found", "The selected list does not exist.")
            return {
                "kind": "applied", "action": task.action,
                "list_id": body.list_id, "id": task_id,
            }

        task = body.proposal
        if task.action == "complete_todo":
            outcome = store.complete_todo(self.path, body.list_id, task.id, body.version)
            if outcome == "not_found":
                raise ActionError(404, "not_found", "The selected task does not exist.")
            if outcome == "conflict":
                raise ActionError(409, "conflict", "The task changed. Refresh and try again.")
            if outcome == "unchanged":
                return {"kind": "unchanged", "id": task.id}
            return {
                "kind": "applied", "action": task.action,
                "list_id": body.list_id, "id": task.id,
            }

        target = store.get_active_todo(self.path, body.list_id, task.id)
        if target is None:
            raise ActionError(404, "not_found", "The selected task does not exist.")
        if target["version"] != body.version:
            raise ActionError(409, "conflict", "The task changed. Refresh and try again.")
        token = secrets.token_urlsafe(32)
        with self.preview_lock:
            self.pending_preview = {
                "token": token, "list_id": body.list_id, "id": task.id,
                "version": body.version,
                "expires_at": monotonic() + 120,
            }
        return {
            "kind": "preview", "token": token, "list_id": body.list_id,
            "id": task.id, "title": target["title"],
        }

    def confirm(self, body: ConfirmationRequest):
        with self.preview_lock:
            current = self.pending_preview
            if (
                current is None
                or not body.token.isascii()
                or not secrets.compare_digest(current["token"], body.token)
            ):
                raise ActionError(409, "conflict", "This confirmation is no longer valid.")
            # Consume before acting, including cancellation and stale targets.
            self.pending_preview = None
        if current["expires_at"] <= monotonic():
            raise ActionError(409, "conflict", "This confirmation has expired.")
        if not body.accept:
            return {"kind": "cancelled"}
        outcome = store.soft_delete_todo(
            self.path, current["list_id"], current["id"], current["version"]
        )
        if outcome != "applied":
            raise ActionError(409, "conflict", "The task changed. Refresh and try again.")
        return {
            "kind": "applied", "action": "delete_todo",
            "list_id": current["list_id"], "id": current["id"],
        }
