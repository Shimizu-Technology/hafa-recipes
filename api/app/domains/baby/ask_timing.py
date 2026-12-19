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
import time
from contextlib import contextmanager
from contextvars import ContextVar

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
_current: ContextVar["AskTiming | None"] = ContextVar("baby_ask_timing", default=None)


def _ms(seconds):
    return max(0, round(seconds * 1000))


def _int(value):
    return isinstance(value, int) and not isinstance(value, bool)


class AskTiming:
    def __init__(self, clock=time.monotonic):
        self.clock = clock
        self.started = clock()
        self.path = self.outcome = self.reason = self.status = None
        self.attempts = 1
        self.phases, self.open = {}, {}
        self.rounds, self.tools = [], []
        self.model_calls = self.input_tokens = self.cached_tokens = 0
        self.usage_seen = False
        # When the current attempt started waiting for its first model call; None once it reached one.
        self.awaiting_model = self.started

    def restart(self):
        """A retry after the library changed: the same question, so the clock runs on, but its outcome is the retry's."""
        self.attempts += 1
        self.outcome = self.reason = self.status = None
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
        if fields["outcome"] == "error" and _int(self.status):
            fields["status"] = self.status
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


def failed(failure):
    """Called where the failure is still itself, before it becomes a generic 503."""
    def mark(timing):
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


def published_outcome(published, result):
    """A checked answer that came back as a fixed reply was refused. Its flags say at which step."""
    def mark(timing):
        from app.domains.baby.ask_safety import MESSAGES

        if not isinstance(published, dict):
            return
        if getattr(result, "safety", None) in MESSAGES:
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
