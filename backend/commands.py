"""Deterministic text demo. Only the server can turn a proposal into a request."""
import re

from pydantic import TypeAdapter, ValidationError

from . import store
from .actions import ActionError, Actions
from .schemas import (
    CommandRequest, CreateProposal, CreateRequest, CreateTodo, SelectionRequest, TaskSelection,
)

PROPOSAL = TypeAdapter(CreateProposal | TaskSelection)
VERBS = {
    "додай": "create_todo", "створи": "create_todo", "add": "create_todo", "create": "create_todo",
    "заверши": "complete_todo", "виконай": "complete_todo", "complete": "complete_todo",
    "видали": "delete_todo", "delete": "delete_todo",
}
EXPLICIT_ID = re.compile(r"[#№]([1-9][0-9]{0,18})")
SCHEDULE = re.compile(r"\b(today|tomorrow|сьогодні|завтра|післязавтра)\b|\d+:\d+|\d{4}-\d\d-\d\d", re.I)


def normalize(text: str) -> str:
    return " ".join(text.split()).casefold()


def propose(text: str, candidates: list[dict]) -> dict:
    """Mock a fallible provider. A partial match may guess the wrong task."""
    verb, title = text.split(maxsplit=1)
    action = VERBS[verb.casefold()]
    if action == "create_todo":
        return {"action": action, "title": title}
    explicit = EXPLICIT_ID.fullmatch(title)
    if explicit:
        return {"action": action, "id": int(explicit[1])}
    matches = [c for c in candidates if normalize(title) in normalize(c["title"])]
    if not matches:
        return {"kind": "clarify"}
    best = min(matches, key=lambda c: len(normalize(c["title"])))
    return {"action": action, "id": best["id"]}


def handle_command(body: CommandRequest, actions: Actions) -> dict:
    rows = store.command_candidates(actions.path, body.list_id)
    if rows is None:
        raise ActionError(404, "not_found", "The selected list does not exist.")

    verb, _, target = " ".join(body.text.split()).partition(" ")
    intent = VERBS.get(verb.casefold())
    clarify = {"kind": "clarify", "candidates": []}
    if not intent or not target or "\n" in body.text or ";" in body.text:
        return clarify
    if any(word.casefold().strip(",") in VERBS for word in target.split()):
        return clarify
    if intent == "create_todo" and SCHEDULE.search(target):
        return clarify

    # Hold versions locally. The provider sees neither versions nor the database.
    # Prefer open tasks on equal-title ties without exposing status to the mock.
    ranked = sorted(rows, key=lambda r: r["status"] == "done") if intent == "complete_todo" else rows
    raw = propose(f"{verb} {target}", [{"id": r["id"], "title": r["title"]} for r in ranked])
    if raw == {"kind": "clarify"}:
        return clarify
    try:
        proposal = PROPOSAL.validate_python(raw, strict=True)
    except ValidationError:
        raise ActionError(502, "invalid_provider_response", "Invalid command proposal.") from None

    if proposal.action != intent:
        return clarify
    if isinstance(proposal, CreateProposal):
        if normalize(proposal.title) != normalize(target):
            return clarify
        return actions.execute(CreateRequest(
            list_id=body.list_id, proposal=CreateTodo(action="create_todo", title=target)
        ))

    selected = next((row for row in rows if row["id"] == proposal.id), None)
    if selected is None:
        raise ActionError(404, "not_found", "No such task in this list.")

    current = store.command_candidates(actions.path, body.list_id)
    if current != rows:
        raise ActionError(409, "conflict", "The list changed. Check the tasks and try again.")

    explicit = EXPLICIT_ID.fullmatch(target)
    if explicit:
        matches = [r for r in rows if r["id"] == int(explicit[1])]
        exact = matches
    else:
        query = normalize(target)
        matches = [r for r in rows if query in normalize(r["title"])]
        exact = [r for r in matches if query == normalize(r["title"])]
        if intent == "complete_todo":
            matches = [r for r in matches if r["status"] == "open"]
            open_exact = [r for r in exact if r["status"] == "open"]
            # Only a verified exact repeat may reach the executor as unchanged.
            exact = open_exact or ([selected] if selected in exact else [])
    if len(exact) != 1 or exact[0]["id"] != proposal.id:
        candidates = [{k: row[k] for k in ("id", "title", "version")} for row in matches]
        return {"kind": "clarify", "action": intent, "candidates": candidates}

    return actions.execute(SelectionRequest(
        list_id=body.list_id, version=selected["version"], proposal=proposal
    ))
