"""Inspect and split local mono AAC with bounded, single-threaded FFmpeg."""

import re
from bisect import bisect_left
from dataclasses import dataclass

from app.domains.baby import media
from app.domains.baby.budget import DICTATION_MAX_SECONDS
from app.domains.baby.provider import ProviderUnavailable

TARGET_SECONDS = 75
MIN_CUT_SECONDS = 60
OVERLAP_SECONDS = 3
INPUT = ["-protocol_whitelist", "file,pipe", *media.MOV_INPUT, "-threads", "1"]


@dataclass(frozen=True)
class Chunk:
    start: float
    end: float
    overlap: bool

    @property
    def seconds(self):
        return self.end - self.start


async def inspect_audio(path, duration):
    output = await media.command(
        "nice", ["-n", "10", "ffmpeg", "-nostdin", "-v", "error", "-xerror",
                 *INPUT, "-i", str(path), "-map", "0:a:0", "-filter_threads", "1", "-threads", "1",
                 "-af", r"silencedetect=n=-50dB:d=0.35,ametadata=print:file='pipe\:1',asetpts=N/SR/TB",
                 "-t", str(DICTATION_MAX_SECONDS + 1), "-stats_period", "10000",
                 "-progress", "pipe:1", "-f", "null", "-"],
        timeout=max(10, 10 + duration / 10), max_output_bytes=6 * 1024 * 1024,
    )
    decoded = 0.0
    silences, start = [], None
    for line in output.decode("ascii").splitlines():
        key, _, value = line.partition("=")
        if key == "out_time_us":
            decoded = int(value) / 1_000_000
        elif key == "lavfi.silence_start":
            start = max(0.0, float(value))
        elif key == "lavfi.silence_end" and start is not None:
            silences.append((start, float(value)))
            start = None
    if start is not None:
        silences.append((start, max(duration, decoded)))
    if decoded <= 0:
        raise ValueError("Empty audio")
    return decoded, silences


def split_audio(duration, silences):
    start, overlap = 0.0, False
    remaining = iter(silences)
    quiet = next(remaining, None)
    while duration - start > TARGET_SECONDS:
        target = start + TARGET_SECONDS
        # Event times are ordered. Keep the latest pause, including one spanning the target.
        cut = None
        while quiet and quiet[0] <= target:
            low, high = quiet
            if high >= start + MIN_CUT_SECONDS:
                cut = max(start + MIN_CUT_SECONDS, min(target, (low + high) / 2))
            if high > target:
                break
            quiet = next(remaining, None)
        boundary = cut if cut is not None else target
        hard = cut is None
        yield Chunk(max(0, start - OVERLAP_SECONDS) if overlap else start,
                    min(duration, boundary + OVERLAP_SECONDS) if hard else boundary, overlap)
        start, overlap = boundary, hard
    yield Chunk(max(0, start - OVERLAP_SECONDS) if overlap else start, duration, overlap)


def audible(chunk, silences):
    first = max(0, bisect_left(silences, (chunk.start,)) - 1)
    last = bisect_left(silences, (chunk.end,))
    quiet = sum(max(0, min(chunk.end, high) - max(chunk.start, low)) for low, high in silences[first:last])
    return chunk.seconds - quiet >= 0.08


async def write_chunk(source, chunk, output):
    await media.command(
        "nice", ["-n", "10", "ffmpeg", "-nostdin", "-v", "error", "-xerror",
                 *INPUT, "-ss", f"{chunk.start:.6f}", "-i", str(source), "-map", "0:a:0",
                 "-t", f"{chunk.seconds:.6f}", "-filter_threads", "1", "-threads", "1",
                 "-vn", "-ac", "1", "-ar", "24000", "-c:a", "aac", "-b:a", "32k",
                 "-map_metadata", "-1", str(output)],
        timeout=12,
    )


def join_transcripts(chunks, texts):
    parts = []
    for index, (chunk, transcript) in enumerate(zip(chunks, texts, strict=True)):
        if not transcript:
            continue
        if chunk.overlap and texts[index - 1]:
            left = list(re.finditer(r"\w+", texts[index - 1]))[-36:]
            right = list(re.finditer(r"\w+", transcript))[:36]
            a = [item.group().casefold() for item in left]
            b = [item.group().casefold() for item in right]
            for length in range(min(len(a), len(b)), 0, -1):
                if a[-length:] == b[:length]:
                    # Keep the right chunk's punctuation after the shared words, when it has any.
                    suffix = transcript[right[length - 1].end():]
                    if suffix and not suffix[0].isspace() and not suffix[0].isalnum():
                        parts[-1] = parts[-1].rstrip(".,!?;:…") + suffix
                    elif suffix.strip():
                        parts.append(suffix.strip())
                    break
            else:
                # JSON transcripts have no word timestamps. An unaligned seam cannot be published safely.
                raise ProviderUnavailable()
        else:
            parts.append(transcript)
    return " ".join(parts)
