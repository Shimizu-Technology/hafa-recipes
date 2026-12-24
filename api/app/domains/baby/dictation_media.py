"""Inspect and remux one dictation part without changing its AAC frames."""

import asyncio
import math
import re

from app.domains.baby import media
from app.domains.baby.budget import DICTATION_MAX_BYTES, DICTATION_MAX_PADDING_SECONDS

_STATS = re.compile(rb"^\[Parsed_astats_\d+ @ 0x[\da-f]+\] (Peak level dB|Number of samples): ([^\r\n]+)$", re.M)


def duration_tolerance(sample_rate):
    """Allow Apple AAC priming and frame padding, in seconds."""
    if sample_rate not in media.MONO_AAC_SAMPLE_RATES:
        raise ValueError("Unsupported AAC sample rate")
    return min(DICTATION_MAX_PADDING_SECONDS, max(0.25, 4096 / sample_rate))


def audio_stats(output, sample_rate):
    values = {key: float(value) for key, value in _STATS.findall(output)}
    samples, peak = values[b"Number of samples"], values[b"Peak level dB"]
    if not math.isfinite(samples) or samples <= 0 or math.isnan(peak):
        raise ValueError("Unreadable audio samples")
    return samples / sample_rate, peak <= -90


_FFMPEG = [
    "-n", "10", "ffmpeg", "-nostdin", "-hide_banner", "-nostats", "-xerror",
    "-protocol_whitelist", "file,pipe", *media.MOV_INPUT, "-threads", "1",
]


async def clean_audio(source, output):
    await media.command(
        "nice", [
            *_FFMPEG, "-i", str(source),
            "-map", "0:a:0", "-c:a", "copy", "-map_metadata", "-1", "-map_metadata:s:a", "-1",
            "-map_chapters", "-1", "-fs", str(DICTATION_MAX_BYTES + 65_536), "-y", str(output),
        ], timeout=10,
    )


async def inspect_audio(path, sample_rate):
    # Decode the entire outgoing file with a fixed analysis rate. The counted
    # samples can't inherit the upload's duration declaration or truncate at it.
    stats = await media.command(
        "nice", [
            *_FFMPEG, "-filter_threads", "1", "-reinit_filter", "0", "-i", str(path),
            "-map", "0:a:0",
            "-af", f"aresample={sample_rate},astats=measure_perchannel=none:measure_overall=Peak_level+Number_of_samples",
            "-f", "null", "-",
        ], timeout=30, diagnostics=True,
    )
    return await asyncio.to_thread(audio_stats, stats, sample_rate)
