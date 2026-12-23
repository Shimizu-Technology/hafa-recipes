"""Process-local, session-scoped retry results. No audio or partial text is kept."""

import asyncio
import time
from collections import OrderedDict
from contextlib import contextmanager
from dataclasses import dataclass, field
from threading import Event, Lock

TTL_SECONDS = 15 * 60
MAX_ENTRIES = 24
MAX_TEXT_BYTES = 128 * 1024
ALL_SESSIONS = object()
_lock = Lock()
_entries = OrderedDict()
_bindings = OrderedDict()
_uploads = {}
_ended_sessions = OrderedDict()


class RequestIDConflict(Exception):
    pass


def _request_id(key):
    owner, session, _, identifier, _ = key
    return owner, session, identifier


def _bind(key):
    now = time.monotonic()
    while _bindings and next(iter(_bindings.values()))[1] <= now:
        _bindings.popitem(last=False)
    loop_time = asyncio.get_running_loop().time()
    for saved, (_, timer) in tuple(_entries.items()):
        if timer.when() <= loop_time:
            _remove(saved)
    identifier = _request_id(key)
    previous = _bindings.get(identifier)
    if previous and previous[0] != key[-1]:
        raise RequestIDConflict()
    if not previous and any(_request_id(saved) == identifier and saved[-1] != key[-1] for saved in _entries):
        raise RequestIDConflict()
    _bindings[identifier] = (key[-1], now + TTL_SECONDS)
    _bindings.move_to_end(identifier)
    while len(_bindings) > 256:
        _bindings.popitem(last=False)


def _remove(key):
    if saved := _entries.pop(key, None):
        saved[1].cancel()


def _expire(key):
    with _lock:
        _remove(key)


@dataclass
class RetryState:
    key: tuple | None = field(default=None, repr=False)
    invalidated: Event = field(default_factory=Event, repr=False)
    result: str | None = field(default=None, repr=False)

    def finish(self, result):
        with _lock:
            if self.invalidated.is_set():
                return
            self.result = result
            if self.key is None or len(result.encode("utf-8")) > MAX_TEXT_BYTES:
                return
            _bind(self.key)
            _remove(self.key)
            while len(_entries) >= MAX_ENTRIES:
                _remove(next(iter(_entries)))
            timer = asyncio.get_running_loop().call_later(TTL_SECONDS, _expire, self.key)
            _entries[self.key] = (result, timer)


@contextmanager
def request_session(owner, session):
    key = owner, session
    invalidated = Event()
    with _lock:
        now = time.monotonic()
        while _ended_sessions and next(iter(_ended_sessions.values())) <= now:
            _ended_sessions.popitem(last=False)
        if key in _ended_sessions:
            invalidated.set()
        _uploads[key] = invalidated
    try:
        yield invalidated
    finally:
        with _lock:
            del _uploads[key]


def clear_retry_cache(owner, *, session=ALL_SESSIONS):
    def matches(key):
        return key[0] == owner and (session is ALL_SESSIONS or key[1] == session)

    with _lock:
        for key, invalidated in _uploads.items():
            if matches(key):
                invalidated.set()
        for key in tuple(_entries):
            if matches(key):
                _remove(key)
        for key in tuple(_bindings):
            if matches(key):
                _bindings.pop(key)


def end_session(owner, session):
    if session is not None:
        with _lock:
            # An already-issued bearer token may outlive the app's sign-out briefly.
            key = (owner, session)
            _ended_sessions[key] = time.monotonic() + TTL_SECONDS
            _ended_sessions.move_to_end(key)
            while len(_ended_sessions) > 256:
                _ended_sessions.popitem(last=False)
    clear_retry_cache(owner, session=session)


def retry_state(key, invalidated):
    with _lock:
        if invalidated.is_set():
            return RetryState(invalidated=invalidated)
        _bind(key)
        saved = _entries.get(key)
        if saved:
            _entries.move_to_end(key)
        return RetryState(key, invalidated, saved[0] if saved else None)
