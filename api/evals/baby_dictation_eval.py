"""Run from api/: uv run python -m evals.baby_dictation_eval clip.m4a reference.txt [clip2.m4a reference2.txt].

Use synthetic mono AAC recordings. Use written numbers in the reference for the
number score. Times cover the dictation processing path, without HTTP upload or DB.
"""

import argparse
import asyncio
import os
import re
import tempfile
import time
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


async def evaluate(pairs, key):
    # Import the production pipeline without opening a database session or creating invocation receipts.
    os.environ.setdefault("DATABASE_URL", "postgresql://localhost/hafa_dictation_eval_unused")
    from app.domains.baby.dictation import MAX_BYTES, prepare, transcribe
    from app.domains.baby.dictation_cache import RetryState
    from app.domains.baby.provider import request_dictation

    async with httpx.AsyncClient(timeout=34, trust_env=False) as client:
        class Adapter:
            async def dictate(self, path, *, use_hint, on_text=None, on_dispatch=None):
                start = time.perf_counter()
                try:
                    return await request_dictation(
                        client, path, key=key, model="gpt-transcribe", use_hint=use_hint, on_dispatch=on_dispatch,
                    )
                finally:
                    provider_times.append(time.perf_counter() - start)

        for index, (audio, reference_file) in enumerate(pairs, start=1):
            reference = reference_file.read_text()
            provider_times = []
            with tempfile.TemporaryDirectory(prefix="baby-dictation-eval-") as directory:
                source = Path(directory) / "recording.m4a"
                source.symlink_to(audio.resolve())
                if source.stat().st_size > MAX_BYTES:
                    raise ValueError("Part exceeds the upload cap")
                start = time.perf_counter()
                cleaned = source.with_name("clean.m4a")
                _, silent = await prepare(source, cleaned)
                analyzed = time.perf_counter()
                found = "" if silent else await transcribe(Adapter(), cleaned, RetryState())
                total = time.perf_counter() - start
            ref_words, got_words = words(reference), words(found)
            ref_numbers, got_numbers = quantities(reference), quantities(found)
            errors = edit_distance(ref_words, got_words)
            print(f"Case {index}: WER {errors / max(1, len(ref_words)):.1%} ({errors}/{len(ref_words)} words), "
                  f"number errors {edit_distance([n for n, _ in ref_numbers], [n for n, _ in got_numbers])}, "
                  f"number/unit errors {edit_distance(ref_numbers, got_numbers)}. "
                  f"Analyze {analyzed - start:.2f}s, process {total:.2f}s total; "
                  f"provider attempts {len(provider_times)}, longest {max(provider_times, default=0):.2f}s.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("files", nargs="+", type=Path, metavar="FILE")
    options = parser.parse_args()
    if len(options.files) % 2:
        parser.error("Provide alternating AAC audio and reference text files")
    key = os.environ.get("OPENAI_API_KEY")
    if not key:
        parser.error("Set OPENAI_API_KEY for a development project")
    try:
        asyncio.run(evaluate(zip(options.files[::2], options.files[1::2], strict=True), key))
    except Exception as error:
        raise SystemExit(f"Evaluation stopped ({type(error).__name__}).") from None
