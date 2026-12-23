"""Measure local mono AAC, choose quiet seams, and copy AAC packets."""

import asyncio
import re
from bisect import bisect_left
from dataclasses import dataclass
from difflib import SequenceMatcher

from app.domains.baby import media
from app.domains.baby.budget import DICTATION_MAX_SECONDS

TARGET_SECONDS = 75
MIN_CUT_SECONDS = 60
OVERLAP_SECONDS = 3
INPUT = ["-protocol_whitelist", "file,pipe", *media.MOV_INPUT, "-threads", "1"]
WORDS = re.compile(r"\w+(?:[.'’:-]\w+)*")
_long_media = asyncio.Semaphore(1)
_short_media = asyncio.Semaphore(2)
_copies = asyncio.Semaphore(2)


@dataclass(frozen=True)
class Chunk:
    start: float
    end: float
    overlap: bool

    @property
    def seconds(self):
        return self.end - self.start


async def inspect_audio(path, duration):
    long = duration > TARGET_SECONDS
    # A low-rate RMS trace is enough to find a dip even above a steady room noise floor.
    filters = (r"aresample=8000,asetnsamples=n=1600:p=0,astats=metadata=1:reset=1:"
               r"measure_perchannel=none:measure_overall=RMS_level,"
               r"ametadata=print:key=lavfi.astats.Overall.RMS_level:file='pipe\:1',"
               r"asetpts=N/SR/TB")
    async with (_long_media if long else _short_media):
        output = await media.command(
            "nice", ["-n", "10" if long else "0", "ffmpeg", "-nostdin", "-v", "error", "-xerror",
                     *INPUT, "-i", str(path), "-map", "0:a:0", "-filter_threads", "1", "-threads", "1",
                     "-af", filters, "-t", str(min(duration + 1, DICTATION_MAX_SECONDS + 1)),
                     "-stats_period", "10000", "-progress", "pipe:1", "-f", "null", "-"],
            timeout=max(10, 10 + duration / 10), max_output_bytes=6 * 1024 * 1024,
        )
    decoded, timestamp = 0.0, 0.0
    levels = []
    for line in output.decode("ascii").splitlines():
        if line.startswith("frame:"):
            timestamp = float(line.split("pts_time:", 1)[1]) + 0.1
        elif line.startswith("lavfi.astats.Overall.RMS_level="):
            levels.append((timestamp, max(-120.0, float(line.split("=", 1)[1]))))
        elif line.startswith("out_time_us="):
            decoded = int(line.split("=", 1)[1]) / 1_000_000
    if decoded <= 0:
        raise ValueError("Empty audio")
    return decoded, levels


def split_audio(duration, levels):
    cursor, overlap = 0.0, False
    while duration - cursor > TARGET_SECONDS:
        start, end = cursor + MIN_CUT_SECONDS, cursor + TARGET_SECONDS
        first = bisect_left(levels, (start,))
        last = bisect_left(levels, (end,))
        # A short trough is more useful than a single quiet AAC frame. Favor later cuts in a tie.
        cut = min(
            range(first, last),
            key=lambda i: (sum(level for _, level in levels[max(0, i - 1):i + 2]) /
                           len(levels[max(0, i - 1):i + 2]), -i),
            default=None,
        )
        boundary = levels[cut][0] if cut is not None else end
        yield Chunk(max(0, cursor - OVERLAP_SECONDS) if overlap else cursor,
                    min(duration, boundary + OVERLAP_SECONDS), overlap)
        cursor, overlap = boundary, True
    yield Chunk(max(0, cursor - OVERLAP_SECONDS) if overlap else cursor, duration, overlap)


async def write_chunk(source, chunk, output):
    async with _copies:
        await media.command(
            "nice", ["-n", "10", "ffmpeg", "-nostdin", "-v", "error", "-xerror",
                     *INPUT, "-ss", f"{chunk.start:.6f}", "-i", str(source), "-map", "0:a:0",
                     "-t", f"{chunk.seconds:.6f}", "-c:a", "copy", "-avoid_negative_ts", "make_zero",
                     "-map_metadata", "-1", str(output)],
            timeout=12,
        )
        actual = await media.probe(output, mime="audio/mp4", mono_aac=True)
    if abs(actual - chunk.seconds) > 0.2:
        raise ValueError("AAC packet cut exceeded its timing bound")


def overlap_words(left, right):
    """Find a corroborated seam while allowing partial edges and one close spelling."""
    best, matched = (0, 0, 0), 0
    for trailing in range(min(2, len(left)) + 1):
        end = len(left) - trailing
        for leading in (0, 1):
            for count in range(2, min(end - leading, len(right) - leading) + 1):
                if leading:
                    whole, fragment = left[end - count - 1], right[0]
                    if not (whole.isalpha() and fragment.isalpha() and 2 <= len(fragment) < len(whole)
                            and whole.endswith(fragment)):
                        continue
                pairs = zip(left[end - count:end], right[leading:leading + count], strict=True)
                different = [(a, b) for a, b in pairs if a != b]
                if not different or (count >= 4 and len(different) == 1 and all(
                    a.isalpha() and b.isalpha() and min(len(a), len(b)) >= 4
                    and SequenceMatcher(None, a, b).ratio() >= 0.8 for a, b in different
                )):
                    score = count - len(different), -trailing, -leading
                    if score > best:
                        best, matched = score, count + leading
    return matched


def join_transcripts(chunks, texts):
    parts = []
    previous = None
    for chunk, transcript in zip(chunks, texts, strict=True):
        if not transcript:
            continue
        neighbor, previous = previous, (chunk, transcript)
        if chunk.overlap and neighbor and neighbor[0].end > chunk.start:
            left = WORDS.findall(neighbor[1].casefold())[-24:]
            right = list(WORDS.finditer(transcript))[:24]
            count = overlap_words(left, [match[0].casefold() for match in right])
            if count:
                suffix = transcript[right[count - 1].end():]
                if suffix and suffix[0] in ".,!?;:…":
                    parts[-1] = parts[-1].rstrip(".,!?;:…") + suffix
                elif suffix.strip():
                    if suffix.lstrip()[:1].islower():
                        parts[-1] = parts[-1].rstrip(".!?…")
                    parts.append(suffix.strip())
                continue
        # Keep both readings when the overlap is ambiguous.
        parts.append(transcript)
    return " ".join(parts)
