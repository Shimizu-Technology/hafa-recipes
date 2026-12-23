"""Score synthetic mono AAC recordings and written-number reference transcripts.

From api/: uv run python -m evals.baby_dictation_eval 330.m4a 330.txt 600.m4a 600.txt
    --last-30s 330-tail.txt --last-30s 600-tail.txt

Each --last-30s file is the exact spoken suffix for that part, timed during
fixture creation. The default run only previews costs. Repeat with --send to
transcribe after the costs are printed.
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
SPOKEN_NUMBERS = (
    "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen "
    "seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand"
).split()
SPOKEN_NUMBER = rf"(?:{'|'.join(SPOKEN_NUMBERS)})\b"
NUMBERS = re.compile(
    rf"(?<!\w)({NUMBER}|{SPOKEN_NUMBER})(?:[ \t]*(?:-[ \t]*)?"
    rf"(°[ \t]*[fc]|(?!{SPOKEN_NUMBER})[a-zµ]+(?:[ \t]*/[ \t]*[a-zµ]+)?))?", re.I,
)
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
    return [UNIT.get(token, normalize_number(token)) for token in WORDS.findall(text.casefold())]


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


def tail_start(reference, tail):
    if not tail or reference[-len(tail):] != tail:
        raise ValueError("The timed tail must be a nonempty exact suffix of the reference")
    return len(reference) - len(tail)


def score_tail(reference, observed, tail):
    start = tail_start(reference, tail)
    alignment = SequenceMatcher(None, reference, observed, autojunk=False)
    observed_start = len(observed)
    for kind, left, right, observed_left, observed_right in alignment.get_opcodes():
        if left <= start < right or left == right == start:
            offset = start - left if kind == "equal" else 0
            if kind == "replace":
                # Exclude the prefix replacements, keeping at least the tail's
                # share when the lengths differ and the split is ambiguous.
                offset = min(start - left, max(0, observed_right - observed_left - (right - start)))
            observed_start = observed_left + offset
            break
    tail_observed = observed[observed_start:]
    matches = SequenceMatcher(None, tail, tail_observed, autojunk=False).get_matching_blocks()
    missing = len(tail) - sum(match.size for match in matches)
    return edit_distance(tail, tail_observed), missing


async def evaluate(pairs, key, *, tails, send=False):
    # Import the production pipeline without opening a database session or creating invocation receipts.
    os.environ.setdefault("DATABASE_URL", "postgresql://localhost/hafa_dictation_eval_unused")
    os.environ.setdefault("OPENAI_API_KEY", "dictation-eval-unused")
    from app.domains.baby import budget
    from app.domains.baby.dictation import (
        MAX_BYTES,
        prepare,
        provider_seconds,
        transcribe,
    )
    from app.domains.baby.dictation_cache import RetryState
    from app.domains.baby.provider import DICTATION_HTTP_TIMEOUT, request_dictation

    model = "gpt-transcribe"
    rate = float(budget.DICTATION_AUDIO_PRICES[model])
    with tempfile.TemporaryDirectory(prefix="baby-dictation-eval-") as directory:
        cases = []
        for index, ((audio, reference_file), tail_file) in enumerate(zip(pairs, tails, strict=True), start=1):
            reference = reference_file.read_text()
            tail = words(tail_file.read_text()) if tail_file else None
            if tail is not None:
                tail_start(words(reference), tail)
            if audio.stat().st_size > MAX_BYTES:
                raise ValueError("Part exceeds the upload cap")
            source = Path(directory) / f"upload-{index}.m4a"
            cleaned = Path(directory) / f"clean-{index}.m4a"
            shutil.copyfile(audio, source)
            start = time.perf_counter()
            duration, silent = await prepare(source, cleaned)
            analyzed = time.perf_counter() - start
            cost = 0 if silent else duration / 60 * rate
            print(f"Part {index} ({duration:.2f}s): expected one call ${cost:.5f}; "
                  f"up to ${cost * budget.DICTATION_PROVIDER_ATTEMPTS:.5f} with additional calls.", flush=True)
            cases.append((cleaned, duration, silent, analyzed, reference, tail))
        if not send:
            return False
        if not key:
            raise SystemExit("Set OPENAI_API_KEY for a development project before using --send.")

        failed = False
        async with httpx.AsyncClient(timeout=DICTATION_HTTP_TIMEOUT, trust_env=False) as client:
            for index, (cleaned, duration, silent, analyzed, reference, tail) in enumerate(cases, start=1):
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

                start = time.perf_counter()
                status = "ok"
                try:
                    async with asyncio.timeout(provider_seconds(duration)):
                        found = "" if silent else await transcribe(Adapter(), cleaned, RetryState(), duration)
                except Exception as error:
                    found, status = "", type(error).__name__
                total = analyzed + time.perf_counter() - start
                ref_words, got_words = words(reference), words(found)
                ref_numbers, got_numbers = quantities(reference), quantities(found)
                errors = edit_distance(ref_words, got_words)
                tail_score = "unscored (supply --last-30s)"
                if tail is not None:
                    edits, missing = score_tail(ref_words, got_words, tail)
                    tail_score = f"{edits} word edits, {missing}/{len(tail)} missing words"
                times = ", ".join(f"{elapsed:.2f}s" for elapsed in provider_times) or "none"
                print(f"Part {index} ({status}): WER {errors / max(1, len(ref_words)):.1%} ({errors}/{len(ref_words)} words), "
                      f"number errors {edit_distance([n for n, _ in ref_numbers], [n for n, _ in got_numbers])}, "
                      f"number/unit errors {edit_distance(ref_numbers, got_numbers)}, last 30 seconds: {tail_score}. "
                      f"Analyze {analyzed:.2f}s, process {total:.2f}s total, provider attempts: {times}.")
                failed |= status != "ok"
        return failed


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("files", nargs="+", type=Path, metavar="FILE")
    parser.add_argument("--last-30s", action="append", type=Path, metavar="TAIL")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--send", action="store_true", help="Send after printing the costs")
    mode.add_argument("--dry-run", action="store_true", help="Only print costs (the default)")
    options = parser.parse_args()
    count, remainder = divmod(len(options.files), 2)
    if remainder:
        parser.error("Provide alternating AAC audio and reference text files")
    if options.last_30s is not None and len(options.last_30s) != count:
        parser.error("Give one --last-30s reference file per part")
    key = os.environ.get("OPENAI_API_KEY")
    try:
        failed = asyncio.run(evaluate(
            zip(options.files[::2], options.files[1::2], strict=True), key,
            tails=options.last_30s or [None] * count, send=options.send,
        ))
    except Exception as error:
        raise SystemExit(f"Evaluation stopped ({type(error).__name__}).") from None
    if failed:
        raise SystemExit(1)
