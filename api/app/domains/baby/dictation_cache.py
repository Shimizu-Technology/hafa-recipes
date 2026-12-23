"""Bounded process-local retry state for private dictation. No audio is retained."""

import asyncio
from collections import OrderedDict
from contextlib import contextmanager
from dataclasses import dataclass, field
from threading import Lock
from typing import TYPE_CHECKING
from uuid import UUID

if TYPE_CHECKING:
    from app.domains.baby.dictation_media import Chunk

TTL_SECONDS = 15 * 60
MAX_ENTRIES = 24
MAX_TEXT_BYTES = 512 * 1024

Key = tuple[str, str | None, tuple[int, int], UUID, bytes]


@dataclass
class RetryState:
    chunks: dict[int, str] = field(default_factory=dict, repr=False)
    text_bytes: int = 0
    result: str | None = field(default=None, repr=False)
    plan: tuple["Chunk", ...] | None = field(default=None, repr=False)
    retired: bool = False
    version: int = 0
    expires_at: float | None = None
    expiration: asyncio.TimerHandle | None = field(default=None, repr=False)

    def remember_chunk(self, index, text):
        size = len(text.encode("utf-8"))
        if not self.retired and index not in self.chunks and self.text_bytes + size <= MAX_TEXT_BYTES:
            self.chunks[index] = text
            self.text_bytes += size
            self.version += 1

    def finish(self, result):
        if not self.retired and len(result.encode("utf-8")) <= MAX_TEXT_BYTES:
            self.chunks.clear()
            self.plan = None
            self.result = result
            self.version += 1


_lock = Lock()
_entries: OrderedDict[Key, RetryState] = OrderedDict()


def _remove(key):
    state = _entries.pop(key)
    if state.expiration:
        state.expiration.cancel()
    state.retired = True
    state.chunks.clear()
    state.plan = None
    state.result = None


def _expire(key, state):
    with _lock:
        if _entries.get(key) is state:
            _remove(key)


def clear_retry_cache(owner, *, session=None):
    with _lock:
        for key in tuple(_entries):
            if key[0] == owner and (session is None or key[1] == session):
                _remove(key)


@contextmanager
def retry_state(key):
    """The route admits one request per owner. Active entries cannot be evicted by another owner."""
    loop = asyncio.get_running_loop()
    with _lock:
        state = _entries.get(key)
        if state and state.expires_at is not None and state.expires_at <= loop.time():
            _remove(key)
            state = None
        if state is None:
            if len(_entries) >= MAX_ENTRIES:
                victim = next(existing for existing, value in _entries.items() if value.expiration)
                _remove(victim)
            _entries[key] = state = RetryState()
        elif state.expiration:
            state.expiration.cancel()
            state.expiration = None
        _entries.move_to_end(key)
        version = state.version
    try:
        yield state
    finally:
        with _lock:
            if _entries.get(key) is state:
                if state.expires_at is None or state.version != version:
                    state.expires_at = loop.time() + TTL_SECONDS
                state.expiration = loop.call_later(max(0, state.expires_at - loop.time()), _expire, key, state)
