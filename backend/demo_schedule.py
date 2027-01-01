"""Offline Demo date/time extraction for review-only task drafts. Never writes to SQLite."""
from datetime import date, timedelta
import re
import unicodedata

from .schemas import CreateTodo

APOSTROPHES = str.maketrans({"\u2019": "'", "\u02bc": "'", "\u2018": "'"})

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
_DECLARATIVE_STARTER = re.compile(
    r"^(?:(?:будь\s+ласка|please|просто|just)(?:,\s*|\s+))?"
    r"(?:мені\s+(?:треба|потрібно)|i\s+(?:need|have)\s+to)\s+",
    re.I,
)
_UA_ORDINAL_HOUR_GROUPS = (
    "першій другій третій четвертій п'ятій шостій сьомій восьмій дев'ятій десятій одинадцятій дванадцятій",
    "першу другу третю четверту п'яту шосту сьому восьму дев'яту десяту одинадцяту дванадцяту",
)
SPOKEN_HOURS = {
    word: hour
    for names in (
        "one two three four five six seven eight nine ten eleven twelve",
        *_UA_ORDINAL_HOUR_GROUPS,
        "одна дві три чотири п'ять шість сім вісім дев'ять десять одинадцять дванадцять",
    )
    for hour, word in enumerate(names.split(), 1)
}
UA_ORDINAL_HOURS = "|".join(
    sorted(
        (word for group in _UA_ORDINAL_HOUR_GROUPS for word in group.split()),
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
_EXTRA_SCHEDULE_CUE = re.compile(r"\bпіслязавтра\b|\d{4}-\d\d-\d\d", re.I)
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


def normalize_text(text: str) -> str:
    return " ".join(unicodedata.normalize("NFC", text).translate(APOSTROPHES).split()).casefold()


def has_schedule_cue(text: str) -> bool:
    folded = unicodedata.normalize("NFC", text).translate(APOSTROPHES)
    return bool(
        SUPPORTED_DAY.search(folded)
        or TIME_CUE.search(folded)
        or _EXTRA_SCHEDULE_CUE.search(folded)
    )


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
        norm = normalize_text(period).replace(".", "")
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


def parse_demo_schedule(raw_text: str, local_date: str) -> CreateTodo | None:
    """Parse one local day (today/tomorrow), one explicit time, and one title for Demo review."""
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
        or EXTRA_CLOCK.search(normalize_text(title))
        or has_schedule_cue(title)
        or UNSUPPORTED_DATE.search(normalize_text(title))
    ):
        return None

    return CreateTodo(
        action="create_todo",
        title=title,
        due_date=(date.fromisoformat(local_date) + timedelta(days=day_offset)).isoformat(),
        due_time=due_time,
    )
