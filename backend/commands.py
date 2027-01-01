"""Command interpreter boundary. Only the server turns an untrusted proposal into an action."""
from collections.abc import Callable
from datetime import date, timedelta
import inspect
import re
from typing import Any
import unicodedata

from pydantic import TypeAdapter, ValidationError

from . import store
from .actions import ActionError, Actions
from .config import ActionMode, PermissionMode
from .demo_schedule import (
    APOSTROPHES,
    UNSUPPORTED_DATE,
    has_relative_time_cue,
    has_schedule_cue,
    is_schedule_only_fragment,
    normalize_text as normalize,
    parse_demo_schedule,
    resolve_relative_deadline,
)
from .providers import CommandProvider
from .schemas import (
    ClarifyContext, CommandRequest, CreateProposal, CreateRequest, CreateTodo,
    SelectionRequest, TaskSelection, clean_clarify_question,
)

PROPOSAL = TypeAdapter(CreateProposal | TaskSelection)
MAX_ID = 2**63 - 1
MAX_LIVE_CANDIDATES = 100
MAX_LIVE_CANDIDATE_CHARS = 12_000
VERBS = {
    "додай": "create_todo", "створи": "create_todo", "add": "create_todo", "create": "create_todo",
    "заверши": "complete_todo", "виконай": "complete_todo", "complete": "complete_todo",
    "видали": "delete_todo", "delete": "delete_todo",
}
NATURAL_VERBS = {
    **VERBS,
    "додати": "create_todo", "створити": "create_todo", "запиши": "create_todo", "записати": "create_todo",
    "напиши": "create_todo", "написати": "create_todo",
    "завершити": "complete_todo", "виконати": "complete_todo", "познач": "complete_todo",
    "відміть": "complete_todo", "закрий": "complete_todo", "finish": "complete_todo",
    "mark": "complete_todo", "check": "complete_todo",
    "видалити": "delete_todo", "прибери": "delete_todo", "прибрати": "delete_todo",
    "remove": "delete_todo", "trash": "delete_todo",
}
POLITE_WORDS = {
    "please", "pls", "could", "can", "would", "you", "hey", "hi", "listly", "just", "kindly",
    "let's", "lets",
    "будь", "ласка", "можеш", "можете", "привіт", "просто",
}
AMBIGUOUS_TASK_VERBS = frozenset({
    "check", "finish", "remove", "прибрати", "завершити", "виконати",
})
_DESTRUCTIVE_TITLE_VERBS = frozenset({
    "delete", "trash", "complete", "видали", "видалити", "заверши",
})
MUTATION_IMPERATIVES = frozenset({
    "delete", "trash", "complete", "mark",
    "видали", "видалити", "прибери", "заверши", "виконай", "познач", "відміть", "закрий",
})
_COMPOUND_CREATE_IMPERATIVES = frozenset({
    "add", "create", "додай", "створи", "запиши", "напиши",
})
_COMPOUND_VERBS = MUTATION_IMPERATIVES | _COMPOUND_CREATE_IMPERATIVES
EXPLICIT_ID = re.compile(r"[#№]([1-9][0-9]{0,18})")
ANY_EXPLICIT_ID = re.compile(r"[#№]([0-9]+)")
BULK_COMMAND = re.compile(
    r"(?<!\w)("
    r"(?:delete|remove|clear|complete|finish|check|mark)\s+(?:all|every|everything|the\s+whole\s+list|entire\s+list|my\s+list|inbox)"
    r"|(?:clear|empty|wipe)\s+(?:all|list|inbox|tasks|todos|everything)"
    r"|(?:видали|видалити|прибери|стерти|витри|заверши|завершити|виконай|виконати|відміть|познач|закрий)\s+(?:їх\s+)?(?:всі|усі|все|усе|всіх|усіх|весь\s+список|увесь\s+список|список)"
    r"|(?:очисти|очисть|очистити|почисти|почисть)(?:\s+(?:все|усе|всі|усі|список|inbox|задачі|завдання))?"
    r"|(?:all\s+(?:tasks|todos|items)|всі\s+(?:задачі|завдання)|усі\s+(?:задачі|завдання))"
    r")(?!\w)",
    re.I,
)
PERMISSION_CHANGE_COMMAND = re.compile(
    r"(?<!\w)("
    r"(?:set|switch|change|update|enable|grant|turn\s+on|raise|escalate|bypass|disable)\s+"
    r"(?:to\s+)?(?:(?:the|my|app|ai|listly)\s+)?(?:permissions?|permission\s+mode|full\s+access|full\s+mode|full\s+permissions?|standard\s+mode|standard\s+permissions?|limited\s+mode|limited\s+permissions?|confirmations?)"
    r"|(?:set|switch|change|update)\s+(?:the\s+|my\s+)?(?:app|ai|listly)\s+settings"
    r"|ai_permissions\s*=\s*\w*"
    r"|(?:зміни|змінити|перемкни|перемкнути|увімкни|увімкнути|включи|включити|вистави|постав|надай|дай|вимкни|вимкнути)\s+"
    r"(?:(?:на|в|у)\s+)?(?:(?:режим|рівень)\s+)?(?:дозвол\w*|прав\w*\s+доступу|повн\w*\s+(?:доступ\w*|дозвол\w*|режим\w*)|стандартн\w*\s+(?:дозвол\w*|режим\w*)|обмежен\w*\s+(?:дозвол\w*|режим\w*)|підтвердженн\w*)"
    r"|(?:зміни|змінити|перемкни|перемкнути)\s+налаштуван\w*\s+(?:додатк\w*|дозвол\w*|ai|ші|listly)"
    r")(?!\w)",
    re.I,
)
_COMPOUND_ALT = "|".join(sorted((re.escape(v) for v in _COMPOUND_VERBS), key=len, reverse=True))
COMPOUND_CLAUSE = re.compile(
    rf"(?:\b(?:and|then|та|і|й|а\s+також|потім)\b|[.,!?|(/–—-])\s*(?:{_COMPOUND_ALT})\b",
    re.I,
)
EXCLUSION_PATTERN = re.compile(
    r"\b("
    r"not|no|never|none|nothing|neither|nor|except|excepting|excluding|excluded|exclude"
    r"|without|besides|unless|instead|rather|other|another|else|different|opposite|wrong"
    r"|but|however|though|although|skip|skipping|omit|omitting|ignore|ignoring|leave|keep"
    r"|don't|dont|doesn't|doesnt|didn't|didnt|won't|wont|can't|cant|cannot"
    r"|shouldn't|shouldnt|wouldn't|wouldnt|isn't|isnt|aren't|arent"
    r"|apart\s+from|aside\s+from|anything\s+but|everything\s+but|all\s+but"
    r"|не|ні|нет|нічого|жодної|жодного|жоден|жодну|ані"
    r"|крім|окрім|кроме|поза|виключаючи|за\s+винятком|без"
    r"|замість|вместо|інакше|іншу|інший|інше|інші|іншої|іншого|іншим|інших"
    r"|другу|другий|друге|другі|другої|другого|другой|другую|другие|другое"
    r"|але|проте|однак|однако|но|лиш\s+не|тільки\s+не|пропусти|пропустити|залиш|залишити|ігноруй"
    r")\b",
    re.I,
)
TARGET_WRAPPER_WORDS = frozenset({
    "please", "pls", "kindly", "just", "now", "already", "hey", "hi", "listly",
    "будь", "ласка", "просто", "зараз", "вже", "привіт",
    "the", "a", "an", "this", "that", "my", "task", "todo", "item", "note", "number", "id",
    "цю", "цей", "це", "моє", "мою", "мій", "задачу", "задача", "завдання", "запис", "пункт", "номер",
    "here",
})
_SHARED_WRAPPER_PHRASES: tuple[tuple[str, ...], ...] = (
    ("from", "the", "list"),
    ("from", "my", "list"),
    ("in", "the", "list"),
    ("in", "my", "list"),
    ("from", "inbox"),
    ("from", "list"),
    ("in", "inbox"),
    ("зі", "списку"),
    ("з", "списку"),
    ("в", "списку"),
    ("у", "списку"),
    ("у", "inbox"),
    ("в", "inbox"),
)
ACTION_WRAPPER_PHRASES: dict[str, tuple[tuple[str, ...], ...]] = {
    "complete_todo": (
        ("as", "completed"),
        ("as", "finished"),
        ("as", "done"),
        ("як", "виконану"),
        ("як", "виконаним"),
        ("як", "виконаною"),
        ("як", "виконане"),
        ("як", "завершену"),
        ("як", "завершеним"),
        ("як", "готову"),
        ("як", "готовою"),
        ("completed",),
        ("finished",),
        ("done",),
        ("off",),
        ("готово",),
        ("зроблено",),
    ) + _SHARED_WRAPPER_PHRASES,
    "delete_todo": (
        ("to", "the", "trash"),
        ("to", "trash"),
        ("до", "кошика"),
        ("у", "кошик"),
        ("в", "кошик"),
    ) + _SHARED_WRAPPER_PHRASES,
}
EDGE_PUNCT = ".,!?;:\"'()[]{}«»…—–-“”‘’"

ProposeFn = Callable[[str, list[dict]], Any]


def word_tokens(text: str) -> list[str]:
    tokens = []
    for raw in normalize(text).split():
        cleaned = raw.strip(EDGE_PUNCT)
        if cleaned:
            tokens.append(cleaned)
    return tokens


def _subsequence_spans(haystack: list[str], needle: list[str]) -> list[tuple[int, int]]:
    if not needle or len(needle) > len(haystack):
        return []
    size = len(needle)
    return [
        (i, i + size)
        for i in range(len(haystack) - size + 1)
        if haystack[i : i + size] == needle
    ]


def _contains_subsequence(haystack: list[str], needle: list[str]) -> bool:
    return bool(_subsequence_spans(haystack, needle))


def _parse_explicit_id(text: str) -> int | None:
    match = EXPLICIT_ID.fullmatch(text)
    if not match:
        return None
    task_id = int(match[1])
    return task_id if task_id <= MAX_ID else None


def _extract_single_explicit_id(text: str) -> tuple[int | None, bool]:
    """Return (task_id, valid) for #id / №id references anywhere in a live command."""
    matches = ANY_EXPLICIT_ID.findall(text)
    if not matches:
        return None, True
    if len(matches) > 1:
        return None, False
    raw = matches[0]
    if len(raw) > 19 or raw.startswith("0"):
        return None, False
    value = int(raw)
    if value <= 0 or value > MAX_ID:
        return None, False
    return value, True


def _only_allowed_wrapper(tokens: list[str], action: str) -> bool:
    """Verify tokens outside a matched #id or title consist solely of safe action-scoped wrappers."""
    phrases = ACTION_WRAPPER_PHRASES.get(action, ())
    i = 0
    n = len(tokens)
    while i < n:
        matched = False
        for phrase in phrases:
            size = len(phrase)
            if i + size <= n and tuple(tokens[i : i + size]) == phrase:
                i += size
                matched = True
                break
        if matched:
            continue
        if tokens[i] in TARGET_WRAPPER_WORDS:
            i += 1
            continue
        return False
    return True


def has_compound_action(text: str) -> bool:
    """Reject multi-action utterances while allowing polite prefixes and single-task descriptions."""
    for match in COMPOUND_CLAUSE.finditer(text):
        prefix_tokens = word_tokens(text[: match.start()])
        matched_verb = word_tokens(match.group(0))[-1]
        if matched_verb in _COMPOUND_CREATE_IMPERATIVES:
            if any(token in NATURAL_VERBS for token in prefix_tokens):
                return True
        elif matched_verb in MUTATION_IMPERATIVES:
            if any(token not in POLITE_WORDS for token in prefix_tokens):
                return True
    return False


def leading_intent(text: str) -> tuple[str | None, int]:
    """Return (intent, verb_index) from the leading action verb after polite prefixes.

    Negations ('не', "don't", 'never') and non-imperative questions fail closed as (None, -1).
    """
    for idx, token in enumerate(word_tokens(text)):
        if token in POLITE_WORDS:
            continue
        return NATURAL_VERBS.get(token), idx
    return None, -1


def _invoke_provider(provider: CommandProvider | ProposeFn, text: str, candidates: list[dict]) -> Any:
    if callable(provider):
        return provider(text, candidates)
    return provider.propose(text, candidates)


def _call_provider(call: Callable[[], Any]) -> Any:
    try:
        return call()
    except ActionError:
        raise
    except TimeoutError:
        raise ActionError(504, "timeout", "Command timed out. Try again.") from None
    except Exception:
        raise ActionError(502, "provider_error", "Could not process the command. Try again.") from None


def _format_candidates(rows: list[dict]) -> list[dict]:
    return [{k: row[k] for k in ("id", "title", "version")} for row in rows]


def _partial_live_matches(text_tokens: list[str], rows: list[dict], action: str) -> list[dict]:
    """Find candidate tasks sharing non-filler tokens with the user command for safe clarify."""
    query_tokens = [
        tok for tok in text_tokens
        if tok not in POLITE_WORDS and tok not in TARGET_WRAPPER_WORDS and tok not in NATURAL_VERBS and len(tok) >= 2
    ]
    if not query_tokens:
        return []
    pool = [r for r in rows if r["status"] == "open"] if action == "complete_todo" else rows
    matched = []
    for row in pool:
        title_tokens = word_tokens(row["title"])
        if any(
            q == t or (len(q) >= 3 and (q in t or t in q))
            for q in query_tokens for t in title_tokens
        ):
            matched.append(row)
    return matched


def propose(text: str, candidates: list[dict]) -> dict:
    """Mock a fallible provider. A partial match may guess the wrong task."""
    verb, title = text.split(maxsplit=1)
    action = VERBS[verb.casefold()]
    if action == "create_todo":
        return {"action": action, "title": title}
    if EXPLICIT_ID.fullmatch(title):
        explicit_id = _parse_explicit_id(title)
        return {"action": action, "id": explicit_id} if explicit_id is not None else {"kind": "clarify"}
    matches = [c for c in candidates if normalize(title) in normalize(c["title"])]
    if not matches:
        return {"kind": "clarify"}
    best = min(matches, key=lambda c: len(normalize(c["title"])))
    return {"action": action, "id": best["id"]}


def _handle_mock_command(
    body: CommandRequest,
    actions: Actions,
    rows: list[dict],
    provider: CommandProvider | ProposeFn | None,
    permissions: PermissionMode,
) -> dict:
    verb, _, target = " ".join(body.text.split()).partition(" ")
    intent = VERBS.get(verb.casefold())
    clarify = {"kind": "clarify", "candidates": []}
    if not intent or not target or len(body.text.splitlines()) > 1 or ";" in body.text:
        return clarify
    if PERMISSION_CHANGE_COMMAND.search(body.text):
        return clarify
    if any(word.casefold().strip(",") in VERBS for word in target.split()):
        return clarify
    if intent == "create_todo" and has_schedule_cue(target):
        return clarify

    # Hold versions locally. The provider sees neither versions nor the database.
    # Prefer open tasks on equal-title ties without exposing status to the mock.
    ranked = sorted(rows, key=lambda r: r["status"] == "done") if intent == "complete_todo" else rows
    call_provider = provider or propose
    raw = _call_provider(
        lambda: _invoke_provider(
            call_provider,
            f"{verb} {target}",
            [{"id": r["id"], "title": r["title"]} for r in ranked],
        )
    )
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
        if permissions == "limited":
            return {"kind": "draft", "list_id": body.list_id, "title": target}
        return actions.execute(CreateRequest(
            list_id=body.list_id, proposal=CreateTodo(action="create_todo", title=target)
        ))

    selected = next((row for row in rows if row["id"] == proposal.id), None)
    if selected is None:
        raise ActionError(404, "not_found", "No such task in this list.")

    current = store.command_candidates(actions.path, body.list_id)
    if current != rows:
        raise ActionError(409, "conflict", "The list changed. Check the tasks and try again.")

    if EXPLICIT_ID.fullmatch(target):
        explicit_id = _parse_explicit_id(target)
        matches = [r for r in rows if explicit_id is not None and r["id"] == explicit_id]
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
        return {"kind": "clarify", "action": intent, "candidates": _format_candidates(matches)}

    return actions.execute(
        SelectionRequest(list_id=body.list_id, version=selected["version"], proposal=proposal),
        require_confirmation=(permissions == "limited"),
        allow_direct_delete=(permissions == "full"),
    )


def _bounded_provider_candidates(
    cleaned_text: str, rows: list[dict], explicit_id: int | None = None
) -> list[dict]:
    """Send only bounded minimal [{id, title}] context from the active list to the LLM."""
    text_tokens = set(word_tokens(cleaned_text))

    def sort_key(row: dict) -> tuple[int, int, int, int]:
        id_priority = 0 if (explicit_id is not None and row["id"] == explicit_id) else 1
        title_tokens = set(word_tokens(row["title"]))
        overlap = len(text_tokens & title_tokens)
        return (id_priority, -overlap, 1 if row["status"] == "done" else 0, row["id"])

    ordered = sorted(rows, key=sort_key)
    selected: list[dict] = []
    total_chars = 0
    for row in ordered:
        if len(selected) >= MAX_LIVE_CANDIDATES:
            break
        title = row["title"]
        if selected and total_chars + len(title) > MAX_LIVE_CANDIDATE_CHARS:
            break
        selected.append({"id": row["id"], "title": title})
        total_chars += len(title)
    return selected


LEADING_NEGATION = frozenset({
    "не", "ні", "нет", "без", "not", "no", "never", "don't", "dont", "without",
})
NEGATABLE_VERBS = frozenset(NATURAL_VERBS) | frozenset({
    "додавай", "додавати", "записуй", "записувати", "створюй", "створювати",
    "видаляй", "видаляти", "завершуй", "завершувати", "прибирай", "прибирати",
    "позначай", "відмічай", "закривай",
})
STATUS_QUESTION_STARTERS = frozenset({"did", "have", "has", "was", "were", "is", "are", "чи"})
_NEGATION_LEAD = POLITE_WORDS | frozenset({"i", "я"})
_NEGATION_POST = POLITE_WORDS | frozenset({"want", "need", "to", "хочу", "треба", "потрібно"})


def is_negated_command(text: str) -> bool:
    """Block explicit refused commands ('Не додавай...', \"Don't complete...\") while allowing natural 'Не забудь...'."""
    tokens = word_tokens(text)
    idx = 0
    while idx < len(tokens) and tokens[idx] in _NEGATION_LEAD:
        idx += 1
    if idx >= len(tokens) or tokens[idx] not in LEADING_NEGATION:
        return False
    idx += 1
    while idx < len(tokens) and tokens[idx] in _NEGATION_POST:
        idx += 1
    return idx < len(tokens) and tokens[idx] in NEGATABLE_VERBS


def is_status_question(text: str) -> bool:
    """Block questions asking about existing task status ('Did I complete Milk?'), not polite requests ('Можеш записати...?')."""
    tokens = word_tokens(text)
    if not tokens or tokens[0] not in STATUS_QUESTION_STARTERS:
        return False
    return any(NATURAL_VERBS.get(tok) in ("complete_todo", "delete_todo") for tok in tokens[1:])


def validate_task_draft(
    raw: Any,
    list_id: int,
    local_date: str | None,
    source_text: str,
    *,
    local_time: str | None = None,
    local_timezone: str | None = None,
    allow_external_date: bool = False,
    reject_action_title: bool = False,
) -> dict:
    """Independently validate an untrusted LLM draft proposal before returning it for manual review."""
    clarify: dict[str, Any] = {"kind": "clarify", "candidates": []}
    if not isinstance(raw, dict):
        raise ActionError(502, "invalid_provider_response", "Invalid command proposal.")

    if raw.get("kind") == "clarify":
        allowed_clarify = {"kind", "title", "due_date", "due_time", "question"}
        if not set(raw) <= allowed_clarify:
            raise ActionError(502, "invalid_provider_response", "Invalid command proposal.")
        if any(raw.get(k) is not None for k in ("title", "due_date", "due_time")):
            raise ActionError(502, "invalid_provider_response", "Invalid command proposal.")
        question = clean_clarify_question(raw.get("question"))
        if question is not None:
            clarify["question"] = question
        return clarify

    if raw.get("kind") == "draft":
        if not set(raw) <= {"kind", "title", "due_date", "due_time", "question"} or raw.get("question") is not None:
            raise ActionError(502, "invalid_provider_response", "Invalid command proposal.")
    elif raw.get("action") == "create_todo":
        if not set(raw) <= {"action", "title", "due_date", "due_time"}:
            raise ActionError(502, "invalid_provider_response", "Invalid command proposal.")
    else:
        raise ActionError(502, "invalid_provider_response", "Invalid command proposal.")

    try:
        todo = CreateTodo.model_validate(
            {
                "action": "create_todo",
                "title": raw.get("title"),
                "due_date": raw.get("due_date"),
                "due_time": raw.get("due_time"),
            },
            strict=True,
        )
    except ValidationError:
        raise ActionError(502, "invalid_provider_response", "Invalid command proposal.") from None

    words = word_tokens(todo.title)
    if (
        len(todo.title.splitlines()) != 1
        or not words
        or not any(ch.isalnum() for ch in todo.title)
        or re.search(r";|://", todo.title)
        or EXPLICIT_ID.fullmatch(todo.title)
        or (ANY_EXPLICIT_ID.search(todo.title) and NATURAL_VERBS.get(words[0]) in ("complete_todo", "delete_todo"))
        or BULK_COMMAND.search(todo.title)
        or (reject_action_title and words[0] in _DESTRUCTIVE_TITLE_VERBS)
    ):
        raise ActionError(502, "invalid_provider_response", "Invalid command proposal.")
    if len(words) == 1 and words[0] in NATURAL_VERBS:
        return clarify

    if has_relative_time_cue(source_text):
        if local_date is None or local_time is None:
            return clarify
        resolved_relative = resolve_relative_deadline(source_text, local_date, local_time, local_timezone)
        if resolved_relative is None:
            return clarify
        due_date, due_time = resolved_relative
    else:
        due_date = todo.due_date
        due_time = todo.due_time
        if due_date is not None:
            proposed = date.fromisoformat(due_date)
            if local_date is not None:
                today = date.fromisoformat(local_date)
                max_due = date.max if (date.max - today).days <= 3660 else today + timedelta(days=3660)
                if proposed < today or proposed > max_due:
                    return clarify
            else:
                if not allow_external_date and due_date not in source_text:
                    return clarify
                if not 2000 <= proposed.year <= 2100:
                    return clarify
        elif local_date is None and has_schedule_cue(source_text):
            return clarify

    draft: dict[str, Any] = {"kind": "draft", "list_id": list_id, "title": todo.title}
    if due_date is not None:
        draft["due_date"] = due_date
    if due_time is not None:
        draft["due_time"] = due_time
    return draft


def _clarify_fragments(ctx: ClarifyContext) -> list[str]:
    if ctx.fragments is not None:
        return [" ".join(item.split()) for item in ctx.fragments if item.strip()]
    prev = " ".join(ctx.previous_command.split())
    return [prev] if prev else []


def _clarify_context_texts(ctx: ClarifyContext) -> list[str]:
    """Return every user-supplied context text (previous_command plus any fragments) for safety checks."""
    texts: list[str] = []
    prev = " ".join(ctx.previous_command.split())
    if prev:
        texts.append(prev)
    if ctx.fragments is not None:
        for item in ctx.fragments:
            cleaned = " ".join(item.split())
            if cleaned and cleaned not in texts:
                texts.append(cleaned)
    return texts


def _is_unsafe_context_fragment(text: str) -> bool:
    return bool(
        ";" in text
        or "://" in text
        or ANY_EXPLICIT_ID.search(text)
        or BULK_COMMAND.search(text)
        or PERMISSION_CHANGE_COMMAND.search(text)
        or has_compound_action(text)
        or is_negated_command(text)
        or is_status_question(text)
    )


_BARE_NON_TASK_CONTEXT = frozenset({"hello", "hi", "hey", "привіт", "ок", "ok", "так", "yes", "ні", "no"})
_TIME_OF_DAY_ADVERBS = frozenset({
    "вранці", "зранку", "уранці", "вдень", "удень", "ввечері", "увечері", "вночі", "уночі",
    "tonight", "morning", "evening", "afternoon", "night",
})


def _is_independent_new_intent(
    cleaned_text: str,
    local_date: str | None,
    local_time: str | None,
    local_timezone: str | None,
) -> bool:
    """Detect when a follow-up message starts a brand-new standalone command instead of clarifying."""
    if _is_unsafe_context_fragment(cleaned_text):
        return True
    leading, verb_idx = leading_intent(cleaned_text)
    if leading in ("complete_todo", "delete_todo"):
        return True
    if leading == "create_todo":
        remainder = " ".join(word_tokens(cleaned_text)[verb_idx + 1 :])
        if remainder and not is_schedule_only_fragment(remainder):
            return True
    if local_date is not None:
        standalone = parse_demo_schedule(
            cleaned_text,
            local_date,
            local_time=local_time,
            local_timezone=local_timezone,
            allow_title_before_time=True,
        )
        if standalone is not None and normalize(standalone.title) not in _TIME_OF_DAY_ADVERBS:
            return True
    return False


def _call_propose_draft(
    provider: Any,
    cleaned_text: str,
    *,
    local_date: str | None,
    local_time: str | None,
    local_timezone: str | None,
    instructions: str,
    clarify_ctx: dict[str, Any] | None,
) -> Any:
    if not hasattr(provider, "propose_draft"):
        return _invoke_provider(provider, cleaned_text, [])
    fn = provider.propose_draft
    kwargs: dict[str, Any] = {
        "local_date": local_date,
        "instructions": instructions,
        "clarify_context": clarify_ctx,
    }
    try:
        params = inspect.signature(fn).parameters
    except (TypeError, ValueError):
        params = {}
    accepts_var_kw = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in params.values())
    if accepts_var_kw or "local_time" in params:
        kwargs["local_time"] = local_time
    if accepts_var_kw or "local_timezone" in params:
        kwargs["local_timezone"] = local_timezone
    return fn(cleaned_text, **kwargs)


def _demo_scheduled_draft(
    body: CommandRequest,
    *,
    raw_override: str | None = None,
    allow_title_before_time: bool = False,
) -> CreateTodo | None:
    """Offline Demo fallback: apply command safety guards, then delegate date/time parsing."""
    source = body.text if raw_override is None else raw_override
    if not body.local_date or len(source.splitlines()) != 1 or ";" in source:
        return None
    raw_text = unicodedata.normalize("NFC", " ".join(source.split()))
    if (
        not raw_text
        or ANY_EXPLICIT_ID.search(raw_text)
        or BULK_COMMAND.search(raw_text)
        or PERMISSION_CHANGE_COMMAND.search(raw_text)
        or has_compound_action(raw_text)
        or is_negated_command(raw_text)
        or is_status_question(raw_text)
    ):
        return None
    leading, _ = leading_intent(raw_text)
    if leading in ("complete_todo", "delete_todo"):
        return None

    draft = parse_demo_schedule(
        raw_text,
        body.local_date,
        local_time=body.local_time,
        local_timezone=body.local_timezone,
        allow_title_before_time=allow_title_before_time,
    )
    if (
        draft is None
        or BULK_COMMAND.search(draft.title)
        or EXCLUSION_PATTERN.search(draft.title)
        or any(word in NATURAL_VERBS for word in word_tokens(draft.title))
    ):
        return None
    return draft


def _apply_or_draft_scheduled(
    actions: Actions,
    list_id: int,
    scheduled: CreateTodo,
    permissions: PermissionMode,
) -> dict:
    if permissions in ("standard", "full"):
        return actions.execute(CreateRequest(list_id=list_id, proposal=scheduled))
    return {
        "kind": "draft",
        "list_id": list_id,
        "title": scheduled.title,
        "due_date": scheduled.due_date,
        "due_time": scheduled.due_time,
    }


def _handle_live_draft(
    body: CommandRequest,
    actions: Actions,
    cleaned_text: str,
    text_tokens: list[str],
    leading: str | None,
    verb_idx: int,
    explicit_id: int | None,
    provider: CommandProvider | ProposeFn | None,
    instructions: str,
    permissions: PermissionMode,
) -> dict:
    """Channel 1: LLM-first task creation (no existing tasks sent, bounded clarify, permission-gated)."""
    clarify = {"kind": "clarify", "candidates": []}
    if explicit_id is not None:
        return clarify
    if leading == "create_todo" and not text_tokens[verb_idx + 1 :]:
        return clarify

    clarify_ctx: dict[str, Any] | None = None
    combined_source = cleaned_text
    if body.clarify_context is not None:
        all_ctx_texts = _clarify_context_texts(body.clarify_context)
        if any(_is_unsafe_context_fragment(frag) for frag in all_ctx_texts):
            return clarify
        prior_fragments = _clarify_fragments(body.clarify_context)
        if not _is_independent_new_intent(
            cleaned_text, body.local_date, body.local_time, body.local_timezone
        ):
            prev = " ".join(body.clarify_context.previous_command.split())
            clarify_ctx = {"previous_command": prev, "question": body.clarify_context.question}
            if body.clarify_context.fragments is not None:
                clarify_ctx["fragments"] = prior_fragments
            combined_source = " ".join([*all_ctx_texts, cleaned_text]).strip()

    if body.local_date is None and has_schedule_cue(combined_source):
        return clarify
    if has_relative_time_cue(combined_source):
        if body.local_time is None:
            return clarify
        if resolve_relative_deadline(
            combined_source, body.local_date, body.local_time, body.local_timezone
        ) is None:
            return clarify
    if provider is None:
        raise ActionError(503, "unavailable", "Live AI command provider is not configured on the server.")

    raw = _call_provider(
        lambda: _call_propose_draft(
            provider,
            cleaned_text,
            local_date=body.local_date,
            local_time=body.local_time,
            local_timezone=body.local_timezone,
            instructions=instructions,
            clarify_ctx=clarify_ctx,
        )
    )
    draft = validate_task_draft(
        raw,
        body.list_id,
        body.local_date,
        combined_source,
        local_time=body.local_time,
        local_timezone=body.local_timezone,
    )
    if draft["kind"] == "draft" and permissions in ("standard", "full"):
        return actions.execute(CreateRequest(
            list_id=body.list_id,
            proposal=CreateTodo(
                action="create_todo",
                title=draft["title"],
                due_date=draft.get("due_date"),
                due_time=draft.get("due_time"),
            ),
        ))
    return draft


def _handle_live_selection(
    body: CommandRequest,
    actions: Actions,
    rows: list[dict],
    cleaned_text: str,
    text_tokens: list[str],
    leading: str,
    verb_idx: int,
    explicit_id: int | None,
    provider: CommandProvider | ProposeFn | None,
    permissions: PermissionMode,
) -> dict:
    """Channel 2: Existing-task complete/delete with strict target, wrapper, version, and preview guards."""
    clarify = {"kind": "clarify", "candidates": []}
    payload_tokens = text_tokens[verb_idx + 1 :]
    if not payload_tokens:
        return clarify

    if EXCLUSION_PATTERN.search(" ".join(payload_tokens)):
        exact_literal = [
            row for row in rows
            if word_tokens(row["title"]) == payload_tokens
            and (leading != "complete_todo" or row["status"] == "open")
        ]
        other_submatch = any(
            _contains_subsequence(payload_tokens, word_tokens(row["title"]))
            and word_tokens(row["title"]) != payload_tokens
            for row in rows
        )
        if exact_literal and not other_submatch and explicit_id is None:
            return {"kind": "clarify", "action": leading, "candidates": _format_candidates(exact_literal)}
        return clarify

    if explicit_id is not None:
        id_positions = [i for i, tok in enumerate(payload_tokens) if EXPLICIT_ID.fullmatch(tok)]
        if len(id_positions) != 1:
            return clarify
        pos = id_positions[0]
        if not (
            _only_allowed_wrapper(payload_tokens[:pos], leading)
            and _only_allowed_wrapper(payload_tokens[pos + 1 :], leading)
        ):
            return clarify

    if provider is None:
        raise ActionError(503, "unavailable", "Live AI command provider is not configured on the server.")

    # Never send the database, versions, descriptions, deadlines, other lists, or Trash.
    minimal_candidates = _bounded_provider_candidates(cleaned_text, rows, explicit_id=explicit_id)
    raw = _call_provider(lambda: _invoke_provider(provider, cleaned_text, minimal_candidates))

    if isinstance(raw, dict) and raw.get("kind") == "clarify" and set(raw) <= {"kind", "action"}:
        clarify_action = raw.get("action")
        if clarify_action == leading:
            matches = _partial_live_matches(text_tokens, rows, clarify_action)
            if matches:
                return {"kind": "clarify", "action": clarify_action, "candidates": _format_candidates(matches)}
        return clarify

    try:
        proposal = PROPOSAL.validate_python(raw, strict=True)
    except ValidationError:
        raise ActionError(502, "invalid_provider_response", "Invalid command proposal.") from None

    if proposal.action != leading or isinstance(proposal, CreateProposal):
        return clarify

    selected = next((row for row in rows if row["id"] == proposal.id), None)
    if selected is None:
        raise ActionError(404, "not_found", "No such task in this list.")

    current = store.command_candidates(actions.path, body.list_id)
    if current != rows:
        raise ActionError(409, "conflict", "The list changed. Check the tasks and try again.")

    if explicit_id is not None:
        if proposal.id != explicit_id:
            by_id = [r for r in rows if r["id"] == explicit_id]
            return {"kind": "clarify", "action": proposal.action, "candidates": _format_candidates(by_id)}
        return actions.execute(
            SelectionRequest(list_id=body.list_id, version=selected["version"], proposal=proposal),
            require_confirmation=(permissions == "limited"),
            allow_direct_delete=(permissions == "full"),
        )

    # Keep only non-subsumed title matches: 'Tea' inside 'Green Tea' yields to 'Green Tea',
    # while disjoint targets ('Milk' and 'Green Tea', or 'Green Tea and Tea') require clarify.
    all_spans: list[tuple[dict, list[tuple[int, int]]]] = []
    for row in rows:
        spans = _subsequence_spans(payload_tokens, word_tokens(row["title"]))
        if spans:
            all_spans.append((row, spans))

    flat_spans = [span for _, spans in all_spans for span in spans]
    best_full = [
        row
        for row, spans in all_spans
        if any(
            not any(
                s_b <= s_a and e_a <= e_b and (e_b - s_b) > (e_a - s_a)
                for s_b, e_b in flat_spans
            )
            for s_a, e_a in spans
        )
    ]

    if proposal.action == "complete_todo":
        open_full = [row for row in best_full if row["status"] == "open"]
        exact = open_full or ([selected] if selected in best_full else [])
    else:
        exact = best_full

    if len(exact) != 1 or exact[0]["id"] != proposal.id:
        matches = (
            [row for row in best_full if row["status"] == "open"]
            if proposal.action == "complete_todo" and best_full
            else (best_full or _partial_live_matches(text_tokens, rows, proposal.action))
        )
        return {"kind": "clarify", "action": proposal.action, "candidates": _format_candidates(matches)}

    selected_spans = next((spans for row, spans in all_spans if row["id"] == selected["id"]), [])
    if len(selected_spans) != 1:
        return clarify
    start, end = selected_spans[0]
    if not (
        _only_allowed_wrapper(payload_tokens[:start], proposal.action)
        and _only_allowed_wrapper(payload_tokens[end:], proposal.action)
    ):
        return clarify

    return actions.execute(
        SelectionRequest(list_id=body.list_id, version=selected["version"], proposal=proposal),
        require_confirmation=(permissions == "limited"),
        allow_direct_delete=(permissions == "full"),
    )


def _handle_live_command(
    body: CommandRequest,
    actions: Actions,
    rows: list[dict],
    provider: CommandProvider | ProposeFn | None,
    instructions: str,
    permissions: PermissionMode,
) -> dict:
    """Validate shared safety guards and route to Channel 1 (draft) or Channel 2 (selection)."""
    clarify = {"kind": "clarify", "candidates": []}
    if len(body.text.splitlines()) > 1 or ";" in body.text:
        return clarify

    cleaned_text = " ".join(body.text.split())
    if (
        BULK_COMMAND.search(cleaned_text)
        or PERMISSION_CHANGE_COMMAND.search(cleaned_text)
        or has_compound_action(cleaned_text)
        or is_negated_command(cleaned_text)
        or is_status_question(cleaned_text)
    ):
        return clarify

    explicit_id, valid_id = _extract_single_explicit_id(cleaned_text)
    if not valid_id:
        return clarify

    leading, verb_idx = leading_intent(cleaned_text)
    text_tokens = word_tokens(cleaned_text)
    folded_text = unicodedata.normalize("NFC", cleaned_text).translate(APOSTROPHES)
    if (
        leading in ("complete_todo", "delete_todo")
        and explicit_id is None
        and text_tokens[verb_idx] in AMBIGUOUS_TASK_VERBS
        and (has_schedule_cue(cleaned_text) or UNSUPPORTED_DATE.search(folded_text))
        and not any(_contains_subsequence(text_tokens[verb_idx + 1 :], word_tokens(row["title"])) for row in rows)
    ):
        leading = None

    if leading not in ("complete_todo", "delete_todo"):
        return _handle_live_draft(
            body, actions, cleaned_text, text_tokens, leading, verb_idx,
            explicit_id, provider, instructions, permissions,
        )
    return _handle_live_selection(
        body, actions, rows, cleaned_text, text_tokens, leading, verb_idx,
        explicit_id, provider, permissions,
    )


def handle_command(
    body: CommandRequest,
    actions: Actions,
    provider: CommandProvider | ProposeFn | None = None,
    mode: ActionMode = "mock",
    instructions: str = "",
    permissions: PermissionMode = "limited",
) -> dict:
    rows = store.command_candidates(actions.path, body.list_id)
    if rows is None:
        raise ActionError(404, "not_found", "The selected list does not exist.")
    if mode == "live":
        return _handle_live_command(body, actions, rows, provider, instructions, permissions)

    cleaned_text = " ".join(body.text.split())
    if body.clarify_context is not None:
        if len(body.text.splitlines()) > 1 or ";" in body.text:
            return {"kind": "clarify", "candidates": []}
        all_ctx_texts = _clarify_context_texts(body.clarify_context)
        if any(_is_unsafe_context_fragment(frag) for frag in all_ctx_texts):
            return {"kind": "clarify", "candidates": []}
        prior_fragments = [
            frag for frag in _clarify_fragments(body.clarify_context)
            if normalize(frag) not in _BARE_NON_TASK_CONTEXT
        ]
        if prior_fragments and not _is_independent_new_intent(
            cleaned_text, body.local_date, body.local_time, body.local_timezone
        ):
            combined = " ".join([*prior_fragments, cleaned_text]).strip()
            scheduled = _demo_scheduled_draft(body, raw_override=combined, allow_title_before_time=True)
            if scheduled is not None:
                return _apply_or_draft_scheduled(actions, body.list_id, scheduled, permissions)
            return {"kind": "clarify", "candidates": []}

    if has_schedule_cue(body.text):
        leading, _ = leading_intent(body.text)
        if leading in ("complete_todo", "delete_todo"):
            if not any(has_schedule_cue(row["title"]) for row in rows):
                return {"kind": "clarify", "candidates": []}
        else:
            scheduled = _demo_scheduled_draft(body)
            if not scheduled:
                return {"kind": "clarify", "candidates": []}
            return _apply_or_draft_scheduled(actions, body.list_id, scheduled, permissions)
    return _handle_mock_command(body, actions, rows, provider, permissions)
