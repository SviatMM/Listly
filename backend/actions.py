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

    def _make_preview(self, action: str, list_id: int, task_id: int, version: int, title: str) -> dict:
        token = secrets.token_urlsafe(32)
        with self.preview_lock:
            self.pending_preview = {
                "action": action,
                "token": token,
                "list_id": list_id,
                "id": task_id,
                "version": version,
                "expires_at": monotonic() + 120,
            }
        return {
            "kind": "preview",
            "action": action,
            "token": token,
            "list_id": list_id,
            "id": task_id,
            "title": title,
        }

    def execute(
        self,
        body: CreateRequest | SelectionRequest,
        *,
        require_confirmation: bool = False,
        allow_direct_delete: bool = False,
    ):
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
        if task.action in ("reopen_todo", "restore_todo", "trash_todo"):
            fn = (
                store.reopen_todo
                if task.action == "reopen_todo"
                else store.restore_todo
                if task.action == "restore_todo"
                else store.trash_todo
            )
            outcome = fn(self.path, body.list_id, task.id, body.version)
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

        if task.action == "complete_todo":
            if require_confirmation:
                target = store.get_active_todo(self.path, body.list_id, task.id)
                if target is None:
                    raise ActionError(404, "not_found", "The selected task does not exist.")
                if target["version"] != body.version:
                    raise ActionError(409, "conflict", "The task changed. Refresh and try again.")
                if target["status"] == "done":
                    return {"kind": "unchanged", "id": task.id}
                return self._make_preview("complete_todo", body.list_id, task.id, body.version, target["title"])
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
        if allow_direct_delete:
            outcome = store.soft_delete_todo(self.path, body.list_id, task.id, body.version)
            if outcome != "applied":
                raise ActionError(409, "conflict", "The task changed. Refresh and try again.")
            return {
                "kind": "applied", "action": "delete_todo",
                "list_id": body.list_id, "id": task.id,
            }
        return self._make_preview("delete_todo", body.list_id, task.id, body.version, target["title"])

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
        action = current["action"]
        if action == "complete_todo":
            outcome = store.complete_todo(
                self.path, current["list_id"], current["id"], current["version"]
            )
        elif action == "delete_todo":
            outcome = store.soft_delete_todo(
                self.path, current["list_id"], current["id"], current["version"]
            )
        else:
            raise ActionError(409, "conflict", "This confirmation is no longer valid.")
        if outcome != "applied":
            raise ActionError(409, "conflict", "The task changed. Refresh and try again.")
        return {
            "kind": "applied", "action": action,
            "list_id": current["list_id"], "id": current["id"],
        }
