"""Bounded process-local retry state for private dictation. No audio is retained."""

import asyncio
from collections import OrderedDict
from contextlib import contextmanager
from dataclasses import dataclass, field
from threading import Event, Lock
from typing import TYPE_CHECKING
from uuid import UUID

if TYPE_CHECKING:
    from app.domains.baby.dictation_media import Chunk

TTL_SECONDS = 15 * 60
MAX_ENTRIES = 24
MAX_TEXT_BYTES = 512 * 1024

Key = tuple[str, str | None, tuple[int, int], UUID, bytes]
ALL_SESSIONS = object()


@dataclass
class RetryState:
    chunks: dict[int, str] = field(default_factory=dict, repr=False)
    text_bytes: int = 0
    result: str | None = field(default=None, repr=False)
    plan: tuple["Chunk", ...] | None = field(default=None, repr=False)
    retired: bool = False
    active: bool = False
    key: Key | None = field(default=None, repr=False)
    expires_at: float | None = None
    expiration: asyncio.TimerHandle | None = field(default=None, repr=False)

    def remember_chunk(self, index, text):
        size = len(text.encode("utf-8"))
        with _lock:
            if not self.retired and index not in self.chunks and self.text_bytes + size <= MAX_TEXT_BYTES:
                self.chunks[index] = text
                self.text_bytes += size
                self._renew()

    def finish(self, result):
        with _lock:
            if not self.retired and len(result.encode("utf-8")) <= MAX_TEXT_BYTES:
                self.chunks.clear()
                self.text_bytes = 0
                self.plan = None
                self.result = result
                self._renew()

    def _renew(self):
        if self.key is not None:
            loop = asyncio.get_running_loop()
            if self.expiration:
                self.expiration.cancel()
            self.expires_at = loop.time() + TTL_SECONDS
            self.expiration = loop.call_at(self.expires_at, _expire, self.key, self)

    def _discard(self):
        if self.expiration:
            self.expiration.cancel()
        self.expiration = self.expires_at = None
        self.chunks.clear()
        self.text_bytes = 0
        self.plan = self.result = None


_lock = Lock()
_entries: OrderedDict[Key, RetryState] = OrderedDict()
_uploads: dict[tuple[str, str | None], Event] = {}


def _remove(key):
    state = _entries.pop(key)
    state.retired = True
    state._discard()


def _expire(key, state):
    with _lock:
        if _entries.get(key) is state:
            if state.active:
                state._discard()
            else:
                _remove(key)


@contextmanager
def request_session(owner, session):
    key = owner, session
    invalidated = Event()
    with _lock:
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


@contextmanager
def retry_state(key, invalidated=None):
    """The route admits one request per owner. Active entries cannot be evicted by another owner."""
    loop = asyncio.get_running_loop()
    with _lock:
        state = _entries.get(key)
        if state and state.expires_at is not None and state.expires_at <= loop.time():
            _remove(key)
            state = None
        if invalidated is not None and invalidated.is_set():
            state = RetryState(retired=True)
        elif state is None:
            if len(_entries) >= MAX_ENTRIES:
                victim = next(existing for existing, value in _entries.items() if not value.active)
                _remove(victim)
            _entries[key] = state = RetryState(key=key)
        if not state.retired:
            state.active = True
            _entries.move_to_end(key)
    try:
        yield state
    finally:
        with _lock:
            if _entries.get(key) is state:
                state.active = False
                if state.expires_at is None:
                    _remove(key)
