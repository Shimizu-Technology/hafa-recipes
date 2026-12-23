"""Inspect and remux one dictation part without changing its AAC frames."""

import asyncio
import math
import re

from app.domains.baby import media
from app.domains.baby.budget import DICTATION_MAX_BYTES, DICTATION_MAX_SECONDS

_STATS = re.compile(rb"^\[Parsed_astats_\d+ @ 0x[\da-f]+\] (Peak level dB|Number of samples): ([^\r\n]+)$", re.M)


def duration_tolerance(sample_rate):
    """Allow Apple AAC priming and frame padding, in seconds."""
    return max(0.25, 4096 / sample_rate)


def audio_stats(output, sample_rate):
    values = {key: float(value) for key, value in _STATS.findall(output)}
    samples, peak = values[b"Number of samples"], values[b"Peak level dB"]
    if not math.isfinite(samples) or samples <= 0 or math.isnan(peak):
        raise ValueError("Unreadable audio samples")
    return samples / sample_rate, peak <= -90


async def clean_audio(source, output, sample_rate, seconds):
    # The first output copies AAC packets and drops metadata, chapters and unused container bytes.
    # The second only measures decoded samples, even when the container's reported duration is wrong.
    limit = str(min(seconds + 1, DICTATION_MAX_SECONDS + 1))
    stats = await media.command(
        "nice", [
            "-n", "10", "ffmpeg", "-nostdin", "-hide_banner", "-nostats", "-xerror", "-filter_threads", "1",
            "-protocol_whitelist", "file,pipe", *media.MOV_INPUT, "-threads", "1", "-i", str(source),
            "-map", "0:a:0", "-c:a", "copy", "-map_metadata", "-1", "-map_metadata:s:a", "-1",
            "-map_chapters", "-1", "-fs", str(DICTATION_MAX_BYTES + 65_536), "-y", str(output),
            "-map", "0:a:0", "-af", "astats=measure_perchannel=none:measure_overall=Peak_level+Number_of_samples",
            "-t", limit, "-f", "null", "-",
        ], timeout=30, diagnostics=True,
    )
    return await asyncio.to_thread(audio_stats, stats, sample_rate)
