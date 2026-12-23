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
NUMBERS = re.compile(r"(?<!\w)(\d+(?:[.,:/]\d+)*)(?:\s*([a-z]+))?", re.I)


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
    return re.findall(r"\d+(?:[.,:/]\d+)*|[^\W\d_]+(?:['’][^\W\d_]+)*", text.casefold())


def quantities(text):
    allowed = set(UNIT.values())
    found = []
    for number, unit in NUMBERS.findall(text.casefold()):
        normalized = UNIT.get(unit, unit)
        found.append((number.replace(",", ""), normalized if normalized in allowed else ""))
    return found


async def evaluate(pairs, key):
    # Import the production pipeline without opening a database session or creating invocation receipts.
    os.environ.setdefault("DATABASE_URL", "postgresql://localhost/hafa_dictation_eval_unused")
    from app.domains.baby.dictation import PROVIDER_FILE_BYTES, prepare, transcribe
    from app.domains.baby.dictation_cache import RetryState
    from app.domains.baby.provider import ProviderBusy, provider_failure, request_dictation

    async with httpx.AsyncClient(timeout=34, trust_env=False) as client:
        class Adapter:
            async def dictate(self, path, *, use_hint, on_text=None):
                start = time.perf_counter()
                try:
                    return await request_dictation(client, path, key=key, model="gpt-transcribe", use_hint=use_hint)
                except httpx.HTTPStatusError as error:
                    raise provider_failure(error) from None
                except httpx.RequestError:
                    raise ProviderBusy() from None
                finally:
                    provider_times.append(time.perf_counter() - start)

        for index, (audio, reference_file) in enumerate(pairs, start=1):
            reference = reference_file.read_text()
            provider_times = []
            with tempfile.TemporaryDirectory(prefix="baby-dictation-eval-") as directory:
                source = Path(directory) / "recording.m4a"
                source.symlink_to(audio.resolve())
                start = time.perf_counter()
                chunks = await prepare(source)
                analyzed = time.perf_counter()
                original = len(chunks) == 1 and source.stat().st_size <= PROVIDER_FILE_BYTES
                pending = {i: chunk.seconds for i, chunk in enumerate(chunks)}
                found = await transcribe(Adapter(), source, chunks, pending, RetryState(), [], original=original)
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
