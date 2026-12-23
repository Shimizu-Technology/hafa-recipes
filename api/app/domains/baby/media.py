"""Local uploaded-media tools with no network protocols and bounded children."""

import asyncio
import json
import math
import os

from app.services.video import _terminate_process

MONO_AAC_SAMPLE_RATES = frozenset({8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000})

EXTENSIONS = {
    "audio/mpeg": ".mp3",
    "audio/mp4": ".m4a",
    "audio/wav": ".wav",
    "audio/x-wav": ".wav",
    "audio/webm": ".webm",
    "audio/ogg": ".ogg",
    "video/mp4": ".mp4",
    "video/quicktime": ".mov",
    "video/webm": ".webm",
}


def matches_container(data, mime):
    if mime in {"video/mp4", "video/quicktime", "audio/mp4"}:
        return len(data) >= 12 and data[4:8] == b"ftyp"
    if mime in {"video/webm", "audio/webm"}:
        return data.startswith(b"\x1aE\xdf\xa3")
    if mime in {"audio/wav", "audio/x-wav"}:
        return data.startswith(b"RIFF") and data[8:12] == b"WAVE"
    if mime == "audio/ogg":
        return data.startswith(b"OggS")
    if mime == "audio/mpeg":
        return data.startswith(b"ID3") or (
            len(data) > 2 and data[0] == 255 and data[1] & 224 == 224
        )
    return False


# The brands a video of each type may lead with. Photos (heic, avif, jp2), sound (M4A) and protected files (M4P) start
# the same way, so anything not listed is refused. Apple's exporter writes `qt  ` in a MOV and `mp42` in an MP4, for HEVC
# as for H.264: HEVC has no brand of its own there.
VIDEO_BRANDS = {
    "video/quicktime": frozenset({b"qt  "}),
    "video/mp4": frozenset({b"isom", b"iso2", b"iso3", b"iso4", b"iso5", b"iso6", b"mp41", b"mp42", b"M4V ", b"avc1",
                            b"3gp4", b"3gp5", b"3gp6", b"3gp7", b"3gp8", b"3gp9", b"3g2a"}),
}


def is_video(head, mime, size):
    """From a file's first bytes and its length alone: a clip can be too long to read here. It must open with a whole
    `ftyp` box, so a web page or anything else with the right letters in the right place isn't one."""
    box = int.from_bytes(head[:4], "big")
    return (len(head) >= 16 and head[4:8] == b"ftyp" and 16 <= box <= min(256, size) and box % 4 == 0
            and head[8:12] in VIDEO_BRANDS.get(mime, ()))


async def command(program, args, *, timeout=20, max_output_bytes=65536, diagnostics=False):
    process = None
    try:
        process = await asyncio.create_subprocess_exec(
            program,
            *args,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT if diagnostics else asyncio.subprocess.DEVNULL,
            start_new_session=os.name == "posix",
        )
        async def capture():
            output = bytearray()
            while block := await process.stdout.read(65_536):
                output.extend(block)
                if len(output) > max_output_bytes:
                    if not diagnostics:
                        raise ValueError("Media tool output exceeded its limit")
                    # Keep the final decoder report; tags printed earlier are not needed.
                    del output[:-max_output_bytes]
            await process.wait()
            return output

        output = await asyncio.wait_for(capture(), timeout)
        if process.returncode:
            raise ValueError("Media tool failed")
        return bytes(output)
    finally:
        await _terminate_process(process)


MOV_INPUT = ["-f", "mov", "-enable_drefs", "0"]


async def probe(path, *, mime=None, mono_aac=False):
    output = await command(
        "nice" if mono_aac else "ffprobe",
        [
            *(["-n", "10", "ffprobe"] if mono_aac else []),
            "-v", "error", "-protocol_whitelist", "file,pipe",
            *(MOV_INPUT if mono_aac else []),
            "-show_entries", "format=duration:stream=codec_type,codec_name,channels,duration,sample_rate",
            "-of", "json", str(path),
        ],
        timeout=10,
    )
    result = await asyncio.to_thread(json.loads, output) if mono_aac else json.loads(output)
    duration = float(result["format"]["duration"])
    if mono_aac:
        tracks = result.get("streams", [])
        if (len(tracks) != 1 or tracks[0].get("codec_name") != "aac"
                or tracks[0].get("channels") != 1):
            raise ValueError("Expected one mono AAC track")
        track_duration = float(tracks[0]["duration"])
        sample_rate = int(tracks[0]["sample_rate"])
        if not math.isfinite(track_duration) or track_duration <= 0 or sample_rate not in MONO_AAC_SAMPLE_RATES:
            raise ValueError("Unsupported track duration")
        duration = max(duration, track_duration)
    if not math.isfinite(duration) or not 0 < duration or (not mono_aac and duration > 1800):
        raise ValueError("Unsupported media duration")
    streams = {stream.get("codec_type") for stream in result.get("streams", [])}
    if mime and (
        (mime.startswith("video/") and "video" not in streams)
        or (mime.startswith("audio/") and "audio" not in streams)
    ):
        raise ValueError("Media content does not match its type")
    return (duration, sample_rate) if mono_aac else duration


async def audio_track(path, output):
    await command(
        "ffmpeg",
        [
            "-v",
            "error",
            "-protocol_whitelist",
            "file,pipe",
            "-threads",
            "1",
            "-i",
            str(path),
            "-vn",
            "-t",
            "1800",
            "-ac",
            "1",
            "-ar",
            "22050",
            "-codec:a",
            "libmp3lame",
            "-b:a",
            "64k",
            "-threads",
            "1",
            "-y",
            str(output),
        ],
        timeout=60,
    )


async def frame(path, output, timestamp):
    await command(
        "ffmpeg",
        [
            "-v",
            "error",
            "-protocol_whitelist",
            "file,pipe",
            "-threads",
            "1",
            "-ss",
            str(timestamp),
            "-i",
            str(path),
            "-frames:v",
            "1",
            "-vf",
            "scale='min(960,iw)':-2",
            "-threads:v",
            "1",
            "-q:v",
            "3",
            "-y",
            str(output),
        ],
    )
