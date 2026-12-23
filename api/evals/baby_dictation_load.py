r"""Compare the shared API's Recipes count latency with six concurrent dictations.

From the repo root, prepare a disposable Linux image with no application credentials:

    docker build -t hafa-dictation-load -f - api <<'DOCKERFILE'
    FROM ghcr.io/astral-sh/uv:python3.12-bookworm-slim
    RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg
    WORKDIR /api
    COPY pyproject.toml uv.lock README.md ./
    RUN uv sync --locked --no-dev --no-install-project
    DOCKERFILE
    docker run --rm --network=none --cpus=0.5 --memory=512m --memory-swap=512m \
      -v "$PWD/api:/src:ro" -w /src hafa-dictation-load \
      /api/.venv/bin/python -m evals.baby_dictation_load

Uses actual routes and media processing, with fake DB, auth, admission and provider.
The same event loop drives a steady 20 Recipes requests/s in both phases.
"""

import asyncio
import math
import os
from collections import Counter
from contextlib import asynccontextmanager
from pathlib import Path
from statistics import median
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import httpx
from fastapi import Request


async def benchmark():
    peak_file = Path("/sys/fs/cgroup/memory.peak")
    if not peak_file.is_file():
        raise SystemExit("Run the benchmark in the documented Linux cgroup v2 container.")
    os.environ.update(
        ENVIRONMENT="development", DATABASE_URL="postgresql://localhost/hafa_dictation_load_unused",
        OPENAI_API_KEY="synthetic", BABY_DEVELOPMENT_AI_API_KEY="synthetic",
        ALLOW_PAID_AI_IN_DEVELOPMENT="true", AI_DISABLED_CAPABILITIES="", SENTRY_DSN="",
        BABY_API_ENABLED="true", BABY_AI_ENABLED="true", BABY_DICTATION_ENABLED="true",
    )
    from app.auth import get_optional_user
    from app.db import database, get_db
    from app.domains.baby import budget, dictation, media, provider
    from app.domains.baby.security import require_baby_user
    from app.main import app

    class Database:
        async def get(self, *_):
            return SimpleNamespace(status="active", profile={"ai_consent": True}, generation=1, consent_epoch=1)

        async def rollback(self):
            pass

        async def execute(self, _):
            return SimpleNamespace(scalar=lambda: 1)

    db = Database()

    async def identity(request: Request):
        return SimpleNamespace(id=request.headers["x-fixture-owner"], clerk_session_id="synthetic")

    async def dependency():
        return db

    @asynccontextmanager
    async def check():
        yield db

    class TranscriptionTransport(httpx.AsyncBaseTransport):
        async def handle_async_request(self, request):
            async for _ in request.stream:
                pass
            await asyncio.sleep(2)
            return httpx.Response(200, json={"text": "Juniper."})

    class MeasuredMediaSlot(asyncio.Semaphore):
        def __init__(self):
            super().__init__(1)
            self.holds = []

        async def acquire(self):
            await super().acquire()
            self.started = asyncio.get_running_loop().time()
            return True

        def release(self):
            self.holds.append(asyncio.get_running_loop().time() - self.started)
            super().release()

    media_slot = MeasuredMediaSlot()
    refusals = Counter()
    app.dependency_overrides.update({get_db: dependency, require_baby_user: identity,
                                     get_optional_user: lambda: None})
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url="http://fixture") as client:
        async def traffic(done=None):
            loop = asyncio.get_running_loop()
            start = loop.time()
            samples = []
            while len(samples) < 20 * 20 or (done is not None and not done.is_set()):
                scheduled = start + len(samples) / 20
                await asyncio.sleep(max(0, scheduled - loop.time()))
                (await client.get("/api/recipes/discover/count")).raise_for_status()
                samples.append((loop.time() - scheduled) * 1000)
            ordered = sorted(samples)
            return median(samples), ordered[math.ceil(0.95 * len(samples)) - 1]

        async def part(path, index):
            identifier = str(uuid4())
            statuses = []
            for _ in range(5):
                with path.open("rb") as audio:
                    response = await client.post(
                        "/api/v1/baby/dictation", headers={"x-fixture-owner": f"fixture-{index}"},
                        data={"request_id": identifier}, files={"file": ("fixture.m4a", audio, "audio/mp4")},
                    )
                statuses.append(response.status_code)
                if response.status_code != 429:
                    return statuses
                # The fixture uses distinct owners and bypasses budget admission.
                # The media queue is the only source of a 429 in this run.
                retry_after = int(response.headers["Retry-After"])
                refusals[retry_after] += 1
                await asyncio.sleep(max(1, min(30, retry_after)))
            return statuses

        with (
            TemporaryDirectory(prefix="hafa-dictation-load-") as directory,
            patch.object(database, "AsyncSessionLocal", check),
            patch.object(dictation, "_media_slot", media_slot),
            patch.object(budget, "reserve", AsyncMock(return_value=True)),
            patch.object(budget, "record_settlement", AsyncMock(return_value=True)),
            patch.object(provider.httpx, "AsyncHTTPTransport", lambda **_: TranscriptionTransport()),
            patch("app.ai_governance.record_ai_invocation", AsyncMock()),
        ):
            clip = Path(directory) / "fixture.m4a"
            await media.command("ffmpeg", [
                "-v", "error", "-f", "lavfi", "-i", "anoisesrc=color=pink:sample_rate=48000:amplitude=0.05",
                "-ac", "1", "-t", str(dictation.MAX_SECONDS), "-c:a", "aac", "-b:a", "96k", str(clip),
            ], timeout=90)
            padding = dictation.MAX_BYTES - clip.stat().st_size
            if padding < 8:
                raise RuntimeError("Cannot pad fixture to the exact upload ceiling")
            with clip.open("ab") as audio:
                audio.write(padding.to_bytes(4, "big") + b"free")
                audio.truncate(dictation.MAX_BYTES)
            print(f"Fixture: {dictation.MAX_SECONDS} seconds, {clip.stat().st_size} bytes", flush=True)

            baseline = await traffic()
            print(f"Recipes baseline p50 {baseline[0]:.2f} ms, p95 {baseline[1]:.2f} ms", flush=True)
            done = asyncio.Event()

            async def load():
                try:
                    return await asyncio.gather(*(part(clip, i) for i in range(6)))
                finally:
                    done.set()

            loaded, parts = await asyncio.gather(traffic(done), load())
            print(f"Recipes with dictation p50 {loaded[0]:.2f} ms, p95 {loaded[1]:.2f} ms")
            print(f"Dictation status counts: {dict(Counter(status for trace in parts for status in trace))}")
            print(f"Media queue refusals: {sum(refusals.values())} (by Retry-After seconds: {dict(refusals)})")
            holds = sorted(media_slot.holds)
            if holds:
                p95 = holds[math.ceil(0.95 * len(holds)) - 1]
                print(f"Media slot hold ({len(holds)}): p50 {median(holds):.2f}s, p95 {p95:.2f}s, max {holds[-1]:.2f}s")
            peak = int(peak_file.read_text())
            print(f"Container peak including fixture generation: {peak / 2**20:.1f} MiB")
            if any(trace[-1] != 200 for trace in parts):
                raise RuntimeError("At least one dictation part did not return 200")


if __name__ == "__main__":
    asyncio.run(benchmark())
