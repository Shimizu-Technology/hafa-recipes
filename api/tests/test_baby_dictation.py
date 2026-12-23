"""Synthetic dictation and its privacy, admission and cancellation boundaries."""

import asyncio
import json
import os
import shutil
import tempfile
import threading
import time
from contextlib import asynccontextmanager, nullcontext
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
import pytest
from fastapi import HTTPException, Request
from sqlalchemy import select
from sqlalchemy.exc import OperationalError
from starlette.requests import ClientDisconnect

from app.ai_governance import ai_request_context
from app.domains.baby import budget, dictation, dictation_media, media, provider, push
from app.domains.baby import dictation_cache as cache
from app.domains.baby.dictation_cache import RetryState
from app.domains.baby.models import BabyAIAdmission, BabyMembership, BabyPushDevice
from tests import test_baby_integration as integration

baby_api = integration.baby_api
API = "/api/v1/baby"
M4A = b"\x00\x00\x00\x18ftypM4A " + b"synthetic AAC"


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


@pytest.mark.parametrize(("text", "languages", "expected"), [
    ("", [], ""), ("Music.", [], "Music."), ("2.5 oz", [], "2.5 oz"),
    ("Håfa Adai", [], "Håfa Adai"), ("Thank you for watching.", [], "Thank you for watching."),
    (provider.DICTATION_PROMPT, [], ""),
    (provider.DICTATION_PROMPT + " Juniper drank 75 mL.", [{"code": "en"}], "Juniper drank 75 mL."),
    (provider.DICTATION_PROMPT + " .5 mL for Juniper.", [{"code": "en"}], ".5 mL for Juniper."),
    ("Vocabulary: " + ", ".join(provider.DICTATION_WORDS) + ". Juniper drank 2.5 ounces.",
     [{"code": "en"}], "Juniper drank 2.5 ounces."),
    ("Verbatim speech with punctuation. Juniper's timer said 7:15.", [{"code": "en"}], "Verbatim speech with punctuation. Juniper's timer said 7:15."),
    ("Juniper said feeding, diaper, pumping.", [{"code": "en"}], "Juniper said feeding, diaper, pumping."),
    ("Juniper.", [{"code": "en"}], "Juniper."),
])
async def test_provider_validates_text_before_invocation_audit(tmp_path, monkeypatch, text, languages, expected):
    path = tmp_path / "synthetic.m4a"
    path.write_bytes(M4A)
    settings = SimpleNamespace(
        environment="production", openai_api_key="synthetic", baby_api_enabled=True, baby_ai_enabled=True,
        baby_dictation_enabled=True, baby_dictation_model="gpt-transcribe", is_ai_capability_enabled=lambda _: True,
    )
    monkeypatch.setattr(provider, "get_settings", lambda: settings)
    received = []

    async def record(**values):
        assert values["error_code"] == (None if expected else "dictation_no_speech")
        assert values["response"] is None
        assert received == [expected]

    monkeypatch.setattr("app.ai_governance.record_ai_invocation", record)
    monkeypatch.setattr(provider.httpx, "AsyncHTTPTransport", lambda **_: httpx.MockTransport(
        lambda _: httpx.Response(200, json={"text": text, "languages": languages})))
    assert await provider.BabyProvider().dictate(path, on_text=received.append) == expected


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
    test = SimpleNamespace(api=baby_api, duration=330, silent=False, settings=settings, root=tmp_path)

    async def identity(request: Request):
        user = await integration.identity_override(request)
        return user.model_copy(update={"clerk_session_id": request.headers.get("X-Test-Session")})

    monkeypatch.setitem(baby_api.client._transport.app.dependency_overrides, integration.get_current_user, identity)

    async def probe(path, **kwargs):
        return (15 if path.read_bytes().endswith(b"short") else test.duration), 48_000

    async def clean(path, output):
        output.write_bytes(path.read_bytes())

    async def inspect(path, rate):
        duration, _ = await probe(path)
        return duration, test.silent

    monkeypatch.setattr(media, "probe", probe)
    monkeypatch.setattr(dictation_media, "clean_audio", clean)
    monkeypatch.setattr(dictation_media, "inspect_audio", inspect)
    monkeypatch.setattr(dictation, "_media_slot", asyncio.Semaphore(1))
    monkeypatch.setattr(cache, "_ended_sessions", cache.OrderedDict())
    for owner in ("owner", "other"):
        cache.clear_retry_cache(owner)
    yield test
    for owner in ("owner", "other"):
        cache.clear_retry_cache(owner)



async def consent(api, owner="owner", allowed=True, generation=1):
    assert (await api.api.client.patch(API + "/profile", headers={"X-Baby-Generation": str(generation),
                                                                 "X-Test-Owner": owner},
                                      json={"ai_consent": allowed})).status_code == 200


async def post(api, request_id=None, audio=M4A, **kwargs):
    return await api.api.client.post(API + "/dictation", data={"request_id": str(request_id or uuid4())},
                                     files={"file": ("synthetic.m4a", audio, "audio/mp4")}, **kwargs)


async def charges(api):
    async with api.api.sessions() as db:
        return (await db.scalars(select(BabyAIAdmission.reserved_microusd).order_by(BabyAIAdmission.created_at))).all()


@integration.pytestmark
async def test_gates_and_bounds(api, monkeypatch):
    api.settings.baby_dictation_enabled = False
    assert (await post(api)).json()["detail"]["code"] == "dictation_unavailable"
    api.settings.baby_dictation_enabled = True
    bootstrap = (await api.api.client.get(API + "/bootstrap")).json()
    assert bootstrap["dictation"] == {"available": True, "max_seconds": 7200, "max_bytes": 8388608}
    assert (await post(api)).json()["detail"]["code"] == "ai_consent_required"
    assert (await post(api, headers={"X-Hafa-Account-ID": "other"})).status_code == 409
    await consent(api)
    assert (await post(api, request_id="invalid")).json()["detail"]["code"] == "dictation_unreadable"
    assert (await post(api, audio=b"invalid")).json()["detail"]["code"] == "dictation_unreadable"
    api.duration = 600.26
    assert (await post(api)).json()["detail"]["code"] == "dictation_too_long"
    api.duration, api.silent = 330, True
    assert (await post(api)).json()["detail"]["code"] == "dictation_no_speech"
    api.silent = False
    monkeypatch.setattr(budget, "OWNER_DAILY_CAP", 1)
    assert (await post(api)).json()["detail"]["code"] == provider.DAILY_LIMIT_CODE
    api.settings.baby_dictation_model = "unpriced"
    assert (await post(api)).json()["detail"]["code"] == "dictation_unavailable"
    assert list(api.root.iterdir()) == []


@integration.pytestmark
async def test_lost_response_replays_the_result_without_a_new_charge(api, monkeypatch):
    await consent(api)
    calls = []
    identifier = uuid4()
    audio = M4A + b"short"

    async def provider_call(self, path, *, use_hint, on_text=None, on_dispatch=None):
        on_dispatch()
        calls.append(path.name)
        return "Juniper found the blue kite."

    monkeypatch.setattr(provider.BabyProvider, "dictate", provider_call)
    app = api.api.client._transport.app

    async def lost_response(scope, receive, send):
        async def broken_send(message):
            if message["type"] == "http.response.body":
                raise httpx.ReadError("Synthetic response loss")
            await send(message)

        await app(scope, receive, broken_send)

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=lost_response), base_url="http://test") as client:
        with pytest.raises(httpx.ReadError):
            await client.post(API + "/dictation", data={"request_id": str(identifier)},
                              files={"file": ("synthetic.m4a", audio, "audio/mp4")})
    replay = await post(api, identifier, audio)
    assert replay.status_code == 200 and replay.json()["text"] == "Juniper found the blue kite."
    assert len(calls) == 1
    async with api.api.sessions() as db:
        rows = (await db.scalars(select(BabyAIAdmission))).all()
    assert [row.reserved_microusd for row in rows] == [4500]


@integration.pytestmark
async def test_other_parent_can_dictate_during_slow_upload_and_long_transcription(api, monkeypatch):
    await consent(api)
    await consent(api, "other")
    upload_waiting, finish_upload = asyncio.Event(), asyncio.Event()
    long_waiting, finish_long = asyncio.Event(), asyncio.Event()
    api.duration = 600
    calls = []

    async def provider_call(self, path, *, use_hint, on_text=None, on_dispatch=None):
        on_dispatch()
        calls.append(path.name)
        if not path.read_bytes().endswith(b"short"):
            long_waiting.set()
            await finish_long.wait()
        return "Juniper."

    monkeypatch.setattr(provider.BabyProvider, "dictate", provider_call)
    client = api.api.client
    request = client.build_request(
        "POST", API + "/dictation", data={"request_id": str(uuid4())},
        files={"file": ("synthetic.m4a", M4A, "audio/mp4")},
    )
    multipart = await request.aread()

    async def slow_upload():
        yield multipart[:20]
        upload_waiting.set()
        await finish_upload.wait()
        yield multipart[20:]

    long_job = asyncio.create_task(client.post(API + "/dictation", headers=request.headers, content=slow_upload()))
    try:
        async with asyncio.timeout(25):
            await upload_waiting.wait()
            first = await post(api, audio=M4A + b"short", headers={"X-Test-Owner": "other"})
            assert first.status_code == 200
            assert (await post(api)).status_code == 429
            finish_upload.set()
            await long_waiting.wait()
            second = await post(api, audio=M4A + b"short", headers={"X-Test-Owner": "other"})
            assert second.status_code == 200
            assert calls == ["clean.m4a"] * 3
    finally:
        finish_upload.set()
        finish_long.set()
        assert (await asyncio.wait_for(long_job, 10)).status_code == 200


@integration.pytestmark
async def test_revoking_consent_discards_cached_result(api, monkeypatch):
    await consent(api)
    calls = []

    async def provider_call(self, path, *, use_hint, on_text=None, on_dispatch=None):
        on_dispatch()
        calls.append(path.name)
        return "Juniper."

    monkeypatch.setattr(provider.BabyProvider, "dictate", provider_call)
    identifier = uuid4()
    audio = M4A + b"short"
    assert (await post(api, identifier, audio)).status_code == 200
    assert (await post(api, identifier, audio)).status_code == 200
    assert len(calls) == 1
    await consent(api, allowed=False)
    assert (await post(api, identifier, audio)).status_code == 403
    await consent(api)
    assert (await post(api, identifier, audio)).status_code == 200
    assert len(calls) == 2


@integration.pytestmark
@pytest.mark.parametrize(("erase", "lock_timeout"), [(False, False), (True, False), (True, True)],
                         ids=["withdraw-restore", "erase-re-enrol", "erase-lock-timeout"])
async def test_reservation_refuses_a_stale_consent_fence(api, monkeypatch, erase, lock_timeout):
    await consent(api)
    reserve = budget.reserve
    calls = []
    interleaved = False

    async def race(*args, consent_fence, **kwargs):
        nonlocal interleaved
        if not interleaved:
            interleaved = True
            generation = 2 if erase else 1
            client = api.api.client
            if erase:
                assert (await client.delete(API + "/data?generation=1", headers=integration.GEN)).status_code == 200
                assert (await client.post(API + "/enroll", headers={"X-Baby-Generation": "2"})).status_code == 200
            else:
                await consent(api, allowed=False)
            await consent(api, generation=generation)
            async with api.api.sessions() as db:
                member = await db.get(BabyMembership, "owner")
                assert member.generation == generation and member.profile["ai_consent"]
                if not erase:
                    assert member.consent_epoch > consent_fence[1]
            if lock_timeout:
                raise OperationalError("synthetic lock timeout", None, RuntimeError())
            with pytest.raises(budget.BudgetError, match="budget_unavailable") as denied:
                await reserve(*args, consent_fence=consent_fence, **kwargs)
            raise denied.value
        return await reserve(*args, consent_fence=consent_fence, **kwargs)

    async def openai(request):
        calls.append(request)
        return httpx.Response(200, json={"text": "Juniper."})

    finish = dictation.finish_uncancelled

    async def allow_fixture_work(awaitable, *, seconds=None):
        return await finish(awaitable, seconds=30)

    monkeypatch.setattr(dictation, "finish_uncancelled", allow_fixture_work)
    monkeypatch.setattr(budget, "reserve", race)
    monkeypatch.setattr(provider.httpx, "AsyncHTTPTransport", lambda **_: httpx.MockTransport(openai))
    audio = M4A + b"short"
    identifier = uuid4()
    refused = await post(api, identifier, audio=audio)
    assert refused.status_code == 403 and refused.json()["detail"]["code"] == "ai_consent_required"
    assert calls == [] and await charges(api) == []
    assert (await post(api, identifier, audio=audio)).status_code == 200
    assert len(calls) == 1 and await charges(api) == [4500]


@integration.pytestmark
async def test_cancellation_as_reservation_commits_releases_the_entire_hold(api, monkeypatch):
    await consent(api)
    reserve = budget.reserve
    held, release = asyncio.Event(), asyncio.Event()

    async def delayed_return(*args, **kwargs):
        reservation = await reserve(*args, **kwargs)
        held.set()
        await release.wait()
        return reservation

    async def forbidden_call(*args, **kwargs):
        pytest.fail("The cancelled request reached the provider")

    monkeypatch.setattr(budget, "reserve", delayed_return)
    monkeypatch.setattr(provider.BabyProvider, "dictate", forbidden_call)
    job = asyncio.create_task(post(api, audio=M4A + b"short"))
    try:
        await asyncio.wait_for(held.wait(), 5)
        assert await charges(api) == [13_500]
    finally:
        job.cancel()
        await asyncio.sleep(0)
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await job
    assert await charges(api) == []
    assert list(api.root.iterdir()) == []


@integration.pytestmark
async def test_imports_and_dictation_count_separately_but_share_dollars(api, monkeypatch):
    await consent(api)
    monkeypatch.setattr(budget, "MAX_ATTEMPTS", 1)
    monkeypatch.setattr(budget, "DICTATION_MAX_ATTEMPTS", 2)
    async with api.api.sessions() as db:
        member = await db.get(BabyMembership, "owner")
        fence = member.generation, member.consent_epoch

    async def reserve_dictation():
        return await budget.reserve(budget.DICTATION_CAPABILITY, "gpt-transcribe", duration=15,
                                    consent_fence=fence)

    async def reserve_import():
        return await budget.reserve("baby_transcription", "whisper-1", duration=15)

    with ai_request_context(user_id="owner"):
        dictation_hold = await reserve_dictation()
        import_hold = await reserve_import()
        # Both prior holds contribute to the same owner's remaining dollar allowance.
        with monkeypatch.context() as tight:
            tight.setattr(budget, "OWNER_DAILY_CAP", dictation_hold.amount + import_hold.amount)
            with pytest.raises(budget.BudgetError, match="budget_exceeded"):
                await reserve_dictation()
        await reserve_dictation()
        with pytest.raises(budget.BudgetError, match="budget_exceeded"):
            await reserve_dictation()
        with pytest.raises(budget.BudgetError, match="budget_exceeded"):
            await reserve_import()


@integration.pytestmark
async def test_sign_out_only_purges_its_session_and_fences_pending_upload(api, monkeypatch):
    await consent(api)
    api.api.settings.baby_push_enabled = True
    client = api.api.client
    audio = M4A + b"short"
    session_a = {"X-Test-Session": "a"}
    session_b = {"X-Test-Session": "b"}
    calls = []

    async def openai(request):
        calls.append(request)
        return httpx.Response(200, json={"text": "Juniper."})

    monkeypatch.setattr(provider.httpx, "AsyncHTTPTransport", lambda **_: httpx.MockTransport(openai))

    async def sign_out(headers, registration=1):
        response = await client.delete(API + f"/push/devices/synthetic-device?registration={registration}",
                                       headers={**headers, "X-Baby-Client": "2"})
        assert response.status_code == 204

    async def upload_during_sign_out(identifier, signing_out, registration=1, *, explicit=False):
        request = client.build_request("POST", API + "/dictation", headers=session_a,
                                       data={"request_id": str(identifier)},
                                       files={"file": ("synthetic.m4a", audio, "audio/mp4")})
        body = await request.aread()
        started, finish = asyncio.Event(), asyncio.Event()

        async def stream():
            yield body[:20]
            started.set()
            await finish.wait()
            yield body[20:]

        job = asyncio.create_task(client.post(API + "/dictation", headers=request.headers, content=stream()))
        try:
            await asyncio.wait_for(started.wait(), 10)
            if explicit:
                assert (await client.delete(API + "/dictation/session", headers=signing_out)).status_code == 204
            else:
                await sign_out(signing_out, registration)
        finally:
            finish.set()
        return await asyncio.wait_for(job, 10)

    request_id = uuid4()
    assert (await post(api, request_id, audio=audio)).status_code == 200
    assert (await post(api, request_id, audio=audio, headers=session_b)).status_code == 200
    assert (await upload_during_sign_out(request_id, {})).status_code == 200
    assert len(calls) == 3
    assert (await post(api, request_id, audio=audio, headers=session_b)).status_code == 200
    assert len(calls) == 3
    assert (await post(api, request_id, audio=audio)).status_code == 200
    assert len(calls) == 4

    async with api.api.sessions() as db:
        db.add(BabyPushDevice(app_user_id="owner", installation_id="synthetic-device", platform="ios",
                              token="ExpoPushToken[synthetic-device]", updated_at=push.EPOCH + 2 * push.MICROSECOND))
        await db.commit()
    await sign_out(session_b)  # An old unregister carrying a newer session token cannot purge that session.
    assert (await post(api, request_id, audio=audio, headers=session_b)).status_code == 200
    assert (await upload_during_sign_out(request_id, session_a)).status_code == 200
    assert len(calls) == 4

    # Even a matching registration cannot authorize clearing another session.
    pending_id = uuid4()
    assert (await upload_during_sign_out(pending_id, session_b, registration=2)).status_code == 200
    assert len(calls) == 5
    assert (await upload_during_sign_out(uuid4(), session_a, explicit=True)).status_code == 403
    assert list(api.root.iterdir()) == []
    assert (await post(api, request_id, audio=audio, headers=session_b)).status_code == 200
    assert (await post(api, request_id, audio=audio, headers=session_a)).status_code == 403
    assert len(calls) == 5


def test_startup_sweep_removes_only_old_marked_recordings(tmp_path, monkeypatch):
    monkeypatch.setattr(dictation.tempfile, "tempdir", str(tmp_path))

    def directory(*, marked, age):
        path = Path(tempfile.mkdtemp(prefix=dictation.TEMP_PREFIX))
        (path / "recording.m4a").write_bytes(M4A)
        if marked:
            (path / dictation.TEMP_MARKER).touch()
        timestamp = time.time() - age
        os.utime(path, (timestamp, timestamp))
        return path

    stale = directory(marked=True, age=dictation.REQUEST_SECONDS + 90)
    live = directory(marked=True, age=dictation.REQUEST_SECONDS + 90)
    unmarked = directory(marked=False, age=dictation.REQUEST_SECONDS + 90)
    recent = directory(marked=True, age=dictation.REQUEST_SECONDS - 90)
    link = tmp_path / "baby-dictation-symlink1"
    link.symlink_to(unmarked, target_is_directory=True)
    fd = dictation.lock_recording(live)
    try:
        dictation.sweep_stale_recordings()
        assert live.exists()
        assert not stale.exists()
        assert unmarked.exists() and recent.exists() and link.is_symlink()
    finally:
        os.close(fd)
    dictation.sweep_stale_recordings()
    assert not live.exists()


async def test_periodic_sweep_catches_recording_left_by_quick_restart(tmp_path, monkeypatch, caplog):
    monkeypatch.setattr(dictation.tempfile, "tempdir", str(tmp_path))
    path = Path(tempfile.mkdtemp(prefix=dictation.TEMP_PREFIX))
    (path / dictation.TEMP_MARKER).touch()
    dictation.sweep_stale_recordings()
    assert path.exists()
    stamp = time.time() - dictation.REQUEST_SECONDS - 61
    os.utime(path, (stamp, stamp))
    sweep = dictation.sweep_stale_recordings
    attempts = iter((False, True))

    def flaky_sweep():
        if not next(attempts):
            raise RuntimeError("private fixture path")
        sweep()

    monkeypatch.setattr(dictation, "sweep_stale_recordings", flaky_sweep)
    monkeypatch.setattr(dictation.asyncio, "sleep", AsyncMock(side_effect=[None, asyncio.CancelledError()]))
    with pytest.raises(asyncio.CancelledError):
        await dictation.sweep_recordings_periodically()
    assert not path.exists()
    assert caplog.messages == ["baby_dictation_sweep_failed"]


async def test_shutdown_stops_workers_after_failed_startup(monkeypatch):
    from app import main
    from app.domains.workouts import budget_authority

    async def startup_failure():
        raise RuntimeError("synthetic startup failure")

    monkeypatch.delattr(main.app.state, "dictation_sweep", raising=False)
    monkeypatch.setattr(main, "verify_database_invariants", startup_failure)
    workers = (
        main.baby_live_activity_worker, main.baby_push_worker, main.workout_import_worker,
        main.cover_job_worker, main.deletion_cleanup_worker, main.job_worker,
    )
    for worker in workers:
        monkeypatch.setattr(worker, "stop", AsyncMock())
    monkeypatch.setattr(main, "stop_baby_worker", AsyncMock())
    monkeypatch.setattr(budget_authority, "dispose_budget_authorities", AsyncMock())
    with pytest.raises(RuntimeError, match="synthetic startup failure"):
        await main.startup()
    await main.shutdown()
    for worker in workers:
        worker.stop.assert_awaited_once()
    main.stop_baby_worker.assert_awaited_once()
    budget_authority.dispose_budget_authorities.assert_awaited_once()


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


@pytest.mark.parametrize("kind", (
    ("I gave her 5", "I gave her .5 mL."),
    ("At 8:00 I gave 2", "At 8:00 I gave 2.5 mL."),
    ("I gave her acetamino", "I gave her acetaminophen 2.5 mL."),
    ("The nurse said the medicine is ibuprof", "said the medicine is ibuprofen 5 mL."),
    ("Then she had fever", "Then she had fewer wet diapers."),
    ("I gave her three point", "I gave her 3.5 ounces."),
    ("she drank 3 oz.", "she drank 3 ounces and then fell asleep."),
))
async def test_whole_part_preserves_text_that_would_have_collided_at_a_seam(tmp_path, kind):
    path = tmp_path / "clean.m4a"
    path.write_bytes(M4A)
    result = " ".join(kind)
    calls = []

    async def upstream(req):
        calls.append(req.url.path)
        return httpx.Response(200, json={"text": result, "languages": []})

    async with httpx.AsyncClient(transport=httpx.MockTransport(upstream)) as client:
        text = await provider.request_dictation(client, path, key="synthetic", model="gpt-transcribe", use_hint=True)
    assert text == result
    assert calls == ["/v1/audio/transcriptions"]


@pytest.mark.skipif(not shutil.which("ffmpeg") or not shutil.which("ffprobe"), reason="Requires ffmpeg")
@pytest.mark.parametrize("sample", ((330, False), (2, True), (600, False), (600.064, False), (601, False)))
async def test_real_audio_duration_silence_and_metadata(tmp_path, sample):
    seconds, silent = sample
    source, cleaned = tmp_path / "recording.m4a", tmp_path / "clean.m4a"
    signal = "anullsrc=r=16000:cl=mono" if silent else "sine=frequency=500:sample_rate=16000"
    await media.command("ffmpeg", [
        "-v", "error", "-f", "lavfi", "-i", signal, "-t", str(seconds), "-c:a", "aac", "-b:a", "32k",
        *(["-use_editlist", "0"] if seconds == 600.064 else []),
        "-metadata", "artist=PRIVATE_TAG_JUNIPER", "-metadata:s:a", "handler_name=PRIVATE_STREAM_TAG", str(source),
    ])
    assert b"PRIVATE_TAG_JUNIPER" in source.read_bytes()
    if seconds == 601:
        with pytest.raises(HTTPException) as denied:
            await dictation.prepare(source, cleaned)
        assert denied.value.status_code == 413 and not cleaned.exists()
        return
    packet_md5 = ["-v", "error", "-i", str(source), "-map", "0:a:0", "-c:a", "copy", "-f", "md5", "-"]
    original_packets = await media.command("ffmpeg", packet_md5)
    duration, is_silent = await dictation.prepare(source, cleaned)
    assert not source.exists()
    assert duration == pytest.approx(seconds, abs=0.09)
    assert is_silent == silent
    assert b"PRIVATE_TAG_JUNIPER" not in cleaned.read_bytes()
    assert b"PRIVATE_STREAM_TAG" not in cleaned.read_bytes()
    assert await media.probe(cleaned, mono_aac=True) == pytest.approx((duration, 16000), abs=0.09)
    packet_md5[3] = str(cleaned)
    assert original_packets == await media.command("ffmpeg", packet_md5)


@pytest.mark.skipif(not shutil.which("ffmpeg") or not shutil.which("ffprobe"), reason="Requires ffmpeg")
@pytest.mark.parametrize("rate", (8000, 16000, 24000, 48000))
async def test_apple_aac_encoder_padding(tmp_path, rate):
    # Apple afconvert, from synthetic macOS speech resampled to five seconds.
    fixture = Path(__file__).parent / "fixtures" / f"baby-dictation-apple-{rate}.m4a"
    source = tmp_path / "recording.m4a"
    shutil.copyfile(fixture, source)
    assert (await media.probe(source, mono_aac=True))[1] == rate
    duration, silent = await dictation.prepare(source, tmp_path / "clean.m4a")
    assert duration == pytest.approx(5, abs=0.4)
    assert not silent and not source.exists()

    faststart = tmp_path / "faststart.m4a"
    await media.command("ffmpeg", ["-v", "error", "-i", str(fixture), "-c", "copy", "-movflags", "+faststart", str(faststart)])
    damaged = faststart.read_bytes()
    source.write_bytes(damaged[:len(damaged) * 3 // 4])
    with pytest.raises(HTTPException) as failure:
        await dictation.prepare(source, tmp_path / "damaged-clean.m4a")
    assert failure.value.status_code == 422


async def test_provider_streams_the_file_and_checks_consent_before_starting(tmp_path):
    path = tmp_path / "clean.m4a"
    audio = b"x" * 190_000
    path.write_bytes(audio)
    events = []

    class StreamingSink(httpx.AsyncBaseTransport):
        async def handle_async_request(self, request):
            events.append("send")
            blocks = [block async for block in request.stream]
            assert max(map(len, blocks)) <= 65_536
            assert b"".join(blocks[1:-1]) == audio
            assert int(request.headers["Content-Length"]) == sum(map(len, blocks))
            assert b"keywords[]" in blocks[0] and b"CHamoru" in blocks[0]
            return httpx.Response(200, json={"text": "Juniper."})

    async def consent_gate():
        events.append("gate")
        if events.count("gate") == 2:
            raise dictation.failure(403, "ai_consent_required")

    async with httpx.AsyncClient(transport=StreamingSink()) as client:
        args = dict(key="synthetic", model="gpt-transcribe", use_hint=True, before_send=consent_gate)
        assert await provider.request_dictation(client, path, **args) == "Juniper."
        with pytest.raises(HTTPException, match="ai_consent_required"):
            await provider.request_dictation(client, path, **args)
    assert events == ["gate", "send", "gate"]


@pytest.mark.parametrize(("responses", "hints", "expected", "charge"), [
    *[([code], [True], None, 1) for code in (400, 401, 403, 404, 413, 422, 501)],
    ([429, "Juniper."], [True, True], "Juniper.", 2),
    ([httpx.ReadError], [True], None, 1),
    ([httpx.ReadTimeout], [True], None, 1),
    ([504], [True], None, 1),
    ([httpx.ConnectError, "Juniper."], [True, True], "Juniper.", 1),
    ([503, "", ""], [True, True, False], "", 3),
    (["", 503, "Juniper."], [True, False, False], "Juniper.", 3),
    (["", 503, 503], [True, False, False], None, 3),
    (["", 401], [True, False], None, 2),
])
async def test_retry_contract(tmp_path, responses, hints, expected, charge):
    path = tmp_path / "clean.m4a"
    path.write_bytes(M4A)
    pending, attempted, dispatched = iter(responses), [], []

    async def upstream(req):
        attempted.append(b'name="prompt"' in await req.aread())
        result = next(pending)
        if isinstance(result, int):
            return httpx.Response(result)
        if isinstance(result, type):
            raise result("simulated", request=req)
        return httpx.Response(200, json={"text": result})

    async with httpx.AsyncClient(transport=httpx.MockTransport(upstream)) as client:
        async def call(path, *, use_hint, on_text, on_dispatch):
            result = await provider.request_dictation(
                client, path, key="synthetic", model="gpt-transcribe", use_hint=use_hint, on_dispatch=on_dispatch,
            )
            on_text(result)
            return result

        state = RetryState()
        task = dictation.transcribe(SimpleNamespace(dictate=call), path, state, 330, on_dispatch=lambda: dispatched.append(1))
        if expected is None:
            with pytest.raises(provider.ProviderUnavailable):
                await task
        else:
            assert await task == expected
        assert attempted == hints
        assert state.result == expected
        assert sum(dispatched) == charge


@integration.pytestmark
async def test_five_minute_part_sends_once_and_preserves_its_full_transcript(api, monkeypatch, caplog):
    await consent(api)
    transcript = "Juniper drank 2.5 ounces at six fifteen. " * 170
    calls = []

    async def openai(request):
        calls.append(request)
        return httpx.Response(200, json={"text": transcript, "languages": []})

    monkeypatch.setattr(provider.httpx, "AsyncHTTPTransport", lambda **_: httpx.MockTransport(openai))
    request_id = uuid4()
    response = await post(api, request_id)
    assert response.json() == {"request_id": str(request_id), "text": transcript.strip()}
    assert (await post(api, request_id)).json() == response.json()
    assert len(calls) == 1 and await charges(api) == [27_000]
    assert list(api.root.iterdir()) == [] and "Juniper drank" not in caplog.text


@integration.pytestmark
async def test_failed_attempt_releases_unused_hold_and_same_id_can_retry(api, monkeypatch):
    await consent(api)
    outcomes = iter((503, 503, "Juniper."))
    sent = []

    async def openai(request):
        sent.append(request)
        result = next(outcomes)
        return httpx.Response(result) if isinstance(result, int) else httpx.Response(200, json={"text": result})

    monkeypatch.setattr(provider.httpx, "AsyncHTTPTransport", lambda **_: httpx.MockTransport(openai))
    request_id = uuid4()
    assert (await post(api, request_id, M4A + b"short")).status_code == 503
    assert await charges(api) == [9_000]
    assert list(api.root.iterdir()) == []
    assert (await post(api, request_id, M4A + b"short")).json()["text"] == "Juniper."
    assert len(sent) == 3 and await charges(api) == [9_000, 4_500]


@integration.pytestmark
async def test_committed_hold_is_released_when_commit_ack_misses_the_deadline(api, monkeypatch):
    await consent(api)
    reserve, finish = budget.reserve, dictation.finish_uncancelled
    held = asyncio.Event()

    async def after_commit(*args, reservation_id, **kwargs):
        reservation = await reserve(*args, reservation_id=reservation_id, **kwargs)
        assert reservation.id == reservation_id
        held.set()
        await asyncio.Future()

    async def expired_ack(awaitable, *, seconds=None):
        if awaitable.cr_code.co_name != "after_commit":
            return await finish(awaitable, seconds=seconds)
        task = asyncio.create_task(awaitable)
        await asyncio.wait_for(held.wait(), 10)
        assert await charges(api) == [13_500]
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        return None

    monkeypatch.setattr(budget, "reserve", after_commit)
    monkeypatch.setattr(dictation, "finish_uncancelled", expired_ack)
    monkeypatch.setattr(provider.BabyProvider, "dictate", AsyncMock(side_effect=AssertionError("unexpected provider call")))
    assert (await post(api, audio=M4A + b"short")).status_code == 503
    assert await charges(api) == [] and list(api.root.iterdir()) == []


@integration.pytestmark
async def test_idle_upload_releases_account_for_retry_of_the_same_request(api, monkeypatch):
    await consent(api)
    monkeypatch.setattr(dictation, "UPLOAD_IDLE_SECONDS", 0.05)

    async def upstream(self, path, *, use_hint, on_text, on_dispatch):
        on_dispatch()
        on_text("Juniper.")
        return "Juniper."

    monkeypatch.setattr(provider.BabyProvider, "dictate", upstream)
    request_id = uuid4()
    client = api.api.client
    upload = client.build_request(
        "POST", API + "/dictation", data={"request_id": str(request_id)},
        files={"file": ("synthetic.m4a", M4A + b"short", "audio/mp4")},
    )
    body = await upload.aread()

    async def abandoned():
        yield body[:20]
        await asyncio.Future()

    timed_out = await client.post(API + "/dictation", headers=upload.headers, content=abandoned())
    assert timed_out.status_code == 429 and timed_out.headers["Retry-After"] == "2"
    assert list(api.root.iterdir()) == [] and await charges(api) == []
    assert (await post(api, request_id, M4A + b"short")).json()["text"] == "Juniper."
    assert await charges(api) == [4500]


@integration.pytestmark
async def test_session_sign_out_with_push_disabled_and_no_device(api, monkeypatch):
    await consent(api)
    api.api.settings.baby_push_enabled = False
    session_a, session_b = {"X-Test-Session": "no-push-a"}, {"X-Test-Session": "no-push-b"}
    calls = []

    async def upstream(request):
        calls.append(request)
        return httpx.Response(200, json={"text": "Juniper."})

    monkeypatch.setattr(provider.httpx, "AsyncHTTPTransport", lambda **_: httpx.MockTransport(upstream))
    request_id, audio = uuid4(), M4A + b"short"
    assert (await post(api, request_id, audio, headers=session_a)).status_code == 200
    assert (await post(api, request_id, audio, headers=session_b)).status_code == 200
    client = api.api.client
    assert (await client.delete(API + "/dictation/session", headers=session_a)).status_code == 204
    assert (await post(api, request_id, audio, headers=session_a)).status_code == 403
    assert (await post(api, request_id, audio, headers=session_b)).status_code == 200
    assert len(calls) == 2



async def test_cache_expires_independently_of_in_progress_replay(monkeypatch):
    monkeypatch.setattr(cache, "TTL_SECONDS", 0.02)
    key = ("synthetic-owner", "session-a", (1, 1), uuid4(), b"synthetic-digest")
    with cache.request_session(*key[:2]) as invalidated:
        cache.retry_state(key, invalidated).finish("Juniper.")
        active = cache.retry_state(key, invalidated)
        await asyncio.sleep(0.04)
        assert active.result == "Juniper."
        assert cache.retry_state(key, invalidated).result is None
        cache.end_session(*key[:2])
        assert invalidated.is_set()
        active.finish("Cannot be saved.")
        assert cache.retry_state(key, invalidated).result is None


async def test_media_queue_limit_returns_retry_after_before_probing(tmp_path, monkeypatch):
    path = tmp_path / "recording.m4a"
    path.write_bytes(M4A)
    slot = asyncio.Semaphore(1)
    monkeypatch.setattr(dictation, "_media_slot", slot)
    monkeypatch.setattr(dictation, "MEDIA_QUEUE_SECONDS", 0.02)
    probe = AsyncMock()
    monkeypatch.setattr(media, "probe", probe)
    async with slot:
        with pytest.raises(HTTPException) as busy:
            await dictation.prepare(path, tmp_path / "clean.m4a")
        assert busy.value.status_code == 429 and busy.value.headers["Retry-After"] == "1"
        probe.assert_not_awaited()


@integration.pytestmark
async def test_disconnect_releases_unused_hold_and_same_part_retries(api, monkeypatch):
    await consent(api)
    dispatched = asyncio.Event()
    calls = 0

    async def provider_call(self, path, *, use_hint, on_text, on_dispatch):
        nonlocal calls
        calls += 1
        on_dispatch()
        if calls == 1:
            dispatched.set()
            await asyncio.Future()
        on_text("Juniper.")
        return "Juniper."

    monkeypatch.setattr(provider.BabyProvider, "dictate", provider_call)
    app = api.api.client._transport.app

    async def disappear(scope, receive, send):
        body_finished = False

        async def from_phone():
            nonlocal body_finished
            if body_finished:
                await dispatched.wait()
                return {"type": "http.disconnect"}
            message = await receive()
            body_finished = not message.get("more_body", False)
            return message

        await app(scope, from_phone, send)

    request_id, audio = uuid4(), M4A + b"short"
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=disappear), base_url="http://test") as client:
        response = await client.post(API + "/dictation", data={"request_id": str(request_id)},
                                     files={"file": ("synthetic.m4a", audio, "audio/mp4")})
    assert response.status_code == 499
    assert await charges(api) == [4500] and list(api.root.iterdir()) == []
    assert (await post(api, request_id, audio)).json()["text"] == "Juniper."
    assert await charges(api) == [4500, 4500]


async def test_timeout_scales_and_does_not_repeat_unknown_call(tmp_path, monkeypatch):
    assert dictation.attempt_seconds(15) < dictation.attempt_seconds(330) < dictation.attempt_seconds(600)
    assert dictation.attempt_seconds(330) == 91
    assert dictation.provider_seconds(600) - dictation.attempt_seconds(600) > provider.BOOKKEEPING_SECONDS
    monkeypatch.setattr(dictation, "attempt_seconds", lambda _: 0.02)
    upstream = AsyncMock()

    async def slow(*args, **kwargs):
        await upstream(*args, **kwargs)
        await asyncio.sleep(10)

    with pytest.raises(TimeoutError):
        await dictation.transcribe(SimpleNamespace(dictate=slow), tmp_path, RetryState(), 330)
    upstream.assert_awaited_once()


@pytest.mark.parametrize("meta, short", [
    ({"usage": {"type": "duration", "seconds": 55}}, True),
    ({"duration": 55}, True),
    ({"usage": {"type": "duration", "seconds": 329}}, False),
    ({"usage": {"type": "tokens", "input_tokens": 55}}, False),
    ({"duration": "not a duration", "usage": []}, False),
])
async def test_provider_usage_is_content_free_and_keeps_text(tmp_path, caplog, meta, short):
    path = tmp_path / "synthetic.m4a"
    path.write_bytes(M4A)
    async with httpx.AsyncClient(transport=httpx.MockTransport(
        lambda _: httpx.Response(200, json={"text": "Juniper.", **meta}),
    )) as client:
        found = await provider.request_dictation(client, path, key="synthetic", model="gpt-transcribe",
                                                 use_hint=True, duration=330)
    assert found == "Juniper."
    assert caplog.messages.count("baby_dictation_provider_duration_short") == int(short)
    assert "Juniper" not in caplog.text


@integration.pytestmark
async def test_conflicting_audio_cannot_reuse_a_request_id(api, monkeypatch):
    await consent(api)
    await consent(api, owner="other")
    upstream = AsyncMock(return_value=httpx.Response(200, json={"text": "Juniper."}))
    monkeypatch.setattr(provider.httpx, "AsyncHTTPTransport", lambda **_: httpx.MockTransport(upstream))
    identifier = uuid4()
    headers = {"X-Test-Session": "session-a"}
    assert (await post(api, identifier, headers=headers)).status_code == 200
    conflict = await post(api, identifier, audio=M4A + b"different", headers=headers)
    assert conflict.status_code == 409 and conflict.json()["detail"]["code"] == "dictation_request_conflict"
    assert (await post(api, identifier, audio=M4A + b"different",
                       headers={**headers, "X-Test-Owner": "other"})).status_code == 200
    assert (await post(api, identifier, audio=M4A + b"different",
                       headers={"X-Test-Session": "session-b"})).status_code == 200
    assert len(await charges(api)) == upstream.await_count == 3


@integration.pytestmark
@pytest.mark.parametrize("erase", (False, True))
async def test_account_cache_clear_cannot_reopen_signed_out_session(api, erase):
    await consent(api)
    signed_out = {"X-Test-Session": "session-a"}
    assert (await api.api.client.delete(API + "/dictation/session", headers=signed_out)).status_code == 204
    if erase:
        assert (await api.api.client.delete(API + "/data?generation=1", headers=integration.GEN)).status_code == 200
        assert (await api.api.client.post(API + "/enroll", headers={"X-Baby-Generation": "2"})).status_code == 200
        await consent(api, generation=2)
    else:
        await consent(api, allowed=False)
        await consent(api)
    response = await post(api, headers=signed_out)
    assert response.status_code == 403 and await charges(api) == []


@integration.pytestmark
@pytest.mark.parametrize("stalls", (False, True))
async def test_fallback_gate_failure_returns_503(api, monkeypatch, stalls):
    await consent(api)
    original = provider.BabyProvider.admitted

    async def fail_at_send(self, capability):
        await original(self, capability)
        raise provider.ProviderUnavailable()

    monkeypatch.setattr(provider.BabyProvider, "admitted", fail_at_send)
    original_gate_session = api.api.sessions
    call_count = 0
    closed = asyncio.Event()

    @asynccontextmanager
    async def stalled_session():
        try:
            await asyncio.Future()
            yield
        finally:
            closed.set()

    def session():
        nonlocal call_count
        call_count += 1
        if call_count == 4:
            if stalls:
                return stalled_session()
            raise OSError("synthetic socket failure")
        return original_gate_session()

    monkeypatch.setattr("app.db.database.AsyncSessionLocal", session)
    receipt = AsyncMock()
    monkeypatch.setattr("app.ai_governance.record_ai_invocation", receipt)
    monkeypatch.setattr(dictation, "FALLBACK_GATE_SECONDS", 0.02)
    response = await asyncio.wait_for(post(api), 3)
    assert response.status_code == 503 and response.json()["detail"]["code"] == "dictation_unavailable"
    assert not dictation._owners
    assert closed.is_set() == stalls
    assert call_count == 4 and await charges(api) == []
    receipt.assert_not_awaited()


@pytest.mark.parametrize("rate", (0, 50, 100, 200, 1000, 96000, 10**9))
async def test_mono_aac_rejects_unsupported_probe_rates(monkeypatch, rate):
    output = {"format": {"duration": "5.0"}, "streams": [{
        "codec_type": "audio", "codec_name": "aac", "channels": 1,
        "duration": "5.0", "sample_rate": str(rate),
    }]}
    monkeypatch.setattr(media, "command", AsyncMock(return_value=json.dumps(output).encode()))
    with pytest.raises(ValueError):
        await media.probe("fixture.m4a", mono_aac=True)
    with pytest.raises(ValueError):
        dictation_media.duration_tolerance(rate)


@pytest.mark.parametrize(("clean_declared", "decoded", "status"), [
    (5, 650, 413), (650, 650, 413), (5, 2.5, 422), (8, 5, 422),
])
async def test_prepare_rejects_a_clean_copy_with_a_different_duration(
    tmp_path, monkeypatch, clean_declared, decoded, status,
):
    source, cleaned = tmp_path / "upload.m4a", tmp_path / "clean.m4a"
    source.write_bytes(M4A)

    async def remux(_, output):
        output.write_bytes(M4A)

    monkeypatch.setattr(dictation_media, "clean_audio", remux)
    monkeypatch.setattr(media, "probe", AsyncMock(side_effect=[(5, 8000), (clean_declared, 8000)]))
    inspect = AsyncMock(return_value=(decoded, False))
    monkeypatch.setattr(dictation_media, "inspect_audio", inspect)
    with pytest.raises(HTTPException) as rejected:
        await dictation.prepare(source, cleaned)
    assert rejected.value.status_code == status
    if clean_declared <= 600:
        inspect.assert_awaited_once_with(cleaned, 8000)


async def test_expired_result_cannot_conflict_before_its_timer_runs(monkeypatch):
    key = ("synthetic-owner", "session-a", (1, 1), uuid4(), b"previous")
    different = (*key[:-1], b"new")
    with cache.request_session(*key[:2]) as invalidated:
        cache.retry_state(key, invalidated).finish("Juniper.")
        monkeypatch.setattr(cache, "_bindings", cache.OrderedDict())
        timer = cache._entries[key][1]
        loop = asyncio.get_running_loop()
        with monkeypatch.context() as clock:
            clock.setattr(loop, "time", lambda: timer.when() + 1)
            assert cache.retry_state(different, invalidated).result is None
        assert key not in cache._entries


@integration.pytestmark
@pytest.mark.parametrize("invalidation", ("before", "during", None))
async def test_uncertain_fallback_never_reports_an_exhausted_daily_limit(api, monkeypatch, invalidation):
    await consent(api)
    submitted = {"X-Test-Session": "session-a"}

    async def exhausted(*args, **kwargs):
        if invalidation == "before":
            cache.end_session("owner", submitted["X-Test-Session"])
        raise budget.BudgetError("workouts_ai_budget_exceeded")

    original_session = api.api.sessions
    gate_calls = 0

    @asynccontextmanager
    async def stalled_session():
        if invalidation == "during":
            cache.clear_retry_cache("owner")  # Same invalidation as a consent withdrawal.
        await asyncio.Future()
        yield

    def session():
        nonlocal gate_calls
        gate_calls += 1
        return stalled_session() if gate_calls == 3 else original_session()

    monkeypatch.setattr(budget, "reserve", exhausted)
    monkeypatch.setattr("app.db.database.AsyncSessionLocal", session)
    monkeypatch.setattr(dictation, "FALLBACK_GATE_SECONDS", 0.02)
    response = await post(api, headers=submitted)
    expected = (403, "ai_consent_required") if invalidation else (503, "dictation_unavailable")
    assert (response.status_code, response.json()["detail"]["code"]) == expected
    assert gate_calls == (2 if invalidation == "before" else 3)


@integration.pytestmark
async def test_padded_ten_minute_part_reserves_and_settles_eleven_minutes(api, monkeypatch):
    await consent(api)
    api.duration = 600.06

    async def upstream(request):
        assert await charges(api) == [148_500]
        return httpx.Response(200, json={"text": "Juniper."})

    monkeypatch.setattr(provider.httpx, "AsyncHTTPTransport", lambda **_: httpx.MockTransport(upstream))
    assert (await post(api)).status_code == 200
    assert await charges(api) == [49_500]
    with pytest.raises(budget.BudgetError, match="workouts_ai_envelope_unsupported"):
        budget.upper_bound(budget.DICTATION_CAPABILITY, "gpt-transcribe", duration=600.56)


async def test_route_deadline_includes_settlement_and_final_gate(monkeypatch):
    membership = SimpleNamespace(status="active", profile={"ai_consent": True}, generation=1, consent_epoch=1)
    db = SimpleNamespace(get=AsyncMock(return_value=membership), rollback=AsyncMock())
    gate_count = 0
    settling = asyncio.Event()
    settlement_cancelled = asyncio.Event()

    @asynccontextmanager
    async def check():
        nonlocal gate_count
        gate_count += 1
        if gate_count == 3:
            await asyncio.Future()
        yield db

    async def settle(*args, **kwargs):
        settling.set()
        try:
            await asyncio.Future()
        finally:
            settlement_cancelled.set()

    async def stalled_provider(*args, on_dispatch, **kwargs):
        on_dispatch()
        await asyncio.Future()

    async def upload(*args, **kwargs):
        return uuid4(), b"fixture"

    async def receive():
        await asyncio.Future()

    fake = SimpleNamespace(dictation_available=True, dictation_model="gpt-transcribe",
                           dictation_transport=lambda _: nullcontext(), dictate=stalled_provider)
    monkeypatch.setattr(dictation, "BabyProvider", lambda: fake)
    monkeypatch.setattr("app.db.database.AsyncSessionLocal", check)
    monkeypatch.setattr(dictation, "upload", upload)
    monkeypatch.setattr(dictation, "prepare", AsyncMock(return_value=(330, False)))
    monkeypatch.setattr(budget, "reserve", AsyncMock(return_value=True))
    monkeypatch.setattr(budget, "record_settlement", settle)
    monkeypatch.setattr(dictation, "REQUEST_SECONDS", 0.24)
    monkeypatch.setattr(dictation, "BOOKKEEPING_SECONDS", 0.02, raising=False)
    monkeypatch.setattr(dictation, "SETTLEMENT_SECONDS", 0.08, raising=False)
    monkeypatch.setattr(dictation, "CLEANUP_SECONDS", 0.02, raising=False)
    monkeypatch.setattr(dictation, "FALLBACK_GATE_SECONDS", 0.04)
    request = Request({"type": "http"}, receive)
    user = SimpleNamespace(id="synthetic-deadline", clerk_session_id=None)
    started = asyncio.get_running_loop().time()
    with pytest.raises(HTTPException) as response:
        await asyncio.wait_for(dictation.dictate(request, user, db), timeout=0.45)
    assert asyncio.get_running_loop().time() - started < 0.32
    assert response.value.status_code == 503 and gate_count == 3
    assert settling.is_set() and settlement_cancelled.is_set()
    assert user.id not in dictation._owners


@integration.pytestmark
async def test_raw_cancellation_during_cleanup_keeps_the_recording_locked(api, monkeypatch):
    await consent(api)
    upstream = AsyncMock(return_value=httpx.Response(200, json={"text": "Juniper."}))
    monkeypatch.setattr(provider.httpx, "AsyncHTTPTransport", lambda **_: httpx.MockTransport(upstream))
    loop = asyncio.get_running_loop()
    started, finished = asyncio.Event(), asyncio.Event()
    release = threading.Event()
    cleanup = tempfile.TemporaryDirectory.cleanup

    def blocked_cleanup(directory):
        if Path(directory.name).parent != api.root:
            return cleanup(directory)
        loop.call_soon_threadsafe(started.set)
        try:
            if release.wait(3):
                cleanup(directory)
        finally:
            loop.call_soon_threadsafe(finished.set)

    monkeypatch.setattr(tempfile.TemporaryDirectory, "cleanup", blocked_cleanup)
    pending = asyncio.create_task(post(api))
    try:
        await asyncio.wait_for(started.wait(), 2)
        pending.cancel()
        with pytest.raises(asyncio.CancelledError):
            await pending
        recording = next(api.root.iterdir())
        with pytest.raises(BlockingIOError):
            fd = dictation.lock_recording(recording)
            os.close(fd)
    finally:
        release.set()
        if not pending.done():
            pending.cancel()
            await asyncio.gather(pending, return_exceptions=True)
        if started.is_set():
            await asyncio.wait_for(finished.wait(), 2)
    assert list(api.root.iterdir()) == []


async def test_a_recording_goes_once_even_when_no_thread_can_start(tmp_path, monkeypatch):
    temporary = tempfile.TemporaryDirectory(dir=tmp_path)
    recording = Path(temporary.name)
    (recording / "recording.m4a").write_bytes(b"synthetic")
    fd = dictation.lock_recording(recording)
    loop, queued, closed, close = asyncio.get_running_loop(), [], [], os.close

    def no_thread(_, work):
        queued.append(work)
        raise RuntimeError("can't start new thread")

    monkeypatch.setattr(loop, "run_in_executor", no_thread)
    monkeypatch.setattr(dictation.os, "close", lambda number: (closed.append(number), close(number)))
    await dictation.remove_recording(temporary, fd, loop.time() + 1)
    queued[0]()
    assert not recording.exists() and closed.count(fd) == 1


@pytest.mark.parametrize("signed_out", [True, False])
async def test_signing_out_while_busy_is_not_answered_with_try_again(tmp_path, monkeypatch, signed_out):
    invalidated = threading.Event()

    async def busy(*_, **__):
        if signed_out:
            invalidated.set()
        raise dictation.failure(429, "RATE_LIMITED", retry_after=2)

    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    monkeypatch.setattr(dictation, "upload", busy)
    member = SimpleNamespace(status="active", profile={"ai_consent": True}, generation=1, consent_epoch=1)
    db = SimpleNamespace(get=AsyncMock(return_value=member), rollback=AsyncMock())
    deadline = asyncio.get_running_loop().time() + dictation.REQUEST_SECONDS
    with pytest.raises(HTTPException) as error:
        await dictation.dictate_part(
            None, SimpleNamespace(id="synthetic", clerk_session_id="session"), db, invalidated, deadline, SimpleNamespace(),
        )
    assert error.value.status_code == (403 if signed_out else 429)
    assert list(tmp_path.iterdir()) == []
