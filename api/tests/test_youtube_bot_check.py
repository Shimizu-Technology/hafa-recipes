"""YouTube's bot check must be reported as a block, not as a missing video."""

from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.services import video
from app.services.extractor import RecipeExtractor
from app.services.video import AudioExtractionResult, VideoMetadata

URL = "https://www.youtube.com/watch?v=public-source"
# yt-dlp 2026.12.12 stderr as posted upstream (yt-dlp#18294, #18300). YouTube
# writes the apostrophe as U+2019, not ASCII.
BOT_CHECK_STDERR = (
    "WARNING: [youtube] No supported JavaScript runtime could be found.\n"
    "ERROR: [youtube] public-source: Sign in to confirm you\u2019re not a bot. "
    "This helps protect our community. Use --cookies-from-browser or --cookies "
    "for the authentication. See  https://github.com/yt-dlp/yt-dlp/wiki/FAQ"
    "#how-do-i-pass-cookies-to-yt-dlp  for how to manually pass cookies.\n"
).encode()


class FailedProcess:
    returncode = 1

    async def communicate(self):
        return b"", BOT_CHECK_STDERR

    async def wait(self):
        return self.returncode


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["metadata", "audio", "frames"])
async def test_youtube_bot_check_is_classified_at_every_stage(monkeypatch, kind):
    async def create(*command, **kwargs):
        return FailedProcess()

    monkeypatch.setattr(video.asyncio, "create_subprocess_exec", create)
    service = video.VideoService()
    if kind == "metadata":
        code = (await service.get_video_metadata_ytdlp(URL)).error_code
    elif kind == "audio":
        code = (await service.download_audio(URL)).error_code
    else:
        code = (await service.extract_video_frames(URL)).error_code
    assert code == "BOT_DETECTION"


@pytest.mark.asyncio
async def test_blocked_youtube_import_tells_the_user_why_and_what_to_do(monkeypatch):
    blocked = VideoMetadata(error_code="BOT_DETECTION")
    monkeypatch.setattr("app.services.extractor.video_service.get_video_metadata_ytdlp", AsyncMock(return_value=blocked))
    monkeypatch.setattr("app.services.extractor.video_service.fetch_oembed", AsyncMock(return_value=VideoMetadata(title="Egg Yolk Scrambled Eggs")))
    monkeypatch.setattr(
        "app.services.extractor.video_service.download_audio",
        AsyncMock(return_value=AudioExtractionResult(success=False, error_code="BOT_DETECTION")),
    )
    monkeypatch.setattr("app.services.extractor.settings.video_frame_extraction_enabled", True)
    monkeypatch.setattr(
        "app.services.extractor.video_service.extract_video_frames",
        AsyncMock(return_value=SimpleNamespace(success=False, frames=[], error_code="BOT_DETECTION")),
    )
    provider = AsyncMock()
    monkeypatch.setattr("app.services.extractor.llm_service.extract_recipe", provider)

    result = await RecipeExtractor().extract(URL)

    assert not result.success and result.error_code == "BOT_DETECTION"
    assert "YouTube" in result.friendly_error and "try again later" in result.friendly_error
    assert "screenshots" in result.friendly_error
    provider.assert_not_called()
