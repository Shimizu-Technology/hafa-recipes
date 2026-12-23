"""Score synthetic mono AAC recordings and written-number reference transcripts.

From api/: uv run python -m evals.baby_dictation_eval 330.m4a 330.txt 600.m4a 600.txt
    --last-30s 330-tail.txt --last-30s 600-tail.txt

Each --last-30s file is the exact spoken suffix for that part, timed during
fixture creation. Use --dry-run to see costs without sending audio.
"""

import argparse
import asyncio
import os
import re
import shutil
import tempfile
import time
from difflib import SequenceMatcher
from pathlib import Path

import httpx

UNIT = {
    "milliliters": "ml", "millilitres": "ml", "milliliter": "ml", "millilitre": "ml",
    "ounces": "oz", "ounce": "oz", "milligrams": "mg", "milligram": "mg",
    "grams": "g", "gram": "g", "liters": "l", "litres": "l", "liter": "l", "litre": "l",
    "teaspoons": "tsp", "teaspoon": "tsp", "tablespoons": "tbsp", "tablespoon": "tbsp",
}
UNIT_SYMBOLS = set(UNIT.values()) | {"kg", "lb", "lbs", "mcg", "µg", "µl", "mg", "°f", "°c", "cc", "iu", "mm", "cm"}
NUMBER = r"(?:\d+(?:[.,:/]\d+)*|\.\d+)"
NUMBERS = re.compile(rf"(?<!\w)({NUMBER})(?:[ \t]*(?:-[ \t]*)?(°[ \t]*[fc]|[a-zµ]+(?:[ \t]*/[ \t]*[a-zµ]+)?))?", re.I)
WORDS = re.compile(rf"{NUMBER}|[^\W\d_]+(?:['’][^\W\d_]+)*")


def normalize_number(token):
    stripped = token.replace(",", "")
    if re.fullmatch(r"\d*\.\d+", stripped):
        whole, fraction = stripped.split(".")
        fraction = fraction.rstrip("0")
        return (whole.lstrip("0") or "0") + ("." + fraction if fraction else "")
    return stripped


def edit_distance(reference, observed):
    """Bit-parallel Levenshtein distance, including insertions, deletions and substitutions."""
    if not reference:
        return len(observed)
    positions = {}
    for offset, token in enumerate(reference):
        positions[token] = positions.get(token, 0) | (1 << offset)
    mask = (1 << len(reference)) - 1
    last = 1 << (len(reference) - 1)
    positive, negative, distance = mask, 0, len(reference)
    for token in observed:
        equal = positions.get(token, 0)
        vertical = equal | negative
        horizontal = (((equal & positive) + positive) ^ positive) | equal
        additions = negative | ~(horizontal | positive)
        removals = positive & horizontal
        distance += bool(additions & last) - bool(removals & last)
        additions, removals = (additions << 1) | 1, removals << 1
        positive = (removals | ~(vertical | additions)) & mask
        negative = additions & vertical
    return distance


def words(text):
    return [normalize_number(token) for token in WORDS.findall(text.casefold())]


def quantities(text):
    result = []
    for match in NUMBERS.finditer(text.casefold()):
        number, unit = match.groups()
        if unit:
            unit = re.sub(r"\s+", "", unit)
            joined = match.string[match.end(1):match.start(2)]
            clock_time = re.search(r"\bat[ 	]+$", match.string[max(0, match.start(1) - 10):match.start(1)])
            if joined.isspace() and (unit in {"i", "she", "he", "they", "and", "or", "then", "but"}
                                     or clock_time and unit not in UNIT and unit not in UNIT_SYMBOLS):
                unit = ""  # A subject following a bare time, as in "at 3 she drank".
        normalized = "/".join(UNIT.get(part, part) for part in (unit or "").split("/"))
        result.append((normalize_number(number), normalized))
    return result


def missing_tail_words(reference, observed, tail):
    if tail == []:
        return 0
    if reference[-len(tail):] != tail:
        raise ValueError("The timed tail must be an exact suffix of the reference")
    start = len(reference) - len(tail)
    matched = sum(max(0, i + size - max(i, start))
                  for i, _, size in SequenceMatcher(None, reference, observed, autojunk=False).get_matching_blocks())
    return len(tail) - matched


async def evaluate(pairs, key, *, tails, dry_run=False):
    # Import the production pipeline without opening a database session or creating invocation receipts.
    os.environ.setdefault("DATABASE_URL", "postgresql://localhost/hafa_dictation_eval_unused")
    if dry_run:
        os.environ.setdefault("OPENAI_API_KEY", "dictation-dry-run-unused")
    from app.domains.baby import budget, media
    from app.domains.baby.dictation import (
        MAX_BYTES,
        MAX_SECONDS,
        prepare,
        provider_seconds,
        transcribe,
    )
    from app.domains.baby.dictation_cache import RetryState
    from app.domains.baby.dictation_media import duration_tolerance
    from app.domains.baby.provider import DICTATION_HTTP_TIMEOUT, request_dictation

    model = "gpt-transcribe"
    rate = float(budget.DICTATION_AUDIO_PRICES[model])
    cases = []
    for index, ((audio, reference_file), tail_file) in enumerate(zip(pairs, tails, strict=True), start=1):
        reference = reference_file.read_text()
        tail = words(tail_file.read_text()) if tail_file else None
        if tail is not None:
            missing_tail_words(words(reference), words(reference), tail)
        duration, sample_rate = await media.probe(audio, mono_aac=True)
        if audio.stat().st_size > MAX_BYTES or duration > MAX_SECONDS + duration_tolerance(sample_rate):
            raise ValueError("Part exceeds the upload cap")
        cost = min(duration, MAX_SECONDS) / 60 * rate
        print(f"Part {index} ({min(duration, MAX_SECONDS):.2f}s): expected one call ${cost:.5f}; "
              f"up to ${cost * budget.DICTATION_PROVIDER_ATTEMPTS:.5f} with additional calls.", flush=True)
        cases.append((audio, reference, tail))
    if dry_run:
        return

    failed = False
    async with httpx.AsyncClient(timeout=DICTATION_HTTP_TIMEOUT, trust_env=False) as client:
        for index, (audio, reference, tail) in enumerate(cases, start=1):
            provider_times = []

            class Adapter:
                async def dictate(self, path, *, use_hint, on_text=None, on_dispatch=None):
                    start = time.perf_counter()
                    try:
                        return await request_dictation(
                            client, path, key=key, model=model, use_hint=use_hint, duration=duration,
                            on_dispatch=on_dispatch,
                        )
                    finally:
                        provider_times.append(time.perf_counter() - start)

            status = "ok"
            with tempfile.TemporaryDirectory(prefix="baby-dictation-eval-") as directory:
                source = Path(directory) / "recording.m4a"
                shutil.copyfile(audio, source)
                start = time.perf_counter()
                cleaned = source.with_name("clean.m4a")
                duration, silent = await prepare(source, cleaned)
                analyzed = time.perf_counter()
                try:
                    async with asyncio.timeout(provider_seconds(duration)):
                        found = "" if silent else await transcribe(Adapter(), cleaned, RetryState(), duration)
                except Exception as error:
                    # Continue with the remaining fixtures and keep per-part latency for failures.
                    found, status = "", type(error).__name__
                total = time.perf_counter() - start
            ref_words, got_words = words(reference), words(found)
            ref_numbers, got_numbers = quantities(reference), quantities(found)
            errors = edit_distance(ref_words, got_words)
            tail_score = (f"{missing_tail_words(ref_words, got_words, tail)}/{len(tail)}"
                          if tail is not None else "unscored (supply --last-30s)")
            times = ", ".join(f"{elapsed:.2f}s" for elapsed in provider_times) or "none"
            print(f"Part {index} ({status}): WER {errors / max(1, len(ref_words)):.1%} ({errors}/{len(ref_words)} words), "
                  f"number errors {edit_distance([n for n, _ in ref_numbers], [n for n, _ in got_numbers])}, "
                  f"number/unit errors {edit_distance(ref_numbers, got_numbers)}, "
                  f"last 30 seconds missing words {tail_score}. "
                  f"Analyze {analyzed - start:.2f}s, process {total:.2f}s total, provider attempts: {times}.")
            failed |= status != "ok"
    return failed


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("files", nargs="+", type=Path, metavar="FILE")
    parser.add_argument("--last-30s", action="append", type=Path, metavar="TAIL")
    parser.add_argument("--dry-run", action="store_true")
    options = parser.parse_args()
    count, remainder = divmod(len(options.files), 2)
    if remainder:
        parser.error("Provide alternating AAC audio and reference text files")
    if options.last_30s is not None and len(options.last_30s) != count:
        parser.error("Give one --last-30s reference file per part")
    key = os.environ.get("OPENAI_API_KEY")
    if not key and not options.dry_run:
        parser.error("Set OPENAI_API_KEY for a development project")
    try:
        failed = asyncio.run(evaluate(
            zip(options.files[::2], options.files[1::2], strict=True), key,
            tails=options.last_30s or [None] * count, dry_run=options.dry_run,
        ))
    except Exception as error:
        raise SystemExit(f"Evaluation stopped ({type(error).__name__}).") from None
    if failed:
        raise SystemExit(1)
