"""One timing line per Ask question: how long each phase took, with nothing in it about who asked or what.

Production keeps WARNING and drops INFO, so the line is a warning, as ``private_request_failed`` is.
Every helper here is a no-op outside a question, and none of them can fail a request: a timing
mistake loses the line, never the answer.

On the v2 path the question check runs beside the first round, so ``question_check_ms`` and the first of
``round_ms`` overlap, and the phases and rounds can add up to more than ``total_ms``, which is wall-clock time.
``pre_model_ms`` still ends when the first model call starts. A question the check flags can still log the round
it cancelled or threw away, in ``rounds``, ``round_ms`` and ``model_calls``.
"""

import json
import logging
import re
import time
from contextlib import contextmanager
from contextvars import ContextVar

from pydantic import BaseModel, RootModel, ValidationError

logger = logging.getLogger(__name__)
EVENT = "baby_ask_timing"
# "replayed": a retry of an answered question, served from the database with no model.
OUTCOMES = frozenset({"answered", "replayed", "refused", "error", "timeout"})
# Why a fixed reply went out in place of a model answer. A fixed list: nothing a person or model wrote.
REASONS = frozenset({
    "urgent", "unavailable", "boundary", "choose_child", "question_check", "model_safety", "output_rules", "answer_check",
})
PHASES = ("pre_model", "question_check", "answer_check", "research", "publish")
UNKNOWN_TOOL = "unknown"
# Words the server chose, so a failure's reason can never carry what a person or model wrote.
_CLASS = re.compile(r"[A-Z][A-Za-z0-9_]{0,63}")
_CODE = re.compile(r"[a-z][a-z0-9_]{0,63}")
_REASON = re.compile(r"[A-Za-z0-9_.:]{1,160}")
_current: ContextVar["AskTiming | None"] = ContextVar("baby_ask_timing", default=None)


def _ms(seconds):
    return max(0, round(seconds * 1000))


def _int(value):
    return isinstance(value, int) and not isinstance(value, bool)


class AskTiming:
    """One question's line.

    On an ``error`` or ``timeout``, ``status`` is the HTTP status the phone got, and ``reason`` is what failed first,
    from ``failure_reason``: the exception's class and its code, such as ``BudgetError:workouts_ai_usage_invalid`` or
    ``ProviderUnavailable:ValidationError:citation_ids.too_long``. On a ``refused`` outcome ``reason`` is one of
    ``REASONS``. Neither ever holds what a person or model wrote.
    """

    def __init__(self, clock=time.monotonic):
        self.clock = clock
        self.started = clock()
        self.path = self.outcome = self.reason = self.status = self.failure = None
        self.attempts = 1
        self.phases, self.open = {}, {}
        self.rounds, self.tools = [], []
        self.model_calls = self.input_tokens = self.cached_tokens = 0
        self.usage_seen = False
        self.ref_retry = False
        self.reworded = False
        # When the current attempt started waiting for its first model call; None once it reached one.
        self.awaiting_model = self.started

    def restart(self):
        """A retry after the library changed: the same question, so the clock runs on, but its outcome is the retry's."""
        self.attempts += 1
        self.outcome = self.reason = self.status = self.failure = None
        self.close()
        now = self.clock()
        self.reached_model(now)  # A first attempt that never reached a model keeps its time.
        self.awaiting_model = now

    def reached_model(self, now):
        if self.awaiting_model is not None:
            self.add("pre_model", now - self.awaiting_model)
            self.awaiting_model = None

    def add(self, phase, seconds):
        self.phases[phase] = self.phases.get(phase, 0) + _ms(seconds)

    def close(self):
        for phase, start in list(self.open.items()):
            self.add(phase, self.clock() - start)
        self.open.clear()

    def fields(self):
        self.close()
        now = self.clock()
        # An attempt that never reached a model spent all its time before one.
        self.reached_model(now)
        total = _ms(now - self.started)
        fields = {
            "event": EVENT,
            "path": self.path,
            "outcome": self.outcome if self.outcome in OUTCOMES else "error",
            "total_ms": total,
            "attempts": self.attempts,
            "rounds": len(self.rounds),
            "round_ms": list(self.rounds),
            "tools": len(self.tools),
            "tool_ms": [{"name": name, "ms": ms} for name, ms in self.tools],
            "model_calls": self.model_calls,
            **{f"{phase}_ms": self.phases.get(phase) for phase in PHASES},
        }
        if fields["outcome"] == "refused" and self.reason in REASONS:
            fields["reason"] = self.reason
        if self.ref_retry:
            fields["ref_retry"] = True
        if self.reworded:
            fields["reworded"] = True
        if fields["outcome"] == "error" and _int(self.status):
            fields["status"] = self.status
        if fields["outcome"] in {"error", "timeout"} and isinstance(self.failure, str) and _REASON.fullmatch(self.failure):
            fields["reason"] = self.failure
        if self.usage_seen:
            fields["input_tokens"] = self.input_tokens
            fields["cached_tokens"] = self.cached_tokens
            fields["cached_share"] = round(self.cached_tokens / self.input_tokens, 3) if self.input_tokens else None
        return fields


def current():
    return _current.get()


def _quietly(action):
    try:
        timing = _current.get()
        if timing is not None:
            action(timing)
    except Exception:  # noqa: BLE001 - timing never fails a question.
        pass


def _clock():
    """Now, on the current question's clock, or None outside one."""
    try:
        timing = _current.get()
        return timing.clock() if timing is not None else None
    except Exception:  # noqa: BLE001
        return None


@contextmanager
def question():
    """Time one question. A retry inside it (ContextChanged) joins the same line instead of writing a second one."""
    try:
        outer = _current.get()
        if outer is not None:
            outer.restart()
    except Exception:  # noqa: BLE001
        outer = None
    if outer is not None:
        yield outer
        return
    timing = token = None
    try:
        timing = AskTiming()
        token = _current.set(timing)
    except Exception:  # noqa: BLE001
        pass
    try:
        yield timing
    except BaseException as failure:
        # A timeout already noted before it became a generic 503 stays a timeout.
        if getattr(timing, "outcome", None) != "timeout":
            failed(failure)
        raise
    else:
        _quietly(lambda timing: timing.outcome or setattr(timing, "outcome", "answered"))
    finally:
        emit(timing)
        try:
            if token is not None:
                _current.reset(token)
        except Exception:  # noqa: BLE001
            pass


def emit(timing):
    try:
        if timing is not None:
            logger.warning("%s %s", EVENT, json.dumps(timing.fields(), separators=(",", ":"), sort_keys=True))
    except Exception:  # noqa: BLE001 - a broken log line never fails a request.
        pass


def set_path(path):
    _quietly(lambda timing: setattr(timing, "path", path if path in {"v1", "v2"} else None))


def refused(reason):
    def mark(timing):
        timing.outcome, timing.reason = "refused", reason

    _quietly(mark)


# A placeholder _REASON allows, where a name isn't the server's own.
_UNNAMED = "_"


def _named(title):
    """Every model with this class name: the error carries only its title."""
    found, waiting = set(), [BaseModel]
    while waiting:
        for model in waiting.pop().__subclasses__():
            waiting.append(model)
            if model.__name__ == title:
                found.add(model)
    return found


def _declared(models, name):
    """Whether ``name`` is plainly a field every model with that title declares: by its own name, with no other field
    aliased to it, and not a ``RootModel``'s ``root``, which wraps data rather than naming it."""
    return bool(models) and isinstance(name, str) and bool(_CODE.fullmatch(name)) and all(
        not issubclass(model, RootModel) and name in model.model_fields
        and not any(other != name and name in (field.alias, field.validation_alias) for other, field in model.model_fields.items())
        for model in models)


def _validation_code(failure):
    """The broken top-level field and how it broke, by the schema's own names: never the input that broke it.

    Only the first path segment can be named, and only when it is plainly a field the failing model declares. Everything
    below it (a list index, a dict key, a word or a number such as a date or a phone number, a key the model added) is
    ``_``, however the schema nests: the error type says how it broke, and the field says where.
    """
    errors = failure.errors(include_url=False, include_context=False, include_input=False)
    if not errors:
        return None
    first = errors[0]
    kind = first.get("type")
    kind = kind if isinstance(kind, str) and _CODE.fullmatch(kind) else _UNNAMED
    location = list(first.get("loc", ()))[:4]
    if not location:
        return kind
    extra = kind == "extra_forbidden" and len(location) == 1
    head = location[0] if not extra and _declared(_named(failure.title), location[0]) else _UNNAMED
    return ".".join([head, *[_UNNAMED] * (len(location) - 1), kind])


def failure_reason(failure):
    """What failed, as ``Class`` or ``Class:code``: never a message, which may quote a person, a record or a model.

    The code is a ``BudgetError``'s, an ``HTTPException`` detail's own ``code``, the field and error type of a
    ``ValidationError``, or a provider failure's ``ask_reason``, which is this same function's word for what it stood in for.
    """
    try:
        from fastapi import HTTPException

        from app.domains.workouts.budget import BudgetError

        kind = type(failure).__name__
        kind = kind if _CLASS.fullmatch(kind) else "Exception"
        code = None
        if isinstance(failure, ValidationError):
            code = _validation_code(failure)
        elif isinstance(getattr(failure, "ask_reason", None), str):
            code = failure.ask_reason if _REASON.fullmatch(failure.ask_reason) else None
        elif isinstance(failure, BudgetError) and isinstance(failure.code, str) and _CODE.fullmatch(failure.code):
            code = failure.code  # One of its fixed codes.
        elif isinstance(failure, HTTPException) and isinstance(failure.detail, dict):
            detail_code = failure.detail.get("code")
            code = detail_code if isinstance(detail_code, str) and _CODE.fullmatch(detail_code) else None
        elif _int(status := getattr(getattr(failure, "response", None), "status_code", None)):
            code = f"http_{status}"  # httpx.HTTPStatusError: the provider's status, never its body.
        reason = f"{kind}:{code}" if code else kind
        return reason if _REASON.fullmatch(reason) else kind
    except Exception:  # noqa: BLE001 - a reason is a nicety; the line still goes out.
        return None


def failed(failure):
    """Called where the failure is still itself, before it becomes a generic 503.

    The status is the last one recorded, which is what the phone got. The reason is the first, which is what went wrong:
    the generic 503 that follows never replaces it.
    """
    def mark(timing):
        if timing.failure is None:
            timing.failure = failure_reason(failure)
        if isinstance(failure, TimeoutError):
            timing.outcome = "timeout"
            return
        timing.outcome = "error"
        status = getattr(failure, "status_code", None)
        timing.status = status if _int(status) else None

    _quietly(mark)


def replayed():
    """A retry of a question already answered: the stored answer went back, and no model ran."""
    _quietly(lambda timing: setattr(timing, "outcome", "replayed"))


def ref_retry():
    _quietly(lambda timing: setattr(timing, "ref_retry", True))


def reworded():
    """A second try at a draft about her entries that the harm check stopped."""
    _quietly(lambda timing: setattr(timing, "reworded", True))


def published_outcome(published, result):
    """A checked answer that came back as a fixed reply was refused. Its flags say at which step."""
    def mark(timing):
        from app.domains.baby.ask_safety import ANSWERED_TIERS, MESSAGES

        if not isinstance(published, dict):
            return
        # On the new path "call the doctor" goes above an answer; old Ask still sends it alone.
        if published.get("fixed_tier") or getattr(result, "safety", None) in MESSAGES.keys() - ANSWERED_TIERS:
            refused("model_safety")
        elif published.get("check_failed") or published.get("check_replaced"):
            refused("answer_check")
        elif published.get("replaced") or published.get("unconfirmed"):
            refused("output_rules")

    _quietly(mark)


def begin(name):
    """Start a phase that runs until the question ends, however it ends."""
    def mark(timing):
        if name in PHASES and name not in timing.open:
            timing.open[name] = timing.clock()

    _quietly(mark)


def model_starting():
    """Everything up to here was before any model: the question's own reads, gates and saves."""
    def mark(timing):
        timing.reached_model(timing.clock())

    _quietly(mark)


@contextmanager
def phase(name):
    """Time a named phase. Whatever happens inside still happens: only the timing is guarded."""
    start = _clock() if name in PHASES else None
    try:
        yield
    finally:
        if start is not None:
            _quietly(lambda timing: timing.add(name, timing.clock() - start))


@contextmanager
def model_round():
    start = _clock()
    try:
        yield
    finally:
        if start is not None:
            _quietly(lambda timing: timing.rounds.append(_ms(timing.clock() - start)))


@contextmanager
def tool(name, known=()):
    """A tool, by its name only, and only a name the server offers: the model can ask for any string."""
    try:
        label = name if isinstance(name, str) and name in known else UNKNOWN_TOOL
    except Exception:  # noqa: BLE001
        label = UNKNOWN_TOOL
    start = _clock()
    try:
        yield
    finally:
        if start is not None:
            _quietly(lambda timing: timing.tools.append((label, _ms(timing.clock() - start))))


def usage(data):
    """Token counts from a provider reply, Responses or Chat Completions. Never the reply itself."""
    def add(timing):
        timing.model_calls += 1
        counts = data.get("usage") if isinstance(data, dict) else None
        if not isinstance(counts, dict):
            return
        total = counts.get("input_tokens", counts.get("prompt_tokens"))
        details = counts.get("input_tokens_details") or counts.get("prompt_tokens_details") or {}
        cached = details.get("cached_tokens", 0) if isinstance(details, dict) else 0
        if _int(total):
            timing.usage_seen = True
            timing.input_tokens += total
            timing.cached_tokens += cached if _int(cached) else 0

    _quietly(add)
