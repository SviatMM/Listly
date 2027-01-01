"""Offline Demo date/time extraction for review-only task drafts. Never writes to SQLite."""
from datetime import date, datetime, timedelta, timezone
import re
import unicodedata
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from .schemas import CreateTodo

APOSTROPHES = str.maketrans({"\u2019": "'", "\u02bc": "'", "\u2018": "'"})
MAX_RELATIVE_MINUTES = 72 * 60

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
_BARE_NON_TASK_TITLES = frozenset({"hello", "hi", "hey", "привіт", "ок", "ok", "так", "yes", "ні", "no"})

_SPOKEN_REL_HOURS: dict[str, int] = {
    "одну": 1, "одна": 1, "дві": 2, "три": 3, "чотири": 4, "п'ять": 5, "шість": 6,
    "сім": 7, "вісім": 8, "дев'ять": 9, "десять": 10, "одинадцять": 11, "дванадцять": 12,
    "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6,
    "seven": 7, "eight": 8, "nine": 9, "ten": 10, "eleven": 11, "twelve": 12,
}
_SPOKEN_REL_MINUTES: dict[str, int] = {
    "одну": 1, "п'ять": 5, "десять": 10, "п'ятнадцять": 15, "двадцять": 20,
    "тридцять": 30, "сорок": 40, "сорок п'ять": 45,
    "one": 1, "five": 5, "ten": 10, "fifteen": 15, "twenty": 20,
    "thirty": 30, "forty": 40, "forty five": 45, "forty-five": 45,
}
_SPOKEN_REL_HOUR_ALT = "|".join(sorted(_SPOKEN_REL_HOURS, key=len, reverse=True))
_SPOKEN_REL_MIN_ALT = "|".join(sorted(_SPOKEN_REL_MINUTES, key=len, reverse=True))

_UA_HOUR_UNIT = r"(?:годин[иу]?|год\.?)"
_UA_MIN_UNIT = r"(?:хвилин[иу]?|хв\.?)"
_EN_HOUR_UNIT = r"(?:hours?|hrs?|hr|h)"
_EN_MIN_UNIT = r"(?:minutes?|mins?|min|m)"

RELATIVE_TIME_CUE = re.compile(
    r"(?:(?<!\w)(?:через|за)\s+(?:"
    r"пів\s*години|півтор[иа]\s+години|годину\s+з\s+половиною"
    rf"|годину(?:\s+(?:(?:і|та)\s+)?\d+\s*{_UA_MIN_UNIT})?"
    r"|хвилину"
    rf"|-?\d+(?:[.,]\d+)?(?:\s*-\s*\d+)?\s*{_UA_HOUR_UNIT}(?:\s+(?:(?:і|та)\s+)?\d+\s*{_UA_MIN_UNIT})?"
    rf"|-?\d+(?:[.,]\d+)?(?:\s*-\s*\d+)?\s*{_UA_MIN_UNIT}"
    rf"|(?:{_SPOKEN_REL_HOUR_ALT})\s+{_UA_HOUR_UNIT}"
    rf"|(?:{_SPOKEN_REL_MIN_ALT})\s+{_UA_MIN_UNIT}"
    r")(?=$|\s|[,.;!?])"
    r"|(?<!\w)in\s+(?:"
    r"half\s+(?:an\s+)?hour|(?:an?|one)\s+hour\s+and\s+a\s+half|one\s+and\s+a\s+half\s+hours?"
    rf"|(?:an?|one)\s+hour(?:\s+(?:and\s+)?\d+\s*{_EN_MIN_UNIT})?"
    r"|(?:a|one)\s+minute"
    rf"|-?\d+(?:[.,]\d+)?(?:\s*-\s*\d+)?\s*{_EN_HOUR_UNIT}(?:\s*(?:and\s+)?\d+\s*{_EN_MIN_UNIT})?"
    rf"|-?\d+(?:[.,]\d+)?(?:\s*-\s*\d+)?\s*{_EN_MIN_UNIT}"
    rf"|(?:{_SPOKEN_REL_HOUR_ALT})\s+{_EN_HOUR_UNIT}"
    rf"|(?:{_SPOKEN_REL_MIN_ALT})\s+{_EN_MIN_UNIT}"
    r")(?=$|\s|[,.;!?]))",
    re.I,
)

RELATIVE_TIME_EXPR = re.compile(
    r"(?:(?<!\w)(?:через|за)\s+(?:"
    r"(?P<ua_half>пів\s*години)"
    r"|(?P<ua_one_half>півтор[иа]\s+години|годину\s+з\s+половиною)"
    rf"|(?P<ua_hm_h>\d{{1,3}})\s*{_UA_HOUR_UNIT}\s+(?:(?:і|та)\s+)?(?P<ua_hm_m>\d{{1,2}})\s*{_UA_MIN_UNIT}"
    rf"|(?P<ua_1hm>годину)\s+(?:(?:і|та)\s+)?(?P<ua_1hm_m>\d{{1,2}})\s*{_UA_MIN_UNIT}"
    rf"|(?P<ua_h>\d{{1,3}}(?:[.,]\d{{1,2}})?)\s*{_UA_HOUR_UNIT}"
    rf"|(?P<ua_m>\d{{1,4}})\s*{_UA_MIN_UNIT}"
    rf"|(?P<ua_sh>{_SPOKEN_REL_HOUR_ALT})\s+{_UA_HOUR_UNIT}"
    rf"|(?P<ua_sm>{_SPOKEN_REL_MIN_ALT})\s+{_UA_MIN_UNIT}"
    r"|(?P<ua_1h>годину)"
    r"|(?P<ua_1m>хвилину)"
    r")"
    r"|(?<!\w)in\s+(?:"
    r"(?P<en_half>half\s+(?:an\s+)?hour)"
    r"|(?P<en_one_half>(?:an?|one)\s+hour\s+and\s+a\s+half|one\s+and\s+a\s+half\s+hours?)"
    rf"|(?P<en_hm_h>\d{{1,3}})\s*{_EN_HOUR_UNIT}\s*(?:(?:and\s+)?)(?P<en_hm_m>\d{{1,2}})\s*{_EN_MIN_UNIT}"
    rf"|(?P<en_1hm>(?:an?|one)\s+hour)\s+(?:and\s+)?(?P<en_1hm_m>\d{{1,2}})\s*{_EN_MIN_UNIT}"
    rf"|(?P<en_h>\d{{1,3}}(?:[.,]\d{{1,2}})?)\s*{_EN_HOUR_UNIT}"
    rf"|(?P<en_m>\d{{1,4}})\s*{_EN_MIN_UNIT}"
    rf"|(?P<en_sh>{_SPOKEN_REL_HOUR_ALT})\s+{_EN_HOUR_UNIT}"
    rf"|(?P<en_sm>{_SPOKEN_REL_MIN_ALT})\s+{_EN_MIN_UNIT}"
    r"|(?P<en_1h>(?:an?|one)\s+hour)"
    r"|(?P<en_1m>(?:a|one)\s+minute)"
    r"))(?=$|\s|[,.;!?])",
    re.I,
)

_PERIOD_ONLY_FRAGMENT = re.compile(
    r"^(?:(?:о|об|в|у|на|at|for)\s+)?"
    r"(?:ранку|вечора|дня|ночі|am|pm|a\.m\.|p\.m\.|morning|evening|afternoon|night|"
    r"in\s+the\s+(?:morning|evening|afternoon|night))$",
    re.I,
)


def normalize_text(text: str) -> str:
    return " ".join(unicodedata.normalize("NFC", text).translate(APOSTROPHES).split()).casefold()


def has_relative_time_cue(text: str) -> bool:
    folded = unicodedata.normalize("NFC", text).translate(APOSTROPHES)
    return bool(RELATIVE_TIME_CUE.search(folded))


def has_schedule_cue(text: str) -> bool:
    folded = unicodedata.normalize("NFC", text).translate(APOSTROPHES)
    return bool(
        SUPPORTED_DAY.search(folded)
        or TIME_CUE.search(folded)
        or _EXTRA_SCHEDULE_CUE.search(folded)
        or RELATIVE_TIME_CUE.search(folded)
    )


def _parse_relative_minutes(match: re.Match) -> int | None:
    if match.group("ua_half") or match.group("en_half"):
        return 30
    if match.group("ua_one_half") or match.group("en_one_half"):
        return 90
    if match.group("ua_1h") or match.group("en_1h"):
        return 60
    if match.group("ua_1m") or match.group("en_1m"):
        return 1
    if match.group("ua_1hm") or match.group("en_1hm"):
        mins = int(match.group("ua_1hm_m") or match.group("en_1hm_m"))
        return 60 + mins if 1 <= mins <= 59 else None
    if match.group("ua_hm_h") or match.group("en_hm_h"):
        hours = int(match.group("ua_hm_h") or match.group("en_hm_h"))
        mins = int(match.group("ua_hm_m") or match.group("en_hm_m"))
        if hours <= 0 or not 1 <= mins <= 59:
            return None
        total = hours * 60 + mins
        return total if 1 <= total <= MAX_RELATIVE_MINUTES else None
    if match.group("ua_h") or match.group("en_h"):
        raw = (match.group("ua_h") or match.group("en_h")).replace(",", ".")
        hours_f = float(raw)
        if hours_f <= 0:
            return None
        total_f = hours_f * 60.0
        total = round(total_f)
        if abs(total_f - total) > 1e-6 or not 1 <= total <= MAX_RELATIVE_MINUTES:
            return None
        return total
    if match.group("ua_m") or match.group("en_m"):
        mins = int(match.group("ua_m") or match.group("en_m"))
        return mins if 1 <= mins <= MAX_RELATIVE_MINUTES else None
    if match.group("ua_sh") or match.group("en_sh"):
        word = normalize_text(match.group("ua_sh") or match.group("en_sh"))
        hours = _SPOKEN_REL_HOURS.get(word, 0)
        return hours * 60 if 1 <= hours * 60 <= MAX_RELATIVE_MINUTES else None
    if match.group("ua_sm") or match.group("en_sm"):
        word = normalize_text(match.group("ua_sm") or match.group("en_sm"))
        mins = _SPOKEN_REL_MINUTES.get(word, 0)
        return mins if 1 <= mins <= MAX_RELATIVE_MINUTES else None
    return None


def compute_relative_deadline(
    delta_minutes: int,
    local_date: str,
    local_time: str,
    local_timezone: str | None = None,
) -> tuple[str, str] | None:
    """Compute exact (due_date, due_time) from local clock + elapsed minutes across midnight/DST."""
    if not 1 <= delta_minutes <= MAX_RELATIVE_MINUTES:
        return None
    try:
        base_date = date.fromisoformat(local_date)
        hour_s, minute_s = local_time.split(":")
        hour, minute = int(hour_s), int(minute_s)
        if not (0 <= hour <= 23 and 0 <= minute <= 59):
            return None
        if local_timezone:
            tz = ZoneInfo(local_timezone)
            base_utc = datetime(base_date.year, base_date.month, base_date.day, hour, minute, tzinfo=tz).astimezone(
                timezone.utc
            )
            target = (base_utc + timedelta(minutes=delta_minutes)).astimezone(tz)
        else:
            target = datetime(base_date.year, base_date.month, base_date.day, hour, minute) + timedelta(
                minutes=delta_minutes
            )
    except (ValueError, OverflowError, ZoneInfoNotFoundError):
        return None
    return target.date().isoformat(), f"{target.hour:02d}:{target.minute:02d}"


def resolve_relative_deadline(
    text: str,
    local_date: str | None,
    local_time: str | None,
    local_timezone: str | None = None,
) -> tuple[str, str] | None:
    """Resolve one unambiguous relative time expression against the browser's current local clock."""
    if not local_date or not local_time:
        return None
    folded = unicodedata.normalize("NFC", text).translate(APOSTROPHES)
    if UNSUPPORTED_DATE.search(folded):
        return None
    cues = list(RELATIVE_TIME_CUE.finditer(folded))
    matches = list(RELATIVE_TIME_EXPR.finditer(folded))
    if len(cues) != 1 or len(matches) != 1 or cues[0].span() != matches[0].span():
        return None
    r0, r1 = matches[0].span()
    outside = folded[:r0] + "\x1f" * (r1 - r0) + folded[r1:]
    if SUPPORTED_DAY.search(outside) or TIME_CUE.search(outside):
        return None
    delta = _parse_relative_minutes(matches[0])
    if delta is None:
        return None
    return compute_relative_deadline(delta, local_date, local_time, local_timezone)


def is_schedule_only_fragment(text: str) -> bool:
    """Return True if text contains only a schedule reply (relative time, day, clock time, or AM/PM period)."""
    cleaned = _clean_fragment(unicodedata.normalize("NFC", text).translate(APOSTROPHES).rstrip("?.…!"))
    if not cleaned:
        return False
    if _PERIOD_ONLY_FRAGMENT.fullmatch(cleaned):
        return True
    rest = RELATIVE_TIME_EXPR.sub(" ", cleaned)
    rest = SUPPORTED_DAY.sub(" ", rest)
    rest = TIME_EXPR.sub(" ", rest)
    rest = TIME_CUE.sub(" ", rest)
    rest = re.sub(r"\b(?:на|о|об|в|у|at|for|in|через|за)\b", " ", rest, flags=re.I)
    return not _clean_fragment(rest.strip(" ,.:"))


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


def parse_demo_schedule(
    raw_text: str,
    local_date: str,
    *,
    local_time: str | None = None,
    local_timezone: str | None = None,
    allow_title_before_time: bool = False,
) -> CreateTodo | None:
    """Parse one local day/time or relative offset and one title for Demo review."""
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

    # Relative time path: 'піти в зал через півтори години', 'in 90 minutes', etc.
    if RELATIVE_TIME_CUE.search(folded):
        if local_time is None:
            return None
        cues = list(RELATIVE_TIME_CUE.finditer(folded))
        rel_matches = list(RELATIVE_TIME_EXPR.finditer(folded))
        if len(cues) != 1 or len(rel_matches) != 1 or cues[0].span() != rel_matches[0].span():
            return None
        r0, r1 = rel_matches[0].span()
        outside = folded[:r0] + "\x1f" * (r1 - r0) + folded[r1:]
        if SUPPORTED_DAY.search(outside) or TIME_CUE.search(outside):
            return None
        delta = _parse_relative_minutes(rel_matches[0])
        if delta is None:
            return None
        deadline = compute_relative_deadline(delta, local_date, local_time, local_timezone)
        if deadline is None:
            return None
        due_date, due_time = deadline
        before = _clean_fragment(rest[:r0])
        after = _clean_fragment(rest[r1:].rstrip(".!…"))
        gaps = [g for g in (before, after) if g]
        if len(gaps) != 1:
            return None
        title = gaps[0]
        if (
            not title
            or normalize_text(title) in _BARE_NON_TASK_TITLES
            or not any(c.isalpha() for c in title)
            or re.search(r"[0-9#№;:!?|]|\b(?:or|або|and|then|і|та|потім|напиши|написати)\b", title, re.I)
            or EXTRA_CLOCK.search(normalize_text(title))
            or has_schedule_cue(title)
            or UNSUPPORTED_DATE.search(normalize_text(title))
        ):
            return None
        return CreateTodo(action="create_todo", title=title, due_date=due_date, due_time=due_time)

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
    if not had_verb and not declarative and not allow_title_before_time:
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
        or normalize_text(title) in _BARE_NON_TASK_TITLES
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
