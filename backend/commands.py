"""Command interpreter boundary. Only the server turns an untrusted proposal into an action."""
from collections.abc import Callable
from datetime import date, timedelta
import re
from typing import Any
import unicodedata

from pydantic import TypeAdapter, ValidationError

from . import store
from .actions import ActionError, Actions
from .config import ActionMode
from .providers import CommandProvider
from .schemas import (
    CommandRequest, CreateProposal, CreateRequest, CreateTodo, MAX_CLARIFY_QUESTION,
    SelectionRequest, TaskSelection, _FORBIDDEN_CMD_CHARS, _has_surrogate,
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
_COMPOUND_MUTATION_IMPERATIVES = frozenset({
    "delete", "trash", "complete", "mark",
    "видали", "видалити", "прибери", "заверши", "виконай", "познач", "відміть", "закрий",
})
_COMPOUND_CREATE_IMPERATIVES = frozenset({
    "add", "create", "додай", "створи", "запиши", "напиши",
})
_COMPOUND_VERBS = _COMPOUND_MUTATION_IMPERATIVES | _COMPOUND_CREATE_IMPERATIVES
EXPLICIT_ID = re.compile(r"[#№]([1-9][0-9]{0,18})")
ANY_EXPLICIT_ID = re.compile(r"[#№]([0-9]+)")
SCHEDULE = re.compile(r"\b(today|tomorrow|сьогодні|завтра|післязавтра)\b|\d+:\d+|\d{4}-\d\d-\d\d", re.I)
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
APOSTROPHES = str.maketrans({"\u2019": "'", "\u02bc": "'", "\u2018": "'"})

ProposeFn = Callable[[str, list[dict]], Any]


def normalize(text: str) -> str:
    return " ".join(unicodedata.normalize("NFC", text).translate(APOSTROPHES).split()).casefold()


def _word_tokens(text: str) -> list[str]:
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


def _has_compound_action(text: str) -> bool:
    """Reject multi-action utterances while allowing polite prefixes and single-task descriptions."""
    for match in COMPOUND_CLAUSE.finditer(text):
        prefix_tokens = _word_tokens(text[: match.start()])
        matched_verb = _word_tokens(match.group(0))[-1]
        if matched_verb in _COMPOUND_CREATE_IMPERATIVES:
            if any(token in NATURAL_VERBS for token in prefix_tokens):
                return True
        elif matched_verb in _COMPOUND_MUTATION_IMPERATIVES:
            if any(token not in POLITE_WORDS for token in prefix_tokens):
                return True
    return False


def _leading_intent(text: str) -> tuple[str | None, int]:
    """Return (intent, verb_index) from the leading action verb after polite prefixes.

    Negations ('не', "don't", 'never') and non-imperative questions fail closed as (None, -1).
    """
    for idx, token in enumerate(_word_tokens(text)):
        if token in POLITE_WORDS:
            continue
        return NATURAL_VERBS.get(token), idx
    return None, -1


def _invoke_provider(provider: CommandProvider | ProposeFn, text: str, candidates: list[dict]) -> Any:
    if callable(provider):
        return provider(text, candidates)
    return provider.propose(text, candidates)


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
        title_tokens = _word_tokens(row["title"])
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
) -> dict:
    verb, _, target = " ".join(body.text.split()).partition(" ")
    intent = VERBS.get(verb.casefold())
    clarify = {"kind": "clarify", "candidates": []}
    if not intent or not target or len(body.text.splitlines()) > 1 or ";" in body.text:
        return clarify
    if any(word.casefold().strip(",") in VERBS for word in target.split()):
        return clarify
    if intent == "create_todo" and _has_schedule_cue(target):
        return clarify

    # Hold versions locally. The provider sees neither versions nor the database.
    # Prefer open tasks on equal-title ties without exposing status to the mock.
    ranked = sorted(rows, key=lambda r: r["status"] == "done") if intent == "complete_todo" else rows
    call_provider = provider or propose
    try:
        raw = _invoke_provider(
            call_provider,
            f"{verb} {target}",
            [{"id": r["id"], "title": r["title"]} for r in ranked],
        )
    except ActionError:
        raise
    except TimeoutError:
        raise ActionError(504, "timeout", "Command timed out. Try again.") from None
    except Exception:
        raise ActionError(502, "provider_error", "Could not process the command. Try again.") from None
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

    return actions.execute(SelectionRequest(
        list_id=body.list_id, version=selected["version"], proposal=proposal
    ))


def _bounded_provider_candidates(
    cleaned_text: str, rows: list[dict], explicit_id: int | None = None
) -> list[dict]:
    """Send only bounded minimal [{id, title}] context from the active list to the LLM."""
    text_tokens = set(_word_tokens(cleaned_text))

    def sort_key(row: dict) -> tuple[int, int, int, int]:
        id_priority = 0 if (explicit_id is not None and row["id"] == explicit_id) else 1
        title_tokens = set(_word_tokens(row["title"]))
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


SUPPORTED_DAY = re.compile(r"\b(сьогодні|today|завтра|tomorrow)\b", re.I)
UNSUPPORTED_DATE = re.compile(
    r"\b(?:післязавтра|позавчора|вчора|учора|yesterday|after\s+tomorrow"
    r"|monday|tuesday|wednesday|thursday|friday|saturday|sunday"
    r"|mon|tue|tues|wed|thu|thur|thurs|fri|sat|(?:on|next|this|every)\s+sun"
    r"|понеділ(?:ок|ка|ку)|вівтор(?:ок|ка|ку)|серед(?:а|у|и)|четвер(?:га|гу)?|п'ятниц(?:я|ю|і)|субот(?:а|у|и)|неділ(?:я|ю|і)"
    r"|january|february|march|april|may|june|july|august|september|october|november|december"
    r"|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec"
    r"|січ(?:ень|ня|ні)|лют(?:ий|ого|ому)|берез(?:ень|ня|ні)|квіт(?:ень|ня|ні)|трав(?:ень|ня|ні)|черв(?:ень|ня|ні)"
    r"|лип(?:ень|ня|ні)|серп(?:ень|ня|ні)|верес(?:ень|ня|ні)|жовт(?:ень|ня|ні)|листопад(?:а|і)?|груд(?:ень|ня|ні)"
    r"|next\s+(?:week|month|year|day|morning|evening|afternoon|night|weekend)"
    r"|наступн\w*\s+(?:тижн\w*|місяц\w*|дн\w*|вихідн\w*)"
    r"|weekend|вихідн(?:і|их|ими)"
    r"|через\s+(?:\w+\s+)?(?:день|дні|днів|тиждень|тижні|тижнів|місяць|місяці|місяців|рік|роки|років)"
    r"|in\s+(?:a|an|\w+)\s+(?:days?|weeks?|months?|years?)"
    r"|daily|weekly|monthly|yearly|everyday|every\s+(?:day|week|month|year|morning|evening|night"
    r"|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)"
    r"|щодня|щоденно|кожен\s+день|кожного\s+дня|щотижня|щомісяця|щороку|щоранку|щовечора"
    r"|щопонеділка|щовівторка|щосереди|щочетверга|щоп'ятниці|щосуботи|щонеділі)\b"
    r"|\d{4}-\d\d-\d\d",
    re.I,
)
LEADING_NEGATION = frozenset({
    "не", "ні", "нет", "без", "not", "no", "never", "don't", "dont", "without",
})
NEGATABLE_VERBS = frozenset(NATURAL_VERBS) | frozenset({
    "додавай", "додавати", "записуй", "записувати", "створюй", "створювати",
    "видаляй", "видаляти", "завершуй", "завершувати", "прибирай", "прибирати",
    "позначай", "відмічай", "закривай",
})
STATUS_QUESTION_STARTERS = frozenset({"did", "have", "has", "was", "were", "is", "are", "чи"})
_DECLARATIVE_STARTER = re.compile(
    r"^(?:(?:будь\s+ласка|please|просто|just)(?:,\s*|\s+))?"
    r"(?:мені\s+(?:треба|потрібно)|i\s+(?:need|have)\s+to)\s+",
    re.I,
)
SPOKEN_HOURS = {
    word: hour
    for names in (
        "one two three four five six seven eight nine ten eleven twelve",
        "першій другій третій четвертій п'ятій шостій сьомій восьмій дев'ятій десятій одинадцятій дванадцятій",
        "першу другу третю четверту п'яту шосту сьому восьму дев'яту десяту одинадцяту дванадцяту",
        "одна дві три чотири п'ять шість сім вісім дев'ять десять одинадцять дванадцять",
    )
    for hour, word in enumerate(names.split(), 1)
}
UA_ORDINAL_HOURS = "|".join(
    sorted(
        (
            "першій другій третій четвертій п'ятій шостій сьомій восьмій дев'ятій десятій одинадцятій дванадцятій "
            "першу другу третю четверту п'яту шосту сьому восьму дев'яту десяту одинадцяту дванадцяту"
        ).split(),
        key=len,
        reverse=True,
    )
)
HOUR_WORDS = "|".join(sorted(SPOKEN_HOURS, key=len, reverse=True))
_TIME_PREP = r"\b(?:о|об|в|у|на|at)\s+"
_TIME_PERIOD = (
    r"(?:(?<=\d)\s*|\s+)[ap]\.?m\.?"
    r"|\s+(?:годин[іуа]?\s+)?(?:ранку|вечора|дня|ночі)"
    r"|\s+(?:o'clock\s+)?in\s+the\s+(?:morning|evening|afternoon|night)"
)
TIME_EXPR = re.compile(
    r"(?:"
    rf"(?P<prep_s>{_TIME_PREP})(?P<h_s>\d{{1,2}})[ .](?P<m_s>\d{{2}})\b(?P<p_s>{_TIME_PERIOD})?"
    rf"|(?P<prep_c>{_TIME_PREP})?(?P<h_c>(?<![:\w-])\d{{1,2}}):(?P<m_c>\d{{2}})\b(?P<p_c>{_TIME_PERIOD})?"
    rf"|(?P<prep_p>{_TIME_PREP})?(?P<h_p>(?<![:\w-])(?:\d{{1,2}}|{HOUR_WORDS}))(?P<p_p>{_TIME_PERIOD})"
    r")(?=$|\s|,|\x1f)",
    re.I,
)
TIME_CUE = re.compile(
    r"\d+:\d+"
    r"|\b(?:о|об|в|у|на|at)\s+\d{1,2}[ .]\d{2}\b"
    rf"|\b(?:\d{{1,2}}(?::\d{{2}})?\s*|(?:{HOUR_WORDS})\s+)[ap]\.?m\.?(?=$|\s|[.,!?;:])"
    rf"|\b(?:\d{{1,2}}(?::\d{{2}})?|{HOUR_WORDS})(?:\s+годин[іуа]?)?\s+(?:ранку|вечора|дня|ночі)\b"
    rf"|\b(?:\d{{1,2}}(?::\d{{2}})?|{HOUR_WORDS})(?:\s+o'clock)?\s+in\s+the\s+(?:morning|evening|afternoon|night)\b"
    rf"|\b(?:\d{{1,2}}|{HOUR_WORDS})\s+(?:o'clock|годин[іуа]?)\b"
    rf"|\b(?:at|о|об)\s+(?:\d{{1,2}}|{HOUR_WORDS}|noon|midnight|опівдні|опівночі)\b"
    rf"|\b(?:в|у|на)\s+(?:{UA_ORDINAL_HOURS}|опівдні|опівночі)\b"
    r"|\b(?:noon|midnight|опівдні|опівночі)\b",
    re.I,
)
EXTRA_CLOCK = re.compile(
    rf"\b(?:at |о |об |в |у |на )?(?:{HOUR_WORDS}) (?:[ap]\.?m|in the |ранку|вечора|дня|ночі)\b"
    rf"|\b(?:at |о |об |в |у |на )(?:{HOUR_WORDS}|noon|midnight|опівдні|опівночі)\b"
    r"|\b(?:[ap]\.?m|o'clock|годин[іуа]?|in the (?:morning|evening|afternoon|night)|ранку|вечора|дня|ночі|noon|midnight|опівдні|опівночі)\b",
    re.I,
)
_DEMO_INTRO_PREFIX = re.compile(
    r"^(?:(?:будь\s+ласка|можеш|можете|можна|привіт|просто|please|pls|could\s+you|can\s+you|would\s+you|hey|hi|listly|just)(?:,\s*|\s+)){0,3}"
    r"(?:напиши|написати|писати|додай|додати|створи|створити|запиши|записати|add|create)\b"
    r"(?:,?\s*(?:будь\s+ласка|please|мені|for\s+me)(?=\s|[:,]|$))?"
    r"(?:\s+(?:(?:нову|мою|цю)\s+)?(?:таску|таск|задачу|завдання|нотатку)(?=\s|[:,]|$)"
    r"|\s+(?:(?:a|the|new|my)\s+)?(?:task|todo|item|note)(?=\s|[:,]|$))?"
    r"(?:,?\s*(?:будь\s+ласка|please|мені|for\s+me|що(?:\s+мені)?|that(?:\s+i\s+(?:need|have)\s+to)?)(?=\s|[:,]|$)){0,3}"
    r"(?:[:,]\s*|\s+)",
    re.I,
)
_EDGE_FILLER_START = re.compile(
    r"^(?:(?:будь\s+ласка|please|що\s+мені|мені|треба|потрібно|i\s+(?:need|have)\s+to|for\s+me|to)(?=\s|,|$)[,\s]*)+",
    re.I,
)
_EDGE_FILLER_END = re.compile(r"(?:[,\s]*(?:будь\s+ласка|please))+$", re.I)


def _has_schedule_cue(text: str) -> bool:
    folded = unicodedata.normalize("NFC", text).translate(APOSTROPHES)
    return bool(SCHEDULE.search(folded) or TIME_CUE.search(folded))


_NEGATION_LEAD = POLITE_WORDS | frozenset({"i", "я"})
_NEGATION_POST = POLITE_WORDS | frozenset({"want", "need", "to", "хочу", "треба", "потрібно"})


def _is_negated_command(text: str) -> bool:
    """Block explicit refused commands ('Не додавай...', \"Don't complete...\") while allowing natural 'Не забудь...'."""
    tokens = _word_tokens(text)
    idx = 0
    while idx < len(tokens) and tokens[idx] in _NEGATION_LEAD:
        idx += 1
    if idx >= len(tokens) or tokens[idx] not in LEADING_NEGATION:
        return False
    idx += 1
    while idx < len(tokens) and tokens[idx] in _NEGATION_POST:
        idx += 1
    return idx < len(tokens) and tokens[idx] in NEGATABLE_VERBS


def _is_status_question(text: str) -> bool:
    """Block questions asking about existing task status ('Did I complete Milk?'), not polite requests ('Можеш записати...?')."""
    tokens = _word_tokens(text)
    if not tokens or tokens[0] not in STATUS_QUESTION_STARTERS:
        return False
    return any(NATURAL_VERBS.get(tok) in ("complete_todo", "delete_todo") for tok in tokens[1:])


def _clean_clarify_question(raw_question: Any) -> str | None:
    """Validate an untrusted LLM clarification question: single plain-text line <= 160 chars."""
    if not isinstance(raw_question, str):
        return None
    if _has_surrogate(raw_question) or _FORBIDDEN_CMD_CHARS.search(raw_question) or "\t" in raw_question:
        return None
    if len(raw_question.splitlines()) > 1:
        return None
    cleaned = " ".join(raw_question.split()).strip()
    if (
        not cleaned
        or len(cleaned) > MAX_CLARIFY_QUESTION
        or not any(ch.isalnum() for ch in cleaned)
        or re.search(r"://|[<>]|[#№]\d", cleaned)
    ):
        return None
    return cleaned


def validate_task_draft(
    raw: Any,
    list_id: int,
    local_date: str | None,
    source_text: str,
    *,
    allow_external_date: bool = False,
    reject_action_title: bool = False,
) -> dict:
    """Independently validate an untrusted LLM draft proposal before returning it for manual review."""
    clarify: dict[str, Any] = {"kind": "clarify", "candidates": []}
    if not isinstance(raw, dict):
        raise ActionError(502, "invalid_provider_response", "Invalid command proposal.")

    if raw.get("kind") == "clarify":
        allowed_clarify = {"kind", "title", "due_date", "due_time", "question", "action", "id"}
        if not set(raw) <= allowed_clarify:
            raise ActionError(502, "invalid_provider_response", "Invalid command proposal.")
        if any(raw.get(k) is not None for k in ("title", "due_date", "due_time", "id")):
            raise ActionError(502, "invalid_provider_response", "Invalid command proposal.")
        question = _clean_clarify_question(raw.get("question"))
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

    words = _word_tokens(todo.title)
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

    if todo.due_date is not None:
        proposed = date.fromisoformat(todo.due_date)
        if local_date is not None:
            today = date.fromisoformat(local_date)
            max_due = date.max if (date.max - today).days <= 3660 else today + timedelta(days=3660)
            if proposed < today or proposed > max_due:
                return clarify
        else:
            if not allow_external_date and todo.due_date not in source_text:
                return clarify
            if not 2000 <= proposed.year <= 2100:
                return clarify
    elif local_date is None and _has_schedule_cue(source_text):
        return clarify

    draft: dict[str, Any] = {"kind": "draft", "list_id": list_id, "title": todo.title}
    if todo.due_date is not None:
        draft["due_date"] = todo.due_date
    if todo.due_time is not None:
        draft["due_time"] = todo.due_time
    return draft


def _strip_demo_intro(text: str) -> tuple[str, bool]:
    match = _DEMO_INTRO_PREFIX.match(text)
    if not match:
        return text, False
    return text[match.end() :], True


def _clean_fragment(raw: str) -> str:
    text = raw.strip(" ,")
    text = _EDGE_FILLER_START.sub("", text).strip(" ,")
    text = _EDGE_FILLER_END.sub("", text).strip(" ,")
    return text


def _parse_time_expr(match: re.Match) -> str | None:
    if match.group("h_s") is not None:
        raw, minute_s, period = match.group("h_s", "m_s", "p_s")
    elif match.group("h_c") is not None:
        raw, minute_s, period = match.group("h_c", "m_c", "p_c")
    else:
        raw, minute_s, period = match.group("h_p"), None, match.group("p_p")

    if raw.isdigit():
        hour = int(raw)
    else:
        if minute_s is not None:
            return None
        hour = SPOKEN_HOURS.get(raw.casefold(), 0)

    minute = int(minute_s) if minute_s is not None else 0
    if not 0 <= minute <= 59:
        return None

    if period:
        norm = normalize(period).replace(".", "")
        if not 1 <= hour <= 12:
            return None
        if hour == 12 and norm not in ("am", "pm"):
            return None
        if norm.endswith("дня"):
            if not 1 <= hour <= 5:
                return None
            hour += 12
        elif norm.endswith(("ночі", "night")):
            if not 1 <= hour <= 4:
                return None
        else:
            pm = norm.endswith(("pm", "вечора", "evening", "afternoon"))
            hour = hour % 12 + (12 if pm else 0)
    else:
        if minute_s is None or not 0 <= hour <= 23:
            return None
    return f"{hour:02d}:{minute:02d}"


def _demo_scheduled_draft(body: CommandRequest) -> CreateTodo | None:
    """Offline Demo fallback: one local day (today or tomorrow), one explicit time, one title. Never writes."""
    if not body.local_date or len(body.text.splitlines()) != 1 or ";" in body.text:
        return None
    raw_text = unicodedata.normalize("NFC", " ".join(body.text.split()))
    if (
        not raw_text
        or ANY_EXPLICIT_ID.search(raw_text)
        or BULK_COMMAND.search(raw_text)
        or _has_compound_action(raw_text)
        or _is_negated_command(raw_text)
        or _is_status_question(raw_text)
    ):
        return None
    leading, _ = _leading_intent(raw_text)
    if leading in ("complete_todo", "delete_todo"):
        return None

    text = raw_text.rstrip(".")
    rest, had_verb = _strip_demo_intro(text)
    declarative = False
    if had_verb:
        rest = rest.rstrip("?.…")
    else:
        decl_match = _DECLARATIVE_STARTER.match(rest)
        if decl_match:
            rest = rest[decl_match.end() :].rstrip("?.…")
            declarative = True
    folded = rest.translate(APOSTROPHES)
    if not folded or UNSUPPORTED_DATE.search(folded):
        return None

    day_matches = list(SUPPORTED_DAY.finditer(folded))
    if len(day_matches) > 1:
        return None

    day_offset = 0
    day_span: tuple[int, int] | None = None
    if len(day_matches) == 1:
        day_match = day_matches[0]
        day_word = day_match.group(1).casefold()
        day_offset = 1 if day_word in ("завтра", "tomorrow") else 0
        d0, d1 = day_match.span()
        before_day = folded[:d0]
        prep_day = re.search(r"(?:^|[\s,])(?:на|for)\s+$", before_day, re.I)
        if prep_day:
            d0 = prep_day.start() + (1 if before_day[prep_day.start()] in " ," else 0)
        day_span = (d0, d1)

    search_text = (
        folded[: day_span[0]] + "\x1f" * (day_span[1] - day_span[0]) + folded[day_span[1] :]
        if day_span
        else folded
    )
    time_matches = list(TIME_EXPR.finditer(search_text))
    if len(time_matches) != 1:
        return None

    time_match = time_matches[0]
    due_time = _parse_time_expr(time_match)
    if not due_time:
        return None

    has_prep = any(time_match.group(name) is not None for name in ("prep_s", "prep_c", "prep_p"))
    spans = sorted([s for s in (day_span, time_match.span()) if s is not None])
    if not had_verb and not declarative:
        if _clean_fragment(rest[: spans[0][0]]):
            return None
        if day_span is None and not has_prep:
            return None

    gaps: list[str] = []
    cursor = 0
    for start, end in spans:
        cleaned = _clean_fragment(rest[cursor:start])
        if cleaned:
            gaps.append(cleaned)
        cursor = end
    tail = _clean_fragment(rest[cursor:])
    if tail:
        gaps.append(tail)
    if len(gaps) != 1:
        return None

    title = gaps[0]
    if (
        not title
        or not any(c.isalpha() for c in title)
        or re.search(r"[0-9#№;:!?|]|\b(?:or|або|and|then|і|та|потім|напиши|написати)\b", title, re.I)
        or EXTRA_CLOCK.search(normalize(title))
        or _has_schedule_cue(title)
        or UNSUPPORTED_DATE.search(normalize(title))
        or BULK_COMMAND.search(title)
        or EXCLUSION_PATTERN.search(title)
        or any(word in NATURAL_VERBS for word in _word_tokens(title))
    ):
        return None

    return CreateTodo(
        action="create_todo",
        title=title,
        due_date=(date.fromisoformat(body.local_date) + timedelta(days=day_offset)).isoformat(),
        due_time=due_time,
    )


def _handle_live_command(
    body: CommandRequest,
    actions: Actions,
    rows: list[dict],
    provider: CommandProvider | ProposeFn | None,
    instructions: str,
) -> dict:
    clarify = {"kind": "clarify", "candidates": []}
    if len(body.text.splitlines()) > 1 or ";" in body.text:
        return clarify

    cleaned_text = " ".join(body.text.split())
    if (
        BULK_COMMAND.search(cleaned_text)
        or _has_compound_action(cleaned_text)
        or _is_negated_command(cleaned_text)
        or _is_status_question(cleaned_text)
    ):
        return clarify

    explicit_id, valid_id = _extract_single_explicit_id(cleaned_text)
    if not valid_id:
        return clarify

    leading, verb_idx = _leading_intent(cleaned_text)
    text_tokens = _word_tokens(cleaned_text)
    folded_text = unicodedata.normalize("NFC", cleaned_text).translate(APOSTROPHES)
    if (
        leading in ("complete_todo", "delete_todo")
        and explicit_id is None
        and text_tokens[verb_idx] in AMBIGUOUS_TASK_VERBS
        and (_has_schedule_cue(cleaned_text) or UNSUPPORTED_DATE.search(folded_text))
        and not any(_contains_subsequence(text_tokens[verb_idx + 1 :], _word_tokens(row["title"])) for row in rows)
    ):
        leading = None

    # Channel 1: LLM-first review-only task creation (natural UA/EN phrasing, questions, declarative).
    # Never sends existing task titles, never executes a write directly.
    if leading not in ("complete_todo", "delete_todo"):
        if explicit_id is not None:
            return clarify
        if leading == "create_todo" and not text_tokens[verb_idx + 1 :]:
            return clarify
        clarify_ctx: dict[str, str] | None = None
        combined_source = cleaned_text
        if body.clarify_context is not None:
            prev = " ".join(body.clarify_context.previous_command.split())
            if (
                ";" in prev
                or "://" in prev
                or ANY_EXPLICIT_ID.search(prev)
                or BULK_COMMAND.search(prev)
                or _has_compound_action(prev)
                or _is_negated_command(prev)
                or _is_status_question(prev)
            ):
                return clarify
            clarify_ctx = {"previous_command": prev, "question": body.clarify_context.question}
            combined_source = f"{prev} {cleaned_text}".strip()
        if body.local_date is None and _has_schedule_cue(combined_source):
            return clarify
        if provider is None:
            raise ActionError(503, "unavailable", "Live AI command provider is not configured on the server.")
        try:
            if hasattr(provider, "propose_draft"):
                raw = provider.propose_draft(
                    cleaned_text,
                    local_date=body.local_date,
                    instructions=instructions,
                    clarify_context=clarify_ctx,
                )
            else:
                raw = _invoke_provider(provider, cleaned_text, [])
        except ActionError:
            raise
        except TimeoutError:
            raise ActionError(504, "timeout", "Command timed out. Try again.") from None
        except Exception:
            raise ActionError(502, "provider_error", "Could not process the command. Try again.") from None
        return validate_task_draft(raw, body.list_id, body.local_date, combined_source)

    # Channel 2: Existing-task completion & deletion retain strict deterministic target/wrapper/preview guards.
    payload_tokens = text_tokens[verb_idx + 1 :]
    if not payload_tokens:
        return clarify

    if EXCLUSION_PATTERN.search(" ".join(payload_tokens)):
        exact_literal = [
            row for row in rows
            if _word_tokens(row["title"]) == payload_tokens
            and (leading != "complete_todo" or row["status"] == "open")
        ]
        other_submatch = any(
            _contains_subsequence(payload_tokens, _word_tokens(row["title"]))
            and _word_tokens(row["title"]) != payload_tokens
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
    try:
        minimal_candidates = _bounded_provider_candidates(cleaned_text, rows, explicit_id=explicit_id)
        raw = _invoke_provider(provider, cleaned_text, minimal_candidates)
    except ActionError:
        raise
    except TimeoutError:
        raise ActionError(504, "timeout", "Command timed out. Try again.") from None
    except Exception:
        raise ActionError(502, "provider_error", "Could not process the command. Try again.") from None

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
        return actions.execute(SelectionRequest(
            list_id=body.list_id, version=selected["version"], proposal=proposal
        ))

    # Keep only non-subsumed title matches: 'Tea' inside 'Green Tea' yields to 'Green Tea',
    # while disjoint targets ('Milk' and 'Green Tea', or 'Green Tea and Tea') require clarify.
    all_spans: list[tuple[dict, list[tuple[int, int]]]] = []
    for row in rows:
        spans = _subsequence_spans(payload_tokens, _word_tokens(row["title"]))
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

    return actions.execute(SelectionRequest(
        list_id=body.list_id, version=selected["version"], proposal=proposal
    ))


def handle_command(
    body: CommandRequest,
    actions: Actions,
    provider: CommandProvider | ProposeFn | None = None,
    mode: ActionMode = "mock",
    instructions: str = "",
) -> dict:
    rows = store.command_candidates(actions.path, body.list_id)
    if rows is None:
        raise ActionError(404, "not_found", "The selected list does not exist.")
    if mode == "live":
        return _handle_live_command(body, actions, rows, provider, instructions)
    if _has_schedule_cue(body.text):
        leading, _ = _leading_intent(body.text)
        if leading in ("complete_todo", "delete_todo"):
            if not any(_has_schedule_cue(row["title"]) for row in rows):
                return {"kind": "clarify", "candidates": []}
        else:
            scheduled = _demo_scheduled_draft(body)
            if not scheduled:
                return {"kind": "clarify", "candidates": []}
            return {
                "kind": "draft",
                "list_id": body.list_id,
                "title": scheduled.title,
                "due_date": scheduled.due_date,
                "due_time": scheduled.due_time,
            }
    return _handle_mock_command(body, actions, rows, provider)
