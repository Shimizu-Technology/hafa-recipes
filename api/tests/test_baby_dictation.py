"""Synthetic dictation and its privacy, admission and cancellation boundaries."""

import asyncio
import shutil
from contextlib import asynccontextmanager
from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest
from fastapi import HTTPException, Request
from sqlalchemy import select
from starlette.requests import ClientDisconnect

from app.ai_governance import ai_request_context
from app.domains.baby import budget, dictation, dictation_media, media, provider
from app.domains.baby.models import BabyAIAdmission
from tests import test_baby_integration as integration

baby_api = integration.baby_api
API = "/api/v1/baby"
M4A = b"\x00\x00\x00\x18ftypM4A " + b"synthetic AAC"


def test_chunk_boundaries_and_order():
    chunks = list(dictation_media.split_audio(210, [(66, 68)]))
    assert [(c.start, c.end, c.overlap) for c in chunks] == [
        (0, 67, False), (67, 145, False), (139, 210, True),
    ]
    assert dictation_media.join_transcripts(chunks, [
        "Juniper is awake.", "I started at 7:15", "at 7:15, then set a timer.",
    ]) == "Juniper is awake. I started at 7:15, then set a timer."
    with pytest.raises(provider.ProviderUnavailable):
        dictation_media.join_transcripts(chunks, ["First.", "Something else.", "Timer."])
    assert not dictation_media.audible(chunks[1], [(67, 145)])
    assert dictation_media.join_transcripts(chunks, ["First.", "", "Last."]) == "First. Last."
    longest = list(dictation_media.split_audio(7200, []))
    assert longest[-1].end == 7200
    assert max(chunk.seconds for chunk in longest) == 81
    assert len(longest) == 96
    assert budget.upper_bound(budget.DICTATION_CAPABILITY, "gpt-transcribe",
                              dictation_chunks=tuple(chunk.seconds + 0.2 for chunk in longest) * 2) == 1_728_000
    with pytest.raises(budget.BudgetError, match="model_unpriced"):
        budget.upper_bound(budget.DICTATION_CAPABILITY, "whisper-1", dictation_chunks=(60,))


@pytest.mark.skipif(not shutil.which("ffmpeg") or not shutil.which("ffprobe"), reason="FFmpeg required")
async def test_synthetic_aac_probe_and_split(tmp_path):
    source = tmp_path / "recording.m4a"
    await media.command("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=400",
                                   "-t", "2", "-c:a", "aac", str(source)])
    duration = await media.probe(source, mime="audio/mp4", mono_aac=True)
    decoded, silences = await dictation_media.inspect_audio(source, duration)
    assert 2 <= decoded < 2.05 and silences == []
    chunk = tmp_path / "chunk.m4a"
    await dictation_media.write_chunk(source, dictation_media.Chunk(0.5, 1.5, False), chunk)
    assert await media.probe(chunk, mime="audio/mp4", mono_aac=True) == pytest.approx(1, abs=0.04)

    quiet = tmp_path / "quiet.m4a"
    await media.command("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "anullsrc=cl=mono",
                                   "-t", "2", "-c:a", "aac", str(quiet)])
    seconds, silences = await dictation_media.inspect_audio(quiet, 2)
    assert not dictation_media.audible(dictation_media.Chunk(0, seconds, False), silences)


async def test_streamed_size_and_cleanup(tmp_path, monkeypatch):
    monkeypatch.setattr(dictation, "MAX_BYTES", 3)
    received = iter([b'--test\r\nContent-Disposition: form-data; name="file"; filename="synthetic.m4a"\r\n\r\n',
                     b"ab", b"cd", b"the server should never read this"])

    async def receive():
        return {"type": "http.request", "body": next(received), "more_body": True}

    request = Request({"type": "http", "headers": [(b"content-type", b"multipart/form-data; boundary=test")]}, receive)
    path = tmp_path / "recording.m4a"
    with pytest.raises(HTTPException) as stopped:
        await dictation.upload(request, path)
    assert stopped.value.detail["code"] == "dictation_too_long"
    assert next(received) == b"the server should never read this"


@pytest.mark.parametrize(("text", "languages"), [
    ("", []), ("[silence]", [{"code": "en"}]), ("Thank you for watching.", [{"code": "en"}]),
    (provider.DICTATION_PROMPT, [{"code": "en"}]), ("Feeding, diaper, pumping.", []),
])
async def test_provider_discards_recognized_noise_and_prompt_echo(tmp_path, monkeypatch, text, languages):
    path = tmp_path / "synthetic.m4a"
    path.write_bytes(M4A)
    settings = SimpleNamespace(
        environment="production", openai_api_key="synthetic", baby_api_enabled=True, baby_ai_enabled=True,
        baby_dictation_enabled=True, baby_dictation_model="gpt-transcribe", is_ai_capability_enabled=lambda _: True,
    )
    monkeypatch.setattr(provider, "get_settings", lambda: settings)

    async def record(**values):
        assert values["error_code"] == "dictation_no_speech"
        assert values["response"] is None

    monkeypatch.setattr("app.ai_governance.record_ai_invocation", record)
    monkeypatch.setattr(provider.httpx, "AsyncHTTPTransport", lambda **_: httpx.MockTransport(
        lambda _: httpx.Response(200, json={"text": text, "languages": languages})))
    assert await provider.BabyProvider().dictate(path) == ""


@pytest.fixture
async def api(baby_api, tmp_path, monkeypatch):
    monkeypatch.setattr(budget, "AsyncSessionLocal", baby_api.sessions)
    monkeypatch.setattr("app.db.AsyncSessionLocal", baby_api.sessions)
    settings = SimpleNamespace(
        environment="production", openai_api_key="synthetic", baby_api_enabled=True, baby_ai_enabled=True,
        baby_dictation_enabled=True, baby_dictation_model="gpt-transcribe", is_ai_capability_enabled=lambda _: True,
        transcription_model="whisper-1", ai_model_pricing={},
    )
    monkeypatch.setattr(provider, "get_settings", lambda: settings)
    monkeypatch.setattr(budget, "get_settings", lambda: settings)
    monkeypatch.setattr(dictation.tempfile, "tempdir", str(tmp_path))
    test = SimpleNamespace(api=baby_api, duration=160, silence=[], settings=settings, root=tmp_path)

    async def probe(*args, **kwargs):
        return test.duration

    async def inspect(*args, **kwargs):
        return test.duration, test.silence

    async def split(source, chunk, output):
        output.write_bytes(f"clip at {chunk.start}".encode())

    monkeypatch.setattr(media, "probe", probe)
    monkeypatch.setattr(dictation_media, "inspect_audio", inspect)
    monkeypatch.setattr(dictation_media, "write_chunk", split)
    return test


async def consent(api):
    assert (await api.api.client.patch(API + "/profile", headers=integration.GEN,
                                      json={"ai_consent": True})).status_code == 200


async def post(api, request_id=None, audio=M4A, **kwargs):
    return await api.api.client.post(API + "/dictation", data={"request_id": str(request_id or uuid4())},
                                     files={"file": ("synthetic.m4a", audio, "audio/mp4")}, **kwargs)


@integration.pytestmark
async def test_gates_and_bounds(api, monkeypatch):
    api.settings.baby_dictation_enabled = False
    assert (await post(api)).json()["detail"]["code"] == "dictation_unavailable"
    api.settings.baby_dictation_enabled = True
    bootstrap = (await api.api.client.get(API + "/bootstrap")).json()
    assert bootstrap["dictation"] == {"available": True, "max_seconds": 7200, "max_bytes": 37748736}
    assert (await post(api)).json()["detail"]["code"] == "ai_consent_required"
    assert (await post(api, headers={"X-Hafa-Account-ID": "other"})).status_code == 409
    await consent(api)
    assert (await post(api, request_id="invalid")).json()["detail"]["code"] == "dictation_unreadable"
    assert (await post(api, audio=b"invalid")).json()["detail"]["code"] == "dictation_unreadable"
    api.duration = 7200.01
    assert (await post(api)).json()["detail"]["code"] == "dictation_too_long"
    api.duration, api.silence = 160, [(0, 160)]
    assert (await post(api)).json()["detail"]["code"] == "dictation_no_speech"
    api.silence = []
    monkeypatch.setattr(budget, "OWNER_DAILY_CAP", 1)
    assert (await post(api)).json()["detail"]["code"] == provider.DAILY_LIMIT_CODE
    api.settings.baby_dictation_model = "unpriced"
    assert (await post(api)).json()["detail"]["code"] == "dictation_unavailable"
    assert list(api.root.iterdir()) == []


@integration.pytestmark
async def test_full_text_order_and_idempotent_charge(api, monkeypatch, caplog):
    await consent(api)
    api.silence = [(73, 75), (146, 148)]
    calls = []
    long_text = "Juniper. " * 600
    async def openai(request):
        body = await request.aread()
        assert b"gpt-transcribe" in body and b"verbose_json" not in body and b"milliliters" in body
        clip = float(body.split(b"clip at ")[1].split(b"\r\n", 1)[0])
        calls.append(clip)
        if clip == 0:
            await asyncio.sleep(0.03)
        text = {0: long_text, 74: "At 7:15, I measured 2.5 ounces.", 147: "I wrote down 75 mL."}[clip]
        return httpx.Response(200, json={"text": f" {text} ", "languages": [{"code": "en"}]})

    monkeypatch.setattr(provider.httpx, "AsyncHTTPTransport", lambda **_: httpx.MockTransport(openai))
    request_id = uuid4()
    result = await post(api, request_id)
    assert result.status_code == 200, result.text
    assert result.json() == {"request_id": str(request_id),
                             "text": long_text + "At 7:15, I measured 2.5 ounces. I wrote down 75 mL."}
    assert result.headers["cache-control"] == "private, no-store"
    replay = await post(api, request_id)
    assert replay.status_code == 503 and replay.json()["detail"]["code"] == "dictation_unavailable"
    assert sorted(calls) == [0, 74, 147]
    async with api.api.sessions() as db:
        rows = (await db.scalars(select(BabyAIAdmission))).all()
    assert [(r.capability, r.reserved_microusd) for r in rows] == [("baby_dictation", 22500)]
    assert "Juniper" not in caplog.text and list(api.root.iterdir()) == []


@integration.pytestmark
async def test_partial_failure_retries_once_and_cancellation_cleans_chunks(api, monkeypatch):
    await consent(api)
    entered = asyncio.Event()
    attempts = []

    async def partial(self, path, *, use_hint):
        attempts.append(path.name)
        if path.name == "chunk-1.m4a":
            raise provider.ProviderBusy()
        return "Juniper."

    monkeypatch.setattr(provider.BabyProvider, "dictate", partial)
    result = await post(api)
    assert result.status_code == 503 and "Juniper" not in result.text
    assert attempts.count("chunk-1.m4a") == 2
    assert list(api.root.iterdir()) == []

    async def wait(self, path, *, use_hint):
        entered.set()
        await asyncio.Future()

    monkeypatch.setattr(provider.BabyProvider, "dictate", wait)
    pending = asyncio.create_task(post(api))
    await asyncio.wait_for(entered.wait(), 5)
    assert (await post(api, headers={"X-Test-Owner": "other"})).status_code == 403
    assert (await post(api)).status_code == 429
    pending.cancel()
    with pytest.raises(asyncio.CancelledError):
        await pending
    assert list(api.root.iterdir()) == []


async def test_empty_voiced_chunk_retries_without_a_hint_and_refuses_partial_success(tmp_path, monkeypatch):
    source = tmp_path / "recording.m4a"
    chunks = [dictation_media.Chunk(0, 60, False), dictation_media.Chunk(60, 120, False)]
    calls = []

    async def split(*args):
        pass

    async def openai(path, *, use_hint):
        calls.append((path.name, use_hint))
        return "" if path.name == "chunk-1.m4a" else "Juniper."

    monkeypatch.setattr(dictation_media, "write_chunk", split)
    fake = SimpleNamespace(dictate=openai)
    with pytest.raises(provider.ProviderUnavailable):
        await dictation.transcribe(fake, source, chunks, [True, True])
    assert sorted(calls) == [("chunk-0.m4a", True), ("chunk-1.m4a", False), ("chunk-1.m4a", True)]
    assert (await dictation.transcribe(fake, source, chunks, [True, False]))[0] == "Juniper."


async def test_reservation_refuses_a_stale_consent_fence(monkeypatch):
    @asynccontextmanager
    async def sessions():
        yield object()

    async def current_membership(*args, **kwargs):
        return SimpleNamespace(generation=1, consent_epoch=3, profile={"ai_consent": True})

    monkeypatch.setattr(budget, "membership_for", current_membership)
    with ai_request_context(user_id="owner"), pytest.raises(budget.BudgetError, match="budget_unavailable"):
        await budget.reserve(budget.DICTATION_CAPABILITY, "gpt-transcribe", dictation_chunks=(70, 70),
                             sessions=sessions, reservation_id=uuid4(), consent_fence=(1, 1))


async def test_disconnect_cancels_pending_work():
    stopped = asyncio.Event()
    started = asyncio.Event()

    async def receive():
        await started.wait()
        return {"type": "http.disconnect"}

    async def work():
        try:
            started.set()
            await asyncio.Future()
        finally:
            stopped.set()

    with pytest.raises(ClientDisconnect):
        await dictation.fail_on_disconnect(Request({"type": "http"}, receive), work())
    assert stopped.is_set()
