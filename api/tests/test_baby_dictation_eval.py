import shutil
import subprocess
import sys
from pathlib import Path
from unittest.mock import AsyncMock

import pytest

from evals.baby_dictation_eval import edit_distance, evaluate, quantities, score_tail, words


@pytest.mark.parametrize(("found", "number_errors", "unit_errors"), [
    ("Juniper recorded 0.5 mL.", 0, 0),
    ("Juniper recorded 5 mL.", 1, 1),
    ("Juniper recorded .5 milliliters.", 0, 0),
])
def test_leading_decimal_is_kept_in_word_and_quantity_scores(found, number_errors, unit_errors):
    reference = "Juniper recorded .5 mL."
    expected, observed = quantities(reference), quantities(found)
    assert edit_distance([n for n, _ in expected], [n for n, _ in observed]) == number_errors
    assert edit_distance(expected, observed) == unit_errors
    assert (words(reference)[2] != words(found)[2]) == bool(number_errors)


def test_unknown_units_cannot_hide_a_unit_substitution():
    expected = quantities("Juniper recorded 3 kg.")
    observed = quantities("Juniper recorded 3 lb.")
    assert expected == [("3", "kg")] and observed == [("3", "lb")]
    assert edit_distance(expected, observed) == 1


@pytest.mark.parametrize(("spoken", "changed"), [
    ("Juniper recorded 100.4°F.", "Juniper recorded 100.4°C."),
    ("Juniper recorded 5 mg/mL.", "Juniper recorded 5 mg/kg."),
    ("A 5-mL syringe.", "A 5-oz bottle."),
    ("Juniper recorded 2.5 mL.", "Juniper recorded 25 mL."),
    ("Juniper recorded 2 and then 5.", "Juniper recorded 5 and then 2."),
    ("Juniper recorded 2 and then 5.", "Juniper recorded 2."),
])
def test_quantity_score_detects_unit_and_number_changes(spoken, changed):
    assert edit_distance(quantities(spoken), quantities(changed)) >= 1


def test_equivalent_decimals_and_units_do_not_count_as_changes():
    expected = quantities("At 3 she drank 2.50 milliliters.")
    assert expected == quantities("At 3 Juniper drank 2.5 mL.") == [("3", ""), ("2.5", "ml")]


@pytest.mark.parametrize(("found_tail", "edits", "number_errors"), [
    ("She recorded 5 milliliters at seven.", 0, 0),
    ("She recorded .5 mL at seven.", 1, 1),
    ("She recorded twenty 5 mL at seven.", 1, 1),
    ("She recorded 2 5 mL at seven.", 1, 1),
    ("She recorded 5 mL at seven today.", 1, 0),
    ("She recorded mL at seven.", 1, 1),
    ("She recorded at seven 5 mL.", 4, 2),
    ("", 6, 2),
])
def test_timed_tail_scores_wrong_extra_missing_and_moved_numbers(found_tail, edits, number_errors):
    prefix, tail = "Juniper wrote a note.", "She recorded 5 mL at seven."
    observed = words(f"{prefix} {found_tail}")
    assert score_tail(words(f"{prefix} {tail}"), observed, words(tail))[0] == edits
    assert edit_distance([n for n, _ in quantities(tail)], [n for n, _ in quantities(found_tail)]) == number_errors


def test_timed_tail_counts_only_tail_changes_and_rejects_empty_reference():
    reference = words("Juniper wrote .5 mL. She recorded 5 mL.")
    tail = words("She recorded 5 mL.")
    assert score_tail(reference, words("Juniper wrote 5 mL. She recorded 5 mL."), tail) == (0, 0)
    assert score_tail(reference, words("Juniper wrote .5 mL."), tail) == (4, 4)
    with pytest.raises(ValueError, match="nonempty"):
        score_tail(reference, reference, [])


def test_replacement_crossing_tail_boundary_only_counts_tail_words():
    reference = words("Alpha beta gamma. Give 5 mL at seven.")
    tail = words("Give 5 mL at seven.")
    assert score_tail(reference, words("One two three. Take 5 mL at seven."), tail) == (1, 1)
    edits, missing = score_tail(reference, words("One two three. Take mL at seven."), tail)
    assert edits >= 2 and missing >= 2


async def test_eval_previews_both_costs_before_sending_and_reports_tail(tmp_path, monkeypatch, capsys):
    from app.domains.baby import dictation, provider

    parts = [tmp_path / f"{seconds}.m4a" for seconds in (330, 600)]
    for path in parts:
        path.write_bytes(path.stem.encode())
    reference, tail = tmp_path / "reference.txt", tmp_path / "tail.txt"
    reference.write_text("Juniper recorded .5 mL.")
    tail.write_text(".5 mL.")
    monkeypatch.setattr(dictation, "prepare", AsyncMock(side_effect=[(330, False), (600, False)]))
    sent = []

    async def fake_provider(*args, duration, **kwargs):
        if not sent:
            preview = capsys.readouterr().out
            assert "$0.02475" in preview and "$0.04500" in preview
        sent.append(duration)
        return "Juniper recorded .5 mL." if duration == 330 else "Juniper recorded."

    monkeypatch.setattr(provider, "request_dictation", fake_provider)
    assert not await evaluate([(path, reference) for path in parts], "synthetic", tails=[tail, tail], send=True)
    output = capsys.readouterr().out
    assert "last 30 seconds: 0 word edits, 0/2 missing words" in output
    assert "last 30 seconds: 2 word edits, 2/2 missing words" in output
    assert output.count("provider attempts:") == 2 and sent == [330, 600]


@pytest.mark.skipif(not (shutil.which("ffprobe") and shutil.which("ffmpeg")), reason="Requires ffmpeg")
@pytest.mark.parametrize("has_key", (False, True))
def test_default_only_previews_costs(tmp_path, monkeypatch, has_key):
    if has_key:
        monkeypatch.setenv("OPENAI_API_KEY", "synthetic-test-value")
    else:
        monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    audio = Path(__file__).parent / "fixtures" / "baby-dictation-apple-8000.m4a"
    reference = tmp_path / "ref.txt"
    reference.write_text("Juniper drank two point five ounces at seven fifteen today.")
    output = subprocess.check_output([
        sys.executable, "-m", "evals.baby_dictation_eval", str(audio), str(reference),
    ], cwd=Path(__file__).resolve().parents[1], text=True)
    assert "expected one call" in output
    assert "provider attempts:" not in output
